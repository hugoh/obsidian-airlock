import * as path from "node:path";
import { browser, expect } from "@wdio/globals";
import { describe, it } from "mocha";
import { setToken, startupCheckDone } from "../specs/helpers";

interface Release {
  version: string;
  daysAgo: number;
  attested: boolean;
}

interface Project {
  name: string;
  theme?: true;
  /** Oldest first; the first one is installed. */
  releases: [Release, ...Release[]];
}

const release = (
  version: string,
  daysAgo: number,
  attested = true,
): Release => ({ version, daysAgo, attested });

// Made up, so that the README does not call a real plugin blocked.
const PROJECTS: Project[] = [
  {
    name: "Kanban Lanes",
    releases: [
      release("1.8.2", 60),
      release("1.9.0", 16),
      release("1.10.0", 2),
    ],
  },
  {
    name: "Reading List",
    releases: [release("0.6.1", 120, false), release("0.7.0", 21, false)],
  },
  {
    name: "Quick Tables",
    releases: [release("3.1.0", 45), release("3.1.1", 3)],
  },
  {
    name: "Weather Notes",
    releases: [release("1.2.0", 200), release("1.3.0", 9, false)],
  },
  {
    name: "Paper Lantern",
    theme: true,
    releases: [release("4.0.0", 75), release("4.1.0", 14)],
  },
];

/** Installs the first release of each project, and serves them all in place of GitHub. */
async function installProjects() {
  await browser.executeObsidian(async ({ app }, projects) => {
    const { plugins, customCss } = app as any;
    const airlock = plugins.plugins.airlock;
    const { adapter, configDir } = app.vault;
    const encode = (text: string) => new TextEncoder().encode(text);
    const json = (value: unknown, status = 200) => ({
      status,
      headers: {},
      body: encode(JSON.stringify(value)),
    });
    const sha256 = async (text: string) =>
      Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", encode(text))),
        (b) => b.toString(16).padStart(2, "0"),
      ).join("");

    const responses = new Map<string, unknown>();
    const downloads = new Map<string, string>();
    const directory: object[] = [];
    const themes: object[] = [];

    for (const [i, { name, theme, releases }] of projects.entries()) {
      const id = name.toLowerCase().replace(/ /g, "-");
      const repo = `example/${id}`;
      const api = `https://api.github.com/repos/${repo}`;
      const filesOf = (version: string): Record<string, string> => ({
        "manifest.json": JSON.stringify({
          ...(!theme && { id }),
          name,
          version,
          minAppVersion: "1.0.0",
          description: "",
          author: "",
        }),
        ...(theme
          ? { "theme.css": `/* ${id} ${version} */` }
          : {
              "main.js": `module.exports = class extends require("obsidian").Plugin {}; // ${id} ${version}`,
            }),
      });

      const dir = theme
        ? `${customCss.getThemeFolder()}/${name}`
        : `${configDir}/plugins/${id}`;
      await adapter.mkdir(dir);
      for (const [file, text] of Object.entries(filesOf(releases[0].version))) {
        await adapter.write(`${dir}/${file}`, text);
      }

      (theme ? themes : directory).push({ id, name, repo });
      responses.set(api, { id: i + 1, owner: { id: 1 } });
      const published: object[] = [];
      for (const { version, daysAgo, attested } of releases) {
        const date = new Date(Date.now() - daysAgo * 86_400_000).toISOString();
        const assets: object[] = [];
        for (const [file, text] of Object.entries(filesOf(version))) {
          const url = `https://github.com/${repo}/releases/download/${version}/${file}`;
          const digest = await sha256(text);
          downloads.set(url, text);
          assets.push({
            name: file,
            browser_download_url: url,
            updated_at: date,
            digest: `sha256:${digest}`,
          });
          if (!attested) continue;
          const statement = {
            predicateType: "https://slsa.dev/provenance/v1",
            subject: [{ digest: { sha256: digest } }],
          };
          responses.set(`${api}/attestations/sha256:${digest}`, {
            attestations: [{ bundle: { statement } }],
          });
        }
        const entry = {
          tag_name: version,
          draft: false,
          prerelease: false,
          published_at: date,
          body: "",
          assets,
        };
        published.push(entry);
        responses.set(`${api}/releases/tags/${version}`, entry);
        responses.set(
          `https://raw.githubusercontent.com/${repo}/HEAD/manifest.json`,
          { version },
        );
      }
      responses.set(`${api}/releases?per_page=100`, published);
    }

    const lists =
      "https://raw.githubusercontent.com/obsidianmd/obsidian-releases/HEAD";
    responses.set(`${lists}/community-plugins.json`, directory);
    responses.set(`${lists}/community-css-themes.json`, themes);

    airlock.github.cache.clear();
    // A real rate limit hit at startup would otherwise block the fake GitHub.
    airlock.github.cooldowns.clear();
    airlock.http = async (url: string) => {
      const file = downloads.get(url);
      if (file !== undefined) {
        return { status: 200, headers: {}, body: encode(file) };
      }
      return responses.has(url) ? json(responses.get(url)) : json({}, 404);
    };
    airlock.verifier = async (
      _repo: string,
      { statement }: { statement: object },
    ) => ({ kind: "verified", payload: encode(JSON.stringify(statement)) });
    await plugins.loadManifests();
    await customCss.readThemes();
  }, PROJECTS);
}

describe("Screenshots", () => {
  it("captures the list of updates", async () => {
    await startupCheckDone();
    await installProjects();
    await browser.executeObsidian(async ({ app }) => {
      const airlock = (app as any).plugins.plugins.airlock;
      // Setting the token would otherwise start a second check during the capture.
      airlock.policyDelayMs = 1_000_000;
      await airlock.updateSettings({ notice: false });
    });
    await setToken("test-token");
    const states = await browser.executeObsidian(async ({ app }) => {
      const airlock = (app as any).plugins.plugins.airlock;
      // Obsidian would otherwise follow the appearance of the system.
      (app as any).changeTheme("moonstone");
      await airlock.check();
      app.workspace.leftSplit.collapse();
      app.workspace.rightSplit.collapse();
      await airlock.openReview(null);
      return {
        light: document.body.hasClass("theme-light"),
        errors: [...airlock.errors, ...airlock.failures],
        rows: Object.fromEntries(
          airlock
            .rows()
            .filter((row: { isUpdate: boolean }) => row.isUpdate)
            .map((row: { name: string; state: string }) => [
              row.name,
              row.state,
            ]),
        ),
      };
    });
    expect(states).toEqual({
      light: true,
      errors: [],
      rows: {
        "Kanban Lanes": "ready",
        "Paper Lantern": "ready",
        "Reading List": "warn",
        "Quick Tables": "too-new",
        "Weather Notes": "blocked",
      },
    });
    // A resting pointer would highlight whichever button is under it.
    await browser.action("pointer").move({ x: 2, y: 2 }).perform();
    await browser.pause(1000);
    await browser
      .$(".airlock-review")
      .saveScreenshot(path.resolve("media/screenshot.png"));
  });

  it("captures the window at the size the community directory asks for", async () => {
    await browser.sendCommand("Emulation.setDeviceMetricsOverride", {
      width: 1200,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await browser.pause(1000);
    await browser.saveScreenshot(path.resolve("media/listing.png"));
  });
});
