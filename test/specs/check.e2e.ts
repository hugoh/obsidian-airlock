import { browser } from "@wdio/globals";
import { describe, it } from "mocha";

async function runCommandWith(status: number) {
  await browser.waitUntil(() =>
    browser.executeObsidian(
      ({ app }) => !(app as any).plugins.plugins.airlock.checking,
    ),
  );
  await browser.executeObsidian(({ app }, code) => {
    const airlock = (app as any).plugins.plugins.airlock;
    for (const el of Array.from(document.querySelectorAll(".notice")))
      el.remove();
    airlock.http = async () => ({
      status: code,
      headers: {},
      body: new TextEncoder().encode("[]"),
    });
    (app as any).commands.executeCommandById("airlock:check");
  }, status);
}

const notice = (text: string) =>
  browser.waitUntil(
    () =>
      browser.execute(
        (expected) =>
          Array.from(document.querySelectorAll(".notice")).some((el) =>
            el.textContent?.includes(expected),
          ),
        text,
      ),
    { timeout: 5000, timeoutMsg: `no notice said "${text}"` },
  );

describe("Check for plugin updates", () => {
  it("says so when there is nothing to update", async () => {
    await runCommandWith(200);
    await notice("no updates found");
  });

  it("says so when the check fails", async () => {
    await runCommandWith(500);
    await notice("the update check failed");
  });
});
