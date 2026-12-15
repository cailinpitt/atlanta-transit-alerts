// Label layout for the new-train tracker map. Pure geometry, in SVG units.
//
// Goal: a rider should be able to tell which station each train is at or
// near without hovering. So:
//   1. each train is linked to its nearest station on its own line; that
//      station gets an emphasized label and the renderer draws a connector;
//   2. terminals and transfer hubs get labels next, so the map stays
//      orientable;
//   3. every other station gets a small label wherever one fits.
// Placement is greedy, highest priority first: each label tries spots around
// its anchor (sides, then diagonals) and is skipped if all of them hit
// something already placed: another label, a station dot, a train, or a
// track. Skipped stations still carry a hover <title> in the renderer, and the
// dense downtown core gets its own zoomed inset (see NewTrainTrackerPage).

const STATION_FONT = 10;
const LINKED_FONT = 12;
const TRAIN_FONT = 13;
// Average glyph width as a share of font size, for the sans-serif stack. An
// overestimate costs a few labels; an underestimate makes overlaps.
const CHAR_W = 0.6;
const TRAIN_R = 10;
// A train this close (px) to its station is drawn on top of it: no connector,
// no ring, and the station label has to clear the train marker instead.
export const ON_STATION_PX = 12;
// Track polylines are sampled every TRACK_STEP px into small obstacle boxes.
const TRACK_STEP = 4;

// Terminals and hubs: labeled before ordinary stations so a crowded map still
// shows where each line goes. Short names, as shortStationName() returns them.
const PRIORITY = new Set([
  'Airport',
  'North Springs',
  'Doraville',
  'Hamilton E Holmes',
  'Indian Creek',
  'Bankhead',
  'Edgewood-Candler Park',
  'Five Points',
  'Lindbergh Center',
  'West End',
]);

// Sides first, then diagonals, then above/below aligned to one edge of the
// anchor (for stations at the map edge, where a centered label runs off it).
const SIDES = [
  'right',
  'left',
  'above',
  'below',
  'ur',
  'lr',
  'ul',
  'll',
  'aboveStart',
  'belowStart',
  'aboveEnd',
  'belowEnd',
];

/** Map label text: "LAKEWOOD-FT MCPHERSON Station" → "Lakewood-Ft McPherson". */
export function shortStationName(name) {
  const base = String(name ?? '')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .replace(/\s+station$/i, '')
    .trim();
  return base
    .toLowerCase()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase())
    .replace(/\bMc([a-z])/g, (_, c) => `Mc${c.toUpperCase()}`)
    .replace(/\b(Sec|Gwcc|Cnn)\b/g, (w) => w.toUpperCase());
}

// Text position + footprint for a label of `text` on `side` of an anchor.
// `x`/`y` are the SVG text position (y is the baseline).
function textBox(text, fontSize, ax, ay, side, offset) {
  const w = text.length * fontSize * CHAR_W;
  const h = fontSize;
  const d = offset * 0.75; // diagonal offset per axis
  let x0;
  let top;
  let textAnchor;
  switch (side) {
    case 'right':
      x0 = ax + offset;
      top = ay - h / 2;
      textAnchor = 'start';
      break;
    case 'left':
      x0 = ax - offset - w;
      top = ay - h / 2;
      textAnchor = 'end';
      break;
    case 'above':
      x0 = ax - w / 2;
      top = ay - offset - h;
      textAnchor = 'middle';
      break;
    case 'below':
      x0 = ax - w / 2;
      top = ay + offset;
      textAnchor = 'middle';
      break;
    case 'ur':
      x0 = ax + d;
      top = ay - d - h;
      textAnchor = 'start';
      break;
    case 'lr':
      x0 = ax + d;
      top = ay + d;
      textAnchor = 'start';
      break;
    case 'ul':
      x0 = ax - d - w;
      top = ay - d - h;
      textAnchor = 'end';
      break;
    case 'll':
      x0 = ax - d - w;
      top = ay + d;
      textAnchor = 'end';
      break;
    case 'aboveStart':
      x0 = ax - 4;
      top = ay - offset - h;
      textAnchor = 'start';
      break;
    case 'belowStart':
      x0 = ax - 4;
      top = ay + offset;
      textAnchor = 'start';
      break;
    case 'aboveEnd':
      x0 = ax + 4 - w;
      top = ay - offset - h;
      textAnchor = 'end';
      break;
    default: // 'belowEnd'
      x0 = ax + 4 - w;
      top = ay + offset;
      textAnchor = 'end';
  }
  const x = textAnchor === 'start' ? x0 : textAnchor === 'end' ? x0 + w : x0 + w / 2;
  return { x, y: top + h * 0.82, textAnchor, box: { x0, y0: top, x1: x0 + w, y1: top + h } };
}

const overlaps = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

function pad(box, p) {
  return { x0: box.x0 - p, y0: box.y0 - p, x1: box.x1 + p, y1: box.y1 + p };
}

function circleBox(x, y, r) {
  return { x0: x - r, y0: y - r, x1: x + r, y1: y + r };
}

// Sample each polyline every TRACK_STEP px into small boxes. Points outside
// the box (a cropped inset projects the whole system) are skipped.
function trackObstacles(tracks, width, height, TRACK_R) {
  const out = [];
  const push = (x, y) => {
    if (x >= -TRACK_R && y >= -TRACK_R && x <= width + TRACK_R && y <= height + TRACK_R) {
      out.push(circleBox(x, y, TRACK_R));
    }
  };
  for (const track of tracks ?? []) {
    for (let i = 1; i < track.length; i++) {
      const a = track[i - 1];
      const b = track[i];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const steps = Math.max(1, Math.ceil(len / TRACK_STEP));
      for (let k = 0; k < steps; k++) {
        const t = k / steps;
        push(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
      }
    }
    const last = track[track.length - 1];
    if (last) push(last.x, last.y);
  }
  return out;
}

/**
 * @param {object} args
 * @param {Array<{ name: string, lines: string[], x: number, y: number }>} args.stations projected
 * @param {Array<{ id: string, label: string, line: string, x: number, y: number }>} args.markers projected trains
 * @param {number} args.width SVG width
 * @param {number} args.height SVG height
 * @param {Array<Array<{ x: number, y: number }>>} [args.tracks] projected track polylines; labels avoid them
 * @param {(station: object) => boolean} [args.labelFilter] stations to label; others keep only a dot
 * @param {number} [args.trackRadius] half the drawn width of a track (px), for clearance
 * @returns {{
 *   trainLabels: Array<{ id: string, text: string, x: number, y: number, textAnchor: string }>,
 *   links: Array<{ id: string, station: object, onStation: boolean, x1: number, y1: number, x2: number, y2: number }>,
 *   stationLabels: Array<{ key: string, text: string, x: number, y: number, textAnchor: string, linked: boolean, fontSize: number }>,
 * }}
 */
export function layoutTrackerLabels({
  stations,
  markers,
  width,
  height,
  tracks = [],
  labelFilter = () => true,
  trackRadius = 2,
}) {
  const inBounds = (b) => b.x0 >= 0 && b.y0 >= 0 && b.x1 <= width && b.y1 <= height;
  const visible = (p) => p.x >= 0 && p.y >= 0 && p.x <= width && p.y <= height;

  // Obstacles: tracks, station dots, train markers. Placed labels join them.
  const placed = trackObstacles(tracks, width, height, trackRadius);
  const stationDot = new Map();
  for (const s of stations) {
    const box = circleBox(s.x, s.y, 3.5);
    stationDot.set(s, box);
    placed.push(box);
  }
  for (const m of markers) placed.push(circleBox(m.x, m.y, TRAIN_R));
  const free = (b) => inBounds(b) && !placed.some((p) => overlaps(b, p));
  const hits = (b) => placed.filter((p) => overlaps(b, p)).length;
  // Placed text. A fallback label may cover a track or dot, never other text.
  const texts = [];
  const fallback = (options) =>
    options
      .filter((o) => inBounds(o.box) && !texts.some((t) => overlaps(o.box, t)))
      .sort((a, b) => hits(a.box) - hits(b.box))[0];

  // 1. Link each train to the nearest station on its own line.
  const links = [];
  const linkedStations = new Map(); // station → true when a train sits on it
  for (const m of markers) {
    // A train outside this view (the downtown inset) gets no connector.
    if (!visible(m)) continue;
    const pool = stations.filter((s) => s.lines?.includes(m.line));
    const candidates = pool.length > 0 ? pool : stations;
    let best = null;
    let bestD = Number.POSITIVE_INFINITY;
    for (const s of candidates) {
      const d = Math.hypot(s.x - m.x, s.y - m.y);
      if (d < bestD) {
        bestD = d;
        best = s;
      }
    }
    if (!best) continue;
    const onStation = bestD < ON_STATION_PX;
    links.push({ id: m.id, station: best, onStation, x1: m.x, y1: m.y, x2: best.x, y2: best.y });
    linkedStations.set(best, (linkedStations.get(best) ?? false) || onStation);
  }

  // 2. Train ID labels first, so they always show. Prefer the sides; fall back
  //    to the least-crowded spot rather than dropping one.
  const trainLabels = [];
  for (const m of markers) {
    if (!visible(m)) continue;
    const options = SIDES.map((side) => textBox(m.label, TRAIN_FONT, m.x, m.y, side, 13));
    const t = options.find((o) => free(pad(o.box, 1))) ?? fallback(options);
    if (!t) continue;
    placed.push(pad(t.box, 1));
    texts.push(pad(t.box, 1));
    trainLabels.push({ id: m.id, text: m.label, x: t.x, y: t.y, textAnchor: t.textAnchor });
  }

  // 3. Station labels: linked → priority (terminals, hubs) → transfers → rest.
  const rank = (s) => {
    if (linkedStations.has(s)) return 0;
    if (PRIORITY.has(shortStationName(s.name))) return 1;
    return (s.lines?.length ?? 0) > 1 ? 2 : 3;
  };
  const order = stations
    .filter((s) => visible(s) && labelFilter(s))
    .sort((a, b) => rank(a) - rank(b));
  const stationLabels = [];
  for (const s of order) {
    const linked = linkedStations.has(s);
    const fontSize = linked ? LINKED_FONT : STATION_FONT;
    const text = shortStationName(s.name);
    // A train drawn on top of the station: the label has to clear the marker.
    const offset = linkedStations.get(s) ? TRAIN_R + 4 : linked ? 9 : 6;
    // The station's own dot isn't an obstacle for its own label.
    const own = stationDot.get(s);
    const idx = placed.indexOf(own);
    if (idx >= 0) placed.splice(idx, 1);
    const options = SIDES.map((side) => textBox(text, fontSize, s.x, s.y, side, offset));
    let chosen = options.find((o) => free(pad(o.box, 1)));
    // Linked stations are the point of the map, and terminals/hubs (Five
    // Points) keep it orientable: if nothing is free, take the least-crowded
    // spot rather than dropping them.
    if (!chosen && rank(s) <= 1) chosen = fallback(options);
    if (idx >= 0) placed.push(own);
    if (!chosen) continue;
    placed.push(pad(chosen.box, 1));
    texts.push(pad(chosen.box, 1));
    stationLabels.push({
      key: `${s.name}:${s.x.toFixed(1)}`,
      text,
      x: chosen.x,
      y: chosen.y,
      textAnchor: chosen.textAnchor,
      linked,
      fontSize,
    });
  }

  return { trainLabels, links, stationLabels };
}
