import { describe, expect, test } from "bun:test";
import { installAll } from "./installAll";

const item = (name: string) => ({ id: name, name });

describe("installAll", () => {
  test("installs one after another and reports where it is", async () => {
    const order: string[] = [];
    const progress: string[] = [];
    const result = await installAll(
      [item("a"), item("b")],
      async (p) => {
        order.push(p.id);
        return true;
      },
      (p, done, total) => progress.push(`${p.name} ${done}/${total}`),
    );
    expect(order).toEqual(["a", "b"]);
    expect(progress).toEqual(["a 0/2", "b 1/2"]);
    expect(result).toEqual({ installed: ["a", "b"], held: [], failed: [] });
  });

  test("keeps going after a plugin is held or fails", async () => {
    const result = await installAll(
      [item("a"), item("b"), item("c")],
      async (p) => {
        if (p.id === "a") return false;
        if (p.id === "b") throw new Error("boom");
        return true;
      },
    );
    expect(result).toEqual({
      installed: ["c"],
      held: ["a"],
      failed: ["b (boom)"],
    });
  });
});
