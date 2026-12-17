import { describe, expect, test } from "bun:test";
import type { Assessment } from "./assess";
import { checkSummary } from "./summary";

const update = (status: Assessment["status"]) => ({
  assessment: { status },
});

describe("checkSummary", () => {
  test.each<[string, Parameters<typeof checkSummary>[0], string]>([
    [
      "nothing found",
      { pending: [], errors: [], checked: 8, skipped: [] },
      "Airlock: no updates found (8 plugins checked)",
    ],
    [
      "one plugin",
      { pending: [], errors: [], checked: 1, skipped: [] },
      "Airlock: no updates found (1 plugin checked)",
    ],
    [
      "a mix",
      {
        pending: [
          update("ready"),
          update("warn"),
          update("too-new"),
          update("blocked"),
          update("retry"),
        ],
        errors: [],
        checked: 9,
        skipped: [],
      },
      "Airlock: 2 ready, 1 too new, 1 blocked, 1 could not be checked (9 plugins checked)",
    ],
    [
      "plugins outside the directory",
      {
        pending: [],
        errors: [],
        checked: 8,
        skipped: ["Search & Open", "Mine"],
      },
      "Airlock: no updates found (8 plugins checked)\nNot in the community directory, so not checked: Search & Open, Mine",
    ],
    [
      "some plugins failed",
      { pending: [], errors: ["Foo: rate limited"], checked: 3, skipped: [] },
      "Airlock: no updates found (3 plugins checked)\nFoo: rate limited",
    ],
    [
      "the whole check failed",
      { pending: [], errors: ["offline"], checked: 0, skipped: [] },
      "Airlock: the update check failed\noffline",
    ],
  ])("%s", (_name, result, expected) => {
    expect(checkSummary(result)).toBe(expected);
  });
});
