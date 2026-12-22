// Display helpers. All times are shown in the event's timezone, not the viewer's.

const MIN = 60_000;

const cache = new Map<string, Intl.DateTimeFormat>();
function fmt(timezone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = timezone + JSON.stringify(options);
  let f = cache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, ...options });
    cache.set(key, f);
  }
  return f;
}

export const toMs = (iso: string) => Date.parse(iso);
export const endMs = (iso: string, durationMin: number) => Date.parse(iso) + durationMin * MIN;

/** 14:05 */
export function clock(ms: number, timezone: string): string {
  return fmt(timezone, { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms));
}

/** Wed 23 Dec */
export function day(ms: number, timezone: string): string {
  return fmt(timezone, { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(ms));
}

/** 14:05–15:05 */
export function range(startMs: number, endMsValue: number, timezone: string): string {
  return `${clock(startMs, timezone)}–${clock(endMsValue, timezone)}`;
}

/** Minutes past the hour of this instant in the given timezone (handles +05:30 zones). */
export function localMinute(ms: number, timezone: string): number {
  return Number(fmt(timezone, { minute: '2-digit' }).format(new Date(ms)));
}

export function localHour(ms: number, timezone: string): number {
  return Number(fmt(timezone, { hour: '2-digit', hour12: false }).format(new Date(ms))) % 24;
}

export function minutesText(min: number): string {
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

export function viewerTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}
