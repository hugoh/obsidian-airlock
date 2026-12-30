import { browser, expect } from "@wdio/globals";
import { describe, it } from "mocha";
import { startupCheckDone } from "./helpers";

async function render(gateActive: boolean, count: number) {
  return browser.executeObsidian(
    ({ app }, active, ready) => {
      const airlock = (app as any).plugins.plugins.airlock;
      const before = { gate: airlock.gateActive, pending: airlock.pending };
      airlock.gateActive = active;
      airlock.pending = Array.from({ length: ready }, () => ({
        id: "airlock",
        installed: airlock.manifest.version,
        assessment: { status: "ready" },
      }));
      airlock.renderBadges();
      airlock.gateActive = before.gate;
      airlock.pending = before.pending;
      const el = airlock.statusEl as HTMLElement;
      return {
        shown: el.isShown(),
        text: el.textContent,
        tooltip: el.getAttribute("aria-label"),
        icon: !!el.querySelector("svg"),
        ribbon:
          airlock.ribbonEl.querySelector(".airlock-badge")?.textContent ?? null,
      };
    },
    gateActive,
    count,
  );
}

describe("The status bar", () => {
  it("shows a count, a warning, or nothing", async () => {
    await startupCheckDone();
    expect(await render(true, 3)).toEqual({
      shown: true,
      text: "3",
      tooltip: "3 updates ready to review",
      icon: true,
      ribbon: "3",
    });
    expect(await render(false, 0)).toMatchObject({
      shown: true,
      text: "Airlock: not protecting updates",
      icon: true,
      ribbon: null,
    });
    expect(await render(true, 0)).toMatchObject({ shown: false, ribbon: null });
  });
});
