import { expect, test } from "bun:test";
import { renderPatch } from "./patch";

test("a patch shows its hidden characters", () => {
  const lines: string[] = [];
  const pre = { createDiv: ({ text }: { text: string }) => lines.push(text) };
  const parent = { createEl: () => pre } as unknown as HTMLElement;
  renderPatch(parent, "+a\u202eb\n c");
  expect(lines).toEqual(["+a<U+202E>b", " c"]);
});
