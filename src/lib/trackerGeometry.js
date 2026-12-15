// Track geometry for the new-train tracker map, drawn the way transit maps
// draw shared track: as parallel lines, one per line.
//
// trainLines.json stores each line's GTFS shapes separately, downsampled to
// ~81 points each. Drawn as-is, two lines on shared track stack on top of each
// other (Gold hides Red from Airport to Lindbergh) or visibly diverge where one
// shape is coarser than the other (Green east of King Memorial is a single
// straight segment, while Blue follows the real curve). So the tracker builds
// its own geometry from corridors: each shared stretch is sliced once from the
// better shape and offset into parallel lines, and each branch is sliced from
// its own line's shape. Other pages keep using lineMap.js unchanged.

import { TRAIN_LINES } from './trainLines.js';
import lines from './trainLines.json';
import stations from './trainStations.json';

// Where a branch merges into a trunk. The merge point is found in the data
// (see mergePoint), not pinned to a station: the Bankhead branch joins the
// main line west of Ashby, before the platform, and splitting at the station
// made Green double back on itself.
const JUNCTIONS = {
  '@ashby': { branch: 'green', trunk: 'blue', terminal: 'BANKHEAD' },
  '@lindbergh': { branch: 'red', trunk: 'gold', terminal: 'NORTH SPRINGS' },
};

// A corridor is either a stretch of one line's shape between two endpoints
// (stations or junctions), or a branch: its line's shape from its terminal to
// the junction where it merges. `lines` order sets the side: the first-listed
// line is drawn on the left of the from→to direction. It matches the side each
// branch leaves on, so no line crosses another at a junction: Red is west of
// Gold (North Springs branches off west of the Doraville line), Green north of
// Blue (the Bankhead branch leaves northward).
export const CORRIDORS = [
  { lines: ['red', 'gold'], shape: 'gold', from: 'AIRPORT', to: '@lindbergh' },
  { lines: ['green', 'blue'], shape: 'blue', from: '@ashby', to: 'EDGEWOOD-CANDLER PARK' },
  { lines: ['gold'], shape: 'gold', from: '@lindbergh', to: 'DORAVILLE' },
  { lines: ['blue'], shape: 'blue', from: 'HAMILTON E HOLMES', to: '@ashby' },
  { lines: ['blue'], shape: 'blue', from: 'EDGEWOOD-CANDLER PARK', to: 'INDIAN CREEK' },
  { lines: ['red'], branch: true, from: 'NORTH SPRINGS', to: '@lindbergh' },
  { lines: ['green'], branch: true, from: 'BANKHEAD', to: '@ashby' },
];

// A branch has merged once it stays within this distance of the trunk. The two
// shapes trace the same rails but are sampled separately, so they wander apart
// by up to ~25 m on shared track.
const MERGE_TOLERANCE_M = 25;

function station(prefix) {
  const s = stations.find((x) => x.name.toUpperCase().startsWith(`${prefix} STATION`));
  if (!s) throw new Error(`trackerGeometry: no station ${prefix}`);
  return [s.lat, s.lon];
}

// Local planar metres around Atlanta; plenty accurate at this scale.
const COS_LAT = Math.cos((33.75 * Math.PI) / 180);
const toM = ([lat, lon]) => [lon * COS_LAT * 111_320, lat * 110_540];

function pathLength(poly) {
  let len = 0;
  for (let i = 1; i < poly.length; i++) {
    len += Math.hypot(poly[i][0] - poly[i - 1][0], poly[i][1] - poly[i - 1][1]);
  }
  return len;
}

// The line's longest shape: its full end-to-end run, not a short-turn variant.
function longestShape(key) {
  let best = null;
  for (const seg of lines[key] ?? []) {
    if (!best || pathLength(seg) > pathLength(best)) best = seg;
  }
  return best;
}

/**
 * Closest point on a polyline to `p`: `{ seg, t, coord, meters }`, where the
 * point lies a fraction `t` along segment `seg` → `seg + 1`.
 */
export function projectOntoPolyline(poly, p) {
  const [px, py] = toM(p);
  let best = null;
  for (let i = 0; i < poly.length - 1; i++) {
    const [ax, ay] = toM(poly[i]);
    const [bx, by] = toM(poly[i + 1]);
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    const meters = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    if (!best || meters < best.meters) best = { seg: i, t, meters };
  }
  const a = poly[best.seg];
  const b = poly[best.seg + 1];
  best.coord = [a[0] + (b[0] - a[0]) * best.t, a[1] + (b[1] - a[1]) * best.t];
  return best;
}

// The polyline between two positions on it (from projectOntoPolyline), in
// from→to order, starting and ending exactly at the positions' coords.
function sliceBetween(poly, from, to) {
  const forward = from.seg + from.t <= to.seg + to.t;
  const [a, b] = forward ? [from, to] : [to, from];
  const coords = [a.coord, ...poly.slice(a.seg + 1, b.seg + 1), b.coord];
  return forward ? coords : coords.reverse();
}

/**
 * Where a branch merges into a trunk: the first vertex (walking from the
 * branch's terminal) after which the branch stays within MERGE_TOLERANCE_M of
 * the trunk. Returns the branch's own vertices up to there, and the merge
 * point's position on the trunk.
 */
export function mergePoint(branchShape, trunkShape, terminal) {
  let shape = branchShape;
  const t = toM(terminal);
  const d = (p) => Math.hypot(toM(p)[0] - t[0], toM(p)[1] - t[1]);
  if (d(shape[shape.length - 1]) < d(shape[0])) shape = [...shape].reverse();
  const dist = shape.map((p) => projectOntoPolyline(trunkShape, p).meters);
  let i = dist.length - 1;
  while (i > 0 && dist[i - 1] <= MERGE_TOLERANCE_M) i--;
  return { approach: shape.slice(0, i), onTrunk: projectOntoPolyline(trunkShape, shape[i]) };
}

/**
 * Corridors as lat/lon polylines: `[{ lines, from, to, coords: [[lat, lon], ...] }]`.
 * Pure data, no projection; computed once at module load. Corridors meeting at
 * a junction or station share the exact same endpoint coordinate.
 */
export function buildCorridors() {
  const merges = {};
  for (const [id, j] of Object.entries(JUNCTIONS)) {
    merges[id] = mergePoint(longestShape(j.branch), longestShape(j.trunk), station(j.terminal));
  }
  const position = (shape, end) =>
    end.startsWith('@') ? merges[end].onTrunk : projectOntoPolyline(shape, station(end));

  return CORRIDORS.map((c) => {
    if (c.branch) {
      const m = merges[c.to];
      return { ...c, coords: [...m.approach, m.onTrunk.coord] };
    }
    const shape = longestShape(c.shape);
    return { ...c, coords: sliceBetween(shape, position(shape, c.from), position(shape, c.to)) };
  });
}

const CORRIDOR_DATA = buildCorridors();

// Shift a screen-space polyline sideways by `offset` px, using each vertex's
// averaged normal. Zero-length steps are dropped first so normals stay defined.
export function offsetPolyline(points, offset) {
  const pts = points.filter(
    (p, i) => i === 0 || p.x !== points[i - 1].x || p.y !== points[i - 1].y,
  );
  if (offset === 0 || pts.length < 2) return pts;
  return pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    return { x: p.x - (dy / len) * offset, y: p.y + (dx / len) * offset };
  });
}

/**
 * Project the corridors through `project` and split shared ones into parallel
 * lines `spacing` px apart.
 *
 * @param {(lat: number, lon: number) => { x: number, y: number }} project
 * @param {number} spacing px between parallel lines' centers
 * @returns {{
 *   strokes: Array<{ key: string, line: string, color: string, points: Array<{ x: number, y: number }> }>,
 *   centerlines: Array<Array<{ x: number, y: number }>>,
 * }}
 */
export function projectCorridors(project, spacing) {
  const strokes = [];
  const centerlines = [];
  // `${station}|${line}` → where that line's offset stroke ends at a junction,
  // so a single-line branch joins its own line, not the corridor's center.
  const ends = new Map();
  CORRIDOR_DATA.forEach((c, ci) => {
    const center = c.coords.map(([lat, lon]) => project(lat, lon));
    centerlines.push(center);
    c.lines.forEach((line, li) => {
      const offset = (li - (c.lines.length - 1) / 2) * spacing;
      let points = offsetPolyline(center, offset);
      if (c.lines.length > 1) {
        ends.set(`${c.from}|${line}`, points[0]);
        ends.set(`${c.to}|${line}`, points[points.length - 1]);
      } else {
        const start = ends.get(`${c.from}|${line}`);
        const end = ends.get(`${c.to}|${line}`);
        points = [...points];
        if (start) points[0] = start;
        if (end) points[points.length - 1] = end;
      }
      strokes.push({
        key: `${ci}:${line}`,
        line,
        color: TRAIN_LINES[line]?.color ?? '#475569',
        points,
      });
    });
  });
  return { strokes, centerlines };
}
