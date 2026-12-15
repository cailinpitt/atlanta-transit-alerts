import { describe, expect, it } from 'vitest';
import { buildMultiLineMap } from '../lib/lineMap.js';
import { layoutTrackerLabels, shortStationName } from '../lib/trackerMapLayout.js';

const map = buildMultiLineMap(['red', 'gold', 'blue', 'green'], { maxWidth: 720, maxHeight: 640 });

function marker(id, line, lat, lon) {
  return { id, label: id, line, ...map.project(lat, lon) };
}

function layout(markers) {
  return layoutTrackerLabels({
    stations: map.stations,
    markers,
    width: map.width,
    height: map.height,
  });
}

const overlaps = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

describe('shortStationName', () => {
  it('drops the Station suffix and title-cases', () => {
    expect(shortStationName('AIRPORT Station')).toBe('Airport');
    expect(shortStationName('LINDBERGH CENTER Station')).toBe('Lindbergh Center');
    expect(shortStationName('Arts Center Station')).toBe('Arts Center');
    expect(shortStationName('LAKEWOOD-FT MCPHERSON Station')).toBe('Lakewood-Ft McPherson');
    expect(shortStationName('SEC DISTRICT Station')).toBe('SEC District');
  });
});

describe('layoutTrackerLabels', () => {
  it('links each train to the nearest station on its own line and labels it', () => {
    // Launch-day positions: 228 just south of Medical Center (Red),
    // 9518 near West Lake (Blue).
    const { links, stationLabels, trainLabels } = layout([
      marker('228', 'red', 33.8985, -84.3619),
      marker('9518', 'blue', 33.751, -84.4549),
    ]);
    const linked = Object.fromEntries(links.map((l) => [l.id, shortStationName(l.station.name)]));
    expect(linked['228']).toBe('Medical Center');
    expect(linked['9518']).toBe('West Lake');
    const emphasized = stationLabels.filter((l) => l.linked).map((l) => l.text);
    expect(emphasized).toEqual(expect.arrayContaining(['Medical Center', 'West Lake']));
    expect(trainLabels.map((t) => t.text).sort()).toEqual(['228', '9518']);
  });

  it('never links a train to a station off its line', () => {
    // A Blue train near Five Points must link to a Blue station.
    const { links } = layout([marker('x', 'blue', 33.7537, -84.3914)]);
    expect(links[0].station.lines).toContain('blue');
  });

  it('labels plenty of stations without unlinked labels overlapping', () => {
    const { stationLabels } = layout([]);
    expect(stationLabels.length).toBeGreaterThan(20);
    // Rebuild approximate boxes from the rendered positions and check the
    // non-emphasized labels don't overlap each other.
    const boxes = stationLabels.map((l) => {
      const w = l.text.length * l.fontSize * 0.6;
      const x0 = l.textAnchor === 'start' ? l.x : l.textAnchor === 'end' ? l.x - w : l.x - w / 2;
      return { x0, x1: x0 + w, y0: l.y - l.fontSize * 0.8, y1: l.y + l.fontSize * 0.2 };
    });
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        expect(
          overlaps(boxes[i], boxes[j]),
          `${stationLabels[i].text} / ${stationLabels[j].text}`,
        ).toBe(false);
      }
    }
  });

  it('keeps every label inside the map', () => {
    const { stationLabels } = layout([marker('a', 'red', 33.9454, -84.3573)]); // North Springs
    for (const l of stationLabels) {
      expect(l.x).toBeGreaterThanOrEqual(0);
      expect(l.x).toBeLessThanOrEqual(map.width);
      expect(l.y).toBeGreaterThanOrEqual(0);
      expect(l.y).toBeLessThanOrEqual(map.height);
    }
  });

  it('keeps station labels off the tracks', () => {
    const tracks = map.tracksByLine.flatMap((t) => t.tracks);
    const { stationLabels } = layoutTrackerLabels({
      stations: map.stations,
      markers: [],
      width: map.width,
      height: map.height,
      tracks,
    });
    expect(stationLabels.length).toBeGreaterThan(15);
    // Terminals and hubs may fall back onto a track rather than vanish.
    const priority = new Set([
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
    for (const l of stationLabels.filter((x) => !priority.has(x.text))) {
      const w = l.text.length * l.fontSize * 0.6;
      const x0 = l.textAnchor === 'start' ? l.x : l.textAnchor === 'end' ? l.x - w : l.x - w / 2;
      const box = { x0, x1: x0 + w, y0: l.y - l.fontSize * 0.82, y1: l.y + l.fontSize * 0.18 };
      for (const track of tracks) {
        for (const p of track) {
          const inside = p.x > box.x0 && p.x < box.x1 && p.y > box.y0 && p.y < box.y1;
          expect(inside, `${l.text} covers track`).toBe(false);
        }
      }
    }
  });

  it('labels terminals ahead of ordinary stations', () => {
    const { stationLabels } = layout([]);
    const names = stationLabels.map((l) => l.text);
    for (const t of [
      'Airport',
      'North Springs',
      'Doraville',
      'Hamilton E Holmes',
      'Indian Creek',
    ]) {
      expect(names, t).toContain(t);
    }
  });

  it('skips stations the filter excludes', () => {
    const { stationLabels } = layoutTrackerLabels({
      stations: map.stations,
      markers: [],
      width: map.width,
      height: map.height,
      labelFilter: (s) => !s.name.startsWith('FIVE POINTS'),
    });
    expect(stationLabels.map((l) => l.text)).not.toContain('Five Points');
  });

  it('flags a train sitting on its station and drops no-one off-view', () => {
    const { links } = layout([
      marker('on', 'gold', 33.7007, -84.4293), // Lakewood-Ft McPherson platform
      marker('off', 'red', 40, -80), // far outside the map
    ]);
    expect(links).toHaveLength(1);
    expect(links[0].onStation).toBe(true);
    expect(shortStationName(links[0].station.name)).toBe('Lakewood-Ft McPherson');
  });
});
