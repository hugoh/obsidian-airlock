import { browser, expect } from "@wdio/globals";
import { afterEach, beforeEach, describe, it } from "mocha";
import {
  diskVersion,
  publish,
  resetDemoPlugin,
  setAirlockEnabled,
} from "./helpers";

async function startWithData(data: string) {
  return browser.executeObsidian(async ({ app }, contents) => {
    const plugins = (app as any).plugins;
    const path = `${app.vault.configDir}/plugins/airlock/data.json`;
    await plugins.disablePlugin("airlock");
    const real = plugins.installPlugin;
    let reachedObsidian = false;
    plugins.installPlugin = async () => {
      reachedObsidian = true;
      return true;
    };
    await app.vault.adapter.write(path, contents);
    try {
      await plugins.enablePlugin("airlock");
    } catch {
      // What matters is what the updater does next.
    }
    await plugins.installPlugin("test/demo", "2.0.0", { id: "demo" });
    await plugins.disablePlugin("airlock");
    plugins.installPlugin = real;
    await app.vault.adapter.write(path, "{}");
    await plugins.enablePlugin("airlock");
    return reachedObsidian;
  }, data);
}

describe("Attacks on the gate", () => {
  beforeEach(async () => {
    await setAirlockEnabled(true);
    await resetDemoPlugin();
  });

  afterEach(async () => {
    await browser.executeObsidian(async ({ app }) => {
      const plugins = (app as any).plugins;
      await plugins.disablePlugin("airlock");
      await app.vault.adapter.write(
        `${app.vault.configDir}/plugins/airlock/data.json`,
        "{}",
      );
      await plugins.enablePlugin("airlock");
    });
  });

  for (const [what, data] of [
    ["truncated", '{"mode": "requ'],
    ["malformed", '{"overrides": {"demo": null}}'],
    ["not an object", '"hello"'],
  ] as const) {
    it(`holds updates when data.json is ${what}`, async () => {
      expect(await startWithData(data)).toBe(false);
    });
  }

  it("holds other updates while Airlock is updating itself", async () => {
    const reachedObsidian = await browser.executeObsidian(async ({ app }) => {
      const plugins = (app as any).plugins;
      await plugins.disablePlugin("airlock");
      const real = plugins.installPlugin;
      const realEnable = plugins.enablePlugin;
      let reached = false;
      plugins.installPlugin = async () => {
        reached = true;
        return true;
      };
      await plugins.enablePlugin("airlock");
      plugins.enablePlugin = async function (id: string) {
        if (id === "airlock") {
          await plugins.installPlugin("test/demo", "2.0.0", { id: "demo" });
        }
        return realEnable.call(this, id);
      };
      const airlock = plugins.plugins.airlock;
      const dir = plugins.manifests.airlock.dir;
      const read = async (name: string) =>
        new Uint8Array(await app.vault.adapter.readBinary(`${dir}/${name}`));
      const files = {
        "main.js": await read("main.js"),
        "manifest.json": await read("manifest.json"),
        "styles.css": await read("styles.css"),
      };
      airlock.assessVersion = async () => ({
        version: "9.9.9",
        status: "ready",
        reasons: [],
        readyAt: 0,
        attestations: {},
        digests: {},
        files,
      });
      try {
        await airlock.install("airlock", "test/airlock", "9.9.9");
      } finally {
        plugins.enablePlugin = realEnable;
        await plugins.disablePlugin("airlock");
        plugins.installPlugin = real;
        await realEnable.call(plugins, "airlock");
      }
      return reached;
    });
    expect(reachedObsidian).toBe(false);
  });

  it("holds an update that comes from a different repository than before", async () => {
    await publish({ daysAgo: 30 });
    const result = await browser.executeObsidian(async ({ app }) => {
      const airlock = (app as any).plugins.plugins.airlock;
      await airlock.assessVersion("demo", "original/demo", "2.0.0");
      return airlock.assessVersion("demo", "test/demo", "2.0.0");
    });
    expect(result.status).toBe("blocked");
    expect(result.reasons.join(" ")).toContain("original/demo");
    expect(await diskVersion()).toBe("1.0.0");
  });
});
