import { browser, expect } from "@wdio/globals";
import { afterEach, describe, it } from "mocha";
import { setToken } from "./helpers";

async function openSettingsWith(token: string, status: number) {
  await setToken(token);
  await browser.executeObsidian(({ app }, code) => {
    (app as any).plugins.plugins.airlock.http = async () => ({
      status: code,
      headers: {},
      body: new TextEncoder().encode(JSON.stringify({ login: "octocat" })),
    });
    const { setting } = app as any;
    setting.open();
    setting.openTabById("airlock");
  }, status);
}

const shows = (text: string) =>
  browser.waitUntil(
    // Settings open in their own window, out of reach of browser.$().
    () =>
      browser.executeObsidian(
        ({ app }, expected) =>
          !!(app as any).setting.modalEl
            .querySelector(".airlock-token-status")
            ?.textContent?.includes(expected),
        text,
      ),
    { timeoutMsg: `the token status never showed "${text}"` },
  );

describe("The GitHub token setting", () => {
  afterEach(async () => {
    await browser.executeObsidian(({ app }) => (app as any).setting.close());
  });

  it("takes the token in one masked field, and keeps it out of data.json", async () => {
    await openSettingsWith("", 200);
    await shows("Attestation checks are off");
    const type = await browser.executeObsidian(({ app }) => {
      const input = (app as any).setting.modalEl.querySelector(
        ".airlock-token input",
      );
      if (!input) return null;
      input.value = "  github_pat_typed  ";
      input.dispatchEvent(new input.ownerDocument.defaultView.Event("input"));
      return input.type as string;
    });
    expect(type).toBe("password");
    await shows("✓ Token is valid (signed in as octocat)");
    const stored = await browser.executeObsidian(async ({ app }) => {
      const airlock = (app as any).plugins.plugins.airlock;
      return {
        secret: (app as any).secretStorage.getSecret("airlock-github-token"),
        saved: JSON.stringify(await airlock.loadData()),
      };
    });
    expect(stored.secret).toBe("github_pat_typed");
    expect(stored.saved).not.toContain("github_pat_typed");
  });

  it("confirms a working token", async () => {
    await openSettingsWith("good", 200);
    await shows("✓ Token is valid (signed in as octocat)");
  });

  it("flags a rejected token", async () => {
    await openSettingsWith("bad", 401);
    await shows("✗ GitHub rejected this token");
  });

  it("says checks are off without a token", async () => {
    await openSettingsWith("", 200);
    await shows("⚠ No token on this device. Attestation checks are off");
    const [color, error] = await browser.executeObsidian(({ app }) => {
      const status = (app as any).setting.modalEl.querySelector(
        ".airlock-token-status",
      );
      const win = status.ownerDocument.defaultView;
      const probe = status.parentElement.createDiv();
      probe.style.color = "var(--text-error)";
      const colors = [status, probe].map(
        (el) => win.getComputedStyle(el).color,
      );
      probe.remove();
      return colors;
    });
    expect(color).toBe(error);
  });

  it("does not call a token invalid when GitHub is down", async () => {
    await openSettingsWith("good", 500);
    await shows("Could not check the token: GitHub answered 500");
  });
});
