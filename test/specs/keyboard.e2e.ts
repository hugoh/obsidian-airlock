import { browser, expect } from "@wdio/globals";
import { beforeEach, describe, it } from "mocha";
import { diskVersion, publish, resetDemoPlugin } from "./helpers";

const focused = () =>
  browser.execute(() => document.activeElement?.textContent ?? "");
const waitFor = (selector: string) =>
  browser.$(`.airlock-review ${selector}`).waitForExist();

describe("The review pages, from the keyboard", () => {
  beforeEach(async () => {
    await resetDemoPlugin();
    await publish({ daysAgo: 1 });
    await browser.executeObsidian(({ app }) =>
      app.workspace.detachLeavesOfType("airlock-review"),
    );
    await browser.executeObsidian(async ({ app }) => {
      const airlock = (app as any).plugins.plugins.airlock;
      airlock.pending = [
        {
          id: "demo",
          name: "Demo",
          repo: "test/demo",
          installed: "1.0.0",
          latest: "2.0.0",
          assessment: { version: "2.0.0", status: "too-new", reasons: [] },
        },
      ];
      await airlock.openReview(null);
    });
    await waitFor(".airlock-item");
  });

  it("opens a review, moves through it and comes back", async () => {
    await browser.keys("j");
    expect(await focused()).toBe("Review");
    await browser.keys("Enter");
    await waitFor(".airlock-summary");

    await browser.keys("2");
    await waitFor("summary");
    await browser.keys("j");
    expect(await focused()).toContain("src/main.ts");
    await browser.keys("e");
    await browser.waitUntil(() =>
      browser.execute(() => !!document.querySelector("details[open]")),
    );

    await browser.keys("Escape");
    await waitFor(".airlock-item");
    expect(await focused()).toBe("Review");
  });

  it("lists the keys on ?", async () => {
    await browser.keys("?");
    await browser.$(".modal").waitForExist();
    expect(await browser.$(".modal").getText()).toContain("Check now");
    await browser.keys("Escape");
    await browser.$(".modal").waitForExist({ reverse: true });
  });

  it("switches between the two pages", async () => {
    await browser.keys("2");
    await waitFor(".airlock-status");
    await browser.keys("1");
    await waitFor(".airlock-item");
  });

  it("focuses the install button without pressing it", async () => {
    await browser.keys("j");
    await browser.keys("Enter");
    await waitFor(".airlock-summary");
    await browser.keys("i");
    expect(await focused()).toBe("Install anyway");
    expect(await diskVersion()).toBe("1.0.0");
    await browser.keys("Enter");
    await browser.$(".modal").waitForExist();
    expect(await focused()).toBe("Cancel");
    await browser.keys("Escape");
    expect(await diskVersion()).toBe("1.0.0");
  });
});
