import { describe, expect, it } from 'vitest';
import { buildMultiLineMap } from '../lib/lineMap.js';
import {
  buildCorridors,
  mergePoint,
  offsetPolyline,
  projectCorridors,
} from '../lib/trackerGeometry.js';
import lines from '../lib/trainLines.json';

const map = buildMultiLineMap(['red', 'gold', 'blue', 'green'], { maxWidth: 720, maxHeight: 640 });

describe('tracker corridors', () => {
  it('draws Blue/Green and Red/Gold shared track as parallel lines', () => {
    const spacing = 4;
    const { strokes } = projectCorridors(map.project, spacing);
    for (const [a, b] of [
      ['blue', 'green'],
      ['gold', 'red'],
    ]) {
      // Strokes are keyed `<corridor index>:<line>`; find the corridor drawing both.
      const byCorridor = Map.groupBy(strokes, (s) => s.key.split(':')[0]);
      const shared = [...byCorridor.values()].find(
        (g) => g.length === 2 && g.some((s) => s.line === a) && g.some((s) => s.line === b),
      );
      expect(shared.map((s) => s.line).sort()).toEqual([a, b]);
      const [p, q] = shared;
      expect(p.points.length).toBe(q.points.length);
      // Every vertex pair sits `spacing` apart (within rounding at bends).
      for (let i = 0; i < p.points.length; i++) {
        const d = Math.hypot(p.points[i].x - q.points[i].x, p.points[i].y - q.points[i].y);
        expect(d).toBeGreaterThan(spacing * 0.9);
        expect(d).toBeLessThan(spacing * 1.1);
      }
    }
  });

  it('joins each branch to its own line on the shared stretch', () => {
    const { strokes } = projectCorridors(map.project, 4);
    const byKey = Map.groupBy(strokes, (s) => s.line);
    // Each line has a stroke endpoint shared with another stroke of the same
    // line: its branch lands exactly on its own offset line (e.g. the Bankhead
    // branch on Green at Ashby), not on the corridor's center.
    for (const line of ['green', 'red', 'gold', 'blue']) {
      const pts = byKey.get(line).flatMap((s) => [s.points[0], s.points[s.points.length - 1]]);
      const joined = pts.filter(
        (p) => pts.filter((q) => q === p || (q.x === p.x && q.y === p.y)).length > 1,
      );
      expect(joined.length, line).toBeGreaterThan(0);
    }
  });

  it('keeps Green north of Blue and Red west of Gold', () => {
    const { strokes } = projectCorridors(map.project, 4);
    const shared = (a, b) =>
      [...Map.groupBy(strokes, (s) => s.key.split(':')[0]).values()].find(
        (g) => g.length === 2 && g.some((s) => s.line === a) && g.some((s) => s.line === b),
      );
    const mid = (s) => s.points[Math.floor(s.points.length / 2)];
    const bg = shared('blue', 'green');
    expect(mid(bg.find((s) => s.line === 'green')).y).toBeLessThan(
      mid(bg.find((s) => s.line === 'blue')).y,
    );
    const rg = shared('red', 'gold');
    expect(mid(rg.find((s) => s.line === 'red')).x).toBeLessThan(
      mid(rg.find((s) => s.line === 'gold')).x,
    );
  });

  it('never doubles back on itself', () => {
    // A hairpin (a turn sharper than 120°) is what a branch looked like when it
    // was cut at the station instead of where it merges.
    for (const spacing of [3.5, 5]) {
      const { strokes } = projectCorridors(map.project, spacing);
      for (const s of strokes) {
        for (let i = 2; i < s.points.length; i++) {
          const [a, b, c] = [s.points[i - 2], s.points[i - 1], s.points[i]];
          const v1 = [b.x - a.x, b.y - a.y];
          const v2 = [c.x - b.x, c.y - b.y];
          const n = Math.hypot(...v1) * Math.hypot(...v2);
          if (n < 1e-6) continue;
          const angle =
            (Math.acos(Math.max(-1, Math.min(1, (v1[0] * v2[0] + v1[1] * v2[1]) / n))) * 180) /
            Math.PI;
          expect(angle, `${s.key} vertex ${i - 1}`).toBeLessThan(120);
        }
      }
    }
  });

  it('merges the Bankhead branch west of Ashby station', () => {
    const longest = (k) => lines[k].reduce((a, b) => (b.length > a.length ? b : a));
    const m = mergePoint(longest('green'), longest('blue'), [33.772449, -84.428863]);
    expect(m.onTrunk.coord[1]).toBeLessThan(-84.417382); // Ashby's longitude
    expect(m.approach.length).toBeGreaterThan(10);
  });

  it('meets at junctions without gaps', () => {
    const corridors = buildCorridors();
    const ends = corridors.flatMap((c) => [c.coords[0], c.coords[c.coords.length - 1]]);
    // Each junction station (Lindbergh, Ashby, Edgewood) appears as one exact
    // coordinate shared by every corridor that touches it.
    const key = ([lat, lon]) => `${lat},${lon}`;
    const counts = new Map();
    for (const e of ends) counts.set(key(e), (counts.get(key(e)) ?? 0) + 1);
    const junctions = [...counts.values()].filter((n) => n >= 2);
    expect(junctions.length).toBe(3);
  });

  it('offsets a straight line sideways', () => {
    const out = offsetPolyline(
      [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 0 },
        { x: 20, y: 0 },
      ],
      2,
    );
    expect(out).toHaveLength(3); // duplicate vertex dropped
    for (const p of out) expect(p.y).toBe(2);
  });
});
