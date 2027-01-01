/**
 * Scheduling helpers. The browser shows a wall-clock date and time in a zone the
 * user picked; the API only ever stores the absolute instant, so a post lands at
 * the time the user meant even if their laptop is in another zone.
 */

export const TIME_ZONES: string[] = (() => {
  const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
  const list = intl.supportedValuesOf?.('timeZone');
  return list && list.length > 0 ? list : ['UTC'];
})();

export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** Minutes the zone is ahead of UTC at that instant. */
export function zoneOffsetMinutes(date: Date, timeZone: string): number {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = formatter.formatToParts(date);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? '0');
  const asUtc = Date.UTC(
    value('year'),
    value('month') - 1,
    value('day'),
    value('hour') % 24,
    value('minute'),
    value('second'),
  );
  return (asUtc - date.getTime()) / 60_000;
}

/**
 * Turns "2027-03-04" + "09:30" in `timeZone` into the matching instant. Two
 * passes so a time that falls inside a DST switch still resolves correctly.
 */
export function zonedDateTimeToInstant(date: string, time: string, timeZone: string): Date | null {
  const dateParts = date.split('-').map(Number);
  const timeParts = time.split(':').map(Number);
  const [year, month, day] = dateParts;
  const [hour, minute] = timeParts;
  if (!year || !month || !day || hour === undefined || minute === undefined) return null;

  const wallClock = Date.UTC(year, month - 1, day, hour, minute);
  const firstOffset = zoneOffsetMinutes(new Date(wallClock), timeZone);
  const candidate = new Date(wallClock - firstOffset * 60_000);
  const secondOffset = zoneOffsetMinutes(candidate, timeZone);
  return secondOffset === firstOffset
    ? candidate
    : new Date(wallClock - secondOffset * 60_000);
}

/** Today's date in the zone, as the `yyyy-mm-dd` an `<input type="date">` wants. */
export function todayInZone(timeZone: string): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(new Date());
}

export function formatInZone(instant: string, timeZone: string | null | undefined): string {
  const date = new Date(instant);
  if (Number.isNaN(date.getTime())) return instant;
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
      ...(timeZone ? { timeZone } : {}),
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}
