export const planningZone = 'Europe/Prague';
const calendar = new Intl.DateTimeFormat('sv-SE', {
  timeZone: planningZone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export const planningLocalTime = (instant: number) => calendar.format(instant).replace(' ', 'T');
export const planningDate = (instant = Date.now()) => planningLocalTime(instant).slice(0, 10);

export function shiftPlanningDate(day: string, days: number) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function parsePlanningTime(local: string) {
  const wallTime = Date.parse(`${local}Z`);
  if (!Number.isFinite(wallTime)) return null;
  const offsets = [wallTime - 86400000, wallTime + 86400000].map(
    (instant) => Date.parse(`${planningLocalTime(instant)}Z`) - instant,
  );
  // During the autumn clock change, use the first occurrence of an ambiguous time.
  const matches = offsets
    .map((offset) => wallTime - offset)
    .filter((instant) => planningLocalTime(instant) === local);
  return matches.length ? Math.min(...matches) : null;
}

export function planningDayWindow(day: string) {
  return {
    start: parsePlanningTime(`${day}T00:00`)!,
    end: parsePlanningTime(`${shiftPlanningDate(day, 1)}T00:00`)!,
  };
}
