import { describe, expect, test } from "bun:test";
import { DEFAULTS, dueForCheck, effective, normalize } from "./settings";

describe("normalize", () => {
  test("empty data gives the defaults", () => {
    expect(normalize(null)).toEqual(DEFAULTS);
  });

  test("defaults are 7 days, 12 hours, block regressions, mobile off", () => {
    expect(DEFAULTS).toMatchObject({
      minAgeDays: 7,
      checkHours: 12,
      mode: "regressions",
      enableMobile: false,
    });
  });

  test.each([-1, NaN, "3", null])("invalid minimum age %p", (minAgeDays) => {
    expect(normalize({ minAgeDays }).minAgeDays).toBe(7);
  });

  test("an unknown mode falls back to the default", () => {
    expect(normalize({ mode: "yolo" }).mode).toBe("regressions");
  });

  test("keeps valid overrides and drops invalid fields", () => {
    expect(
      normalize({
        overrides: { a: { minAgeDays: 0, mode: "warn" }, b: { mode: "nah" } },
      }).overrides,
    ).toEqual({ a: { minAgeDays: 0, mode: "warn" } });
  });
});

describe("effective", () => {
  const settings = normalize({ overrides: { a: { minAgeDays: 0 } } });

  test("applies a plugin's override field by field", () => {
    expect(effective(settings, "a")).toEqual({
      minAgeMs: 0,
      mode: "regressions",
    });
  });

  test("uses the global values otherwise", () => {
    expect(effective(settings, "b")).toEqual({
      minAgeMs: 7 * 86_400_000,
      mode: "regressions",
    });
  });
});

describe("dueForCheck", () => {
  const HOUR = 3_600_000;
  test.each([
    [0, 1, true],
    [100 * HOUR, 111 * HOUR, false],
    [100 * HOUR, 112 * HOUR, true],
    [100 * HOUR, 50 * HOUR, true],
  ])("last %i now %i", (last, now, due) => {
    expect(dueForCheck(last, 12, now)).toBe(due);
  });
});

test.each([{ overrides: { demo: null } }, { overrides: 5 }, { attested: 5 }])(
  "malformed data.json does not stop Airlock from loading: %p",
  (data) => {
    expect(() => normalize(data)).not.toThrow();
  },
);
