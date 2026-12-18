import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WrappedBanner from '../components/WrappedBanner.jsx';
import WrappedPage from '../components/WrappedPage.jsx';
import { buildMonthGrids, fillMonths, textOn } from '../lib/wrapped.js';

const DATA = {
  schema_version: 1,
  city: 'atlanta',
  year: 2026,
  generated_at: 1,
  coverage: { from: '2026-04-26', to: '2026-12-18', notes: ['Coverage note.'] },
  sections: [
    {
      id: 'overview',
      title: 'Overview',
      stories: [
        {
          id: 'total',
          headline: 'A headline',
          blurb: 'A blurb.',
          stat: { value: '1,234', label: 'incidents' },
          chart: { type: 'bars', items: [{ label: 'Red Line', value: 3, href: '/line/red' }] },
          link: { href: '/stats', label: 'Stats' },
          caveat: 'A caveat.',
        },
        {
          id: 'cal',
          headline: 'Calendar story',
          blurb: 'b',
          chart: { type: 'calendar', days: [{ date: '2026-05-01', value: 2 }] },
        },
        {
          id: 'hours',
          headline: 'Hours story',
          blurb: 'b',
          chart: { type: 'hours', values: Array.from({ length: 24 }, (_, h) => h) },
        },
        {
          id: 'heat',
          headline: 'Heat story',
          blurb: 'b',
          chart: {
            type: 'heatmap',
            rows: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
            values: Array.from({ length: 7 }, () => Array(24).fill(1)),
          },
        },
        {
          id: 'when',
          headline: 'Timeline story',
          blurb: 'b',
          chart: {
            type: 'timeline',
            items: [{ date: '2026-06-02', label: 'An outage', href: '/day/2026-06-02' }],
          },
        },
      ],
    },
    { id: 'empty', title: 'Empty section', stories: [] },
  ],
  lines: [
    {
      key: 'red',
      name: 'Red Line',
      mode: 'train',
      color: '#C60C30',
      facts: [{ label: 'Incidents', value: '10' }],
      monthly: [{ month: '2026-05', count: 4 }],
      href: '/line/red',
    },
    {
      key: '66',
      name: '#66 Chicago',
      mode: 'bus',
      facts: [{ label: 'Incidents', value: '7' }],
      monthly: [],
      href: '/route/66',
    },
  ],
  share: [],
};

beforeEach(() => {
  window.history.replaceState(null, '', '/2026-wrapped');
  window.matchMedia ??= () => ({ matches: false });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => DATA })),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('WrappedPage', () => {
  it('renders stories, every chart type, and coverage notes', async () => {
    render(<WrappedPage />);
    expect(await screen.findByText('A headline')).toBeInTheDocument();
    expect(screen.getByText('1,234')).toBeInTheDocument();
    expect(screen.getByText('A caveat.')).toBeInTheDocument();
    expect(screen.getByText('Coverage note.')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /Calendar heatmap/ })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /Peak at 11pm with 23/ })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /Hour-of-week heatmap/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'An outage' })).toHaveAttribute(
      'href',
      '/day/2026-06-02',
    );
    expect(screen.queryByText('Empty section')).not.toBeInTheDocument();
  });

  it('switches the explorer between lines and keeps the choice in the URL', async () => {
    render(<WrappedPage />);
    await screen.findByText('A headline');
    const explorer = document.getElementById('explorer');
    expect(within(explorer).getByRole('link', { name: /Full history/ })).toHaveAttribute(
      'href',
      '/line/red',
    );
    await userEvent.selectOptions(within(explorer).getByRole('combobox'), 'bus:66');
    expect(within(explorer).getByRole('link', { name: /Full history/ })).toHaveAttribute(
      'href',
      '/route/66',
    );
    expect(window.location.search).toBe('?line=bus%3A66');
  });

  it('says so when the data cannot be loaded', async () => {
    fetch.mockResolvedValue({ ok: false, status: 404 });
    render(<WrappedPage />);
    expect(await screen.findByText(/couldn't be loaded/)).toBeInTheDocument();
  });
});

describe('wrapped helpers', () => {
  it('fills only the months between the first and last entry', () => {
    expect(
      fillMonths([
        { month: '2027-01', count: 2 },
        { month: '2026-11', count: 1 },
      ]),
    ).toEqual([
      { month: '2026-11', count: 1 },
      { month: '2026-12', count: 0 },
      { month: '2027-01', count: 2 },
    ]);
  });

  it('keeps a missing day distinct from a zero day', () => {
    const [may] = buildMonthGrids([{ date: '2026-05-01', value: 0 }]);
    const cells = may.cells.filter((c) => !c.pad);
    expect(cells).toHaveLength(31);
    expect(cells[0].value).toBe(0);
    expect(cells[1].value).toBeNull();
  });

  it('picks readable pill text', () => {
    expect(textOn('#F9E300')).toBe('#000');
    expect(textOn('#522398')).toBe('#fff');
  });
});

describe('WrappedBanner', () => {
  it('links to the page and stays dismissed', async () => {
    const store = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
    });
    const { unmount } = render(<WrappedBanner />);
    expect(screen.getByRole('link')).toHaveAttribute('href', '/2026-wrapped');
    await userEvent.click(screen.getByRole('button', { name: /Dismiss/ }));
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    unmount();
    render(<WrappedBanner />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
