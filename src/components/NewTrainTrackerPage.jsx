import { useEffect, useMemo } from 'react';
import { useDarkMode } from '../hooks/useDarkMode.js';
import { useNewTrains } from '../hooks/useNewTrains.js';
import { useNow } from '../hooks/useNow.js';
import { topLevelTrail } from '../lib/breadcrumbs.js';
import { hexToRgba } from '../lib/format.js';
import { buildMultiLineMap } from '../lib/lineMap.js';
import { describeLocation, formatAge, STALE_AFTER_MS } from '../lib/newTrains.js';
import { displayStationName } from '../lib/stations.js';
import { projectCorridors } from '../lib/trackerGeometry.js';
import { layoutTrackerLabels } from '../lib/trackerMapLayout.js';
import { TRAIN_LINES } from '../lib/trainLines.js';
import Breadcrumb from './Breadcrumb.jsx';
import { MapScroller } from './EventMap.jsx';
import Footer from './Footer.jsx';
import Header from './Header.jsx';
import LinePill from './LinePill.jsx';

// /newtraintracker: where MARTA's new CQ400 trains are right now, so riders can
// go catch one. Live from MARTA's own tracker backend in the browser (see
// lib/newTrains.js for why, and how a new train is recognized).

const RAIL_LINES = ['red', 'gold', 'blue', 'green'];
const CARD = 'bg-white dark:bg-gh-surface rounded-lg border border-slate-200 dark:border-gh-border';
const LINK = 'text-blue-500 hover:text-blue-400 hover:underline';

export default function NewTrainTrackerPage() {
  const [dark, toggleDark] = useDarkMode();
  const { trains, error, checkedAt, loading, refresh } = useNewTrains();
  const now = useNow(5_000);

  useEffect(() => {
    document.title = 'New Train Tracker · Atlanta Transit Alerts';
    return () => {
      document.title = 'Atlanta Transit Alerts';
    };
  }, []);

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-gh-canvas flex flex-col">
      <Header
        generatedAt={null}
        dark={dark}
        onToggleDark={toggleDark}
        onResetFilters={() => {
          window.location.href = '/';
        }}
        alerts={null}
        observations={null}
      />
      <main id="main" tabIndex={-1} className="max-w-4xl mx-auto px-4 py-6 space-y-4 w-full flex-1">
        <div>
          <Breadcrumb items={topLevelTrail('New train tracker')} className="mb-3" />
          <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">
            New train tracker
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
            MARTA's new CQ400 trains went into service on December 15, 2026. This map shows where
            they are right now.
          </p>
        </div>

        <aside
          role="note"
          className="rounded-lg border border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/30 px-4 py-3 text-sm text-amber-900 dark:text-amber-200"
        >
          <strong className="font-semibold">Unofficial.</strong> New trains are identified from
          MARTA's live data, not an official list. Confirm the train when it arrives.
        </aside>

        <StatusBar
          trains={trains}
          error={error}
          checkedAt={checkedAt}
          loading={loading}
          now={now}
          onRefresh={refresh}
        />

        <TrackerMap trains={trains ?? []} now={now} />

        <TrainList trains={trains} now={now} />

        <section className={`${CARD} p-5 text-sm text-slate-600 dark:text-slate-300 space-y-2`}>
          <h2 className="font-semibold text-slate-700 dark:text-slate-200">How this works</h2>
          <p>
            Positions come from the backend of{' '}
            <a
              className={LINK}
              href="https://tracker.itsmarta.com/"
              target="_blank"
              rel="noopener noreferrer"
            >
              MARTA's live train map
            </a>
            , checked every 15 seconds while this page is open. MARTA reports the car numbers in
            most trains, and the new cars are numbered in the 1000s (the old fleet is 100–700s).
          </p>
          <p>
            A train with a 1000-series car is <strong>confirmed</strong>, and its card lists the car
            numbers so you can check them on the train. MARTA hasn't been reporting car numbers for
            every new train, so a Red, Gold, or Blue train with no car numbers at all is shown as{' '}
            <strong>unconfirmed</strong>: it's likely new, but could be an old train with missing
            data. The train number is the run number MARTA's own tracker shows.
          </p>
          <p>
            This is unofficial and not affiliated with MARTA. A new train can stop reporting, or be
            taken out of service, at any time. Positions can lag by up to a minute, so give yourself
            a little margin.
          </p>
        </section>
      </main>
      <Footer />
    </div>
  );
}

function StatusBar({ trains, error, checkedAt, loading, now, onRefresh }) {
  const live = trains?.filter((t) => !t.missing && !t.parked).length ?? 0;
  const missing = trains?.filter((t) => t.missing).length ?? 0;
  const parked = trains?.filter((t) => t.parked && !t.missing).length ?? 0;
  const confirmed =
    trains?.filter((t) => !t.missing && !t.parked && t.confidence === 'confirmed').length ?? 0;
  let summary;
  if (trains == null) summary = error ? 'Could not load the tracker' : 'Looking for new trains…';
  else if (live === 0) summary = 'No new trains reporting right now';
  else summary = `${live} new train${live === 1 ? '' : 's'} reporting live`;

  return (
    <div
      className={`${CARD} px-4 py-3 flex flex-wrap items-center gap-x-4 gap-y-2`}
      aria-live="polite"
    >
      <span className="inline-flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
        <span
          aria-hidden="true"
          className={`inline-block w-2.5 h-2.5 rounded-full ${
            error ? 'bg-amber-500' : 'bg-emerald-500 motion-safe:animate-pulse'
          }`}
        />
        {summary}
      </span>
      {live > 0 && (
        <span className="text-xs text-slate-500 dark:text-slate-400">
          {confirmed === live
            ? 'All confirmed by car number'
            : `${confirmed} confirmed by car number, ${live - confirmed} unconfirmed`}
        </span>
      )}
      {parked > 0 && (
        <span className="text-xs text-slate-500 dark:text-slate-400">+ {parked} not moving</span>
      )}
      {missing > 0 && (
        <span className="text-xs text-slate-500 dark:text-slate-400">
          + {missing} seen recently, not reporting now
        </span>
      )}
      {checkedAt != null && (
        <span className="text-xs text-slate-500 dark:text-slate-400">
          Checked {formatAge(now - checkedAt)}
        </span>
      )}
      {error && trains != null && (
        <span className="text-xs text-amber-700 dark:text-amber-400">
          Couldn't refresh ({error}). Showing the last positions.
        </span>
      )}
      <button
        type="button"
        onClick={onRefresh}
        disabled={loading}
        className="ml-auto text-xs font-medium px-3 py-1 rounded-full bg-slate-100 dark:bg-gh-subtle text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-gh-border disabled:opacity-50 transition-colors"
      >
        {loading ? 'Refreshing…' : 'Refresh'}
      </button>
    </div>
  );
}

// The downtown core: too dense to label at system scale, so it gets a zoomed
// inset. Raw names as they appear in trainStations.json.
const DOWNTOWN_STATIONS = [
  'ASHBY Station',
  'VINE CITY Station',
  'SEC DISTRICT Station',
  'FIVE POINTS Station',
  'GARNETT Station',
  'GEORGIA STATE Station',
  'KING MEMORIAL Station',
  'PEACHTREE CENTER Station',
  'CIVIC CENTER Station',
];
const DOWNTOWN_SET = new Set(DOWNTOWN_STATIONS);

function TrackerMap({ trains, now }) {
  const system = useMemo(
    () => buildMultiLineMap(RAIL_LINES, { maxWidth: 720, maxHeight: 640 }),
    [],
  );
  const downtown = useMemo(
    () =>
      buildMultiLineMap(RAIL_LINES, {
        maxWidth: 720,
        maxHeight: 340,
        cropToStationNames: DOWNTOWN_STATIONS,
      }),
    [],
  );
  if (!system) return null;

  // Where the inset sits on the system map: the downtown stations' bounding box,
  // padded a little.
  const dt = system.stations.filter((s) => DOWNTOWN_SET.has(s.name));
  const downtownRect =
    dt.length > 0
      ? {
          x: Math.min(...dt.map((s) => s.x)) - 8,
          y: Math.min(...dt.map((s) => s.y)) - 8,
          width: Math.max(...dt.map((s) => s.x)) - Math.min(...dt.map((s) => s.x)) + 16,
          height: Math.max(...dt.map((s) => s.y)) - Math.min(...dt.map((s) => s.y)) + 16,
        }
      : null;
  const centerX =
    trains.length > 0
      ? trains.reduce((sum, t) => sum + system.project(t.lat, t.lon).x, 0) / trains.length
      : system.width / 2;

  return (
    <section className={`${CARD} p-4 space-y-4`}>
      <div className="flex flex-wrap items-center gap-1.5">
        {system.tracksByLine.map((t) => (
          <span
            key={t.key}
            className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold whitespace-nowrap"
            style={{ backgroundColor: t.color, color: TRAIN_LINES[t.key]?.textColor ?? '#fff' }}
          >
            {t.label}
          </span>
        ))}
        <span className="text-xs text-slate-500 dark:text-slate-400 ml-1">
          Big dots are new trains; a dashed ring means unconfirmed. A dashed line points to the
          nearest station.
        </span>
      </div>
      {/* On a phone the full system is too small to read, so the map keeps a
          minimum width and scrolls sideways, starting centered on the trains. */}
      <MapScroller
        mapWidth={system.width}
        affectedCenterX={centerX}
        affectedKey={trains.map((t) => t.id).join('|')}
      >
        <div
          className="mx-auto"
          style={{
            minWidth: Math.min(system.width, 600),
            maxWidth: system.width * 1.5,
            width: '100%',
          }}
        >
          <RailMapSvg
            map={system}
            trains={trains}
            now={now}
            labelFilter={(s) => !DOWNTOWN_SET.has(s.name)}
            spacing={3.5}
            ariaLabel={`Map of MARTA rail with ${trains.length} new train${
              trains.length === 1 ? '' : 's'
            }`}
            overlay={
              downtownRect && (
                <g pointerEvents="none">
                  <rect
                    {...downtownRect}
                    rx={6}
                    fill="none"
                    stroke="#94a3b8"
                    strokeWidth={1.2}
                    strokeDasharray="4 3"
                  />
                  <text
                    x={downtownRect.x + downtownRect.width + 4}
                    y={downtownRect.y + downtownRect.height + 10}
                    fontSize={10}
                    fontStyle="italic"
                    fill="#94a3b8"
                  >
                    Downtown (below)
                  </text>
                </g>
              )
            }
          />
        </div>
      </MapScroller>
      {downtown && (
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
            Downtown
          </h3>
          <div className="rounded-md border border-dashed border-slate-300 dark:border-gh-border overflow-hidden">
            <RailMapSvg
              map={downtown}
              trains={trains}
              now={now}
              ariaLabel="Downtown Atlanta rail stations with new trains"
              spacing={5}
            />
          </div>
        </div>
      )}
    </section>
  );
}

const HALO = { stroke: 'white', strokeWidth: 3, paintOrder: 'stroke', strokeLinejoin: 'round' };

// Tracks, stations, labels, and train markers for one projected map. Shared by
// the system map and the downtown inset; anything projected outside the
// viewBox is simply clipped.
function RailMapSvg({ map, trains, now, labelFilter, ariaLabel, spacing, overlay = null }) {
  const markers = trains.map((t) => ({ ...t, ...map.project(t.lat, t.lon) }));
  const { strokes, centerlines } = useMemo(
    () => projectCorridors(map.project, spacing),
    [map, spacing],
  );
  const strokeWidth = spacing - 0.5;
  const { trainLabels, links, stationLabels } = layoutTrackerLabels({
    stations: map.stations,
    markers,
    width: map.width,
    height: map.height,
    tracks: centerlines,
    trackRadius: spacing + 1,
    labelFilter,
  });
  const linkByTrain = new Map(links.map((l) => [l.id, l]));
  // Stations to ring: linked, unless the train is drawn right on top.
  const ringColor = new Map();
  for (const m of markers) {
    const l = linkByTrain.get(m.id);
    if (l && !l.onStation) ringColor.set(l.station, TRAIN_LINES[m.line]?.color ?? '#334155');
  }

  return (
    <svg
      viewBox={`0 0 ${map.width} ${map.height}`}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label={ariaLabel}
      className="block w-full h-auto"
    >
      <title>{ariaLabel}</title>
      {strokes.map((t) => (
        <path
          key={t.key}
          d={`M${t.points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join('L')}`}
          fill="none"
          stroke={hexToRgba(t.color, 0.75)}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
      {overlay}
      {/* Train → nearest-station connectors, under the dots. */}
      {markers.map((m) => {
        const l = linkByTrain.get(m.id);
        if (!l || l.onStation) return null;
        return (
          <line
            key={`link:${m.id}`}
            x1={l.x1}
            y1={l.y1}
            x2={l.x2}
            y2={l.y2}
            stroke={TRAIN_LINES[m.line]?.color ?? '#334155'}
            strokeWidth={1.5}
            strokeDasharray="3 3"
          />
        );
      })}
      {map.stations.map((s) => {
        const ring = ringColor.get(s);
        return (
          <circle
            key={`${s.name}:${s.x}`}
            cx={s.x}
            cy={s.y}
            r={ring ? 4.5 : 2.5}
            fill={ring ? 'white' : '#94a3b8'}
            stroke={ring ?? 'none'}
            strokeWidth={ring ? 2.5 : 0}
            className={ring ? 'dark:[fill:#0d1117]' : 'dark:[fill:#64748b]'}
          >
            <title>{displayStationName(s.name)}</title>
          </circle>
        );
      })}
      {stationLabels.map((l) => (
        <text
          key={l.key}
          x={l.x}
          y={l.y}
          textAnchor={l.textAnchor}
          fontSize={l.fontSize}
          fontWeight={l.linked ? 700 : 400}
          fill={l.linked ? '#0f172a' : '#64748b'}
          {...HALO}
          className={
            l.linked
              ? 'dark:[fill:#f1f5f9] dark:[stroke:#161b22]'
              : 'dark:[fill:#94a3b8] dark:[stroke:#161b22]'
          }
          pointerEvents="none"
        >
          {l.text}
        </text>
      ))}
      {markers.map((m) => {
        const color = TRAIN_LINES[m.line]?.color ?? '#334155';
        // A train that dropped out of the feed (missing) is drawn hollow and
        // faded at its last known position; a stale one just faded.
        const stale = m.missing || m.parked || now - m.updatedAt > STALE_AFTER_MS;
        const tl = trainLabels.find((t) => t.id === m.id);
        return (
          <a
            key={m.id}
            href={`#train-${m.id}`}
            aria-label={`${m.confidence === 'confirmed' ? 'New' : 'Possible new'} train ${m.label}${
              m.missing ? ', last seen here' : m.parked ? ', not moving' : ''
            }`}
          >
            <g opacity={m.missing ? 0.55 : stale ? 0.45 : 1}>
              {!stale && (
                <circle
                  cx={m.x}
                  cy={m.y}
                  r={9}
                  fill={color}
                  opacity={0.35}
                  className="motion-safe:animate-ping"
                  style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
                />
              )}
              {m.missing ? (
                <circle
                  cx={m.x}
                  cy={m.y}
                  r={7}
                  fill="white"
                  stroke={color}
                  strokeWidth={2.5}
                  strokeDasharray="3 2"
                  className="dark:[fill:#0d1117]"
                />
              ) : (
                // Unconfirmed trains get a dashed ring; confirmed ones a solid one.
                <circle
                  cx={m.x}
                  cy={m.y}
                  r={8}
                  fill={color}
                  stroke="white"
                  strokeWidth={2.5}
                  strokeDasharray={m.confidence === 'confirmed' ? undefined : '3 2'}
                  className="dark:[stroke:#0d1117]"
                />
              )}
              {tl && (
                <text
                  x={tl.x}
                  y={tl.y}
                  textAnchor={tl.textAnchor}
                  fontSize={13}
                  fontWeight={800}
                  fill={color}
                  {...HALO}
                  className="dark:[stroke:#161b22]"
                >
                  {tl.text}
                </text>
              )}
              <title>
                {`New train ${m.label} · ${TRAIN_LINES[m.line]?.label ?? m.line} Line${
                  m.headsign ? ` to ${m.headsign}` : ''
                }`}
              </title>
            </g>
          </a>
        );
      })}
    </svg>
  );
}

function TrainList({ trains, now }) {
  if (trains == null) return null;
  if (trains.length === 0) {
    return (
      <section className={`${CARD} p-5 text-sm text-slate-600 dark:text-slate-300`}>
        None of the new trains are reporting a position right now. They may be out of service
        between runs, or MARTA's tracker may not be showing them. This page keeps checking, so leave
        it open.
      </section>
    );
  }
  return (
    <section className="grid gap-3 sm:grid-cols-2">
      {trains.map((t) => (
        <TrainCard key={t.id} train={t} now={now} />
      ))}
    </section>
  );
}

function TrainCard({ train, now }) {
  const age = now - train.updatedAt;
  const stale = !train.missing && age > STALE_AFTER_MS;
  const parked = train.parked && !train.missing;
  const location = describeLocation(train);
  const next =
    train.nextStop && train.stopStatus === 'STOPPED_AT'
      ? `Stopped at ${train.nextStop}`
      : train.nextStop
        ? `Next stop: ${train.nextStop}`
        : null;

  return (
    <article
      id={`train-${train.id}`}
      className={`${CARD} p-4 scroll-mt-4 space-y-2 ${
        train.missing || parked ? 'border-dashed opacity-75' : ''
      }`}
    >
      <div className="flex items-center gap-2">
        <LinePill kind="train" line={train.line} />
        <span className="text-xs text-slate-500 dark:text-slate-400">
          Train <span className="font-semibold tabular-nums">{train.label}</span>
        </span>
        {!train.missing && !parked && (
          <span
            className={`ml-auto text-[11px] font-semibold uppercase tracking-wide ${
              train.confidence === 'confirmed'
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            {train.confidence === 'confirmed' ? 'Confirmed new' : 'Unconfirmed'}
          </span>
        )}
        {parked && (
          <span className="ml-auto text-[11px] font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-400">
            Not moving
          </span>
        )}
        {train.missing && (
          <span className="ml-auto text-[11px] font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-400">
            Not reporting
          </span>
        )}
      </div>
      <p className="text-base font-semibold text-slate-800 dark:text-slate-100">
        {train.headsign ? `To ${train.headsign}` : 'Destination unknown'}
      </p>
      <p className="text-xs text-slate-500 dark:text-slate-400">
        {train.cars?.length > 0 ? (
          <>
            Cars{' '}
            <span className="font-semibold tabular-nums text-slate-700 dark:text-slate-200">
              {train.cars.join(' · ')}
            </span>
          </>
        ) : (
          'Car numbers not reported'
        )}
      </p>
      <ul className="text-sm text-slate-600 dark:text-slate-300 space-y-0.5">
        {train.missing ? (
          <li>
            {`Last seen ${location ? `${location.charAt(0).toLowerCase()}${location.slice(1)}, ` : ''}${formatAge(age)}.`}{' '}
            MARTA's tracker stopped reporting it; it may still be running.
          </li>
        ) : parked ? (
          <li>
            {`Hasn't moved ${location ? `from ${location.replace(/^(At|Near) /, '')} ` : ''}for ${Math.round(
              (train.updatedAt - train.stillSince) / 60_000,
            )} min. It may be parked or out of service.`}
          </li>
        ) : (
          <>
            {location && <li>{location}</li>}
            {next && <li>{next}</li>}
            <li className={stale ? 'text-amber-700 dark:text-amber-400' : undefined}>
              Position updated {formatAge(age)}
              {stale ? ' (may be out of date)' : ''}
            </li>
          </>
        )}
      </ul>
      {train.sharedTrunk && (
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Red and Gold trains share tracks between Airport and Lindbergh Center, and MARTA's feeds
          don't always agree on which line a new train is running as. Check the sign on the train.
        </p>
      )}
    </article>
  );
}
