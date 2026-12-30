import { describe, expect, it } from "bun:test";
import { readyLabel } from "./readyLabel";

const now = new Date("2026-12-17T10:00:00");
const label = (readyAt: string, locale = "en-US") =>
  // Some versions of ICU put a narrow no-break space before AM and PM.
  readyLabel(readyAt, now, locale).replace(/\s/g, " ");

describe("readyLabel", () => {
  it("gives the date and the days left", () => {
    expect(label("2026-12-20T09:00:00")).toBe(
      "Ready on 12/20/2026 (in 3 days)",
    );
  });

  it("gives the time when it is today or tomorrow", () => {
    expect(label("2026-12-17T15:42:00")).toBe("Ready today at 3:42 PM");
    expect(label("2026-12-18T01:05:00")).toBe("Ready tomorrow at 1:05 AM");
  });

  it.each([
    ["en-GB", "15:42"],
    ["fr-FR", "15:42"],
    ["en-US", "3:42 PM"],
  ])("writes the time as in %s", (locale, time) => {
    expect(label("2026-12-17T15:42:00", locale)).toBe(`Ready today at ${time}`);
  });

  it("does not promise a time that has passed", () => {
    for (const passed of ["2026-12-17T10:00:00", "2026-12-15T09:00:00"]) {
      expect(label(passed)).toBe("Old enough now, waiting for the next check");
    }
  });
});
