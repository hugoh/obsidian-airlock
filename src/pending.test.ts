import { describe, expect, test } from "bun:test";
import { restorePending } from "./pending";

const entry = {
  id: "demo",
  name: "Demo",
  repo: "o/r",
  installed: "1.0.0",
  latest: "1.1.0",
  assessment: {
    version: "1.1.0",
    status: "ready" as const,
    reasons: [],
    readyAt: null,
    attestations: {},
    digests: {},
  },
};

describe("restorePending", () => {
  test("keeps well-formed entries", () => {
    expect(restorePending([entry])).toEqual([entry]);
  });

  test("drops entries missing what the review page reads", () => {
    const { reasons: _reasons, ...partial } = entry.assessment;
    expect(
      restorePending([
        { ...entry, assessment: partial },
        { ...entry, id: 3 },
        null,
        "x",
        entry,
      ]),
    ).toEqual([entry]);
  });

  test("keeps a theme's, and drops one marked oddly", () => {
    const theme = { ...entry, theme: true as const };
    expect(restorePending([theme, { ...entry, theme: "yes" }])).toEqual([
      theme,
    ]);
  });

  test("returns nothing for anything that is not a list", () => {
    expect(restorePending(null)).toEqual([]);
    expect(restorePending({ length: 1 })).toEqual([]);
  });
});
