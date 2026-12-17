import { describe, expect, it } from "bun:test";
import { readyLabel } from "./readyLabel";

const now = new Date("2026-12-17T10:00:00");

describe("readyLabel", () => {
  it("counts whole days until ready", () => {
    expect(readyLabel("2026-12-20T09:00:00", now)).toMatch(
      /^Ready on .+ \(in 3 days\)$/,
    );
  });

  it("uses the singular for one day", () => {
    expect(readyLabel("2026-12-18T09:00:00", now)).toMatch(/\(in 1 day\)$/);
  });

  it("says today when it is ready the same day", () => {
    expect(readyLabel("2026-12-17T23:00:00", now)).toMatch(/\(today\)$/);
  });
});
