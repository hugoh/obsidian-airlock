export interface Progress {
  done: number;
  total: number;
}

const MIN_DONE_FOR_ESTIMATE = 3;

export function progressLabel(
  { done, total }: Progress,
  elapsedMs: number,
): string {
  const label = `Checking ${done} of ${total}`;
  if (done < MIN_DONE_FOR_ESTIMATE || done >= total) return label;
  const seconds = Math.max(
    5,
    Math.ceil(((elapsedMs / done) * (total - done)) / 5000) * 5,
  );
  const left = seconds < 60 ? `${seconds}s` : `${Math.round(seconds / 60)} min`;
  return `${label} · about ${left} left`;
}
