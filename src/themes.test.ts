import { describe, expect, test } from "bun:test";
import { sha256 } from "./assess";
import type { AssetStatus } from "./policy";
import {
  assessTheme,
  findThemeUpdate,
  NO_RELEASE,
  type ThemeDeps,
  themeChanges,
} from "./themes";
import type { Release } from "./types";

const DAY = 86_400_000;
const NOW = Date.parse("2026-06-30T00:00:00Z");
const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b?: Uint8Array) => new TextDecoder().decode(b);

const info = { name: "Ink", repo: "o/ink", author: "Someone" };
const installed = { name: "Ink", version: "1.0.0" };

interface World {
  /** Files of each release, by tag. */
  releases?: Record<string, Record<string, string>>;
  /** Files on the default branch. */
  head?: Record<string, string>;
  attested?: string[];
  daysAgo?: number;
  pinned?: string;
  /** The version in manifest.json on the default branch. */
  trunk?: string;
}

async function deps(world: World): Promise<ThemeDeps> {
  const bodies = new Map<string, Uint8Array>();
  const status = new Map<string, AssetStatus>();
  const releases: Release[] = [];
  const date = new Date(NOW - (world.daysAgo ?? 10) * DAY).toISOString();
  for (const [tag, files] of Object.entries(world.releases ?? {})) {
    const assets = [];
    for (const [name, content] of Object.entries(files)) {
      const url = `https://github.com/o/ink/releases/download/${tag}/${name}`;
      bodies.set(url, enc(content));
      const digest = await sha256(enc(content));
      if (world.attested?.includes(content)) status.set(digest, "valid");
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
  return {
    releases: async () => releases,
    releaseByTag: async (_repo, tag) =>
      releases.find((r) => r.tag === tag) ?? null,
    trunkVersion: async () => world.trunk ?? null,
    download: async (url) => bodies.get(url) as Uint8Array,
    raw: async (_repo, path) => {
      const content = world.head?.[path];
      if (content === undefined) throw new Error(`404 for ${path}`);
      return enc(content);
    },
    status: async (_repo, digest) => status.get(digest) ?? "none",
    readLocal: async () => null,
    attestedMemory: () => [],
    remember: async () => {},
    repoId: async () => "1/1",
    pinRepo: async (repo, id) => ({ repo: world.pinned ?? repo, id }),
    now: () => NOW,
    appVersion: "1.15.1",
    minAgeMs: 7 * DAY,
    mode: "regressions",
    checkAttestations: true,
  };
}

const manifest = (version: string, extra: object = {}) =>
  JSON.stringify({ name: "Ink", version, minAppVersion: "1.0.0", ...extra });

describe("a theme update with a release", () => {
  test("is assessed like a plugin's, on theme.css", async () => {
    const a = await assessTheme(
      installed,
      info,
      "1.1.0",
      await deps({
        releases: {
          "1.1.0": { "manifest.json": manifest("1.1.0"), "theme.css": "b{}" },
        },
        attested: ["b{}", manifest("1.1.0")],
      }),
    );
    expect(a.status).toBe("ready");
    expect(a.attestations["theme.css"]).toBe("valid");
    expect(dec(a.files?.["theme.css"])).toBe("b{}");
  });

  test("too new is held by age", async () => {
    const a = await assessTheme(
      installed,
      info,
      "1.1.0",
      await deps({
        releases: {
          "1.1.0": { "manifest.json": manifest("1.1.0"), "theme.css": "b{}" },
        },
        daysAgo: 1,
      }),
    );
    expect(a.status).toBe("too-new");
  });

  test("the manifest must name the theme", async () => {
    const a = await assessTheme(
      installed,
      info,
      "1.1.0",
      await deps({
        releases: {
          "1.1.0": {
            "manifest.json": manifest("1.1.0", { name: "Other" }),
            "theme.css": "b{}",
          },
        },
      }),
    );
    expect(a.status).toBe("blocked");
    expect(a.reasons).toEqual(["the manifest's name is Other, not Ink"]);
  });

  test("a release without theme.css is blocked", async () => {
    const a = await assessTheme(
      installed,
      info,
      "1.1.0",
      await deps({
        releases: { "1.1.0": { "manifest.json": manifest("1.1.0") } },
      }),
    );
    expect(a.status).toBe("blocked");
    expect(a.reasons).toContain("the release has no theme.css");
  });
});

describe("a theme update without a release", () => {
  const head = { "manifest.json": manifest("1.1.0"), "theme.css": "h{}" };

  test.each([
    ["no release", {}],
    ["a release without manifest.json", { "1.1.0": { "theme.css": "r{}" } }],
  ])(
    "with %s, is held with the default branch's files",
    async (_n, releases) => {
      const a = await assessTheme(
        installed,
        info,
        "1.1.0",
        await deps({ releases, head }),
      );
      expect(a.status).toBe("blocked");
      expect(a.reasons).toEqual([NO_RELEASE]);
      expect(dec(a.files?.["theme.css"])).toBe("h{}");
      expect(a.digests["theme.css"]).toBe(await sha256(enc("h{}")));
      expect(a.digests["manifest.json"]).toBe(
        await sha256(enc(head["manifest.json"])),
      );
    },
  );

  test("without a manifest.json on the default branch, installs obsidian.css as Obsidian does", async () => {
    const a = await assessTheme(
      { name: "Ink", version: "0.0.0" },
      info,
      null,
      await deps({ head: { "obsidian.css": "old{}" } }),
    );
    expect(a.status).toBe("blocked");
    expect(a.version).toBe("");
    expect(dec(a.files?.["theme.css"])).toBe("old{}");
    expect(JSON.parse(dec(a.files?.["manifest.json"]))).toEqual({
      name: "Ink",
      version: "0.0.0",
      minAppVersion: "0.16.0",
      author: "Someone",
    });
  });

  test("the default branch's manifest must name the theme", async () => {
    const a = await assessTheme(
      installed,
      info,
      "1.1.0",
      await deps({
        head: { ...head, "manifest.json": manifest("1.1.0", { name: "X" }) },
      }),
    );
    expect(a.status).toBe("blocked");
    expect(a.files).toBeUndefined();
  });

  test("needing a newer Obsidian is incompatible", async () => {
    const a = await assessTheme(
      installed,
      info,
      "1.1.0",
      await deps({
        head: {
          ...head,
          "manifest.json": manifest("1.1.0", { minAppVersion: "99.0.0" }),
        },
      }),
    );
    expect(a.status).toBe("incompatible");
  });

  test("files that cannot be downloaded are a retry, with nothing to install", async () => {
    const a = await assessTheme(
      installed,
      info,
      "1.1.0",
      await deps({ head: { "manifest.json": manifest("1.1.0") } }),
    );
    expect(a.status).toBe("retry");
    expect(a.files).toBeUndefined();
  });

  test("says so when the theme moved to another repository", async () => {
    const a = await assessTheme(
      installed,
      info,
      "1.1.0",
      await deps({ head, pinned: "old/ink" }),
    );
    expect(a.reasons[0]).toContain("used to come from old/ink");
    expect(a.reasons[0]).not.toContain("plugin");
    expect(a.reasons).toContain(NO_RELEASE);
  });
});

describe("findThemeUpdate", () => {
  const theme = { name: "Ink", repo: "o/ink", version: "1.0.0" };
  const release = (version: string, extra: object = {}) => ({
    "manifest.json": manifest(version, extra),
    "theme.css": `${version}{}`,
  });

  test("offers the newest release, like a plugin's", async () => {
    const update = await findThemeUpdate(
      theme,
      await deps({
        releases: { "1.0.0": release("1.0.0"), "1.1.0": release("1.1.0") },
        trunk: "1.1.0",
      }),
    );
    expect(update?.latest).toBe("1.1.0");
    expect(update?.assessment.status).toBe("warn");
    expect(update?.assessment.attestations["theme.css"]).toBe("none");
  });

  test("leaves out a release above the default branch's version", async () => {
    const update = await findThemeUpdate(
      theme,
      await deps({ releases: { "1.1.0": release("1.1.0") }, trunk: "1.0.0" }),
    );
    expect(update).toBeNull();
  });

  test("holds a newer version on the default branch that has no release", async () => {
    const update = await findThemeUpdate(
      theme,
      await deps({ releases: { "1.0.0": release("1.0.0") }, trunk: "1.2.0" }),
    );
    expect(update?.latest).toBe("1.2.0");
    expect(update?.assessment).toMatchObject({
      version: "1.2.0",
      status: "blocked",
      reasons: [NO_RELEASE],
    });
    expect(update?.assessment.files).toBeUndefined();
  });

  test("offers nothing when the release Obsidian would install needs a newer Obsidian", async () => {
    const update = await findThemeUpdate(
      theme,
      await deps({
        releases: { "1.1.0": release("1.1.0", { minAppVersion: "9.0.0" }) },
        trunk: "1.1.0",
      }),
    );
    expect(update).toBeNull();
  });

  test("up to date", async () => {
    const update = await findThemeUpdate(
      theme,
      await deps({ releases: { "1.0.0": release("1.0.0") }, trunk: "1.0.0" }),
    );
    expect(update).toBeNull();
  });
});

describe("themeChanges", () => {
  test("theme.css as CSS, manifest.json as text, against what is installed", () => {
    const changes = themeChanges(
      { "manifest.json": '{"version":"1.0.0"}', "theme.css": "a{color:red}" },
      {
        "manifest.json": enc('{"version":"1.0.0"}'),
        "theme.css": enc("a{color:blue}"),
      },
    );
    expect(changes).toEqual([
      { name: "manifest.json", patch: "" },
      {
        name: "theme.css",
        patch: expect.stringContaining("+  color: blue") as unknown as string,
      },
    ]);
  });

  test("a file that is not installed yet shows as added", () => {
    const [change] = themeChanges(
      { "theme.css": null },
      { "theme.css": enc("a{color:red}") },
    );
    expect(change?.patch).toContain("+  color: red");
  });
});
