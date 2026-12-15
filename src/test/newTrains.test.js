import { describe, expect, it, vi } from 'vitest';
import { buildMultiLineMap } from '../lib/lineMap.js';
import {
  DROP_AFTER_MS,
  describeLocation,
  fetchNewTrains,
  formatAge,
  isNewTrain,
  LAST_SEEN_MS,
  mergeWithLastSeen,
  nearestStation,
  parseNewTrains,
  STILL_FLAG_MS,
} from '../lib/newTrains.js';

// Shaped like MARTA's OTP response on 2026-12-15: legacy trains carry an empty
// label; the new trains carry one ("220", "228", "9999").
const NOW = Date.parse('2026-12-15T11:40:00-05:00');
const at = (secondsAgo) => new Date(NOW - secondsAgo * 1000).toISOString();

function vehicle(id, label, lat, lon, secondsAgo, extra = {}) {
  return { vehicleId: `MARTA:${id}`, label, lat, lon, lastUpdate: at(secondsAgo), ...extra };
}

const FIXTURE = {
  data: {
    routes: [
      {
        shortName: 'Gold',
        patterns: [
          {
            directionId: 0,
            vehiclePositions: [
              vehicle('302', '', 33.8598, -84.3394, 20),
              vehicle('228', '228', 33.7039, -84.4283, 15, {
                stopRelationship: null,
                trip: { tripHeadsign: 'Doraville' },
              }),
            ],
          },
          {
            directionId: 1,
            vehiclePositions: [
              vehicle('220', '220', 33.79968, -84.38793, 30, {
                stopRelationship: {
                  status: 'IN_TRANSIT_TO',
                  stop: { name: 'Arts Center Station' },
                },
                trip: { tripHeadsign: 'Airport' },
              }),
            ],
          },
        ],
      },
      {
        shortName: 'Blue',
        patterns: [
          {
            directionId: 0,
            vehiclePositions: [
              vehicle('9999', '9999', 33.76024, -84.32593, 5, {
                trip: { tripHeadsign: 'Indian Creek' },
              }),
              vehicle('105', '', 33.7537, -84.3914, 5),
            ],
          },
        ],
      },
      { shortName: 'Red', patterns: [{ directionId: 0, vehiclePositions: [] }] },
    ],
  },
};

describe('isNewTrain', () => {
  it('keys on a non-empty label', () => {
    expect(isNewTrain({ label: '228' })).toBe(true);
    expect(isNewTrain({ label: '' })).toBe(false);
    expect(isNewTrain({ label: '  ' })).toBe(false);
    expect(isNewTrain({ label: null })).toBe(false);
    expect(isNewTrain({})).toBe(false);
  });
});

describe('parseNewTrains', () => {
  it('keeps only labeled vehicles, sorted by line then ID', () => {
    const trains = parseNewTrains(FIXTURE, NOW);
    expect(trains.map((t) => [t.line, t.label])).toEqual([
      ['blue', '9999'],
      ['gold', '220'],
      ['gold', '228'],
    ]);
  });

  it('carries headsign, next stop, and a shared-trunk flag south of Lindbergh', () => {
    const [, t220, t228] = parseNewTrains(FIXTURE, NOW);
    expect(t220).toMatchObject({ headsign: 'Airport', nextStop: 'Arts Center', sharedTrunk: true });
    expect(t228).toMatchObject({ headsign: 'Doraville', nextStop: null, sharedTrunk: true });
  });

  it('does not flag Blue as shared trunk', () => {
    const [blue] = parseNewTrains(FIXTURE, NOW);
    expect(blue.sharedTrunk).toBe(false);
  });

  it('drops positions older than the cutoff and marks old ones stale', () => {
    const json = {
      data: {
        routes: [
          {
            shortName: 'Red',
            patterns: [
              {
                vehiclePositions: [
                  vehicle('1', 'A', 33.75, -84.39, DROP_AFTER_MS / 1000 + 5),
                  vehicle('2', 'B', 33.75, -84.39, 180),
                ],
              },
            ],
          },
        ],
      },
    };
    const trains = parseNewTrains(json, NOW);
    expect(trains.map((t) => t.label)).toEqual(['B']);
    expect(trains[0].stale).toBe(true);
  });

  it('dedupes a vehicle listed under two patterns, keeping the newest', () => {
    const json = {
      data: {
        routes: [
          {
            shortName: 'Gold',
            patterns: [
              { vehiclePositions: [vehicle('228', '228', 33.7, -84.43, 60)] },
              { vehiclePositions: [vehicle('228', '228', 33.71, -84.42, 10)] },
            ],
          },
        ],
      },
    };
    const trains = parseNewTrains(json, NOW);
    expect(trains).toHaveLength(1);
    expect(trains[0].lat).toBe(33.71);
  });

  it('skips malformed vehicles and unknown routes', () => {
    const json = {
      data: {
        routes: [
          {
            shortName: 'SC',
            patterns: [{ vehiclePositions: [vehicle('1', 'X', 33.75, -84.39, 5)] }],
          },
          {
            shortName: 'Red',
            patterns: [
              {
                vehiclePositions: [
                  { vehicleId: 'MARTA:2', label: 'Y', lat: null, lon: -84.39, lastUpdate: at(5) },
                  { vehicleId: 'MARTA:3', label: 'Z', lat: 33.75, lon: -84.39, lastUpdate: 'bad' },
                ],
              },
            ],
          },
        ],
      },
    };
    expect(parseNewTrains(json, NOW)).toEqual([]);
  });

  it('throws on a GraphQL error response', () => {
    expect(() => parseNewTrains({ errors: [{ message: 'boom' }] }, NOW)).toThrow(/boom/);
    expect(() => parseNewTrains(null, NOW)).toThrow();
  });
});

describe('fetchNewTrains', () => {
  it('POSTs the query and parses the result', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => FIXTURE });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const trains = await fetchNewTrains({ now: NOW });
      expect(trains).toHaveLength(3);
      const [, init] = fetchMock.mock.calls[0];
      expect(init.method).toBe('POST');
      expect(JSON.parse(init.body).query).toContain('transportModes: [SUBWAY]');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('throws on HTTP failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    try {
      await expect(fetchNewTrains({ now: NOW })).rejects.toThrow(/503/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('location helpers', () => {
  it('finds the nearest station on the line', () => {
    const s = nearestStation(33.7892, -84.3872, 'gold'); // Arts Center platform
    expect(s.name).toBe('Arts Center');
    expect(s.meters).toBeLessThan(250);
    expect(describeLocation({ nearest: s })).toBe('At Arts Center');
    expect(describeLocation({ nearest: { name: 'X', meters: 900 } })).toBe('Near X');
  });

  it('formats ages', () => {
    expect(formatAge(3_000)).toBe('just now');
    expect(formatAge(45_000)).toBe('45s ago');
    expect(formatAge(180_000)).toBe('3 min ago');
  });

  it('places a live position inside the system map', () => {
    const map = buildMultiLineMap(['red', 'gold', 'blue', 'green'], {
      maxWidth: 720,
      maxHeight: 640,
    });
    const p = map.project(33.7537, -84.3914); // Five Points
    expect(p.x).toBeGreaterThan(0);
    expect(p.x).toBeLessThan(map.width);
    expect(p.y).toBeGreaterThan(0);
    expect(p.y).toBeLessThan(map.height);
  });
});

describe('mergeWithLastSeen', () => {
  const train = (id, line, lat, lon, updatedAt, extra = {}) => ({
    id,
    label: id,
    line,
    lat,
    lon,
    updatedAt,
    missing: false,
    ...extra,
  });
  const T0 = NOW;

  it('keeps a train that drops out of the feed, marked missing', () => {
    // Launch day: 228 vanished from the response with a 107s-old position
    // while 220 kept reporting.
    const first = mergeWithLastSeen(null, [
      train('220', 'gold', 33.75, -84.39, T0),
      train('228', 'red', 33.9, -84.36, T0 - 107_000),
    ]);
    const next = mergeWithLastSeen(
      first,
      [train('220', 'gold', 33.76, -84.39, T0 + 15_000)],
      T0 + 15_000,
    );
    expect(next.map((t) => [t.id, t.missing])).toEqual([
      ['220', false],
      ['228', true],
    ]);
    // Last known position is kept, not moved.
    expect(next[1]).toMatchObject({ lat: 33.9, lon: -84.36 });
  });

  it('restores a missing train as live when it comes back', () => {
    const a = mergeWithLastSeen(null, [train('228', 'red', 33.9, -84.36, T0)]);
    const b = mergeWithLastSeen(a, [], T0 + 30_000);
    expect(b[0].missing).toBe(true);
    const c = mergeWithLastSeen(b, [train('228', 'red', 33.91, -84.36, T0 + 60_000)], T0 + 60_000);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ missing: false, lat: 33.91 });
  });

  it('forgets a missing train once its last position is too old', () => {
    const a = mergeWithLastSeen(null, [train('228', 'red', 33.9, -84.36, T0)]);
    expect(mergeWithLastSeen(a, [], T0 + LAST_SEEN_MS - 1000)).toHaveLength(1);
    expect(mergeWithLastSeen(a, [], T0 + LAST_SEEN_MS + 1000)).toHaveLength(0);
  });

  it('treats a new ID on the same line nearby as the same train', () => {
    // The Blue train's tracker ID changed between appearances (9518 → 9528).
    const a = mergeWithLastSeen(null, [train('9518', 'blue', 33.751, -84.455, T0)]);
    const b = mergeWithLastSeen(
      a,
      [train('9528', 'blue', 33.752, -84.46, T0 + 60_000)],
      T0 + 60_000,
    );
    expect(b.map((t) => t.id)).toEqual(['9528']);
  });

  it('keeps a missing train when the newcomer is far away or on another line', () => {
    const a = mergeWithLastSeen(null, [train('9518', 'blue', 33.751, -84.455, T0)]);
    const far = mergeWithLastSeen(
      a,
      [train('9999', 'blue', 33.77, -84.23, T0 + 60_000)],
      T0 + 60_000,
    );
    expect(far.map((t) => [t.id, t.missing])).toEqual([
      ['9999', false],
      ['9518', true],
    ]);
    const otherLine = mergeWithLastSeen(
      a,
      [train('x', 'green', 33.751, -84.455, T0 + 60_000)],
      T0 + 60_000,
    );
    expect(otherLine.map((t) => t.id).sort()).toEqual(['9518', 'x']);
  });
});

describe('not-moving trains', () => {
  // Poll the same train repeatedly; the feed timestamp advances each poll.
  function pollSeries(id, line, positions, stepMs = 30_000) {
    let list = null;
    positions.forEach(([lat, lon], i) => {
      const updatedAt = NOW + i * stepMs;
      const t = {
        id,
        label: id,
        line,
        lat,
        lon,
        updatedAt,
        nearest: nearestStation(lat, lon, line),
      };
      list = mergeWithLastSeen(list, [t], updatedAt);
    });
    return list[0];
  }
  const steps = STILL_FLAG_MS / 30_000 + 1;

  it('flags a train sitting beside East Point for minutes (1812 on launch day)', () => {
    const t = pollSeries('1812', 'red', Array(steps).fill([33.6773796, -84.4403915]));
    expect(t.parked).toBe(true);
    expect(t.missing).toBe(false);
  });

  it('does not flag a train that is moving', () => {
    const positions = Array.from({ length: steps }, (_, i) => [33.65 + i * 0.004, -84.445]);
    expect(pollSeries('220', 'gold', positions).parked).toBe(false);
  });

  it('does not flag a short station stop', () => {
    const t = pollSeries('220', 'gold', Array(3).fill([33.6773796, -84.4403915]));
    expect(t.parked).toBe(false);
  });

  it('does not flag a layover at a terminal', () => {
    // North Springs, where 228 waited before heading back to Airport.
    const t = pollSeries('228', 'red', Array(steps).fill([33.9451294, -84.3566437]));
    expect(t.parked).toBe(false);
  });

  it('clears the flag once the train moves', () => {
    const still = Array(steps).fill([33.6773796, -84.4403915]);
    const t = pollSeries('1812', 'red', [...still, [33.69, -84.435]]);
    expect(t.parked).toBe(false);
  });

  it('sorts live trains before not-moving ones', () => {
    const list = mergeWithLastSeen(
      [
        {
          id: 'a',
          label: 'A',
          line: 'blue',
          lat: 0,
          lon: 0,
          updatedAt: NOW,
          stillSince: NOW - STILL_FLAG_MS,
          stillLat: 33.6774,
          stillLon: -84.4404,
        },
      ],
      [
        { id: 'a', label: 'A', line: 'blue', lat: 33.6774, lon: -84.4404, updatedAt: NOW },
        { id: 'b', label: 'B', line: 'red', lat: 33.7, lon: -84.43, updatedAt: NOW },
      ],
      NOW,
    );
    expect(list.map((t) => [t.id, t.parked])).toEqual([
      ['b', false],
      ['a', true],
    ]);
  });
});
