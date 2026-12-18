import { browser } from "@wdio/globals";
import { describe, it } from "mocha";
import { diskVersion, publish, resetDemoPlugin } from "./helpers";

describe("Install all ready", () => {
  it("installs every plugin that passed its checks", async () => {
    await resetDemoPlugin();
    await publish({ daysAgo: 30 });
    await browser.executeObsidian(async ({ app }) => {
      const airlock = (app as any).plugins.plugins.airlock;
      const assessment = await airlock.assessVersion(
        "demo",
        "test/demo",
        "2.0.0",
      );
      airlock.pending = [
        {
          id: "demo",
          name: "Demo",
          repo: "test/demo",
          installed: "1.0.0",
          latest: "2.0.0",
          assessment,
        },
      ];
      airlock.changed();
      await airlock.openReview(null);
    });
    const button = browser.$(".airlock-review").$("button=Install all ready");
    await button.waitForExist();
    await browser.execute(
      (el) => (el as unknown as HTMLElement).click(),
      await button,
    );
    await browser.waitUntil(async () => (await diskVersion()) === "2.0.0", {
      timeoutMsg: "the ready update was never installed",
    });
  });
});
