import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { Deps } from "./assess";
import type { AssetStatus } from "./policy";
import { pluginStatus } from "./status";
import { NO_RELEASE } from "./themes";
import { type Release, THEME } from "./types";

const DAY = 86_400_000;
const NOW = Date.parse("2026-06-30T00:00:00Z");

const manifestOf = (tag: string) =>
  JSON.stringify({
    id: "demo",
    name: "Ink",
    version: tag,
    minAppVersion: tag === "9.0.0" ? "99.0.0" : "1.0.0",
  });
const manifestDigest = (tag: string) =>
  createHash("sha256").update(manifestOf(tag)).digest("hex");

const release = (tag: string, daysAgo: number): Release => {
  const date = new Date(NOW - daysAgo * DAY).toISOString();
  return {
    tag,
    draft: false,
    prerelease: false,
    publishedAt: date,
    notes: "",
    assets: ["main.js", "manifest.json"].map((name) => ({
      name,
      url: tag,
      updatedAt: date,
      digest: name === "main.js" ? tag : manifestDigest(tag),
    })),
  };
};

function deps(
  releases: Release[],
  attestations: Record<string, AssetStatus>,
  over: Partial<Deps> = {},
): Deps {
  return {
    releases: async () => releases,
    releaseByTag: async (_repo, tag) =>
      releases.find((r) => r.tag === tag) ?? null,
    trunkVersion: async () => null,
    download: async (tag) => new TextEncoder().encode(manifestOf(tag)),
    appVersion: "1.15.1",
    status: async (_repo, digest) => attestations[digest] ?? "none",
    readLocal: async () => null,
    attestedMemory: () => [],
    remember: async () => {},
    repoId: async () => "1/1",
    pinRepo: async (repo, id) => ({ repo, id }),
    now: () => NOW,
    minAgeMs: 7 * DAY,
    mode: "regressions",
    checkAttestations: true,
    ...over,
  };
}

const plugin = { id: "demo", repo: "o/r", version: "1.0.0" };
const old = release("1.0.0", 90);

describe("pluginStatus", () => {
  test("versions, ages and attestations of the installed and newest release", async () => {
    const s = await pluginStatus(
      plugin,
      deps([release("1.2.0", 10), release("1.1.0", 30), old], {
        "1.0.0": "valid",
        "1.2.0": "valid",
        [manifestDigest("1.2.0")]: "valid",
      }),
    );
    expect(s).toEqual({
      installed: {
        version: "1.0.0",
        date: NOW - 90 * DAY,
        attestation: "valid",
      },
      newest: { version: "1.2.0", date: NOW - 10 * DAY, attestation: "valid" },
      beta: null,
      policy: { state: "met", reasons: [] },
    });
  });

  test("a beta is named, not taken as the newest", async () => {
    const s = await pluginStatus(
      plugin,
      deps(
        [release("1.3.0", 10), release("1.2.0", 30), old],
        {},
        {
          trunkVersion: async () => "1.2.0",
        },
      ),
    );
    expect(s.newest?.version).toBe("1.2.0");
    expect(s.beta).toBe("1.3.0");
  });

  test("up to date, with a beta out", async () => {
    const s = await pluginStatus(
      plugin,
      deps(
        [release("1.1.0", 10), old],
        {},
        {
          trunkVersion: async () => "1.0.0",
        },
      ),
    );
    expect(s.policy.state).toBe("up-to-date");
    expect(s.beta).toBe("1.1.0");
  });

  test("up to date", async () => {
    const s = await pluginStatus(plugin, deps([old], {}));
    expect(s.policy.state).toBe("up-to-date");
    expect(s.newest?.version).toBe("1.0.0");
  });

  test("newest is too new", async () => {
    const s = await pluginStatus(plugin, deps([release("1.1.0", 2), old], {}));
    expect(s.policy.state).toBe("too-new");
  });

  test("newest needs a newer Obsidian, so the update check does not offer it", async () => {
    const s = await pluginStatus(plugin, deps([release("9.0.0", 30), old], {}));
    expect(s.policy).toEqual({
      state: "blocked",
      reasons: ["requires Obsidian 99.0.0"],
    });
  });

  test("attestation disappeared", async () => {
    const s = await pluginStatus(
      plugin,
      deps([release("1.1.0", 30), old], { "1.0.0": "valid" }),
    );
    expect(s.policy).toEqual({
      state: "blocked",
      reasons: ["main.js has no attestation, but the installed version did"],
    });
  });

  test("a blocked release stays blocked even while it is too new", async () => {
    const s = await pluginStatus(
      plugin,
      deps([release("1.1.0", 1), old], { "1.1.0": "invalid" }),
    );
    expect(s.policy.state).toBe("blocked");
  });

  test("never attested is met, with a warning", async () => {
    const s = await pluginStatus(plugin, deps([release("1.1.0", 30), old], {}));
    expect(s.policy).toEqual({
      state: "met",
      reasons: [
        "main.js has no attestation",
        "manifest.json has no attestation",
      ],
    });
  });

  test("an attestation that could not be checked is not reported as met", async () => {
    const s = await pluginStatus(
      plugin,
      deps([release("1.1.0", 30), old], { "1.0.0": "unknown" }),
    );
    expect(s.policy.state).toBe("unknown");
  });

  describe("agrees with the gate about files other than main.js", () => {
    const next = release("1.1.0", 30);
    next.assets.push({
      name: "styles.css",
      url: "u",
      updatedAt: next.publishedAt,
      digest: "css",
    });

    test("no token, and styles.css was attested before", async () => {
      const s = await pluginStatus(
        plugin,
        deps(
          [next, old],
          {},
          { checkAttestations: false, attestedMemory: () => ["styles.css"] },
        ),
      );
      expect(s.policy.state).toBe("blocked");
    });

    test("the installed manifest.json was attested and the new one is not", async () => {
      const s = await pluginStatus(
        plugin,
        deps([next, old], { [manifestDigest("1.0.0")]: "valid" }),
      );
      expect(s.policy.state).toBe("blocked");
    });

    test("the new styles.css fails verification", async () => {
      const s = await pluginStatus(
        plugin,
        deps([next, old], { css: "invalid" }),
      );
      expect(s.policy.state).toBe("blocked");
    });
  });

  test("no token: nothing is looked up", async () => {
    const s = await pluginStatus(
      plugin,
      deps(
        [release("1.1.0", 30), old],
        {},
        {
          checkAttestations: false,
          status: async () => {
            throw new Error("attestation lookup");
          },
        },
      ),
    );
    expect(s.installed.attestation).toBe("skipped");
    expect(s.newest?.attestation).toBe("skipped");
  });

  test("reports why an attestation could not be checked", async () => {
    const s = await pluginStatus(
      plugin,
      deps(
        [release("1.1.0", 30), old],
        {},
        {
          status: async (_repo, _digest, problems) => {
            problems?.push("GitHub answered 403");
            return "unknown";
          },
        },
      ),
    );
    expect(s.installed.problem).toBe("GitHub answered 403");
    expect(s.newest?.problem).toBe("GitHub answered 403");
  });

  test("installed release is older than the first page of releases", async () => {
    const s = await pluginStatus(
      plugin,
      deps([release("1.1.0", 30)], {}, { releaseByTag: async () => old }),
    );
    expect(s.installed.date).toBe(NOW - 90 * DAY);
  });

  test("installed version was never released, or was deleted", async () => {
    const s = await pluginStatus(plugin, deps([release("1.1.0", 30)], {}));
    expect(s.installed).toEqual({
      version: "1.0.0",
      date: null,
      attestation: null,
    });
  });

  test("a repo with no releases", async () => {
    const s = await pluginStatus(plugin, deps([], {}));
    expect(s.newest).toBeNull();
    expect(s.policy.state).toBe("unknown");
  });
});

describe("pluginStatus, for a plugin that used to update from another repository", () => {
  test("is blocked, like the update check", async () => {
    const s = await pluginStatus(
      plugin,
      deps(
        [release("1.1.0", 30), old],
        { "1.1.0": "valid" },
        {
          pinRepo: async (_repo, id) => ({ repo: "original/demo", id }),
        },
      ),
    );
    expect(s.policy.state).toBe("blocked");
    expect(s.policy.reasons.join(" ")).toContain("original/demo");
  });
});

describe("pluginStatus, for a theme", () => {
  const themeRelease = (tag: string, daysAgo: number): Release => {
    const r = release(tag, daysAgo);
    return {
      ...r,
      assets: ["manifest.json", "theme.css"].map((name) => ({
        name,
        url: tag,
        updatedAt: r.publishedAt,
        digest: name === "theme.css" ? tag : manifestDigest(tag),
      })),
    };
  };
  const theme = { id: "Ink", repo: "o/ink", version: "1.0.0", kind: THEME };

  test("looks at theme.css", async () => {
    const s = await pluginStatus(
      theme,
      deps([themeRelease("1.0.0", 90), themeRelease("1.1.0", 30)], {
        "1.0.0": "valid",
        "1.1.0": "valid",
      }),
    );
    expect(s.newest?.version).toBe("1.1.0");
    expect(s.newest?.attestation).toBe("valid");
    expect(s.policy.state).toBe("met");
  });

  test("a newer version on the default branch without a release is blocked", async () => {
    const s = await pluginStatus(
      theme,
      deps(
        [themeRelease("1.0.0", 90)],
        {},
        {
          trunkVersion: async () => "1.2.0",
        },
      ),
    );
    expect(s.newest).toEqual({
      version: "1.2.0",
      date: null,
      attestation: null,
    });
    expect(s.policy).toEqual({ state: "blocked", reasons: [NO_RELEASE] });
  });
});
