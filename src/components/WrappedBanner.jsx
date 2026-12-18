import { useState } from 'react';

export const WRAPPED_BANNER_KEY = 'wrapped2026BannerDismissed';

// Private browsing and blocked storage throw, in which case the banner just
// comes back on the next visit.
function wasDismissed() {
  try {
    return window.localStorage.getItem(WRAPPED_BANNER_KEY) === '1';
  } catch {
    return false;
  }
}

export default function WrappedBanner() {
  const [dismissed, setDismissed] = useState(wasDismissed);
  if (dismissed) return null;

  const dismiss = () => {
    try {
      window.localStorage.setItem(WRAPPED_BANNER_KEY, '1');
    } catch {}
    setDismissed(true);
  };

  return (
    <aside
      aria-label="2026 Wrapped"
      className="flex items-center gap-2 rounded-lg border border-blue-200 dark:border-blue-900 bg-blue-50 dark:bg-blue-950/50 pl-4 pr-2 py-2"
    >
      <a href="/2026-wrapped" className="min-w-0 flex-1 text-sm text-slate-700 dark:text-slate-200">
        <span aria-hidden="true">🎁 </span>
        <span className="font-semibold">2026 Wrapped is here.</span>{' '}
        <span className="underline text-blue-700 dark:text-blue-300">See the year on MARTA</span>
      </a>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss 2026 Wrapped banner"
        className="shrink-0 w-9 h-9 rounded-full text-lg leading-none text-slate-500 dark:text-slate-400 hover:bg-blue-100 dark:hover:bg-blue-900"
      >
        <span aria-hidden="true">×</span>
      </button>
    </aside>
  );
}
