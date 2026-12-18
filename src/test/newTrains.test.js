import { describe, expect, it, vi } from 'vitest';
import { buildMultiLineMap } from '../lib/lineMap.js';
import {
  carsOf,
  DROP_AFTER_MS,
  describeLocation,
  fetchNewTrains,
  formatAge,
  hasNewCar,
  LAST_SEEN_MS,
  mergeWithLastSeen,
  NEW_CARS_MEMORY_MS,
  nearestStation,
  parseNewTrains,
  rememberNewCarRuns,
  STILL_FLAG_MS,
} from '../lib/newTrains.js';

const NOW = Date.parse('2026-12-15T12:54:30-05:00');
const at = (secondsAgo) => new Date(NOW - secondsAgo * 1000).toISOString();

function veh(vehicleId, routeId, lat, lon, secondsAgo, consist) {
  return { vehicleId, routeId, tripId: 'T', lat, lon, eventTime: at(secondsAgo), consist };
}

// Shaped like MARTA's vehicle server on 2026-12-15 (route ids 30149 Blue,
// 30150 Gold, 30151 Green, 30152 Red). Old cars are 1xx–7xx; new are 10xx.
const VEHICLES = {
  data: {
    vehiclePositions: [
      veh('102', '30149', 33.7548, -84.4396, 10, ['604', '603', '644', '643']), // old, Blue
      veh('116', '30149', 33.7785, -84.2721, 10, null), // no cars: not shown
      veh('306', '30150', 33.8603, -84.3393, 13, null), // no cars: not shown
      veh('331', '30150', 33.7, -84.42, 20, ['1033', '1036']), // new cars: confirmed
      veh('201', '30151', 33.7566, -84.4026, 1, null), // Green, no cars: excluded
      veh('406', '30152', 33.7543, -84.3912, 21, ['1024', '1021']), // new cars, Red
      veh('403', '30152', 33.9439, -84.3573, 3 * 3600, null), // stale (hours old)
      veh('2303', '29140', 33.75, -84.39, 10, null), // a bus
    ],
  },
};

const OTP = {
  data: {
    routes: [
      {
        gtfsId: 'MARTA:30152',
        shortName: 'Red',
        patterns: [
          {
            vehiclePositions: [
              {
                vehicleId: 'MARTA:406',
                stopRelationship: { status: 'IN_TRANSIT_TO', stop: { name: 'Garnett Station' } },
                trip: { tripHeadsign: 'Airport' },
              },
            ],
          },
        ],
      },
      { gtfsId: 'MARTA:30150', shortName: 'Gold', patterns: [] },
      { gtfsId: 'MARTA:30149', shortName: 'Blue', patterns: [] },
      { gtfsId: 'MARTA:30151', shortName: 'Green', patterns: [] },
    ],
  },
};

describe('hasNewCar', () => {
  it('spots a 1000-series car among the cars', () => {
    expect(hasNewCar(['1033', '1036'])).toBe(true);
    expect(hasNewCar(['1028', '1027', '620', '619'])).toBe(true);
    expect(hasNewCar(['604', '603', '644', '643'])).toBe(false);
    expect(hasNewCar([])).toBe(false);
  });

  it('reads car numbers defensively', () => {
    expect(carsOf(null)).toEqual([]);
    expect(carsOf([' 1033 ', '', 1036])).toEqual(['1033', '1036']);
  });
});

describe('parseNewTrains', () => {
  it('keeps only trains listing a new car', () => {
    const trains = parseNewTrains(VEHICLES, OTP, NOW);
    expect(trains.map((t) => [t.id, t.line])).toEqual([
      ['331', 'gold'],
      ['406', 'red'],
    ]);
    expect(trains[0].cars).toEqual(['1033', '1036']);
  });

  it('adds destination and next stop from the map backend', () => {
    const red = parseNewTrains(VEHICLES, OTP, NOW).find((t) => t.id === '406');
    expect(red).toMatchObject({ headsign: 'Airport', nextStop: 'Garnett', sharedTrunk: true });
  });

  it('still works without the map backend, using run numbers for the line', () => {
    const trains = parseNewTrains(VEHICLES, null, NOW);
    expect(trains.map((t) => [t.id, t.line])).toEqual([
      ['331', 'gold'],
      ['406', 'red'],
    ]);
    expect(trains.every((t) => t.headsign === null)).toBe(true);
  });

  it('drops stale positions and marks old ones', () => {
    const json = {
      data: {
        vehiclePositions: [
          veh('116', '30149', 33.77, -84.27, DROP_AFTER_MS / 1000 + 5, ['1025']),
          veh('117', '30149', 33.77, -84.27, 180, ['1028']),
        ],
      },
    };
    const trains = parseNewTrains(json, null, NOW);
    expect(trains.map((t) => t.id)).toEqual(['117']);
    expect(trains[0].stale).toBe(true);
  });

  it('skips malformed vehicles', () => {
    const json = {
      data: {
        vehiclePositions: [
          { vehicleId: '116', routeId: '30149', lat: null, lon: -84.27, eventTime: at(5) },
          { vehicleId: '117', routeId: '30149', lat: 33.77, lon: -84.27, eventTime: 'bad' },
          { vehicleId: 'abc', routeId: '30149', lat: 33.77, lon: -84.27, eventTime: at(5) },
          null,
        ],
      },
    };
    expect(parseNewTrains(json, null, NOW)).toEqual([]);
  });

  it('shows a train listed under two run numbers once', () => {
    const json = {
      data: {
        vehiclePositions: [
          veh('108', '30149', 33.7545, -84.4695, 110, ['1032', '1029']), // at Holmes, older
          veh('109', '30149', 33.7566, -84.4025, 5, ['1029', '1032']), // running
        ],
      },
    };
    expect(parseNewTrains(json, null, NOW).map((t) => t.id)).toEqual(['109']);
  });

  it('prefers a run listing the cars over one only remembered', () => {
    const seen = rememberNewCarRuns(
      new Map(),
      { data: { vehiclePositions: [veh('410', '30152', 33.9, -84.35, 10, ['1024', '1021'])] } },
      NOW - 10 * 60_000,
    );
    const json = {
      data: {
        vehiclePositions: [
          veh('410', '30152', 33.746, -84.398, 2, null), // blank, remembered
          veh('404', '30152', 33.816, -84.373, 20, ['1024', '1021']), // listing now
        ],
      },
    };
    expect(parseNewTrains(json, null, NOW, seen).map((t) => t.id)).toEqual(['404']);
  });

  it('keeps a confirmed run while its car list is blank', () => {
    const blank = { data: { vehiclePositions: [veh('410', '30152', 33.64, -84.45, 10, null)] } };
    const newCars = {
      data: { vehiclePositions: [veh('410', '30152', 33.64, -84.45, 10, ['1024', '1021'])] },
    };
    const seen = rememberNewCarRuns(new Map(), newCars, NOW - 20 * 60_000);
    rememberNewCarRuns(seen, blank, NOW);
    const [train] = parseNewTrains(blank, null, NOW, seen);
    expect(train).toMatchObject({ id: '410', cars: ['1024', '1021'] });
    expect(train.carsReportedAt).toBe(NOW - 20 * 60_000);
    // Blank with no history: not shown.
    expect(parseNewTrains(blank, null, NOW)).toEqual([]);
  });

  it('drops a remembered run once it lists old cars or the memory expires', () => {
    const newCars = {
      data: { vehiclePositions: [veh('305', '30150', 33.8, -84.37, 10, ['1020', '1017'])] },
    };
    const oldCars = {
      data: { vehiclePositions: [veh('305', '30150', 33.8, -84.37, 10, ['116', '115'])] },
    };
    const seen = rememberNewCarRuns(new Map(), newCars, NOW);
    rememberNewCarRuns(seen, oldCars, NOW);
    expect(seen.has('305')).toBe(false);
    expect(parseNewTrains(oldCars, null, NOW, seen)).toEqual([]);

    rememberNewCarRuns(seen, newCars, NOW);
    const later = NOW + NEW_CARS_MEMORY_MS + 1;
    rememberNewCarRuns(seen, { data: { vehiclePositions: [] } }, later);
    expect(seen.has('305')).toBe(false);
  });

  it('throws on an error response', () => {
    expect(() => parseNewTrains({ errors: [{ message: 'boom' }] }, null, NOW)).toThrow(/boom/);
    expect(() => parseNewTrains(null, null, NOW)).toThrow();
  });
});

describe('fetchNewTrains', () => {
  it('queries both endpoints and merges them', async () => {
    const fetchMock = vi.fn(async (url) => ({
      ok: true,
      json: async () => (String(url).includes('vehserver') ? VEHICLES : OTP),
    }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const trains = await fetchNewTrains({ now: NOW });
      expect(trains).toHaveLength(2);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(trains.find((t) => t.id === '406').headsign).toBe('Airport');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('survives a map backend failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url) =>
        String(url).includes('vehserver')
          ? { ok: true, json: async () => VEHICLES }
          : { ok: false, status: 503 },
      ),
    );
    try {
      const trains = await fetchNewTrains({ now: NOW });
      expect(trains).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('throws when the vehicle server fails', async () => {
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
