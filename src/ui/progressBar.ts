import { type Progress, progressLabel } from "../progress";

export type TimedProgress = Progress & { startedAt: number };

export function renderProgress(parent: HTMLElement, progress: TimedProgress) {
  const bar = parent.createDiv({ cls: "airlock-progress" });
  bar.createEl("progress", {
    attr: { max: String(progress.total), value: String(progress.done) },
  });
  bar.appendText(" ");
  bar.createSpan({
    text: progressLabel(progress, Date.now() - progress.startedAt),
  });
}
