import { describe, expect, test } from "bun:test";
import { runPool } from "./pool";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 1));

describe("runPool", () => {
  test("returns results in item order whatever order they finish in", async () => {
    const results = await runPool([3, 1, 2], 3, async (n) => {
      for (let i = 0; i < n; i++) await tick();
      return n * 10;
    });
    expect(results).toEqual([30, 10, 20]);
  });

  test("never runs more than the limit at once", async () => {
    let running = 0;
    let peak = 0;
    await runPool([1, 2, 3, 4, 5, 6], 2, async () => {
      peak = Math.max(peak, ++running);
      await tick();
      running--;
    });
    expect(peak).toBe(2);
  });

  test("leaves the items it did not start empty once told to stop", async () => {
    let stopped = false;
    const results = await runPool(
      ["a", "b", "c", "d"],
      1,
      async (item) => {
        if (item === "b") stopped = true;
        return item;
      },
      () => stopped,
    );
    expect(results).toEqual(["a", "b", undefined, undefined]);
  });

  test("lets work already started finish after a stop", async () => {
    let stopped = false;
    const results = await runPool(
      ["a", "b", "c"],
      3,
      async (item) => {
        await tick();
        stopped = true;
        await tick();
        return item;
      },
      () => stopped,
    );
    expect(results).toEqual(["a", "b", "c"]);
  });

  test("handles no items", async () => {
    expect(await runPool([], 4, async () => 1)).toEqual([]);
  });
});
