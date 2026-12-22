// ============================================================
// TIME FORMAT (v1.154.0) — one choice, 12-hour or 24-hour, used by every clock, bill and board.
//
// The owner: "24-hour is running — there should be an option, 24-hour or 12-hour, our own choice". It is a setting of the
// restaurant (Settings → General → Time format) and every screen that prints a time reads it HERE, so it can never again
// be 24-hour on the header clock and 12-hour on the bill.
//
//   timeCycle()        the Intl options for the choice — spread them into any toLocale*String call:
//                      new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', ...timeCycle() })
//   formatTimeOfDay()  "05:06 pm" / "17:06" for code that builds its own text (receipts, the header clock).
//
// 12-hour is the default: it is how a restaurant counter reads time, and a restaurant that never opens Settings keeps
// the look the receipts already had.
// ============================================================
import { getSettings } from './store';

export type TimeFormat = '12h' | '24h';

export const TIME_FORMAT_LABEL: Record<TimeFormat, string> = { '12h': '12-hour (05:30 pm)', '24h': '24-hour (17:30)' };

/** The restaurant's choice. Never throws — before settings load (or in a bare test) it is the default. */
export function getTimeFormat(): TimeFormat {
  try { return getSettings()?.timeFormat === '24h' ? '24h' : '12h'; } catch { return '12h'; }
}

export function is12Hour(format: TimeFormat = getTimeFormat()): boolean { return format !== '24h'; }

/**
 * Intl options that make a toLocale*String call follow the choice. `hourCycle: 'h23'` (not `hour12: false`) for 24-hour,
 * because `hour12: false` prints "24:05" for five past midnight in some engines.
 */
export function timeCycle(format: TimeFormat = getTimeFormat()): Intl.DateTimeFormatOptions {
  return format === '24h' ? { hourCycle: 'h23' } : { hour12: true };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** "05:06 pm" (12-hour) or "17:06" (24-hour); `seconds` adds ":09". An invalid date prints an em dash. */
export function formatTimeOfDay(
  value: Date | string | number | null | undefined,
  o: { seconds?: boolean; format?: TimeFormat; upper?: boolean } = {},
): string {
  if (value === null || value === undefined || value === '') return '—';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  const f = o.format ?? getTimeFormat();
  const tail = `:${pad(d.getMinutes())}${o.seconds ? `:${pad(d.getSeconds())}` : ''}`;
  if (f === '24h') return `${pad(d.getHours())}${tail}`;
  const h = d.getHours();
  const mer = h < 12 ? 'am' : 'pm';
  return `${pad(h % 12 || 12)}${tail} ${o.upper ? mer.toUpperCase() : mer}`;
}
