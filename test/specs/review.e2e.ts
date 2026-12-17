import { browser, expect } from "@wdio/globals";
import { beforeEach, describe, it } from "mocha";
import {
  clickInSettings,
  diskVersion,
  publish,
  resetDemoPlugin,
} from "./helpers";

const view = () => browser.$(".airlock-review");
const click = async (text: string, scope = ".airlock-review") => {
  const button = browser.$(scope).$(`button=${text}`);
  await button.waitForExist();
  await browser.execute(
    (el) => (el as unknown as HTMLElement).click(),
    await button,
  );
};
const waitForText = (text: string) =>
  browser.waitUntil(async () => (await view().getText()).includes(text), {
    timeoutMsg: `the review page never showed "${text}"`,
  });

describe("The review page", () => {
  beforeEach(async () => {
    await resetDemoPlugin();
    await publish({ daysAgo: 1 });
    await browser.executeObsidian(({ app }) =>
      app.workspace.detachLeavesOfType("airlock-review"),
    );
    await clickInSettings("Update");
    await view().$(".airlock-summary").waitForExist();
  });

  it("opens on a held update and says why", async () => {
    await waitForText("younger than the minimum age");
    await waitForText("main.js: no attestation");
  });

  it("shows release notes as text, without rendering them", async () => {
    await waitForText("```dataviewjs");
    expect(await view().$("img").isExisting()).toBe(false);
  });

  it("shows the source diff inside Obsidian", async () => {
    await click("Source changes");
    await waitForText("src/main.ts");
  });

  it("shows the diff of the shipped main.js", async () => {
    await click("Shipped code");
    await waitForText("shipped change");
  });

  it("installs only after the override is confirmed", async () => {
    await click("Install anyway");
    expect(await diskVersion()).toBe("1.0.0");
    await click("Install 2.0.0", ".modal");
    await browser.waitUntil(async () => (await diskVersion()) === "2.0.0");
  });
});
