import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildWrapped,
  cancellations,
  offRailEpisodes,
  thanksgivingSpeed,
  unitDays,
} from '../../scripts/generate-wrapped.js';

const at = (iso) => Date.parse(`${iso}-05:00`);

function incident(id, { ts, mode = 'rail', routes = ['red'], text = '', headline, status }) {
  const lifecycle = { first_seen_ts: ts, resolved_ts: ts + 3600_000, duration_ms: 3600_000 };
  return {
    id,
    mode,
    routes,
    lifecycle,
    status,
    official_alert: {
      id: `a-${id}`,
      headline: headline ?? 'Red Line delays',
      description: text,
      lifecycle,
    },
    detections: [],
  };
}

const cancelled = (id, ts, origin) =>
  incident(id, {
    ts,
    status: { type: 'cancellation', scheduled_departure_ts: ts + 319, origin, line: 'Red' },
  });

describe('generate-wrapped', () => {
  it('counts a reposted cancellation once, across origin spellings', () => {
    const ts = at('2026-12-01T06:00:00');
    const out = cancellations([
      cancelled('1', ts, 'Airport'),
      { ...cancelled('2', ts, 'AIrport') },
      cancelled('3', ts + 3600_000, 'Dorville'),
    ]);
    expect(out.map((c) => c.origin)).toEqual(['Airport', 'Doraville']);
  });

  it('leaves amenity, planned and all-clear messages out of off-rail episodes', () => {
    const alert = (text) => ({ mode: 'general', ts: at('2026-12-01T06:00:00'), text });
    const episodes = offRailEpisodes([
      alert('Elevator 1 is out of service. Use mobility shuttle bus to West End.'),
      alert('On Sunday, Dec. 13 no trains will service Lindbergh Center. Bus shuttle service.'),
      alert('Update: Bus Bridge terminated.'),
      alert('Bus bridge in effect at King Memorial.'),
    ]);
    expect(episodes).toHaveLength(1);
    expect(episodes[0].alerts).toHaveLength(1);
  });

  it('compares Thanksgiving with the other Thursdays only', () => {
    const day = (date, mph) => ({ date, mph });
    const days = [
      day('2026-11-05', 16),
      day('2026-11-12', 15),
      day('2026-11-19', 17),
      day('2026-11-26', 18),
      day('2026-11-29', 19),
    ];
    expect(thanksgivingSpeed(days)).toMatchObject({ typical: 16, pct: 13, fastest: false });
    expect(thanksgivingSpeed(days.slice(2))).toBeNull();
  });

  it('counts days listed out, not re-issued alerts', () => {
    const outage = (day, label) => ({
      station: { slug: 'airport-station', name: 'Airport' },
      unit_type: 'elevator',
      unit_label: label,
      lifecycle: {
        first_seen_ts: at(`${day}T05:00:00`),
        restored_ts: at(`${day}T23:00:00`),
      },
    });
    const [unit, ...rest] = unitDays(
      [
        outage('2026-12-01', '1 (platform to concourse)'),
        outage('2026-12-01', '1 (Platform to Concourse)'),
        outage('2026-12-02', '1 (platform to concourse)'),
      ],
      at('2026-11-01T00:00:00'),
      at('2026-12-31T00:00:00'),
    );
    expect(rest).toEqual([]);
    expect(unit.days.size).toBe(2);
  });

  it('keeps cancellations and detours out of delay incidents, and drops other years', () => {
    const ts = at('2026-12-01T06:00:00');
    const out = buildWrapped({
      alerts: {
        generated_at: ts + 86_400_000,
        incidents: [
          incident('delay', { ts }),
          cancelled('cancel', ts, 'Airport'),
          incident('detour', {
            ts,
            mode: 'bus',
            routes: ['15'],
            headline: 'Route 15 detour',
            status: { type: 'detour' },
          }),
          incident('next-year', { ts: at('2027-01-02T06:00:00') }),
        ],
      },
      accessibility: { outages: [] },
      positions: null,
      now: ts,
    });
    const red = out.lines.find((l) => l.key === 'red');
    expect(red.facts).toContainEqual({ label: 'Rail delay incidents', value: '1' });
    expect(red.facts).toContainEqual({ label: 'Departures announced cancelled', value: '1' });
    expect(out.lines.find((l) => l.key === '15').monthly).toEqual([{ month: '2026-12', count: 0 }]);
    expect(out.coverage).toMatchObject({ from: '2026-12-01', to: '2026-12-01' });
    expect(out.sections.map((s) => s.id)).not.toContain('service');
    for (const s of out.share) expect(s.text.length).toBeLessThanOrEqual(270);
  });
});

// A figure is shown large once: as the stat, or in the headline, never both.
const figures = (text) => (text.match(/\d[\d,]*(\.\d+)?/g) ?? []).map((n) => n.replaceAll(',', ''));

describe('the published atlanta data', () => {
  const data = JSON.parse(readFileSync('public/data/wrapped-2026.json', 'utf8'));
  const stories = data.sections.flatMap((s) => s.stories);

  it('never repeats a stat value in its headline', () => {
    const repeats = stories.filter((story) =>
      figures(story.stat?.value ?? '').some((n) => figures(story.headline).includes(n)),
    );
    expect(repeats.map((s) => s.id)).toEqual([]);
  });

  it('has an intro and then 3 to 7 posts per mode, from that mode’s own section', () => {
    expect([...new Set(data.share.map((s) => s.mode))].sort()).toEqual(['bus', 'train']);
    for (const mode of ['bus', 'train']) {
      const thread = data.share.filter((s) => s.mode === mode);
      expect(thread[0].story_id).toBe('intro');
      expect(thread.length).toBeGreaterThanOrEqual(4);
      expect(thread.length).toBeLessThanOrEqual(8);
      const own = data.sections.find((s) => s.id === mode).stories.map((s) => s.id);
      for (const post of thread) {
        expect([...own, 'intro']).toContain(post.story_id);
        expect(post.text.length).toBeLessThanOrEqual(270);
      }
    }
  });
});
