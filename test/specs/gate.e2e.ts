import { browser, expect } from "@wdio/globals";
import { beforeEach, describe, it } from "mocha";
import {
  clickInSettings,
  diskVersion,
  publish,
  resetDemoPlugin,
  setAirlockEnabled,
  setToken,
} from "./helpers";

describe("The built-in updater, with Airlock on", () => {
  beforeEach(async () => {
    await setAirlockEnabled(true);
    await resetDemoPlugin();
  });

  for (const button of ["Update", "Update all"]) {
    it(`holds a too-new release when "${button}" is clicked`, async () => {
      await publish({ daysAgo: 1 });
      await clickInSettings(button);
      expect(await diskVersion()).toBe("1.0.0");
    });

    it(`installs an old enough release when "${button}" is clicked`, async () => {
      await publish({ daysAgo: 30 });
      await clickInSettings(button);
      expect(await diskVersion()).toBe("2.0.0");
    });
  }

  it("refuses a file that does not match its digest, and touches nothing", async () => {
    await publish({ daysAgo: 30, tamper: true });
    await clickInSettings("Update");
    expect(await diskVersion()).toBe("1.0.0");
  });

  it("refuses a release whose attestation fails verification", async () => {
    await publish({ daysAgo: 30, attestation: "rejected" });
    await clickInSettings("Update");
    expect(await diskVersion()).toBe("1.0.0");
  });

  it("makes no attestation requests without a token", async () => {
    await publish({ daysAgo: 30, attestation: "rejected" });
    await setToken("");
    await browser.executeObsidian(({ app }) => {
      const airlock = (app as any).plugins.plugins.airlock;
      const http = airlock.http;
      (window as any).airlockUrls = [];
      airlock.http = (url: string, headers: object) => {
        (window as any).airlockUrls.push(url);
        return http(url, headers);
      };
    });
    await clickInSettings("Update");
    const urls = await browser.execute(
      () => (window as any).airlockUrls as string[],
    );
    expect(urls.some((url) => url.includes("/releases/tags/2.0.0"))).toBe(true);
    expect(urls.filter((url) => url.includes("/attestations/"))).toEqual([]);
    expect(await diskVersion()).toBe("2.0.0");
  });

  it("installs a held release once the exact files are approved", async () => {
    await publish({ daysAgo: 1 });
    const installed = await browser.executeObsidian(async ({ app }) => {
      const airlock = (app as any).plugins.plugins.airlock;
      const reviewed = await airlock.assessVersion(
        "demo",
        "test/demo",
        "2.0.0",
      );
      return (
        await airlock.install("demo", "test/demo", "2.0.0", {
          digests: reviewed.digests,
          override: true,
        })
      ).installed as boolean;
    });
    expect(installed).toBe(true);
    expect(await diskVersion()).toBe("2.0.0");
  });

  it("gets out of the way when Airlock is disabled", async () => {
    const same = await browser.executeObsidian(async ({ app }) => {
      const plugins = (app as any).plugins;
      const gated = plugins.installPlugin;
      await plugins.disablePlugin("airlock");
      return plugins.installPlugin === gated;
    });
    expect(same).toBe(false);
  });
});
