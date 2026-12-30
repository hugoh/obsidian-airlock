import { describe, expect, test } from "bun:test";
import type { Assessment, Deps } from "./assess";
import type { AssetStatus } from "./policy";
import {
  afterInstall,
  askingOnce,
  type InstalledRecord,
  recordOf,
  restoreRecords,
} from "./record";
import type { Release } from "./types";

const DAY = 86_400_000;
const NOW = Date.parse("2026-06-30T00:00:00Z");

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
      digest: `${name}@${tag}`,
    })),
  };
};

function deps(releases: Release[], over: Partial<Deps> = {}): Deps {
  return {
    releases: async () => releases,
    releaseByTag: async () => null,
    trunkVersion: async () => null,
    status: async () => "none",
    now: () => NOW,
    minAgeMs: 7 * DAY,
    checkAttestations: true,
    ...over,
  } as Deps;
}

const plugin = { id: "demo", repo: "o/r", version: "1.0.0" };
const old = release("1.0.0", 90);

describe("the record of an installed plugin", () => {
  test("has the installed release's date and attestation", async () => {
    const attested: Record<string, AssetStatus> = { "main.js@1.0.0": "valid" };
    const r = await recordOf(
      plugin,
      deps([old], { status: async (_repo, d) => attested[d] ?? "none" }),
      false,
    );
    expect(r).toEqual({
      version: "1.0.0",
      repo: "o/r",
      released: true,
      date: NOW - 90 * DAY,
      attestation: "valid",
      newest: null,
      beta: null,
    });
  });

  test("looks up an installed release that is not among the recent ones", async () => {
    const r = await recordOf(
      plugin,
      deps([release("1.1.0", 30)], { releaseByTag: async () => old }),
      true,
    );
    expect(r.date).toBe(NOW - 90 * DAY);
  });

  test("without a token, spends no request on that and looks up no attestation", async () => {
    const refuse = () => Promise.reject(new Error("a request"));
    const r = await recordOf(
      plugin,
      deps([release("1.1.0", 30)], {
        checkAttestations: false,
        releaseByTag: refuse,
        status: refuse,
      }),
      true,
    );
    expect(r.date).toBeNull();
    expect(r.attestation).toBe("skipped");
  });

  test("has no attestation to speak of if the version was never released", async () => {
    const r = await recordOf(plugin, deps([release("1.1.0", 30)]), true);
    expect(r.attestation).toBeNull();
  });

  test("names the newest release, and the beta apart from it", async () => {
    const r = await recordOf(
      plugin,
      deps([release("1.3.0", 1), release("1.2.0", 2), old], {
        trunkVersion: async () => "1.2.0",
      }),
      true,
    );
    expect(r.newest).toEqual({ version: "1.2.0", date: NOW - 2 * DAY });
    expect(r.beta).toBe("1.3.0");
  });

  test("a newer release the check does not offer is incompatible", async () => {
    const r = await recordOf(plugin, deps([release("9.0.0", 30), old]), false);
    expect(r.newest?.incompatible).toBe(true);
  });

  test("says when the repository has no releases", async () => {
    expect((await recordOf(plugin, deps([]), false)).released).toBe(false);
  });
});

describe("asking once", () => {
  test("shares answers, and the problems met on the way", async () => {
    const asked: string[] = [];
    const once = askingOnce(
      deps([old], {
        releases: async () => {
          asked.push("releases");
          return [old];
        },
        status: async (_repo, digest, problems) => {
          asked.push(digest);
          problems?.push("GitHub answered 500");
          return "unknown";
        },
      }),
    );
    await once.releases("o/r");
    await once.releases("o/r");
    const problems: string[] = [];
    await once.status("o/r", "x");
    expect(await once.status("o/r", "x", problems)).toBe("unknown");
    await once.status("o/r", "y");
    expect(asked).toEqual(["releases", "x", "y"]);
    expect(problems).toEqual(["GitHub answered 500"]);
  });
});

describe("after an install", () => {
  const before: InstalledRecord = {
    version: "1.0.0",
    repo: "o/r",
    released: true,
    date: 1,
    attestation: "none",
    newest: { version: "1.2.0", date: 3 },
    beta: "1.3.0",
    failure: "offline",
  };
  const installed = (version: string) =>
    afterInstall(
      before,
      {
        version,
        date: 2,
        attestations: { "main.js": "valid" },
      } as unknown as Assessment,
      "main.js",
    );

  test("describes the new version, and still knows a newer one", () => {
    expect(installed("1.1.0")).toEqual({
      version: "1.1.0",
      repo: "o/r",
      released: true,
      date: 2,
      attestation: "valid",
      newest: { version: "1.2.0", date: 3 },
      beta: "1.3.0",
    });
  });

  test("forgets the newer versions it caught up with", () => {
    expect(installed("1.2.0").newest).toBeNull();
    expect(installed("1.3.0").beta).toBeNull();
  });
});

describe("restoring records", () => {
  const good = {
    version: "1.0.0",
    repo: null,
    released: false,
    date: null,
    attestation: null,
    newest: null,
    beta: null,
  };

  test("keeps the well-formed ones", () => {
    const newest = { version: "2.0.0", date: 5 };
    expect(
      restoreRecords({
        a: good,
        b: { ...good, newest },
        c: { ...good, version: 1 },
        d: { ...good, newest: { version: "2.0.0" } },
        e: { ...good, attestation: "sure" },
        f: null,
      }),
    ).toEqual({ a: good, b: { ...good, newest } });
  });

  test.each([null, "x", [good]])("returns nothing for %p", (saved) => {
    expect(restoreRecords(saved)).toEqual({});
  });
});
