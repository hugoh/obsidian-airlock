import { browser, expect } from "@wdio/globals";
import { afterEach, describe, it } from "mocha";
import { diskVersion, publish, resetDemoPlugin } from "./helpers";

async function startOnMobile(enableMobile: boolean) {
  return browser.executeObsidian(async ({ app, obsidian }, on) => {
    const plugins = (app as any).plugins;
    const stock = plugins.installPlugin;
    await plugins.plugins.airlock.updateSettings({ enableMobile: on });
    await plugins.disablePlugin("airlock");
    const unpatched = plugins.installPlugin;
    (obsidian.Platform as any).isMobile = true;
    await plugins.enablePlugin("airlock");
    (window as any).airlockMobileVerifier = plugins.plugins.airlock.verifier;
    return {
      patched: plugins.installPlugin !== unpatched,
      wasPatchedOnDesktop: stock !== unpatched,
    };
  }, enableMobile);
}

describe("On mobile", () => {
  afterEach(async () => {
    await browser.executeObsidian(async ({ app, obsidian }) => {
      const real = (window as any).airlockRealVerify;
      if (real) Object.getPrototypeOf(crypto.subtle).verify = real;
      const plugins = (app as any).plugins;
      (obsidian.Platform as any).isMobile = false;
      await plugins.disablePlugin("airlock");
      await plugins.enablePlugin("airlock");
    });
  });

  it("blocks updates until they are allowed, without downloading anything", async () => {
    await resetDemoPlugin();
    await publish({ daysAgo: 30 });
    expect((await startOnMobile(false)).patched).toBe(true);
    const result = await browser.executeObsidian(async ({ app }) => {
      const plugins = (app as any).plugins;
      const airlock = plugins.plugins.airlock;
      const requests: string[] = [];
      airlock.http = async (url: string) => {
        requests.push(url);
        throw new Error("no requests expected");
      };
      for (const el of Array.from(document.querySelectorAll(".notice"))) {
        el.remove();
      }
      const installed = (await plugins.installPlugin("test/demo", "2.0.0", {
        id: "demo",
        name: "Demo",
      })) as boolean;
      return {
        installed,
        requests,
        notices: Array.from(document.querySelectorAll(".notice"))
          .map((el) => el.textContent)
          .join("\n"),
      };
    });
    expect(result.installed).toBe(false);
    expect(result.requests).toEqual([]);
    expect(result.notices).toContain("plugin updates are turned off on mobile");
    expect(await diskVersion()).toBe("1.0.0");
  });

  it("verifies signatures on mobile like on desktop", async () => {
    expect((await startOnMobile(true)).patched).toBe(true);
    const { ed25519, problem } = await browser.executeObsidian(
      async ({ app }) => ({
        // Missing before Chromium 137, which the oldest installer in the CI matrix predates.
        ed25519: await crypto.subtle
          .generateKey({ name: "Ed25519" }, false, ["sign", "verify"])
          .then(
            () => true,
            () => false,
          ),
        problem: (await (
          app as any
        ).plugins.plugins.airlock.signatureProblem()) as string | null,
      }),
    );
    if (ed25519) expect(problem).toBeNull();
    else expect(problem).toContain("no Ed25519 support");
  });

  it("warns, and labels signatures as unverified, when WebCrypto verification is missing", async () => {
    await browser.executeObsidian(() => {
      const proto = Object.getPrototypeOf(crypto.subtle);
      (window as any).airlockRealVerify = proto.verify;
      proto.verify = () =>
        Promise.reject(new DOMException("nope", "NotSupportedError"));
    });
    expect((await startOnMobile(true)).patched).toBe(true);
    await resetDemoPlugin();
    await publish({ daysAgo: 30 });
    const attestations = await browser.executeObsidian(async ({ app }) => {
      const airlock = (app as any).plugins.plugins.airlock;
      const original = airlock.http;
      airlock.http = async (url: string, headers: object) => {
        const res = await original(url, headers);
        if (url.endsWith("/releases/tags/2.0.0")) {
          const release = JSON.parse(new TextDecoder().decode(res.body));
          const digest = release.assets
            .find((a: { name: string }) => a.name === "main.js")
            .digest.slice(7);
          (window as any).airlockTestDigest = digest;
        }
        if (
          url.includes(
            `/attestations/sha256:${(window as any).airlockTestDigest}`,
          )
        ) {
          const payload = btoa(
            JSON.stringify({
              predicateType: "https://slsa.dev/provenance/v1",
              subject: [
                { digest: { sha256: (window as any).airlockTestDigest } },
              ],
            }),
          );
          return {
            status: 200,
            headers: {},
            body: new TextEncoder().encode(
              JSON.stringify({
                attestations: [{ bundle: { dsseEnvelope: { payload } } }],
              }),
            ),
          };
        }
        return res;
      };
      airlock.verifier = (window as any).airlockMobileVerifier;
      const a = await airlock.assessVersion("demo", "test/demo", "2.0.0");
      return a.attestations;
    });
    expect(attestations["main.js"]).toBe("present");
    await browser.executeObsidian(({ app }) => {
      (app as any).commands.executeCommandById("airlock:review");
    });
    await browser.waitUntil(
      () =>
        browser.execute(
          () =>
            !!document
              .querySelector(".airlock-review")
              ?.textContent?.includes("cannot verify attestation signatures"),
        ),
      { timeoutMsg: "the review page never showed the warning" },
    );
  });
});
