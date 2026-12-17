import { browser } from "@wdio/globals";
import { describe, it } from "mocha";
import { publish, resetDemoPlugin } from "./helpers";

const row = (id: string, text: string) =>
  browser.waitUntil(
    () =>
      browser.execute(
        (plugin, expected) =>
          !!document
            .querySelector(`.airlock-status tr[data-plugin="${plugin}"]`)
            ?.textContent?.includes(expected),
        id,
        text,
      ),
    { timeoutMsg: `the ${id} row never showed "${text}"` },
  );

describe("The installed plugins page", () => {
  it("shows versions, ages, attestations and the policy verdict", async () => {
    await resetDemoPlugin();
    await publish({ daysAgo: 3, attestation: "rejected" });
    await browser.executeObsidian(({ app }) => {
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
      (app as any).commands.executeCommandById("airlock:status");
    });
    await row("demo", "1.0.0 · age unknown");
    await row("demo", "2.0.0 · 3 days");
    await row("demo", "failed verification");
    await row("demo", "Blocked");
    await row("airlock", "Not in the community directory");
  });
});
