import { lineKind } from "../review";

export function renderPatch(parent: HTMLElement, patch: string) {
  const pre = parent.createEl("pre", { cls: "airlock-diff" });
  for (const line of patch.split("\n")) {
    pre.createDiv({
      cls: `airlock-line airlock-${lineKind(line)}`,
      text: line || " ",
    });
  }
}
