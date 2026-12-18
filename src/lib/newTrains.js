// Live tracker for MARTA's new Stadler CQ400 trains (in service from
// 2026-12-15). Pure helpers: the queries, response parsing, and the
// rider-facing derivations. The polling hook lives in hooks/useNewTrains.js.
//
// Where the data comes from. MARTA's rider app (itsmarta.com/ride) reads train
// positions from a vehicle server, tracker.itsmarta.com/vehserver/graphql, and
// that server reports each train's `consist`: the numbers of the cars in it.
// The legacy fleet is numbered 1xx–7xx; the new cars are 10xx (1033 + 1036
// and 1037 + 1040 ran in November testing; car 1028 was in service on launch
// day). The page shows only trains with a car numbered 1000 or above.
//
// A blank consist proves nothing either way. On launch day it was blank on
// new trains (Red 410 ran 34 minutes as 1024 + 1021 before MARTA listed the
// cars) and on old ones (at afternoon rush, seven Red/Gold runs at once, most
// of them legacy trains mid-swap). Showing blanks as "possible" put ~8 trains
// on the map when 3–4 were new, so blanks are left off.
//
// The map backend (OTP, same host) adds what the vehicle server lacks: which
// line a route id is, each train's destination, and its next stop. It's
// optional; if it fails, the page still shows positions.
//
// Both endpoints are public and unauthenticated, and the browser calls them
// directly; that is what keeps the page live (a producer→R2 hop would add
// minutes). The vehicle server allows any origin. OTP allows only
// https://atlantatransitalerts.app, so in dev Vite proxies /marta-otp to it (see
// vite.config.js). Neither is a documented developer feed, so everything here
// parses defensively.

import { shortStationName } from './trackerMapLayout.js';
import { normalizeTrainLine, TRAIN_LINES } from './trainLines.js';
import stations from './trainStations.json';

export const VEHICLES_URL = 'https://tracker.itsmarta.com/vehserver/graphql';
const OTP_PATH = '/otp/routers/default/index/graphql';
export const OTP_URL = import.meta.env.DEV
  ? `/marta-otp${OTP_PATH}`
  : `https://tracker.itsmarta.com${OTP_PATH}`;

export const VEHICLES_QUERY = `{
  vehiclePositions { vehicleId routeId tripId lat lon eventTime consist }
}`;

// Line names for route ids, plus destination and next stop for every rail
// vehicle. Route ids rotate when MARTA republishes GTFS, so select by mode
// rather than pinning ids.
export const OTP_QUERY = `{
  routes(transportModes: [SUBWAY]) {
    gtfsId
    shortName
    patterns {
      vehiclePositions {
        vehicleId
        stopRelationship { status stop { name } }
        trip { tripHeadsign }
      }
    }
  }
}`;

// Positions older than this are dropped. The vehicle server keeps returning
// trains last seen days ago, and a train silent for 10 minutes is out of
// service, not something a rider can catch.
export const DROP_AFTER_MS = 10 * 60_000;
// Older than this, the marker fades and the card says the position may be out
// of date. Healthy updates arrive every ~10–40s.
export const STALE_AFTER_MS = 2 * 60_000;

// Car numbers at or above this are the new CQ400 fleet.
export const NEW_CAR_MIN = 1000;
// A confirmed run whose consist then goes blank stays confirmed, with its last
// reported cars, for this long (Red 410 confirmed at 14:05 on launch day, then
// went blank again 20 minutes later while still running). The run is dropped
// as soon as it lists old cars instead: run numbers move between trains at
// terminals (Blue 106 was an old train until Hamilton E. Holmes, then left as
// 1025 + 1028; Gold 305 went from 1020 + 1017 back to old cars). The memory is
// per page session, kept by the hook.
export const NEW_CARS_MEMORY_MS = 60 * 60_000;
// Fallback when OTP can't name the route: run numbers are grouped by line.
const LINE_BY_RUN_HUNDREDS = { 1: 'blue', 2: 'green', 3: 'gold', 4: 'red' };

// Red and Gold share track and platforms from Airport to Lindbergh Center, and
// MARTA's feeds have disagreed about which line a new train is running as. On
// that stretch, tell riders to check the sign on the train.
const SHARED_TRUNK_LINES = new Set(['red', 'gold']);
// Just north of Lindbergh Center (33.8233), where the lines split.
const LINDBERGH_LAT = 33.826;

function toNum(v) {
  // Number(null) and Number('') are 0, which would plot a train off Africa.
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Car numbers from a consist, as strings; [] when none are reported. */
export function carsOf(consist) {
  return Array.isArray(consist) ? consist.map((c) => String(c).trim()).filter(Boolean) : [];
}

/** Does this list of car numbers include a new CQ400 car? */
export function hasNewCar(cars) {
  return cars.some((c) => Number(c) >= NEW_CAR_MIN);
}

// Rail runs: vehicle ids below 1000. Buses and the streetcar are higher, and
// so are some vehicles MARTA attaches to rail routes (a bus showed up on Red
// as 1812 on launch day).
function railRunId(v) {
  const id = String(v?.vehicleId ?? '').trim();
  const run = Number(id);
  return id && Number.isInteger(run) && run > 0 && run < 1000 ? id : null;
}

/**
 * Update `seen` (run id → { cars, at }) from a vehicle server response: runs
 * listing a new car are recorded, runs listing only old cars are forgotten,
 * blank runs are left alone, and entries older than NEW_CARS_MEMORY_MS expire.
 *
 * @param {Map<string, {cars: string[], at: number}>} seen mutated in place
 */
export function rememberNewCarRuns(seen, vehiclesJson, now = Date.now()) {
  for (const v of vehiclesJson?.data?.vehiclePositions ?? []) {
    const id = railRunId(v);
    if (!id) continue;
    const cars = carsOf(v.consist);
    if (hasNewCar(cars)) seen.set(id, { cars, at: now });
    else if (cars.length > 0) seen.delete(id);
  }
  for (const [id, { at }] of seen) if (now - at > NEW_CARS_MEMORY_MS) seen.delete(id);
  return seen;
}

// What OTP knows, keyed by bare vehicle id ("MARTA:116" → "116"), plus a
// route-id → line map.
function indexOtp(json) {
  const lineByRoute = new Map();
  const byVehicle = new Map();
  for (const route of json?.data?.routes ?? []) {
    const line = normalizeTrainLine(String(route?.shortName ?? '').toUpperCase());
    if (!TRAIN_LINES[line]) continue;
    const routeId = String(route.gtfsId ?? '').replace(/^[^:]*:/, '');
    if (routeId) lineByRoute.set(routeId, line);
    for (const p of route.patterns ?? []) {
      for (const v of p?.vehiclePositions ?? []) {
        const id = String(v?.vehicleId ?? '').replace(/^[^:]*:/, '');
        if (!id) continue;
        const rel = v.stopRelationship;
        byVehicle.set(id, {
          line,
          headsign: v.trip?.tripHeadsign || null,
          nextStop: rel?.stop?.name ? displayName(rel.stop.name) : null,
          stopStatus: rel?.status ?? null,
        });
      }
    }
  }
  return { lineByRoute, byVehicle };
}

/**
 * Turn the vehicle server's response (and, optionally, OTP's) into the new
 * trains currently in service: those listing a 1000-series car, plus blank
 * runs that listed one recently (`newCarRuns`). Sorted; malformed and stale
 * vehicles are skipped.
 *
 * @param {any} vehiclesJson vehicle server GraphQL response body
 * @param {any} otpJson OTP GraphQL response body, or null if it failed
 * @param {number} now epoch ms, for staleness
 * @param {Map<string, {cars: string[], at: number}>} [newCarRuns] runs that
 *   recently listed a new car (rememberNewCarRuns)
 */
export function parseNewTrains(vehiclesJson, otpJson, now = Date.now(), newCarRuns = new Map()) {
  const vehicles = vehiclesJson?.data?.vehiclePositions;
  if (!Array.isArray(vehicles)) {
    const msg = vehiclesJson?.errors?.[0]?.message;
    throw new Error(msg ? `MARTA tracker error: ${msg}` : 'MARTA tracker returned no vehicles');
  }
  const { lineByRoute, byVehicle } = indexOtp(otpJson);
  const out = [];
  for (const v of vehicles) {
    const id = railRunId(v);
    if (!id) continue;
    const run = Number(id);
    const lat = toNum(v.lat);
    const lon = toNum(v.lon);
    const updatedAt = Date.parse(v.eventTime);
    if (lat == null || lon == null || !Number.isFinite(updatedAt)) continue;
    const ageMs = Math.max(0, now - updatedAt);
    if (ageMs > DROP_AFTER_MS) continue;
    const otp = byVehicle.get(id);
    const line =
      lineByRoute.get(String(v.routeId ?? '')) ??
      otp?.line ??
      LINE_BY_RUN_HUNDREDS[Math.floor(run / 100)];
    if (!TRAIN_LINES[line] || line === 'streetcar') continue;
    let cars = carsOf(v.consist);
    let carsReportedAt = updatedAt;
    if (!hasNewCar(cars)) {
      const remembered = cars.length === 0 ? newCarRuns.get(id) : null;
      if (!remembered || now - remembered.at > NEW_CARS_MEMORY_MS) continue;
      cars = remembered.cars;
      carsReportedAt = remembered.at;
    }
    out.push({
      id,
      label: id,
      line,
      cars,
      carsReportedAt,
      headsign: otp?.headsign ?? null,
      lat,
      lon,
      updatedAt,
      ageMs,
      stale: ageMs > STALE_AFTER_MS,
      nextStop: otp?.nextStop ?? null,
      stopStatus: otp?.stopStatus ?? null,
      nearest: nearestStation(lat, lon, line),
      sharedTrunk: SHARED_TRUNK_LINES.has(line) && lat < LINDBERGH_LAT,
      missing: false,
    });
  }
  return sortTrains(dedupeByCars(out));
}

// One train, two run numbers: on launch day MARTA listed cars 1029 + 1032
// under Blue 109 (running eastbound) and Blue 108 (sitting at Hamilton E.
// Holmes, the next scheduled departure) at the same time. Trains that share a
// new car are the same train, so keep one: a run listing the cars now beats one
// only remembered (carsReportedAt older than its position), then the most
// recent position.
function dedupeByCars(trains) {
  const listingNow = (t) => t.carsReportedAt >= t.updatedAt;
  const better = (a, b) =>
    listingNow(a) !== listingNow(b) ? listingNow(a) : a.updatedAt > b.updatedAt;
  const kept = [];
  for (const t of trains) {
    const newCars = t.cars.filter((c) => Number(c) >= NEW_CAR_MIN);
    const i = kept.findIndex((k) => k.cars.some((c) => newCars.includes(c)));
    if (i === -1) kept.push(t);
    else if (better(t, kept[i])) kept[i] = t;
  }
  return kept;
}

const LINE_ORDER = Object.keys(TRAIN_LINES);

// Live trains first, then ones not moving, then missing ones.
const statusRank = (t) => (t.missing ? 2 : t.parked ? 1 : 0);

/**
 * Live trains first, then not-moving, then missing; then by line and run
 * number.
 */
export function sortTrains(trains) {
  return [...trains].sort(
    (a, b) =>
      statusRank(a) - statusRank(b) ||
      LINE_ORDER.indexOf(a.line) - LINE_ORDER.indexOf(b.line) ||
      a.label.localeCompare(b.label, undefined, { numeric: true }),
  );
}

// "Last seen" handling. On launch day the new trains dropped in and out of
// MARTA's map backend (the page's first source): a train vanished from the
// response entirely and reappeared minutes later. Measured: one train missing
// for 30s, back for 2 min, gone again; another vanished with a 29s-old
// position. Shown raw, the count flapped 2 → 1 → 3 → 1. The vehicle server
// tracks runs more steadily, but a train can still drop out, so a train that
// disappears stays on
// the page, marked missing, until its last position is LAST_SEEN_MS old.
export const LAST_SEEN_MS = 15 * 60_000;
// IDs can change between appearances (on launch day a Blue train in the map
// backend came back as 9999 → 9518 → 9528). A train with a new ID on the same
// line, this close to where a missing one was last seen, is taken to be the
// same train and replaces it.
export const REPLACE_WITHIN_M = 2_000;

// "Not moving" handling. On launch day a labeled vehicle (1812) sat at the
// exact same spot beside East Point station for minutes while regular trains
// pulled up next to it and left; it matched no regular run, so it was parked
// or staged, not carrying riders. A train that stays within STILL_RADIUS_M of
// one spot for STILL_FLAG_MS is flagged `parked` and left out of the live
// count. Terminals are exempt: trains normally lay over there before heading
// back out.
export const STILL_RADIUS_M = 50;
export const STILL_FLAG_MS = 4 * 60_000;
const TERMINALS = new Set([
  'Airport',
  'North Springs',
  'Doraville',
  'Hamilton E Holmes',
  'Indian Creek',
  'Bankhead',
  'Edgewood-Candler Park',
]);
const TERMINAL_RADIUS_M = 400;

function atTerminal(t) {
  return !!t.nearest && t.nearest.meters <= TERMINAL_RADIUS_M && TERMINALS.has(t.nearest.name);
}

// Carry the "still since" clock forward from the previous sighting while the
// train stays near the spot where it stopped; restart it once it moves.
function withStillness(t, prev) {
  const anchored =
    prev &&
    prev.stillLat != null &&
    distanceMeters(t.lat, t.lon, prev.stillLat, prev.stillLon) <= STILL_RADIUS_M;
  const stillSince = anchored ? prev.stillSince : t.updatedAt;
  const stillLat = anchored ? prev.stillLat : t.lat;
  const stillLon = anchored ? prev.stillLon : t.lon;
  const parked = t.updatedAt - stillSince >= STILL_FLAG_MS && !atTerminal(t);
  return { ...t, missing: false, stillSince, stillLat, stillLon, parked };
}

/**
 * Combine the latest poll with trains remembered from earlier polls.
 *
 * @param {Array<object> | null} prev the previous combined list
 * @param {Array<object>} live trains from the latest poll (parseNewTrains)
 * @param {number} now epoch ms
 */
export function mergeWithLastSeen(prev, live, now = Date.now()) {
  const liveIds = new Set(live.map((t) => t.id));
  const prevIds = new Set((prev ?? []).map((t) => t.id));
  const newcomers = live.filter((t) => !prevIds.has(t.id));
  const kept = [];
  for (const t of prev ?? []) {
    if (liveIds.has(t.id)) continue;
    if (now - t.updatedAt > LAST_SEEN_MS) continue;
    const replaced = newcomers.some(
      (n) => n.line === t.line && distanceMeters(n.lat, n.lon, t.lat, t.lon) <= REPLACE_WITHIN_M,
    );
    if (replaced) continue;
    kept.push({ ...t, missing: true });
  }
  const prevById = new Map((prev ?? []).map((t) => [t.id, t]));
  return sortTrains([...live.map((t) => withStillness(t, prevById.get(t.id))), ...kept]);
}

async function postGraphql(url, query, signal) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
    signal,
  });
  if (!res.ok) throw new Error(`MARTA tracker returned HTTP ${res.status}`);
  return res.json();
}

/**
 * Query both endpoints in parallel and parse. Throws if the vehicle server
 * fails; an OTP failure only costs destinations and next stops. Pass the same
 * `newCarRuns` map on every poll; it's updated in place.
 */
export async function fetchNewTrains({ signal, now, newCarRuns = new Map() } = {}) {
  const [vehicles, otp] = await Promise.allSettled([
    postGraphql(VEHICLES_URL, VEHICLES_QUERY, signal),
    postGraphql(OTP_URL, OTP_QUERY, signal),
  ]);
  if (vehicles.status === 'rejected') throw vehicles.reason;
  const at = now ?? Date.now();
  rememberNewCarRuns(newCarRuns, vehicles.value, at);
  return parseNewTrains(
    vehicles.value,
    otp.status === 'fulfilled' ? otp.value : null,
    at,
    newCarRuns,
  );
}

// "AIRPORT Station" / "Arts Center Station" → "Airport" / "Arts Center".
// MARTA's mixed-case names pass through; shouted ones get the map's cleanup.
function displayName(name) {
  const base = String(name)
    .replace(/\s+station$/i, '')
    .trim();
  return base !== base.toUpperCase() ? base : shortStationName(base);
}

function distanceMeters(lat1, lon1, lat2, lon2) {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

/**
 * Closest station on the train's line, as `{ name, meters }`. Falls back to any
 * rail station when the line has none on record.
 */
export function nearestStation(lat, lon, line) {
  const onLine = stations.filter((s) => s.lines?.includes(line));
  const pool = onLine.length > 0 ? onLine : stations.filter((s) => !s.lines?.includes('streetcar'));
  let best = null;
  for (const s of pool) {
    const meters = distanceMeters(lat, lon, s.lat, s.lon);
    if (!best || meters < best.meters) best = { name: displayName(s.name), meters };
  }
  return best;
}

/** "at Five Points" within ~250 m of a station, else "near Five Points". */
export function describeLocation(train) {
  if (!train.nearest) return null;
  return `${train.nearest.meters <= 250 ? 'At' : 'Near'} ${train.nearest.name}`;
}

/** "just now", "45s ago", "3 min ago". */
export function formatAge(ms) {
  if (ms < 10_000) return 'just now';
  if (ms < 60_000) return `${Math.round(ms / 1000)}s ago`;
  return `${Math.round(ms / 60_000)} min ago`;
}
