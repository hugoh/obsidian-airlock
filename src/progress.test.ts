import { describe, expect, test } from "bun:test";
import { progressLabel } from "./progress";

describe("progressLabel", () => {
  test.each<[string, number, number, number, string]>([
    [
      "no estimate before enough plugins are done",
      1,
      40,
      5_000,
      "Checking 1 of 40",
    ],
    [
      "estimates from the average time per plugin",
      10,
      40,
      20_000,
      "Checking 10 of 40 · about 1 min left",
    ],
    [
      "seconds when under a minute",
      30,
      40,
      30_000,
      "Checking 30 of 40 · about 10s left",
    ],
    ["rounds seconds up to 5", 3, 5, 7_000, "Checking 3 of 5 · about 5s left"],
    ["no estimate when finished", 40, 40, 90_000, "Checking 40 of 40"],
  ])("%s", (_, done, total, elapsedMs, expected) => {
    expect(progressLabel({ done, total }, elapsedMs)).toBe(expected);
  });
});
