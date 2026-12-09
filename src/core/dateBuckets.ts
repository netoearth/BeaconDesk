import type { DateBucketFilter } from './types';

export interface DateBoundaries {
  todayKey: string;
  yesterdayKey: string;
  todayStartIso: string;
  todayEndIso: string;
  yesterdayStartIso: string;
  weekStartIso: string;
}

/**
 * Computes consistent date keys (YYYY-MM-DD) and ISO UTC boundaries for a given
 * reference time and timezone offset (minutes from UTC, same sign as Date.getTimezoneOffset()).
 */
export function computeDateBoundaries(
  nowMs = Date.now(),
  tzOffsetMinutes = new Date(nowMs).getTimezoneOffset()
): DateBoundaries {
  const safeOffset = Number.isFinite(tzOffsetMinutes) ? tzOffsetMinutes : 0;
  const offsetMs = safeOffset * 60_000;
  // Shift nowMs to virtual UTC matching local wall clock
  const localWall = new Date(nowMs - offsetMs);
  const y = localWall.getUTCFullYear();
  const m = localWall.getUTCMonth();
  const d = localWall.getUTCDate();

  const localMidnightUtcMs = Date.UTC(y, m, d, 0, 0, 0, 0) + offsetMs;
  const todayStartIso = new Date(localMidnightUtcMs).toISOString();
  const todayEndIso = new Date(localMidnightUtcMs + 24 * 60 * 60 * 1000).toISOString();
  const yesterdayStartIso = new Date(localMidnightUtcMs - 24 * 60 * 60 * 1000).toISOString();
  const weekStartIso = new Date(localMidnightUtcMs - 6 * 24 * 60 * 60 * 1000).toISOString();

  const todayKey = toLocalDateKey(new Date(localMidnightUtcMs).toISOString(), safeOffset);
  const yesterdayKey = toLocalDateKey(yesterdayStartIso, safeOffset);

  return {
    todayKey,
    yesterdayKey,
    todayStartIso,
    todayEndIso,
    yesterdayStartIso,
    weekStartIso,
  };
}

export function toLocalDateKey(
  isoString: string,
  tzOffsetMinutes = new Date().getTimezoneOffset()
): string {
  const ts = Date.parse(isoString);
  if (Number.isNaN(ts)) {
    return isoString.slice(0, 10) || '1970-01-01';
  }
  const safeOffset = Number.isFinite(tzOffsetMinutes) ? tzOffsetMinutes : 0;
  const shifted = new Date(ts - safeOffset * 60_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function isExactDateFilter(filter: DateBucketFilter): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(filter);
}

export function formatDateGroupLabel(
  dateKey: string,
  todayKey: string,
  yesterdayKey: string
): string {
  if (dateKey === todayKey) return `今日 · ${dateKey}`;
  if (dateKey === yesterdayKey) return `昨日 · ${dateKey}`;
  return dateKey;
}
