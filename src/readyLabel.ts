const DAY_MS = 24 * 60 * 60 * 1000;

function startOfDay(date: Date): number {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime();
}

export function readyLabel(
  readyAt: string | number | Date,
  now = new Date(),
): string {
  const ready = new Date(readyAt);
  const days = Math.round((startOfDay(ready) - startOfDay(now)) / DAY_MS);
  const relative =
    days <= 0 ? "today" : days === 1 ? "in 1 day" : `in ${days} days`;
  return `Ready on ${ready.toLocaleDateString()} (${relative})`;
}
