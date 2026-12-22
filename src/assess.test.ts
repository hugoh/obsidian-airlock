import { describe, expect, test } from "bun:test";
import {
  assess,
  type Deps,
  findUpdate,
  type Installed,
  sha256,
} from "./assess";
import type { AssetStatus } from "./policy";
import type { Release } from "./types";

const DAY = 86_400_000;
const NOW = Date.parse("2026-06-30T00:00:00Z");
const enc = (s: string) => new TextEncoder().encode(s);

interface Published {
  daysAgo: number;
  files: Record<string, string>;
  attested?: string[];
  minAppVersion?: string;
}

async function world(published: Record<string, Published>) {
  const releases: Release[] = [];
  const bodies = new Map<string, Uint8Array>();
  const status = new Map<string, AssetStatus>();
  for (const [tag, p] of Object.entries(published)) {
    const date = new Date(NOW - p.daysAgo * DAY).toISOString();
    const files = {
      "manifest.json": JSON.stringify({
        id: "demo",
        version: tag,
        minAppVersion: p.minAppVersion ?? "1.0.0",
      }),
      ...p.files,
    };
    const assets = [];
    for (const [name, content] of Object.entries(files)) {
      const url = `https://github.com/o/r/releases/download/${tag}/${name}`;
      bodies.set(url, enc(content));
      const digest = await sha256(enc(content));
      if (p.attested?.includes(name)) status.set(digest, "valid");
      assets.push({ name, url, updatedAt: date, digest });
    }
    releases.push({
      tag,
      draft: false,
      prerelease: false,
      publishedAt: date,
      notes: "",
      assets,
    });
  }
  const local = new Map<string, Uint8Array>();
  const deps: Deps = {
    releases: async () => releases,
    releaseByTag: async (_repo, tag) =>
      releases.find((r) => r.tag === tag) ?? null,
    trunkVersion: async () => null,
    download: async (url) => bodies.get(url) as Uint8Array,
    status: async (_repo, digest) => status.get(digest) ?? "none",
    readLocal: async (name) => local.get(name) ?? null,
    attestedMemory: () => [],
    remember: async () => {},
    repoId: async () => "1/1",
    pinRepo: async (repo, id) => ({ repo, id }),
    now: () => NOW,
    appVersion: "1.15.1",
    minAgeMs: 7 * DAY,
    mode: "regressions",
    checkAttestations: true,
  };
  return { deps, releases, bodies, status, local };
}

const plugin: Installed = { id: "demo", repo: "o/r", version: "1.0.0" };
const js = { "main.js": "code" };

describe("assess", () => {
  test("old enough and attested is ready, with the exact bytes", async () => {
    const { deps } = await world({
      "1.1.0": {
        daysAgo: 10,
        files: js,
        attested: ["main.js", "manifest.json"],
      },
    });
    const a = await assess(plugin, "1.1.0", deps);
    expect(a.status).toBe("ready");
    expect(new TextDecoder().decode(a.files?.["main.js"])).toBe("code");
  });

  test("reports each step as it goes", async () => {
    const { deps } = await world({
      "1.1.0": { daysAgo: 10, files: js, attested: ["main.js"] },
    });
    const steps: string[] = [];
    await assess(plugin, "1.1.0", deps, { onStep: (s) => steps.push(s) });
    expect(steps).toEqual([
      "Looking up release 1.1.0",
      "Downloading manifest.json",
      "Downloading main.js",
      "Checking the attestation of manifest.json",
      "Checking the attestation of main.js",
      "Checking the attestation of the installed version",
    ]);
  });

  test("does not report attestation steps when they are off", async () => {
    const { deps } = await world({
      "1.1.0": { daysAgo: 10, files: js },
    });
    const steps: string[] = [];
    await assess(
      plugin,
      "1.1.0",
      { ...deps, checkAttestations: false },
      { onStep: (s) => steps.push(s) },
    );
    expect(steps).toEqual([
      "Looking up release 1.1.0",
      "Downloading manifest.json",
      "Downloading main.js",
    ]);
  });

  test("too new", async () => {
    const { deps } = await world({
      "1.1.0": { daysAgo: 2, files: js, attested: ["main.js"] },
    });
    const a = await assess(plugin, "1.1.0", deps);
    expect(a.status).toBe("too-new");
    expect(a.readyAt).toBe(NOW + 5 * DAY);
  });

  test("unknown age", async () => {
    const { deps, releases } = await world({
      "1.1.0": { daysAgo: 20, files: js },
    });
    (releases[0] as Release).publishedAt = null;
    const a = await assess(plugin, "1.1.0", deps);
    expect(a.status).toBe("too-new");
    expect(a.readyAt).toBeNull();
  });

  test("no such release", async () => {
    const { deps } = await world({});
    expect((await assess(plugin, "9.9.9", deps)).status).toBe("blocked");
  });

  test("without main.js there is nothing to install, even if the user insists", async () => {
    const { deps } = await world({ "1.1.0": { daysAgo: 10, files: {} } });
    const a = await assess(plugin, "1.1.0", deps);
    expect(a.status).toBe("blocked");
    expect(a.reasons).toEqual(["the release has no main.js"]);
    expect(a.files).toBeUndefined();
  });

  test("bytes that do not match GitHub's digest", async () => {
    const { deps, bodies } = await world({
      "1.1.0": { daysAgo: 10, files: js },
    });
    bodies.set(
      "https://github.com/o/r/releases/download/1.1.0/main.js",
      enc("evil"),
    );
    const a = await assess(plugin, "1.1.0", deps);
    expect(a.status).toBe("blocked");
    expect(a.files).toBeUndefined();
    expect(a.reasons.join()).toContain("does not match");
  });

  test.each([
    ['{"id":"other","version":"1.1.0"}', "id"],
    ['{"id":"demo","version":"6.6.6"}', "version"],
    ["not json", "manifest"],
  ])("manifest %s is refused", async (manifest, message) => {
    const { deps } = await world({
      "1.1.0": { daysAgo: 10, files: { ...js, "manifest.json": manifest } },
    });
    const a = await assess(plugin, "1.1.0", deps);
    expect(a.status).toBe("blocked");
    expect(a.files).toBeUndefined();
    expect(a.reasons.join()).toContain(message);
  });

  test("needs a newer Obsidian", async () => {
    const { deps } = await world({
      "1.1.0": { daysAgo: 10, files: js, minAppVersion: "99.0.0" },
    });
    expect((await assess(plugin, "1.1.0", deps)).status).toBe("incompatible");
  });

  test("a download failure is retryable", async () => {
    const { deps } = await world({ "1.1.0": { daysAgo: 10, files: js } });
    deps.download = async () => {
      throw new Error("offline");
    };
    expect((await assess(plugin, "1.1.0", deps)).status).toBe("retry");
  });
});

describe("what the installed version proves", () => {
  const next = { daysAgo: 10, files: { "main.js": "new" } };

  test("an attested local main.js makes an unattested update a downgrade", async () => {
    const { deps, local, status } = await world({ "1.1.0": next });
    local.set("main.js", enc("old"));
    status.set(await sha256(enc("old")), "valid");
    expect((await assess(plugin, "1.1.0", deps)).status).toBe("blocked");
  });

  test("Obsidian's nosourcemap suffix does not hide that", async () => {
    const { deps, local, status } = await world({ "1.1.0": next });
    local.set("main.js", enc("old\n/* nosourcemap */"));
    status.set(await sha256(enc("old")), "valid");
    expect((await assess(plugin, "1.1.0", deps)).status).toBe("blocked");
  });

  test("falls back to the published asset of the installed tag", async () => {
    const { deps, local } = await world({
      "1.0.0": {
        daysAgo: 90,
        files: { "main.js": "published" },
        attested: ["main.js"],
      },
      "1.1.0": next,
    });
    local.set("main.js", enc("rewritten beyond recognition"));
    expect((await assess(plugin, "1.1.0", deps)).status).toBe("blocked");
  });

  test("a file installed as published is looked up once", async () => {
    const { deps, local } = await world({
      "1.0.0": { daysAgo: 90, files: { "main.js": "old" } },
      "1.1.0": next,
    });
    local.set("main.js", enc("old\n/* nosourcemap */"));
    const asked: string[] = [];
    deps.status = async (_repo, digest) => {
      asked.push(digest);
      return "none";
    };
    await assess(plugin, "1.1.0", deps);
    const old = await sha256(enc("old"));
    expect(asked.filter((digest) => digest === old)).toHaveLength(1);
  });

  test("remembered attestations count", async () => {
    const { deps } = await world({ "1.1.0": next });
    deps.attestedMemory = () => ["main.js"];
    expect((await assess(plugin, "1.1.0", deps)).status).toBe("blocked");
  });

  test("never attested only warns", async () => {
    const { deps } = await world({ "1.1.0": next });
    expect((await assess(plugin, "1.1.0", deps)).status).toBe("warn");
  });

  test("if the baseline cannot be checked, hold", async () => {
    const { deps, local } = await world({ "1.1.0": next });
    local.set("main.js", enc("old"));
    const old = await sha256(enc("old"));
    deps.status = async (_repo, digest) =>
      digest === old ? "unknown" : "none";
    expect((await assess(plugin, "1.1.0", deps)).status).toBe("retry");
  });

  test("says why an attestation could not be checked", async () => {
    const { deps } = await world({ "1.1.0": { daysAgo: 10, files: js } });
    deps.status = async (_repo, _digest, problems) => {
      problems?.push("GitHub API rate limit reached");
      return "unknown";
    };
    const a = await assess(plugin, "1.1.0", deps);
    expect(a.status).toBe("retry");
    expect(a.reasons).toContain(
      "the attestation lookup failed: GitHub API rate limit reached",
    );
  });

  test("says why the installed version's release could not be fetched", async () => {
    const { deps, local } = await world({ "1.1.0": next });
    local.set("main.js", enc("old"));
    const releaseByTag = deps.releaseByTag;
    deps.releaseByTag = async (repo, tag) => {
      if (tag === plugin.version) throw new Error("GitHub returned 502");
      return releaseByTag(repo, tag);
    };
    const a = await assess(plugin, "1.1.0", deps);
    expect(a.reasons).toContain(
      "the attestation lookup failed: GitHub returned 502",
    );
  });
});

describe("without a token", () => {
  test("never looks up an attestation, for the update or the installed version", async () => {
    const { deps, local } = await world({
      "1.1.0": { daysAgo: 10, files: js },
    });
    local.set("main.js", enc("old"));
    deps.checkAttestations = false;
    deps.status = async () => {
      throw new Error("attestation lookup");
    };
    const a = await assess(plugin, "1.1.0", deps);
    expect(a.status).toBe("warn");
    expect(a.attestations).toEqual({
      "main.js": "skipped",
      "manifest.json": "skipped",
    });
  });

  test("the minimum age still applies", async () => {
    const { deps } = await world({ "1.1.0": { daysAgo: 2, files: js } });
    deps.checkAttestations = false;
    expect((await assess(plugin, "1.1.0", deps)).status).toBe("too-new");
  });

  test("integrity is still checked", async () => {
    const { deps, bodies } = await world({
      "1.1.0": { daysAgo: 10, files: js },
    });
    deps.checkAttestations = false;
    bodies.set(
      "https://github.com/o/r/releases/download/1.1.0/main.js",
      enc("evil"),
    );
    expect((await assess(plugin, "1.1.0", deps)).status).toBe("blocked");
  });
});

describe("without a token, for a plugin Airlock has seen attested", () => {
  async function run(over: Partial<Deps>) {
    const w = await world({ "2.0.0": { daysAgo: 30, files: js } });
    return assess(plugin, "2.0.0", {
      ...w.deps,
      checkAttestations: false,
      attestedMemory: () => ["main.js"],
      ...over,
    });
  }

  test("the update is blocked, and says how to unblock it", async () => {
    const result = await run({});
    expect(result.status).toBe("blocked");
    expect(result.reasons).toEqual([
      "main.js was attested before, and checking this update needs a GitHub token: add one in Airlock's settings",
    ]);
  });

  test("warn mode only warns", async () => {
    expect((await run({ mode: "warn" })).status).toBe("warn");
  });

  test("an attestation on a file this release does not ship is irrelevant", async () => {
    expect((await run({ attestedMemory: () => ["styles.css"] })).status).toBe(
      "warn",
    );
  });
});

describe("findUpdate", () => {
  test("nothing newer", async () => {
    const { deps } = await world({ "1.0.0": { daysAgo: 10, files: js } });
    expect(await findUpdate(plugin, deps)).toBeNull();
  });

  test("offers the newest version that is old enough", async () => {
    const { deps } = await world({
      "1.5.0": { daysAgo: 1, files: js },
      "1.4.0": { daysAgo: 20, files: js },
      "1.3.0": { daysAgo: 40, files: js },
    });
    const u = await findUpdate(plugin, deps);
    expect(u?.latest).toBe("1.5.0");
    expect(u?.assessment.version).toBe("1.4.0");
  });

  test("leaves out betas: releases above the version on the default branch", async () => {
    const { deps } = await world({
      "1.5.0": { daysAgo: 20, files: js },
      "1.4.0": { daysAgo: 30, files: js },
    });
    const u = await findUpdate(plugin, {
      ...deps,
      trunkVersion: async () => "1.4.0",
    });
    expect(u?.latest).toBe("1.4.0");
    expect(u?.assessment.version).toBe("1.4.0");
  });

  test("nothing to offer when every newer release is a beta", async () => {
    const { deps } = await world({ "1.5.0": { daysAgo: 20, files: js } });
    expect(
      await findUpdate(plugin, { ...deps, trunkVersion: async () => "1.0.0" }),
    ).toBeNull();
  });

  test("steps over releases that need a newer Obsidian", async () => {
    const { deps } = await world({
      "1.4.0": { daysAgo: 20, files: js, minAppVersion: "99.0.0" },
      "1.3.0": { daysAgo: 40, files: js },
    });
    expect((await findUpdate(plugin, deps))?.assessment.version).toBe("1.3.0");
  });

  test("steps over releases Obsidian will not run", async () => {
    const { deps } = await world({
      "1.4.0": { daysAgo: 20, files: js },
      "1.3.0": { daysAgo: 40, files: js },
    });
    deps.isDeprecated = (version) => version === "1.4.0";
    expect((await assess(plugin, "1.4.0", deps)).status).toBe("incompatible");
    expect((await findUpdate(plugin, deps))?.assessment.version).toBe("1.3.0");
  });

  test("does not step over a blocked release to an older one", async () => {
    const { deps } = await world({
      "1.0.0": { daysAgo: 90, files: js, attested: ["main.js"] },
      "1.4.0": { daysAgo: 20, files: { "main.js": "sus" } },
      "1.3.0": { daysAgo: 40, files: js, attested: ["main.js"] },
    });
    const u = await findUpdate(plugin, deps);
    expect(u?.assessment.version).toBe("1.4.0");
    expect(u?.assessment.status).toBe("blocked");
  });

  test("when everything is too new, reports the one that matures first", async () => {
    const { deps } = await world({
      "1.2.0": { daysAgo: 1, files: js },
      "1.1.0": { daysAgo: 5, files: js },
    });
    const u = await findUpdate(plugin, deps);
    expect(u?.assessment.version).toBe("1.1.0");
    expect(u?.assessment.status).toBe("too-new");
    expect(u?.assessment.readyAt).toBe(NOW + 2 * DAY);
  });
});

describe("findUpdate remembers what the installed version proves", () => {
  async function run(published: Record<string, Published>, token = true) {
    const w = await world({
      "1.0.0": { daysAgo: 90, files: js, attested: ["main.js"] },
      ...published,
    });
    const remembered: string[] = [];
    await findUpdate(plugin, {
      ...w.deps,
      checkAttestations: token,
      remember: async (names) => {
        remembered.push(...names);
      },
    });
    return remembered;
  }

  test("when the plugin is up to date", async () => {
    expect(await run({})).toEqual(["main.js"]);
  });

  test("when the update is refused before its attestations are read", async () => {
    expect(
      await run({
        "2.0.0": { daysAgo: 30, files: { "manifest.json": "not json" } },
      }),
    ).toEqual(["main.js"]);
  });

  test("but not without a token", async () => {
    expect(await run({}, false)).toEqual([]);
  });
});

describe("findUpdate, for a release still waiting out the minimum age", () => {
  async function setup() {
    const w = await world({ "1.1.0": { daysAgo: 2, files: js } });
    let downloads = 0;
    const deps: Deps = {
      ...w.deps,
      download: (url) => {
        downloads++;
        return w.deps.download(url);
      },
    };
    const first = await findUpdate(plugin, deps);
    if (!first) throw new Error("expected an update");
    const { files: _files, ...previous } = first.assessment;
    downloads = 0;
    return {
      ...w,
      previous,
      again: async (over: Partial<Deps> = {}) => {
        const update = await findUpdate(plugin, { ...deps, ...over }, previous);
        return { update, downloads };
      },
    };
  }

  test("does not download it again", async () => {
    const { again, previous } = await setup();
    const { update, downloads } = await again();
    expect(downloads).toBe(0);
    expect(update).toEqual({ latest: "1.1.0", assessment: previous });
  });

  test("downloads it once it is old enough", async () => {
    const { again } = await setup();
    const { update, downloads } = await again({ now: () => NOW + 6 * DAY });
    expect(downloads).toBeGreaterThan(0);
    expect(update?.assessment.status).toBe("warn");
  });

  test("downloads it again if a file was replaced", async () => {
    const { again, releases } = await setup();
    const asset = releases[0]?.assets[0];
    if (asset) asset.updatedAt = new Date(NOW - DAY).toISOString();
    expect((await again()).downloads).toBeGreaterThan(0);
  });

  test("assesses it again if the token was removed", async () => {
    const { again } = await setup();
    expect(
      (await again({ checkAttestations: false })).downloads,
    ).toBeGreaterThan(0);
  });

  test("still records what the installed version proves", async () => {
    const { again, local, status } = await setup();
    local.set("main.js", enc("old"));
    status.set(await sha256(enc("old")), "valid");
    const remembered: string[] = [];
    await again({
      remember: async (names) => {
        remembered.push(...names);
      },
    });
    expect(remembered).toEqual(["main.js"]);
  });
});

describe("attacks", () => {
  test("a release marked as a prerelease does not pass, however old", async () => {
    const w = await world({ "2.0.0": { daysAgo: 30, files: js } });
    (w.releases[0] as Release).prerelease = true;
    expect((await assess(plugin, "2.0.0", w.deps)).status).toBe("blocked");
  });

  test.each(["0.9.0", "1.0.0"])(
    "%s is not an update to 1.0.0, however old",
    async (tag) => {
      const w = await world({ [tag]: { daysAgo: 300, files: js } });
      expect((await assess(plugin, tag, w.deps)).status).toBe("blocked");
    },
  );

  test("deleting a plugin's attestations after Airlock has seen them", async () => {
    const w = await world({
      "1.0.0": { daysAgo: 90, files: js, attested: ["main.js"] },
      "2.0.0": { daysAgo: 30, files: { "main.js": "evil" } },
    });
    const memory = new Set<string>();
    const deps = {
      ...w.deps,
      attestedMemory: () => [...memory],
      remember: async (names: string[]) => {
        for (const name of names) memory.add(name);
      },
    };
    w.local.set("main.js", enc("code"));
    expect((await assess(plugin, "2.0.0", deps)).status).toBe("blocked");
    w.status.clear();
    expect((await assess(plugin, "2.0.0", deps)).status).toBe("blocked");
  });
});

test("an update from a different repository than before does not pass", async () => {
  const w = await world({ "2.0.0": { daysAgo: 30, files: js } });
  const deps = {
    ...w.deps,
    pinRepo: async (_repo: string, id: string) => ({
      repo: "original/demo",
      id,
    }),
  };
  const result = await assess(plugin, "2.0.0", deps);
  expect(result.status).toBe("blocked");
  expect(result.reasons.join(" ")).toContain("original/demo");
  expect(result.reasons.join(" ")).toContain("forget the old repository");
});

describe("a repository that kept its name", () => {
  const js2 = { "2.0.0": { daysAgo: 30, files: js } };

  test("does not pass once GitHub says it is another one, or someone else's", async () => {
    const w = await world(js2);
    const pinRepo = async (repo: string) => ({ repo, id: "1/7" });
    const result = await assess(plugin, "2.0.0", { ...w.deps, pinRepo });
    expect(result.status).toBe("blocked");
    expect(result.reasons.join(" ")).toContain("changed owner");
  });

  test("is checked again later when GitHub could not say which one it is", async () => {
    const w = await world(js2);
    const repoId = () => Promise.reject(new Error("offline"));
    const result = await assess(plugin, "2.0.0", { ...w.deps, repoId });
    expect(result).toMatchObject({ status: "retry", reasons: ["offline"] });
  });
});

describe("download size", () => {
  test("a file over the limit is refused without downloading it", async () => {
    const w = await world({ "2.0.0": { daysAgo: 30, files: js } });
    const asset = w.releases[0]?.assets.find((a) => a.name === "main.js");
    if (asset) asset.size = 30 * 1024 * 1024;
    let downloads = 0;
    const deps = {
      ...w.deps,
      download: async (url: string) => {
        downloads++;
        return w.deps.download(url);
      },
    };
    const result = await assess(plugin, "2.0.0", deps);
    expect(result.status).toBe("blocked");
    expect(result.reasons.join(" ")).toContain("main.js is too large");
    expect(downloads).toBe(0);
  });
});

describe("findUpdate downloads", () => {
  test("only the manifest, when GitHub lists the other files' digests", async () => {
    const w = await world({
      "1.1.0": {
        daysAgo: 10,
        files: js,
        attested: ["main.js", "manifest.json"],
      },
    });
    const urls: string[] = [];
    const deps = {
      ...w.deps,
      download: async (url: string) => {
        urls.push(url);
        return w.deps.download(url);
      },
    };
    const update = await findUpdate(plugin, deps);
    expect(urls).toEqual([
      "https://github.com/o/r/releases/download/1.1.0/manifest.json",
    ]);
    expect(update?.assessment.status).toBe("ready");
    expect(update?.assessment.files).toBeUndefined();
    expect(update?.assessment.digests["main.js"]).toBe(
      await sha256(enc("code")),
    );
  });

  test("everything, when GitHub lists no digest", async () => {
    const w = await world({ "1.1.0": { daysAgo: 10, files: js } });
    for (const asset of w.releases[0]?.assets ?? []) asset.digest = undefined;
    let downloads = 0;
    const deps = {
      ...w.deps,
      download: async (url: string) => {
        downloads++;
        return w.deps.download(url);
      },
    };
    await findUpdate(plugin, deps);
    expect(downloads).toBe(2);
  });
});
