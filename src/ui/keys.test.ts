import { describe, expect, test } from "bun:test";
import { keepingFocus, moveFocus } from "./keys";

function page(...keys: string[]) {
  const doc = { activeElement: null as unknown };
  const build = (names: string[]) =>
    names.map((name) => ({
      getAttribute: () => name,
      focus() {
        doc.activeElement = this;
      },
    }));
  let items = build(keys);
  const root = {
    doc,
    contains: (el: unknown) => items.includes(el as never),
    querySelectorAll: () => items,
  } as unknown as HTMLElement;
  return {
    root,
    focused: () =>
      (doc.activeElement as { getAttribute(): string } | null)?.getAttribute(),
    redraw: (...names: string[]) => {
      items = build(names);
    },
  };
}

describe("moving between items", () => {
  test("starts at the first item going down and the last going up", () => {
    const down = page("a", "b", "c");
    moveFocus(down.root, 1);
    expect(down.focused()).toBe("a");
    const up = page("a", "b", "c");
    moveFocus(up.root, -1);
    expect(up.focused()).toBe("c");
  });

  test("steps and stops at the ends", () => {
    const p = page("a", "b");
    for (const [delta, expected] of [
      [1, "a"],
      [1, "b"],
      [1, "b"],
      [-1, "a"],
      [-1, "a"],
    ] as const) {
      moveFocus(p.root, delta);
      expect(p.focused()).toBe(expected);
    }
  });

  test("does nothing on a page without items", () => {
    const p = page();
    moveFocus(p.root, 1);
    expect(p.focused()).toBeUndefined();
  });
});

describe("redrawing", () => {
  test("keeps the focus on the same item", () => {
    const p = page("a", "b");
    moveFocus(p.root, -1);
    keepingFocus(p.root, () => p.redraw("new", "a", "b"));
    expect(p.focused()).toBe("b");
  });
});
