import { describe, expect, test } from "bun:test";
import {
  type AssetStatus,
  compareVersions,
  type Decision,
  decide,
  newerReleases,
  releaseDate,
} from "./policy";
import type { Release } from "./types";

const DAY = 86_400_000;
const NOW = Date.parse("2026-06-30T00:00:00Z");
const iso = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString();

function release(
  tag: string,
  daysAgo: number,
  over: Partial<Release> = {},
): Release {
  return {
    tag,
    draft: false,
    prerelease: false,
    publishedAt: iso(daysAgo),
    notes: "",
    assets: [
      { name: "main.js", url: "u", updatedAt: iso(daysAgo), digest: "a" },
      { name: "manifest.json", url: "u", updatedAt: iso(daysAgo), digest: "b" },
    ],
    ...over,
  };
}

describe("compareVersions", () => {
  test.each([
    ["1.2.3", "1.2.3", 0],
    ["1.10.0", "1.9.9", 1],
    ["1.2", "1.2.1", -1],
    ["2.0.0-beta.1", "2.0.0", -1],
  ])("%s vs %s", (a, b, expected) => {
    expect(Math.sign(compareVersions(a, b))).toBe(expected);
  });
});

describe("releaseDate", () => {
  test("is the publish date when assets are no newer", () => {
    expect(releaseDate(release("1", 10))).toBe(NOW - 10 * DAY);
  });

  test("a swapped asset restarts the clock", () => {
    const r = release("1", 30);
    (r.assets[0] as { updatedAt: string }).updatedAt = iso(1);
    expect(releaseDate(r)).toBe(NOW - DAY);
  });

  test("ignores assets Obsidian does not install", () => {
    const r = release("1", 30);
    r.assets.push({ name: "extra.zip", url: "u", updatedAt: iso(1) });
    expect(releaseDate(r)).toBe(NOW - 30 * DAY);
  });

  test.each([null, "", "garbage"])("unknown publish date %p", (publishedAt) => {
    expect(releaseDate(release("1", 10, { publishedAt }))).toBeNull();
  });

  test("unknown asset date", () => {
    const r = release("1", 10);
    (r.assets[0] as { updatedAt: string | null }).updatedAt = null;
    expect(releaseDate(r)).toBeNull();
  });
});

describe("newerReleases", () => {
  const select = (releases: Release[]) =>
    newerReleases(releases, "1.3.0", NOW, 7 * DAY);

  test("newest first, each marked with whether it is old enough", () => {
    expect(
      select([release("1.4.0", 20), release("1.5.0", 1)]).map((c) => [
        c.release.tag,
        c.oldEnough,
      ]),
    ).toEqual([
      ["1.5.0", false],
      ["1.4.0", true],
    ]);
  });

  test("skips installed, older, draft and prerelease", () => {
    expect(
      select([
        release("1.3.0", 20),
        release("1.2.0", 20),
        release("1.6.0", 20, { draft: true }),
        release("1.7.0", 20, { prerelease: true }),
      ]),
    ).toEqual([]);
  });

  test.each(["main.js", "manifest.json"])(
    "skips a release without %s, which is not a plugin release",
    (missing) => {
      const other = release("2024.06.01", 20);
      other.assets = other.assets.filter((a) => a.name !== missing);
      expect(
        select([other, release("1.4.0", 20)]).map((c) => c.release.tag),
      ).toEqual(["1.4.0"]);
    },
  );

  test("a release above the default branch's version is a beta", () => {
    const releases = [release("1.6.0", 20), release("1.5.0", 20)];
    const pick = (trunk: string | null, betas = false) =>
      newerReleases(releases, "1.3.0", NOW, 7 * DAY, { trunk, betas }).map(
        (c) => c.release.tag,
      );
    expect(pick("1.5.0")).toEqual(["1.5.0"]);
    expect(pick("1.5.0", true)).toEqual(["1.6.0"]);
    expect(pick(null)).toEqual(["1.6.0", "1.5.0"]);
    expect(pick(null, true)).toEqual([]);
  });

  test("exactly the minimum age is old enough", () => {
    expect(select([release("1.4.0", 7)])[0]?.oldEnough).toBe(true);
  });

  test("a millisecond short is not", () => {
    const at = new Date(NOW - 7 * DAY + 1).toISOString();
    const r = release("1.4.0", 7, { publishedAt: at });
    expect(select([r])[0]?.oldEnough).toBe(false);
  });

  test("unknown age is held", () => {
    expect(
      select([release("1.4.0", 70, { publishedAt: null })])[0]?.oldEnough,
    ).toBe(false);
  });
});

describe("decide", () => {
  const run = (
    mode: "regressions" | "warn" | "require",
    baseline: string[],
    assets: Record<string, AssetStatus>,
  ) => decide(mode, baseline, assets).action;

  test.each<[string[], Record<string, AssetStatus>, Decision["action"]]>([
    [[], { "main.js": "valid" }, "allow"],
    [["main.js"], { "main.js": "valid" }, "allow"],
    [[], { "main.js": "none" }, "warn"],
    [["main.js"], { "main.js": "none" }, "block"],
    [[], { "main.js": "invalid" }, "block"],
    [[], { "main.js": "unknown" }, "retry"],
    [["main.js"], { "main.js": "valid", "manifest.json": "none" }, "warn"],
    [[], { "main.js": "valid", "styles.css": "none" }, "warn"],
    [
      ["main.js", "manifest.json"],
      { "main.js": "valid", "manifest.json": "none" },
      "block",
    ],
    [[], { "main.js": "valid", "styles.css": "invalid" }, "block"],
    [[], { "main.js": "valid", "styles.css": "unknown" }, "retry"],
    [[], { "main.js": "unknown", "styles.css": "invalid" }, "block"],
    [["styles.css"], { "main.js": "valid" }, "allow"],
    [[], { "main.js": "present" }, "warn"],
    [["main.js"], { "main.js": "present" }, "warn"],
    [[], {}, "block"],
  ])("regressions: baseline %p, candidate %p → %s", (b, a, expected) => {
    expect(run("regressions", b, a)).toBe(expected);
  });

  test("warn mode only warns on a regression", () => {
    expect(run("warn", ["main.js"], { "main.js": "none" })).toBe("warn");
  });

  test("warn mode still blocks a failed verification", () => {
    expect(run("warn", [], { "main.js": "invalid" })).toBe("block");
  });

  test("require mode blocks unattested main.js", () => {
    expect(run("require", [], { "main.js": "none" })).toBe("block");
  });

  test.each(["manifest.json", "styles.css"])(
    "require mode blocks an unattested %s next to an attested main.js",
    (name) => {
      expect(
        decide("require", [], { "main.js": "valid", [name]: "none" }),
      ).toEqual({
        action: "block",
        reasons: [`${name} has no attestation`],
      });
    },
  );

  describe("when the device cannot verify signatures", () => {
    test("says so", () => {
      expect(
        decide("regressions", [], { "main.js": "present" }).reasons,
      ).toEqual([
        "main.js has an attestation, but this device could not verify its signature",
      ]);
    });

    test("an unverified attestation does not satisfy require mode", () => {
      expect(run("require", [], { "main.js": "present" })).toBe("block");
    });
  });

  describe("without a token", () => {
    const skipped = {
      "main.js": "skipped",
      "manifest.json": "skipped",
    } as const;

    test.each(["regressions", "warn"] as const)("%s mode warns", (mode) => {
      expect(decide(mode, [], skipped)).toEqual({
        action: "warn",
        reasons: ["attestations were not checked: no GitHub token is set"],
      });
    });

    test("require mode blocks", () => {
      expect(decide("require", [], skipped)).toEqual({
        action: "block",
        reasons: [
          "this plugin requires an attestation, and checking one needs a GitHub token",
        ],
      });
    });

    test("a release without main.js is still blocked", () => {
      expect(run("warn", [], { "manifest.json": "skipped" })).toBe("block");
    });
  });

  test("names the offending file", () => {
    expect(
      decide("regressions", ["main.js"], { "main.js": "none" }).reasons,
    ).toEqual(["main.js has no attestation, but the installed version did"]);
  });
});
