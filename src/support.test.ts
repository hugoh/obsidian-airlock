import { describe, expect, test } from "bun:test";
import type { Verifier } from "./attestation";
import { deviceVerifier, verificationProblem } from "./support";

describe("verificationProblem", () => {
  test("none, where the real verifier works", async () => {
    expect(await verificationProblem()).toBeNull();
  });

  test("WebCrypto is missing", async () => {
    expect(await verificationProblem({ subtle: null })).toBe(
      "WebCrypto is not available",
    );
  });

  test("WebCrypto has no Ed25519, as before Chromium 137", async () => {
    const subtle = {
      generateKey: () => Promise.reject(new Error("Unrecognized name")),
    } as unknown as SubtleCrypto;
    expect(await verificationProblem({ subtle })).toBe(
      "WebCrypto has no Ed25519 support; updating your OS or reinstalling Obsidian from obsidian.md usually fixes this",
    );
  });

  test("a crypto call the verifier needs is missing", async () => {
    const verify: Verifier = async () => {
      throw new Error("Unrecognized algorithm name");
    };
    expect(await verificationProblem({ verify })).toBe(
      "Unrecognized algorithm name",
    );
  });

  test("a known-good attestation is rejected", async () => {
    const verify: Verifier = async () => ({ kind: "rejected" });
    expect(await verificationProblem({ verify })).toBe(
      "a known-good attestation did not verify",
    );
  });

  test("a tampered attestation is accepted", async () => {
    const verify: Verifier = async () => ({
      kind: "verified",
      payload: new Uint8Array(),
    });
    expect(await verificationProblem({ verify })).toBe(
      "a tampered attestation was not rejected",
    );
  });
});

describe("deviceVerifier", () => {
  const bundle = { dsseEnvelope: { payload: btoa("{}") } };
  const full: Verifier = async () => ({
    kind: "verified",
    payload: new Uint8Array(),
  });

  test("verifies signatures when the device can", async () => {
    const verify = deviceVerifier(async () => null, full);
    expect((await verify("o/r", bundle)).kind).toBe("verified");
  });

  test("falls back to presence, never to 'rejected', when it cannot", async () => {
    let called = false;
    const verify = deviceVerifier(
      async () => "WebCrypto is not available",
      async () => {
        called = true;
        return { kind: "rejected" };
      },
    );
    expect((await verify("o/r", bundle)).kind).toBe("present");
    expect(called).toBe(false);
  });
});
