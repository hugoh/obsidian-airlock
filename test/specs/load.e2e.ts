import { browser, expect } from "@wdio/globals";
import { describe, it } from "mocha";

describe("Airlock", () => {
  it("loads", async () => {
    const loaded = await browser.executeObsidian(
      ({ app }) =>
        "airlock" in
        (app as unknown as { plugins: { plugins: object } }).plugins.plugins,
    );
    expect(loaded).toBe(true);
  });
});
