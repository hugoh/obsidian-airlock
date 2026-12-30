const DAY_MS = 24 * 60 * 60 * 1000;

function startOfDay(date: Date): number {
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  ).getTime();
}

/** The date and time are written as is usual in `locale`: by default, the one Obsidian runs in. */
export function readyLabel(
  readyAt: string | number | Date,
  now = new Date(),
  locale?: string,
): string {
  const ready = new Date(readyAt);
  if (ready <= now) return "Old enough now, waiting for the next check";
  const days = Math.round((startOfDay(ready) - startOfDay(now)) / DAY_MS);
  if (days > 1) {
    return `Ready on ${ready.toLocaleDateString(locale)} (in ${days} days)`;
  }
  const time = ready.toLocaleTimeString(locale, {
    hour: "numeric",
    minute: "2-digit",
  });
  return `Ready ${days === 0 ? "today" : "tomorrow"} at ${time}`;
}
