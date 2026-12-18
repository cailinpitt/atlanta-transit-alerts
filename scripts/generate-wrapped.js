// Build public/data/wrapped-<year>.json, the data behind the /2026-wrapped page.
//
//   node scripts/fetch-data.js            # or point --data at another copy
//   node scripts/generate-wrapped.js [--year 2026] [--data DIR] [--out FILE]
//
// Service stats come from scripts/wrapped/positions-<year>.json, written by
// atlanta-transit-insights/scripts/wrapped/positions-stats.js. Without that file
// the "service" section is left out.
//
// What is counted, and what is left out (see EXCLUSIONS):
//   * Alert counts use only MARTA's own alerts. Bot detections are inferences and
//     several detectors were fixed or retuned during the year, so none of them
//     feed a total or ranking, except bus bunching.
//   * Train bunching is left out: the live bot posted bunches from stale train
//     positions (since fixed), and the position replay found too few to rank.
//   * Bus bunching is counted two ways, always labelled: what the bots posted
//     (bunching-posts-<year>.json) and a replay of the bunching detector over
//     archived positions (bunching-positions-<year>.json). Both count a bunch
//     once however long it lasts. The position count only takes bunches that
//     lasted 10 minutes; posts are single snapshots, so that rule doesn't
//     apply to them. Without those files the block is
//     left out.
//   * Planned detours are kept apart from disruptions.
//   * Modes are never added together or ranked against each other.
//   * "Days" are America/New_York calendar days.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUS_ROUTE_NAMES } from '../src/lib/busRoutes.js';
import { slugifyStation } from '../src/lib/stations.js';
import { TRAIN_LINES } from '../src/lib/trainLines.js';
import trainStations from '../src/lib/trainStations.json' with { type: 'json' };
import { fillText } from './wrapped/thread-text.js';
import THREAD_TEXT from './wrapped/thread-text.json' with { type: 'json' };

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TZ = 'America/New_York';
const RAIL_LINES = ['red', 'gold', 'blue', 'green'];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const HOUR = 3600_000;
const DAY = 24 * HOUR;

export const EXCLUSIONS = {
  // Amenity notices that reach the alert feed (often as "MARTA shuttle service"
  // because the text mentions a mobility shuttle). Not train disruptions.
  amenity: /elevator|escalator|restroom|mobility shuttle|mobility bus/i,
  // Announced-in-advance work or events: not counted as disruptions.
  planned:
    /\bon (monday|tuesday|wednesday|thursday|friday|saturday|sunday),|maintenance|while crews|crews (install|perform|work)|scheduled (work|track)|this weekend|fifa/i,
  // Messages that only report the end of something.
  ended: /\b(terminated|discontinued|resum(ed|ing|es))\b/i,
};

// A rail alert like this means riders were moved off trains: a bus bridge,
// MARTAConnect ride credits, or no rail service at a station.
const OFF_RAIL =
  /martaconnect|bus bridge|bus shuttle|shuttle bus|(rail|train) service is (temporarily )?suspended|no (rail|train) service|not servicing/i;
const SINGLE_TRACK = /single[-\s]?track/i;
const SHUTTLE_VAN = /shuttle vans?\b|one streetcar and one shuttle/i;

// MARTA types these station names several ways.
const ORIGIN_ALIASES = [
  [/holmes/i, 'H. E. Holmes'],
  [/^(the )?a[ai]*r?port|aiport/i, 'Airport'],
  [/^dor/i, 'Doraville'],
  [/^indian c/i, 'Indian Creek'],
  [/candler park/i, 'Candler Park'],
];
const STATION_ALIASES = {
  'HAMILTON E HOLMES Station': /holmes/i,
  'EAST LAKE Station': /\beast (lake|lk)\b/i,
  'GEORGIA STATE Station': /\b(georgia|ga) (state|st)\b/i,
  'LINDBERGH CENTER Station': /lindbergh/i,
  'BROOKHAVEN-OGLETHORPE Station': /brookhaven/i,
  'EDGEWOOD-CANDLER PARK Station': /candler park/i,
  'INMAN PARK-REYNOLDSTOWN Station': /inman park/i,
  'LAKEWOOD-FT MCPHERSON Station': /lakewood/i,
  'KING MEMORIAL Station': /king (memorial|m\b)/i,
  'NORTH AVE Station': /north ave/i,
  'SEC DISTRICT Station': /\bsec district\b/i,
};

// First match wins.
const CAUSES = [
  ['Staffing', /staff|operator availability/i],
  ['Mechanical', /mechanic|disabled train|disable train|train issue/i],
  ['Medical emergency', /medical/i],
  ['Police or trespasser', /police|trespass/i],
  ['Power', /power/i],
  ['Track or signal', /track(way)? (issue|work|problem)|trackway|signal|switch/i],
  ['Unspecified earlier issue', /previous|prior|earlier|an issue|issue/i],
];

const dayFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const partFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ,
  weekday: 'short',
  hour: '2-digit',
  hourCycle: 'h23',
});
export const etDay = (ts) => dayFmt.format(ts);
function etWeekdayHour(ts) {
  const p = Object.fromEntries(partFmt.formatToParts(ts).map((x) => [x.type, x.value]));
  return { weekday: WEEKDAYS.indexOf(p.weekday), hour: Number(p.hour) % 24 };
}

const fmt = (n) => Math.round(n).toLocaleString('en-US');
const fixed = (n) => (Math.round(n * 10) / 10).toFixed(1);
const plural = (n, word, many = `${word}s`) => `${fmt(n)} ${n === 1 ? word : many}`;
const niceDate = (iso) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
const ORIGIN_STATIONS = {
  'H. E. Holmes': 'HAMILTON E HOLMES Station',
  'Candler Park': 'EDGEWOOD-CANDLER PARK Station',
};
const stationHref = (label) =>
  `/station/${slugifyStation(ORIGIN_STATIONS[label] ?? `${label} Station`)}`;
const isThanksgiving = (iso) => {
  const d = new Date(`${iso}T12:00:00Z`);
  return d.getUTCMonth() === 10 && d.getUTCDay() === 4 && Math.ceil(d.getUTCDate() / 7) === 4;
};
const niceDay = (iso) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });

// Thanksgiving's average bus speed against the median of the other Thursdays in
// the position window. Null without the holiday or at least three others.
export function thanksgivingSpeed(days) {
  const day = days.find((d) => isThanksgiving(d.date));
  if (!day) return null;
  const others = days
    .filter((d) => d.date !== day.date && new Date(`${d.date}T12:00:00Z`).getUTCDay() === 4)
    .map((d) => d.mph)
    .sort((a, b) => a - b);
  if (others.length < 3) return null;
  const mid = others.length >> 1;
  const typical = others.length % 2 ? others[mid] : (others[mid - 1] + others[mid]) / 2;
  const pct = Math.round((day.mph / typical - 1) * 100);
  if (pct <= 0) return null;
  return {
    date: day.date,
    mph: day.mph,
    typical,
    pct,
    others: others.length,
    days: days.length,
    fastest: days.every((d) => d.mph <= day.mph),
  };
}

const stationName = (raw) =>
  raw
    .replace(/ Station$/, '')
    .toLowerCase()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());

function tally(items, keyFn) {
  const out = new Map();
  for (const item of items) {
    for (const key of [].concat(keyFn(item) ?? [])) out.set(key, (out.get(key) ?? 0) + 1);
  }
  return out;
}
const top = (map, n = Infinity) =>
  [...map].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, n);

// Every Atlanta day touched by [start, end].
function daysBetween(start, end) {
  const out = new Set([etDay(start)]);
  for (let t = start; t < end; t += HOUR * 6) out.add(etDay(t));
  out.add(etDay(Math.max(start, end)));
  return out;
}

// One entry per distinct official alert, each pointing back at its incident.
function officialAlerts(incidents) {
  const out = new Map();
  for (const inc of incidents) {
    const list = inc.official_alerts ?? (inc.official_alert ? [inc.official_alert] : []);
    for (const a of list) {
      out.set(a.id, {
        id: a.id,
        incident: inc,
        mode: inc.mode,
        ts: a.lifecycle.first_seen_ts,
        end: a.lifecycle.resolved_ts,
        headline: a.headline ?? '',
        text: (a.description ?? '').replace(/\s+/g, ' ').trim(),
      });
    }
  }
  return [...out.values()].sort((a, b) => a.ts - b.ts);
}

export function normalizeOrigin(raw) {
  if (!raw) return null;
  return ORIGIN_ALIASES.find(([re]) => re.test(raw))?.[1] ?? raw;
}

// Announced single-departure cancellations, de-duplicated on
// departure minute + origin + line (MARTA sometimes reposts one).
export function cancellations(incidents) {
  const out = new Map();
  for (const inc of incidents) {
    const s = inc.status;
    if (s?.type !== 'cancellation') continue;
    const dep = Math.floor((s.scheduled_departure_ts ?? inc.lifecycle.first_seen_ts) / 60_000);
    const origin = normalizeOrigin(s.origin);
    out.set(`${dep}|${origin}|${s.line}`, {
      ts: dep * 60_000,
      origin,
      line: s.line?.toLowerCase() ?? null,
      text: inc.official_alert?.description ?? '',
      id: inc.id,
    });
  }
  return [...out.values()];
}

export const causeOf = (text) => CAUSES.find(([, re]) => re.test(text))?.[0] ?? 'No cause given';

// Days on which riders were moved off trains, grouped into episodes (alerts
// less than 3 h apart). Planned work and "it's over" messages don't open one.
export function offRailEpisodes(alerts) {
  const hits = alerts.filter(
    (a) =>
      (a.mode === 'rail' || a.mode === 'general') &&
      OFF_RAIL.test(a.text) &&
      !EXCLUSIONS.amenity.test(a.text) &&
      !EXCLUSIONS.planned.test(a.text) &&
      !EXCLUSIONS.ended.test(a.text),
  );
  const episodes = [];
  for (const a of hits) {
    const last = episodes.at(-1);
    if (last && a.ts - last.lastTs < 3 * HOUR) {
      last.alerts.push(a);
      last.lastTs = a.ts;
    } else episodes.push({ alerts: [a], firstTs: a.ts, lastTs: a.ts });
  }
  return episodes;
}

// What the episode's alerts say was done, for the timeline entry's title.
function episodeLabel(alerts) {
  const text = alerts.map((a) => a.text).join(' ');
  const parts = [
    /bus bridge|bus shuttle|shuttle bus/i.test(text) && 'bus shuttle',
    /martaconnect/i.test(text) && 'ride credits',
  ].filter(Boolean);
  const label = parts.join(' and ') || 'no train service';
  return label[0].toUpperCase() + label.slice(1);
}

function snippet(text, max = 150) {
  const clean = text
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^(update:|attention[^:]*:)\s*/i, '')
    .replace(/\s+/g, ' ')
    .replaceAll(';', ',')
    .trim();
  const sentence = clean.split(/(?<=[a-z)]{3}[.;])\s/)[0].replace(/[.;:]+$/, '');
  return sentence.length <= max
    ? sentence
    : `${sentence.slice(0, sentence.lastIndexOf(' ', max))}…`;
}

// Days each elevator/escalator was listed out of service. MARTA re-issues a
// long outage as a fresh alert each day, so counting alerts (or outage rows)
// would overstate failures; counting days does not.
export function unitDays(outages, from, to) {
  const units = new Map();
  for (const o of outages) {
    const number = o.unit_label?.trim().split(/[\s(]/)[0];
    if (!o.station?.slug || !o.station.name || !number) continue;
    if (o.unit_type !== 'elevator' && o.unit_type !== 'escalator') continue;
    const start = Math.max(o.lifecycle.first_seen_ts, from);
    const end = Math.min(o.lifecycle.restored_ts ?? to, to);
    if (end < start) continue;
    const key = `${o.station.slug}|${o.unit_type}|${number}`;
    if (!units.has(key)) {
      units.set(key, {
        slug: o.station.slug,
        station: o.station.name,
        type: o.unit_type,
        number,
        days: new Set(),
      });
    }
    for (const d of daysBetween(start, end)) units.get(key).days.add(d);
  }
  return [...units.values()].sort(
    (a, b) => b.days.size - a.days.size || a.station.localeCompare(b.station),
  );
}

// Every covered day gets a value: the page draws a missing day as "no data",
// so a quiet day has to be an explicit 0.
function calendar(countByDay, coveredDays) {
  return {
    type: 'calendar',
    days: [...coveredDays].sort().map((date) => ({ date, value: countByDay.get(date) ?? 0 })),
  };
}
const bars = (items) => ({ type: 'bars', items });
const lineBar = (key, value, display) => ({
  label: TRAIN_LINES[key].label,
  value,
  ...(display ? { display } : {}),
  color: TRAIN_LINES[key].color,
  href: `/line/${key}`,
});

// The published accessibility feed only keeps 180 days, so a run after mid-December
// would lose the start of the year. Merge in the saved copy; live records win.
export function mergeAccessibility(live, saved) {
  if (!saved) return live;
  const byId = new Map([...saved.outages, ...live.outages].map((o) => [o.id, o]));
  return {
    ...live,
    data_start_ts: Math.min(live.data_start_ts ?? Infinity, saved.data_start_ts ?? Infinity),
    outages: [...byId.values()],
  };
}

const formatHour = (h) => `${h % 12 || 12}${h < 12 ? 'am' : 'pm'}`;
const peakHour = (values) => values.indexOf(Math.max(...values));

// Posted bunches at the biggest size that were checked by hand. Only these are
// listed one by one. Bus posts were checked against archived positions (all
// three buses moving the same way with fresh timestamps), train posts from before
// the archive against the post's map and MARTA's delay alerts that day.
// Rejected: Route 2 on 10-26 and 11-30 and Route 84 on 9-29 (one bus never
// moved), Route 73 on 10-06 (one bus was going the other way).
export const VERIFIED_BIGGEST = {
  bus: { '3mzm6xmuk6r23': 'Route 51, 11-05', '3n2zf4lq6yk2y': 'Route 165, 11-23' },
};
// The longest-running pair, shown only once its positions have been read: both
// vehicles moving with fresh timestamps the whole way. Keyed by when it started.
export const VERIFIED_LONGEST = {
  bus: [1790891430000], // Route 15, 10-01
};
// Fewer bunches than this spread over 24 hours is too thin to name a peak hour.
const MIN_FOR_HOURS = 200;
// A route needs this much observed running time to be named for bunching most
// per hour of service.
const MIN_SERVICE_HOURS = 200;

// The bus bunching block. Either source may be missing.
export function bunchingStories({ posts, census, span }) {
  if (!posts || !census) return [];
  const mode = 'bus';
  const many = 'buses';
  const block = 'Bunching';
  const posted = span(posts.from, posts.to);
  const window = span(census.window.from, census.window.to);
  const name = (route) => `Route ${route}`;
  const min = census.min_together_minutes;
  const postedSource =
    "From our bots' posts, each a single moment. A route can only be posted a few times a day.";
  const rule = `A bunch counts here if ${many} stayed together ${min} minutes or more. A split of up to 10 minutes doesn't start a new one, and only the time together adds up.`;
  const censusSource = `From vehicle positions, including bunches we never posted. ${rule}`;
  const censusCard = `Vehicle positions. Only bunches lasting ${min} minutes or more.`;

  const size = posts.biggest[0].count;
  const atSize = posts.by_size[size];
  const verified = posts.biggest.filter(
    (b) => b.count === size && VERIFIED_BIGGEST.bus[b.uri.split('/').at(-1)],
  );
  if (!verified.length) {
    console.warn(`generate-wrapped: no checked ${mode} bunch of ${size}, see VERIFIED_BIGGEST`);
  }
  const sizes = Object.entries(posts.by_size)
    .map(([n, value]) => [Number(n), value])
    .sort((a, b) => a[0] - b[0]);
  const top = census.routes.slice(0, 8);
  const perHour = census.routes
    .filter((r) => r.vehicle_hours >= MIN_SERVICE_HOURS)
    .sort((a, b) => b.per_100_vehicle_hours - a.per_100_vehicle_hours)[0];
  const peak = peakHour(census.by_hour);
  // Overnight hours have so little service that a few bunches swing the rate.
  const rates = census.by_hour.map((n, h) =>
    h >= 6 && h < 22 && census.vehicle_hours_by_hour[h] > 0
      ? n / census.vehicle_hours_by_hour[h]
      : 0,
  );
  const ratePeak = peakHour(rates);
  const perService =
    ratePeak === peak
      ? `It's also the peak per hour of ${mode} service.`
      : `Per hour of ${mode} service, the daytime peak is ${formatHour(ratePeak)}.`;
  const longest = census.longest[0];
  const longestNote =
    longest && VERIFIED_LONGEST.bus.includes(longest.pair.start)
      ? ` The most time any two ${many} spent together in one bunch was ${longest.pair_minutes} minutes, on ${name(longest.route)} on ${niceDate(etDay(longest.pair.start))}.`
      : '';
  // Within 10% of each other per hour of service is a tie, not a ranking.
  const rate = (r) => r.bunches / r.vehicle_hours;
  const close = census.routes.find(
    (r) =>
      perHour &&
      r.route !== perHour.route &&
      r.vehicle_hours >= MIN_SERVICE_HOURS &&
      rate(r) > rate(perHour) * 0.9,
  );
  let routeLead = 'It also comes first per hour of service.';
  if (perHour && close && [perHour.route, close.route].includes(census.routes[0].route)) {
    const other = perHour.route === census.routes[0].route ? close : perHour;
    routeLead = `Per hour of service, it's about even with ${name(other.route)}.`;
  } else if (perHour && perHour.route !== census.routes[0].route) {
    routeLead = `Per hour of service, ${name(perHour.route)} comes first.`;
  }

  const stories = [
    {
      id: `${mode}-bunches`,
      block,
      headline: 'Bus bunches we posted',
      period: posted,
      stat: { value: fmt(posts.distinct), label: `different ${mode} bunches posted` },
      blurb: `The same ${many} posted again within an hour count once. Separately, vehicle positions since ${niceDate(census.window.from)} show ${fmt(census.total)} bunches that lasted ${min} minutes or more, posted or not.`,
      chart: bars(sizes.map(([n, value]) => ({ label: `${n} ${many}`, value }))),
      caveat: postedSource,
      card: {
        blurb: `Vehicle positions show ${fmt(census.total)} bunches lasting ${min}+ minutes, ${window}.`,
        caveat: 'Posts are single moments, so the chart has no minimum length.',
      },
    },
    {
      id: `${mode}-bunch-biggest`,
      block,
      headline: `The biggest ${mode} bunches we posted`,
      period: posted,
      stat: { value: `${size} ${many}`, label: `in one bunch, ${plural(atSize, 'time')}` },
      blurb:
        mode === 'bus'
          ? 'No posted bunch was bigger. Some count a bus that was waiting nearby, so these are ones we checked against positions.'
          : 'No posted bunch was bigger. These are ones we checked.',
      ...(verified.length
        ? {
            chart: {
              type: 'timeline',
              items: verified
                .sort((a, b) => a.ts - b.ts)
                .map((b) => ({
                  date: b.date,
                  label: `${name(b.route)}${b.near ? ` near ${b.near}` : ''}`,
                  detail: `${b.count} ${many} within ${b.span_ft >= 1320 ? `${(b.span_ft / 5280).toFixed(2)} mi` : `${fmt(b.span_ft)} ft`}`,
                  href: b.url,
                })),
            },
          }
        : {}),
      caveat: postedSource,
      card: {
        caveat:
          mode === 'bus'
            ? "From our bots' posts, each a single moment. A few count a waiting bus."
            : "From our bots' posts, each a single moment.",
      },
    },
    {
      id: `${mode}-bunch-routes`,
      block,
      headline: `${name(census.routes[0].route)} bunched more than any other bus route`,
      period: window,
      blurb: `${routeLead}${longestNote}`,
      chart: bars(
        top.map((r) => {
          const extra = {
            value: r.bunches,
            display: `${fmt(r.bunches)} (${fixed(r.per_100_vehicle_hours)} per 100 ${mode} hours)`,
          };
          return mode === 'bus'
            ? { label: name(r.route), ...extra, href: `/route/${r.route}` }
            : lineBar(r.route, extra.value, extra.display);
        }),
      ),
      caveat: censusSource,
      card: { blurb: routeLead, caveat: censusCard },
    },
    {
      id: `${mode}-bunch-hours`,
      block,
      headline: `Bus bunching peaks around ${formatHour(peak)}`,
      period: window,
      blurb: `Bunches by the hour they started. ${perService}`,
      chart: { type: 'hours', values: census.by_hour, unit: 'bunches' },
      caveat: censusSource,
      card: { blurb: perService, caveat: censusCard },
    },
  ];
  return census.total >= MIN_FOR_HOURS ? stories : stories.slice(0, -1);
}

export function buildWrapped({
  alerts,
  accessibility,
  positions,
  bunchPosts,
  bunchCensus,
  year = 2026,
  now = Date.now(),
}) {
  const inYear = (ts) => etDay(ts).startsWith(`${year}-`);
  const incidents = alerts.incidents.filter((i) => inYear(i.lifecycle.first_seen_ts));
  if (incidents.length === 0) throw new Error(`no incidents in ${year}`);
  const lastTs = Math.max(...incidents.map((i) => i.lifecycle.first_seen_ts));
  const firstTs = Math.min(...incidents.map((i) => i.lifecycle.first_seen_ts));
  // Open items are measured up to the data's own timestamp, so re-runs agree.
  const asOf = Math.min(alerts.generated_at ?? lastTs, now);
  const from = etDay(firstTs);
  const to = etDay(lastTs);
  const coveredDays = daysBetween(firstTs, lastTs);
  const totalDays = coveredDays.size;
  const official = incidents.filter((i) => i.official_alert);
  const texts = officialAlerts(official);
  const since = `since ${niceDate(from)}`;

  // ---- Rail cancellations -------------------------------------------------
  const cancels = cancellations(official).filter((c) => inYear(c.ts));
  const cancelDays = tally(cancels, (c) => etDay(c.ts));
  const [worstCancelDay, worstCancelCount] = top(cancelDays, 1)[0] ?? [null, 0];
  const causes = top(tally(cancels, (c) => causeOf(c.text)));
  const causeCount = (name) => causes.find((c) => c[0] === name)?.[1] ?? 0;
  const pct = (n, d) => (d ? Math.round((n / d) * 100) : 0);
  const origins = top(
    tally(cancels, (c) => c.origin),
    7,
  );
  const cancelByLine = tally(cancels, (c) => (RAIL_LINES.includes(c.line) ? c.line : null));
  const cancelByHour = Array(24).fill(0);
  for (const c of cancels) cancelByHour[etWeekdayHour(c.ts).hour]++;
  const peakCancelHour = cancelByHour.indexOf(Math.max(...cancelByHour));

  // ---- Rail delay alerts --------------------------------------------------
  const delays = official.filter(
    (i) =>
      i.mode === 'rail' &&
      // Each announced cancellation is its own incident (also headlined
      // "delays"); they're counted separately.
      i.status?.type !== 'cancellation' &&
      (i.official_alerts ?? [i.official_alert]).some((a) => /delays$/i.test(a.headline ?? '')),
  );
  const delayDays = tally(delays, (i) => etDay(i.lifecycle.first_seen_ts));
  const delayGrid = WEEKDAYS.map(() => Array(24).fill(0));
  for (const i of delays) {
    const { weekday, hour } = etWeekdayHour(i.lifecycle.first_seen_ts);
    delayGrid[weekday][hour]++;
  }
  const delayByLine = tally(delays, (i) => i.routes.filter((r) => RAIL_LINES.includes(r)));

  // ---- Trains off the tracks ----------------------------------------------
  const episodes = offRailEpisodes(texts);
  const offRailDays = tally(
    episodes.flatMap((e) => [...new Set(e.alerts.map((a) => etDay(a.ts)))]),
    (d) => d,
  );
  const connectDays = new Set(
    episodes
      .flatMap((e) => e.alerts)
      .filter((a) => /martaconnect/i.test(a.text))
      .map((a) => etDay(a.ts)),
  );
  const bigEpisodes = [...episodes]
    .sort((a, b) => b.alerts.length - a.alerts.length || a.firstTs - b.firstTs)
    .slice(0, 8)
    .sort((a, b) => a.firstTs - b.firstTs);

  // ---- Single tracking ----------------------------------------------------
  const single = texts.filter(
    (a) =>
      (a.mode === 'rail' || a.mode === 'general') &&
      SINGLE_TRACK.test(a.text) &&
      !EXCLUSIONS.ended.test(a.text),
  );
  const singleDays = tally(single, (a) => etDay(a.ts));
  const stationDays = new Map();
  for (const s of trainStations) {
    const re =
      STATION_ALIASES[s.name] ?? new RegExp(`\\b${s.name.replace(/ Station$/, '')}\\b`, 'i');
    const days = new Set(single.filter((a) => re.test(a.text)).map((a) => etDay(a.ts)));
    if (days.size) stationDays.set(s.name, days.size);
  }

  // ---- Streetcar ----------------------------------------------------------
  const vanDays = new Set();
  for (const a of texts) {
    if (a.mode !== 'streetcar' || !SHUTTLE_VAN.test(a.text)) continue;
    for (const d of daysBetween(a.ts, Math.min(a.end ?? asOf, asOf))) vanDays.add(d);
  }
  const vanCalendar = new Map(
    [...vanDays].filter((d) => d.startsWith(`${year}-`)).map((d) => [d, 1]),
  );

  // Longest run of consecutive days with vans.
  let vanRun = null;
  let run = null;
  for (const day of [...vanCalendar.keys()].sort()) {
    const next = run && Date.parse(day) - Date.parse(run.to) === DAY;
    run = next ? { from: run.from, to: day, days: run.days + 1 } : { from: day, to: day, days: 1 };
    if (!vanRun || run.days > vanRun.days) vanRun = run;
  }

  // ---- Bus ----------------------------------------------------------------
  const bus = official.filter((i) => i.mode === 'bus');
  const detours = bus.filter((i) => i.status?.type === 'detour');
  const detourAge = (i) => (i.lifecycle.duration_ms ?? asOf - i.lifecycle.first_seen_ts) / DAY;
  const longDetours = [...detours].sort((a, b) => detourAge(b) - detourAge(a)).slice(0, 6);
  // Route keys that aren't public route numbers (a producer slip) are skipped.
  const publicRoute = (r) => BUS_ROUTE_NAMES[r] != null;
  const detoursByRoute = tally(detours, (i) => i.routes.filter(publicRoute));
  const busDelayByRoute = tally(
    bus.filter((i) => i.status?.type === 'delay'),
    (i) => i.routes.filter(publicRoute),
  );

  // ---- Accessibility ------------------------------------------------------
  const outages = (accessibility?.outages ?? []).filter((o) => inYear(o.lifecycle.first_seen_ts));
  const accFrom = outages.length
    ? Math.min(...outages.map((o) => o.lifecycle.first_seen_ts))
    : firstTs;
  const accDays = daysBetween(accFrom, asOf).size;
  const units = unitDays(outages, accFrom, asOf);
  const unitBars = (type) =>
    bars(
      units
        .filter((u) => u.type === type)
        .slice(0, 6)
        .map((u) => ({
          label: `${u.station} ${type} ${u.number}`,
          value: u.days.size,
          display: plural(u.days.size, 'day'),
          href: `/station/${u.slug}`,
        })),
    );

  // One section per mode, so each mode's thread can link to it (/2026-wrapped#bus).
  // Nothing here adds or ranks across modes. Streetcar and station lifts sit
  // with trains.
  const sections = [];
  const train = [];
  const busStories = [];
  const span = (a, b) => `${niceDay(a)} – ${niceDay(b)}`;
  const recorded = span(from, to);
  train.push({
    id: 'overview-rail-days',
    headline:
      delayDays.size * 2 > totalDays
        ? 'MARTA posted a rail delay alert on most days'
        : 'Days with a MARTA rail delay alert',
    period: recorded,
    blurb: `${fmt(delays.length)} rail delay incidents ${since}. Follow-up posts count as one, and cancelled departures are counted separately.`,
    stat: { value: `${delayDays.size}/${totalDays}`, label: 'days with a rail delay alert' },
    chart: calendar(delayDays, coveredDays),
  });

  train.push(
    cancels.length && {
      id: 'rail-cancellations',
      headline: 'Train departures MARTA said were cancelled',
      period: recorded,
      blurb: `MARTA announces cancelled trips one at a time. The worst day had ${worstCancelCount}, on ${niceDate(worstCancelDay)}.`,
      stat: { value: fmt(cancels.length), label: `cancelled departures ${since}` },
      chart: calendar(cancelDays, coveredDays),
      caveat:
        "Only departures named with a time. Alerts that cancel two trips at once aren't counted, so this is a floor.",
      card: {
        blurb: `The worst day had ${worstCancelCount}, on ${niceDate(worstCancelDay)}.`,
        caveat: 'From MARTA alerts that name a departure time.',
      },
    },
    episodes.length && {
      id: 'rail-off-track',
      headline: 'Days when some riders were moved off trains',
      period: recorded,
      blurb: `Bus bridges, MARTAConnect ride credits (${plural(connectDays.size, 'day')}) or no trains at a station. These are the busiest stretches.`,
      stat: { value: String(offRailDays.size), label: 'days with a bus bridge or ride credits' },
      chart: {
        type: 'timeline',
        items: bigEpisodes.map((e) => ({
          date: etDay(e.firstTs),
          label: episodeLabel(e.alerts),
          detail: `Per MARTA: ${snippet(e.alerts[0].text)}.`,
          href: `/event/${e.alerts[0].incident.id}`,
        })),
      },
      caveat: 'Read from the alert wording. Work announced ahead of time is left out.',
    },
    vanCalendar.size && {
      id: 'streetcar-vans',
      headline: 'Days when vans stood in for the Streetcar',
      period: recorded,
      blurb: `Shuttle vans covered some or all Streetcar service. The longest stretch was ${plural(vanRun?.days ?? 0, 'day')} in a row, ${niceDay(vanRun?.from ?? from)} – ${niceDay(vanRun?.to ?? from)}.`,
      caveat: 'Includes days vans covered planned maintenance or inspections.',
      card: {
        blurb: `Longest stretch: ${plural(vanRun?.days ?? 0, 'day')} in a row, ${niceDay(vanRun?.from ?? from)} – ${niceDay(vanRun?.to ?? from)}.`,
        caveat: 'From MARTA alerts. Includes planned work.',
      },
      stat: { value: String(vanCalendar.size), label: 'days with shuttle vans' },
      chart: calendar(vanCalendar, coveredDays),
      link: { href: '/line/streetcar', label: 'Streetcar history' },
    },
  );

  train.push(
    cancels.length && {
      id: 'cancel-causes',
      headline: `MARTA blamed mechanical trouble for ${pct(causeCount('Mechanical'), cancels.length)}% of cancelled trips`,
      blurb: `Staffing was ${pct(causeCount('Staffing'), cancels.length)}%. A lot of alerts just mention an earlier issue.`,
      chart: bars(
        causes.map(([label, value]) => ({
          label,
          value,
          display: `${pct(value, cancels.length)}%`,
        })),
      ),
      caveat: "Causes are in MARTA's words.",
    },
    origins.length && {
      id: 'cancel-origins',
      headline: `${origins[0][0]} was the most common starting point for a cancelled train`,
      blurb: 'Where cancelled trips were supposed to start.',
      chart: bars(
        origins.map(([label, value]) => ({
          label,
          value,
          href: stationHref(label),
        })),
      ),
    },
    cancels.length && {
      id: 'cancel-hours',
      headline: `More trips were cancelled in the ${formatHour(peakCancelHour)} hour than any other`,
      blurb: 'By scheduled departure time.',
      chart: { type: 'hours', values: cancelByHour },
    },
    delays.length && {
      id: 'delay-clock',
      headline: 'When rail delay alerts start',
      blurb: 'Each square is one hour of the week, showing how many delays started then.',
      chart: { type: 'heatmap', rows: WEEKDAYS, values: delayGrid },
    },
  );

  train.push(
    stationDays.size && {
      id: 'single-tracking',
      headline: 'Days when trains shared one track',
      period: recorded,
      blurb: 'The stations named most in single-tracking alerts.',
      stat: { value: String(singleDays.size), label: 'days with a single-tracking alert' },
      chart: bars(
        top(stationDays, 8).map(([name, value]) => ({
          label: stationName(name),
          value,
          display: plural(value, 'day'),
          href: `/station/${slugifyStation(name)}`,
        })),
      ),
      caveat: 'Includes planned track work. A station counts any time an alert names it.',
    },
  );

  const liftStory = (type) => {
    const list = units.filter((u) => u.type === type);
    if (!list.length) return null;
    const u = list[0];
    return {
      id: `${type}-days`,
      headline: `${u.station} ${type} ${u.number} was listed out on ${u.days.size} of ${accDays} days`,
      blurb: `The ${type}s listed out on the most days.`,
      period: span(etDay(accFrom), etDay(asOf)),
      chart: unitBars(type),
      link: { href: `/station/${u.slug}`, label: `${u.station} station` },
      caveat: `Days with any out-of-service alert since ${niceDate(etDay(accFrom))}. Not hours out.`,
      card: { caveat: 'Days with any out-of-service alert, not hours out.' },
    };
  };
  train.push(liftStory('elevator'), liftStory('escalator'));

  // ---- Service (from vehicle positions) -----------------------------------
  const p = positions;
  const posSpan = p ? span(p.window.from, p.window.to) : null;
  if (p) {
    const hours = p.bus.weekday_speed_by_hour.filter((h) => h.hour >= 5);
    const slow = hours.reduce((a, b) => (b.mph < a.mph ? b : a));
    const posFrom = `${niceDate(p.window.from)} to ${niceDate(p.window.to)}`;
    const routeBar = (r) => ({
      label: `${r.route} ${r.name ?? ''}`.trim(),
      value: r.mph,
      display: `${fixed(r.mph)} mph`,
      href: `/route/${r.route}`,
    });
    const slowest = p.bus.routes[0];
    const fastest = p.bus.routes.at(-1);
    const railRuns = p.rail.lines.filter((l) => l.runs > 0);
    const late = [...railRuns].sort(
      (a, b) => b.reported_late_5min_share - a.reported_late_5min_share,
    );
    const thanksgiving = thanksgivingSpeed(p.bus.days ?? []);
    busStories.push(
      {
        id: 'bus-clock',
        headline: `Weekday buses are slowest around ${formatHour(slow.hour)}`,
        blurb: 'Average speed by hour from 5 a.m., including stops and traffic.',
        card: { caveat: 'Vehicle positions, stops and traffic included.' },
        period: posSpan,
        chart: bars(
          hours.map((h) => ({
            label: formatHour(h.hour),
            value: h.mph,
            display: `${fixed(h.mph)} mph`,
          })),
        ),
      },
      {
        id: 'bus-slowest-routes',
        headline: `Route ${slowest.route} was the slowest bus route`,
        blurb: `Stops and traffic included. All ${p.bus.routes.length} routes together averaged ${fixed(p.bus.system_mph)} mph.`,
        card: {
          blurb: `All ${p.bus.routes.length} routes together averaged ${fixed(p.bus.system_mph)} mph.`,
          caveat: 'Vehicle positions, stops and traffic included.',
        },
        period: posSpan,
        chart: bars(p.bus.routes.slice(0, 8).map(routeBar)),
      },
      {
        id: 'bus-fastest-routes',
        headline: `Route ${fastest.route} was the fastest bus route`,
        blurb: `${fastest.name ?? `Route ${fastest.route}`}, stops and traffic included. For comparison, Route ${slowest.route}, the slowest, averaged ${fixed(slowest.mph)} mph.`,
        period: posSpan,
        chart: bars(p.bus.routes.slice(-6).reverse().map(routeBar)),
      },
      thanksgiving && {
        id: 'thanksgiving',
        headline: 'Buses moved faster on Thanksgiving',
        blurb: `${fixed(thanksgiving.mph)} mph on average, against ${fixed(thanksgiving.typical)} mph on a typical Thursday (the median of ${thanksgiving.others} others).${thanksgiving.fastest ? ` It was the fastest of the ${thanksgiving.days} days with complete data.` : ''}`,
        period: posSpan,
        stat: { value: `+${thanksgiving.pct}%`, label: 'bus speed vs. a typical Thursday' },
        link: { href: `/day/${thanksgiving.date}`, label: 'Thanksgiving in the archive' },
      },
      {
        id: 'bus-miles',
        headline: 'How far MARTA buses traveled',
        blurb: `At least this far, going by position reports. ${fmt(p.bus.vehicles_seen)} different buses reported. Bus ${p.bus.top_vehicle.id} covered the most, ${fmt(p.bus.top_vehicle.miles)} miles.`,
        period: posSpan,
        stat: {
          value: `${(p.bus.miles / 1e6).toFixed(1)}M`,
          label: `bus miles tracked, ${posFrom}`,
        },
      },
    );
    train.push(
      {
        id: 'rail-run-times',
        headline: 'How long a train takes, end to end',
        blurb: 'Median time from one end of each line to the other, from train positions.',
        period: posSpan,
        chart: bars(
          railRuns.map((l) =>
            lineBar(l.line, l.median_run_min, `${Math.round(l.median_run_min)} min`),
          ),
        ),
        caveat: 'Green is timed between Bankhead and Edgewood-Candler Park.',
      },
      {
        id: 'rail-running-late',
        headline: `${TRAIN_LINES[late[0].line].label} Line trains ran 5+ minutes behind ${Math.round(late[0].reported_late_5min_share)}% of the time`,
        blurb: 'How often MARTA’s own feed had a train 5 or more minutes late.',
        period: posSpan,
        chart: bars(
          late.map((l) =>
            lineBar(l.line, l.reported_late_5min_share, `${fixed(l.reported_late_5min_share)}%`),
          ),
        ),
      },
      {
        id: 'streetcar-speed',
        headline: 'How fast the Streetcar moved',
        blurb: `Counting every stop, red light and layover, over at least ${fmt(p.streetcar.miles)} tracked miles.`,
        period: posSpan,
        stat: { value: `${fixed(p.streetcar.mph)} mph`, label: 'average Streetcar speed' },
        link: { href: '/line/streetcar', label: 'Streetcar history' },
      },
    );
  }

  // ---- Bunching (buses only, see the header) ------------------------------
  busStories.unshift(
    ...bunchingStories({ posts: bunchPosts?.bus, census: bunchCensus?.bus, span }),
  );

  // ---- Bus alerts ---------------------------------------------------------
  const routeDetours = top(detoursByRoute, 8);
  const detourNote = `MARTA posted ${fmt(detours.length)} bus detour alerts since ${niceDate(from)}.`;
  busStories.push(
    routeDetours.length && {
      id: 'detour-routes',
      headline: `Route ${routeDetours[0][0]} had the most detour alerts`,
      blurb: `${detourNote} Detours are planned, so they're counted apart from disruptions.`,
      period: recorded,
      chart: bars(
        routeDetours.map(([route, n]) => ({
          label: `${route} ${BUS_ROUTE_NAMES[route]}`,
          value: n,
          display: plural(n, 'alert'),
          href: `/route/${route}`,
        })),
      ),
      caveat: 'Counts alerts, so a detour lasting hours and one lasting months count the same.',
      card: { caveat: 'Counts MARTA detour alerts, however long each lasted.' },
    },
    longDetours.length && {
      id: 'long-detours',
      headline: `A Route ${longDetours[0].routes[0]} detour stayed in MARTA’s alerts for ${Math.round(detourAge(longDetours[0]))} days`,
      blurb: 'The detour notices that stayed up longest.',
      period: recorded,
      chart: bars(
        longDetours.map((i) => ({
          label: `Route ${i.routes[0]} (from ${niceDate(etDay(i.lifecycle.first_seen_ts))})`,
          value: Math.round(detourAge(i)),
          display: plural(Math.round(detourAge(i)), 'day'),
          href: `/event/${i.id}`,
        })),
      ),
      caveat:
        "How long the alert stayed in MARTA's feed. Dropping off the feed doesn't confirm the street reopened.",
    },
  );

  const section = (id, title, list, intro, since = from) => {
    // Anything without its own period is drawn from the alert history.
    const stories = list.filter(Boolean).map((s) => ({ period: recorded, ...s }));
    if (stories.length) sections.push({ id, title, intro, from: since, stories });
  };
  section(
    'train',
    'Trains and Streetcar',
    train,
    'Everything here comes from MARTA’s own alerts, bot detections are not counted.',
  );
  section(
    'bus',
    'Buses',
    busStories,
    'Bunching comes from our bots. Alert counts are from MARTA’s own alerts.',
    [from, bunchPosts?.bus.from].filter(Boolean).sort()[0],
  );

  // ---- Per line / route ---------------------------------------------------
  const months = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); ) {
    months.push(m);
    const [y, mm] = m.split('-').map(Number);
    m = mm === 12 ? `${y + 1}-01` : `${y}-${String(mm + 1).padStart(2, '0')}`;
  }
  // Official alerts other than detours, one per incident.
  const monthly = (key) => {
    const counts = tally(
      official.filter((i) => i.routes.includes(key) && i.status?.type !== 'detour'),
      (i) => etDay(i.lifecycle.first_seen_ts).slice(0, 7),
    );
    return months.map((month) => ({ month, count: counts.get(month) ?? 0 }));
  };
  const fact = (label, value) => ({ label, value: String(value) });
  const railPos = (key) => p?.rail.lines.find((l) => l.line === key);

  const lines = RAIL_LINES.map((key) => {
    const r = railPos(key);
    return {
      key,
      name: `${TRAIN_LINES[key].label} Line`,
      mode: 'rail',
      color: TRAIN_LINES[key].color,
      facts: [
        fact('Rail delay incidents', fmt(delayByLine.get(key) ?? 0)),
        fact('Departures announced cancelled', fmt(cancelByLine.get(key) ?? 0)),
        r?.runs && fact('Typical end-to-end run', `${Math.round(r.median_run_min)} min`),
        r?.runs && fact('Reports 5+ min late', `${fixed(r.reported_late_5min_share)}%`),
      ].filter(Boolean),
      monthly: monthly(key),
      href: `/line/${key}`,
    };
  });
  lines.push({
    key: 'streetcar',
    name: 'Atlanta Streetcar',
    mode: 'streetcar',
    color: TRAIN_LINES.streetcar.color,
    facts: [
      fact('MARTA alerts', fmt(official.filter((i) => i.mode === 'streetcar').length)),
      fact('Days with shuttle vans', vanCalendar.size),
      p && fact('Average speed', `${fixed(p.streetcar.mph)} mph`),
    ].filter(Boolean),
    monthly: monthly('streetcar'),
    href: '/line/streetcar',
  });
  const busPos = new Map((p?.bus.routes ?? []).map((r) => [r.route, r]));
  const busKeys = new Set([...busPos.keys(), ...bus.flatMap((i) => i.routes)].filter(publicRoute));
  for (const key of [...busKeys].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) {
    const r = busPos.get(key);
    lines.push({
      key,
      name: `Route ${key} ${BUS_ROUTE_NAMES[key]}`,
      mode: 'bus',
      facts: [
        fact('Detour alerts', fmt(detoursByRoute.get(key) ?? 0)),
        fact('Delay alerts', fmt(busDelayByRoute.get(key) ?? 0)),
        r && fact('Average speed', `${fixed(r.mph)} mph`),
        r && fact('Miles tracked', fmt(r.miles)),
      ].filter(Boolean),
      monthly: monthly(key),
      href: `/route/${key}`,
    });
  }

  // ---- Share posts ----------------------------------------------------------
  // One thread per mode, posted by that mode's bot, in this order.
  const stories = new Map(sections.flatMap((s) => s.stories).map((s) => [s.id, s]));
  const slowRoute = p?.bus.routes[0];
  const vanStory = stories.get('streetcar-vans');
  const lift = units.find((u) => u.type === 'elevator');
  const values = (mode, id) => {
    const posted = bunchPosts?.[mode];
    const counted = bunchCensus?.[mode];
    const window = counted && {
      from: niceDay(counted.window.from),
      to: niceDay(counted.window.to),
    };
    switch (id.replace(`${mode}-`, '')) {
      case 'bunches':
        return {
          distinct: fmt(posted.distinct),
          from: niceDate(posted.from),
          to: niceDate(posted.to),
        };
      case 'bunch-biggest': {
        const size = posted.biggest[0].count;
        return { size, times: plural(posted.by_size[size], 'time') };
      }
      case 'bunch-routes':
        return {
          route: counted.routes[0].route,
          count: fmt(counted.routes[0].bunches),
          minutes: counted.min_together_minutes,
          ...window,
        };
      case 'bunch-hours':
        return {
          hour: formatHour(peakHour(counted.by_hour)),
          minutes: counted.min_together_minutes,
          ...window,
        };
      default:
        break;
    }
    if (id === 'bus-clock') {
      const low = stories.get(id).chart.items.reduce((m, i) => (i.value < m.value ? i : m));
      return { hour: low.label, mph: fixed(low.value) };
    }
    if (id === 'bus-slowest-routes')
      return { route: slowRoute.route, name: slowRoute.name, mph: fixed(slowRoute.mph) };
    if (id === 'detour-routes')
      return {
        from: niceDate(from),
        list: stories
          .get(id)
          .chart.items.slice(0, 3)
          .map((i) => `Route ${i.label.split(' ')[0]} (${i.value})`)
          .join(', '),
      };
    if (id === 'rail-cancellations') return { count: fmt(cancels.length), from: niceDate(from) };
    if (id === 'elevator-days')
      return { station: lift.station, number: lift.number, days: lift.days.size, total: accDays };
    if (id === 'streetcar-vans')
      return {
        days: vanStory.stat.value,
        from: niceDate(from),
        run: plural(vanRun.days, 'day'),
      };
    return {};
  };
  // Thread order per mode. The wording lives in wrapped/thread-text.json, which
  // render-cards.js reads again, so edits there only need the cards re-run.
  const share = [
    ['train', 'intro', 'Intro card for the MARTA trains and Streetcar thread.'],
    ['train', 'rail-cancellations', 'Calendar of announced rail cancellations per day.'],
    ['train', 'elevator-days', 'Bar chart of elevators by days listed out of service.'],
    ['train', 'streetcar-vans', 'Calendar of days when shuttle vans covered Streetcar service.'],
    ['bus', 'intro', 'Intro card for the MARTA buses thread.'],
    ['bus', 'bus-bunches', 'Chart of posted bus bunches by how many buses were in each.'],
    ['bus', 'bus-bunch-biggest', 'List of some of the biggest bus bunches posted.'],
    ['bus', 'bus-bunch-routes', 'Bar chart of the bus routes that bunched most.'],
    ['bus', 'bus-bunch-hours', 'Bar chart of bus bunches by hour of day.'],
    ['bus', 'bus-clock', 'Bar chart of average weekday bus speed by hour of day.'],
    ['bus', 'bus-slowest-routes', 'Bar chart of the slowest bus routes by average speed.'],
    ['bus', 'detour-routes', 'Bar chart of bus routes by number of detour alerts.'],
  ]
    .filter(([, id]) => id === 'intro' || stories.has(id))
    .map(([mode, story_id, alt]) => {
      const filled = story_id === 'intro' ? { year } : values(mode, story_id);
      return {
        mode,
        story_id,
        values: filled,
        text: fillText(THREAD_TEXT[mode][story_id], filled, `${mode}.${story_id}`),
        alt,
      };
    });

  return {
    schema_version: 1,
    city: 'atlanta',
    year,
    generated_at: now,
    coverage: {
      // The bots posted bunches the day before the first alert was recorded.
      from: [from, bunchPosts?.bus.from].filter(Boolean).sort()[0],
      to,
      notes: [
        `This isn't a full year. Alert history starts ${niceDate(from)}, ${year}.`,
        ...(p
          ? [`Speeds and run times use vehicle positions from ${niceDate(p.window.from)}.`]
          : []),
        ...(bunchCensus
          ? [
              `Bus bunch counts come from our bots' posts (from ${niceDate(bunchPosts.bus.from)}) and from vehicle positions (from ${niceDate(bunchCensus.bus.window.from)}).`,
              `Counts from positions only include bunches lasting ${bunchCensus.bus.min_together_minutes} minutes or more. Posted bunches are single moments and have no minimum.`,
            ]
          : []),
        `Elevator and escalator history starts ${niceDate(etDay(accFrom))}.`,
        'Unofficial. Built from public MARTA alerts and vehicle positions, not affiliated with MARTA.',
      ],
    },
    sections,
    lines,
    share,
  };
}

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

function main() {
  const year = Number(arg('year', '2026'));
  const dataDir = resolve(arg('data', resolve(ROOT, 'public', 'data')));
  const out = resolve(arg('out', resolve(ROOT, 'public', 'data', `wrapped-${year}.json`)));
  const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
  const positionsPath = resolve(ROOT, 'scripts', 'wrapped', `positions-${year}.json`);
  const positions = existsSync(positionsPath) ? read(positionsPath) : null;
  const optional = (name) => {
    const path = resolve(ROOT, 'scripts', 'wrapped', `${name}-${year}.json`);
    if (existsSync(path)) return read(path);
    console.warn(`generate-wrapped: no ${path}; skipping the bunching block`);
    return null;
  };
  if (!positions) console.warn(`generate-wrapped: no ${positionsPath}; skipping service stats`);
  const wrapped = buildWrapped({
    alerts: read(resolve(dataDir, 'alerts.json')),
    accessibility: mergeAccessibility(
      read(resolve(dataDir, 'accessibility.json')),
      existsSync(resolve(ROOT, 'scripts', 'wrapped', `accessibility-snapshot-${year}.json`))
        ? read(resolve(ROOT, 'scripts', 'wrapped', `accessibility-snapshot-${year}.json`))
        : null,
    ),
    positions,
    bunchPosts: optional('bunching-posts'),
    bunchCensus: optional('bunching-positions'),
    year,
  });
  writeFileSync(out, `${JSON.stringify(wrapped)}\n`);
  console.log(
    `generate-wrapped: ${out} (${wrapped.sections.length} sections, ${wrapped.lines.length} lines)`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
