import { browser } from "@wdio/globals";

interface Scenario {
  daysAgo: number;
  tamper?: boolean;
  attestation?: "rejected";
}

export async function setAirlockEnabled(enabled: boolean) {
  await browser.executeObsidian(async ({ app }, on) => {
    const plugins = (app as any).plugins;
    if (on && !plugins.plugins.airlock) await plugins.enablePlugin("airlock");
  }, enabled);
}

export async function resetDemoPlugin() {
  await browser.executeObsidian(async ({ app }) => {
    const plugins = (app as any).plugins;
    const adapter = app.vault.adapter;
    const dir = `${app.vault.configDir}/plugins/demo`;
    if (!(await adapter.exists(dir))) await adapter.mkdir(dir);
    await adapter.write(
      `${dir}/manifest.json`,
      JSON.stringify({
        id: "demo",
        name: "Demo",
        version: "1.0.0",
        minAppVersion: "1.0.0",
        description: "",
        author: "",
      }),
    );
    await adapter.write(
      `${dir}/main.js`,
      "module.exports = class extends require('obsidian').Plugin {};",
    );
    await plugins.loadManifests();
  });
}

export async function setToken(token: string) {
  await browser.executeObsidian(async ({ app }, value) => {
    (app as any).secretStorage.setSecret("airlock-test", value);
    await (app as any).plugins.plugins.airlock.updateSettings({
      tokenSecret: "airlock-test",
    });
  }, token);
}

/** Serves release 2.0.0 of the demo plugin to Airlock in place of GitHub. */
export async function publish(scenario: Scenario) {
  await setToken("test-token");
  await browser.executeObsidian(async ({ app }, s) => {
    const airlock = (app as any).plugins.plugins.airlock;
    const enc = (text: string) => new TextEncoder().encode(text);
    const hash = async (data: Uint8Array) =>
      Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", data.slice())),
        (b) => b.toString(16).padStart(2, "0"),
      ).join("");
    const files: Record<string, string> = {
      "main.js":
        "module.exports = class extends require('obsidian').Plugin {}; var x = 'shipped change';",
      "manifest.json": JSON.stringify({
        id: "demo",
        name: "Demo",
        version: "2.0.0",
        minAppVersion: "1.0.0",
        description: "",
        author: "",
      }),
    };
    const date = new Date(Date.now() - s.daysAgo * 86_400_000).toISOString();
    const base = "https://github.com/test/demo/releases/download/2.0.0/";
    const release = {
      tag_name: "2.0.0",
      draft: false,
      prerelease: false,
      published_at: date,
      body: "Second release\n![x](https://tracker.example/p.png)\n```dataviewjs\nwindow.pwned = true\n```",
      assets: await Promise.all(
        Object.entries(files).map(async ([name, text]) => ({
          name,
          browser_download_url: base + name,
          updated_at: date,
          digest: `sha256:${await hash(enc(text))}`,
        })),
      ),
    };
    if (s.tamper) files["main.js"] += "\n// swapped";
    const json = (value: unknown, status = 200) => ({
      status,
      headers: {},
      body: enc(JSON.stringify(value)),
    });
    airlock.github.cache.clear();
    airlock.http = async (url: string) => {
      if (url.startsWith(base)) {
        return {
          status: 200,
          headers: {},
          body: enc(files[url.slice(base.length)] ?? ""),
        };
      }
      if (url.endsWith("/releases/tags/2.0.0")) return json(release);
      if (url.includes("/releases?")) return json([release]);
      if (url.includes("/compare/")) {
        return json({
          files: [
            {
              filename: "src/main.ts",
              status: "modified",
              patch: "@@ -1 +1 @@\n-a\n+b",
            },
          ],
        });
      }
      if (url.includes("/attestations/")) {
        return s.attestation
          ? json({ attestations: [{ bundle: {} }] })
          : json({}, 404);
      }
      return json({}, 404);
    };
    airlock.verifier = async () => ({ kind: "rejected" });
    (app as any).plugins.updates = {
      demo: {
        repo: "test/demo",
        version: "2.0.0",
        manifest: { id: "demo", name: "Demo" },
      },
    };
  }, scenario);
}

export async function clickInSettings(label: string) {
  const found = await browser.executeObsidian(async ({ app }, text) => {
    const { setting, plugins } = app as any;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    setting.open();
    setting.openTabById("community-plugins");
    setting.activeTab?.update?.();
    await sleep(800);
    const button = Array.from<HTMLElement>(
      setting.modalEl.querySelectorAll("button, [aria-label]"),
    ).find(
      (el) => el.textContent === text || el.getAttribute("aria-label") === text,
    );
    button?.click();
    await sleep(1500);
    delete plugins.updates.demo;
    setting.close();
    return !!button;
  }, label);
  if (!found) throw new Error(`No "${label}" button in the settings`);
}

export async function diskVersion(): Promise<string> {
  return browser.executeObsidian(async ({ app }) => {
    const path = `${app.vault.configDir}/plugins/demo/manifest.json`;
    return (
      JSON.parse(await app.vault.adapter.read(path)) as { version: string }
    ).version;
  });
}
