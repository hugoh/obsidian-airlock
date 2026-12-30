import { browser, expect } from "@wdio/globals";
import { describe, it } from "mocha";
import { publish, resetDemoPlugin, setToken } from "./helpers";

const row = (key: string, text: string) =>
  browser.waitUntil(
    () =>
      browser.execute(
        (id, expected) =>
          !!document
            .querySelector(`.airlock-review [data-row="${id}"]`)
            ?.textContent?.includes(expected),
        key,
        text,
      ),
    { timeoutMsg: `the ${key} row never showed "${text}"` },
  );

describe("The list of everything installed", () => {
  it("shows what the last check found, without asking again", async () => {
    await resetDemoPlugin();
    await publish({ daysAgo: 3, attestation: "rejected" });
    await browser.executeObsidian(async ({ app }) => {
      const airlock = (app as any).plugins.plugins.airlock;
      const http = airlock.http;
      airlock.http = async (url: string, headers: object) =>
        url.includes("community-plugins.json")
          ? {
              status: 200,
              headers: {},
              body: new TextEncoder().encode(
                JSON.stringify([{ id: "demo", repo: "test/demo" }]),
              ),
            }
          : http(url, headers);
      await airlock.check();
      airlock.http = async () => {
        throw new Error("no requests expected");
      };
      (app as any).commands.executeCommandById("airlock:status");
    });
    await row("demo", "1.0.0 → 2.0.0");
    await row("demo", "3 days old");
    await row("demo", "failed verification");
    await row("demo", "Blocked");
    await row("airlock", "Not in the community directory");
    expect(
      await browser.$(".airlock-review .airlock-last-checked").getText(),
    ).toBe("Last checked just now");

    const attestationFilter = () =>
      browser.$('.airlock-review [data-key="unattested"]').isExisting();
    expect(await attestationFilter()).toBe(true);
    await setToken("");
    await browser.keys("2");
    expect(await attestationFilter()).toBe(false);

    await browser.keys("1");
    await browser.waitUntil(
      async () =>
        !(await browser.$('.airlock-review [data-row="airlock"]').isExisting()),
    );
    await row("demo", "Blocked");
    expect(
      await browser.$(".airlock-review .airlock-tabs").getText(),
    ).toContain("Updates (1)");
  });
});
