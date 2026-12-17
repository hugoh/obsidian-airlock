import type { TrustedRoot } from "@freedomofpress/sigstore-browser";
import { errorMessage } from "./assess";
import { presenceVerifier, type Verifier } from "./attestation";
import bundle from "./selftest/search-open-0.4.0.sigstore.json";
import root from "./selftest/trusted-root.json";
import { sigstoreVerifier } from "./sigstore";

const REPO = "hugoh/obsidian-search-open";

function tampered() {
  const copy = structuredClone(bundle);
  copy.dsseEnvelope.payload = btoa(
    atob(copy.dsseEnvelope.payload).replace("main.js", "evil.js"),
  );
  return copy;
}

/**
 * Verifies a real attestation shipped with the plugin, offline.
 * Returns why signatures cannot be verified on this device, or null if they can.
 */
export async function verificationProblem({
  verify = sigstoreVerifier(() =>
    Promise.resolve(root as unknown as TrustedRoot),
  ),
  subtle = typeof crypto === "undefined" ? null : (crypto.subtle ?? null),
}: {
  verify?: Verifier;
  subtle?: SubtleCrypto | null;
} = {}): Promise<string | null> {
  if (!subtle) return "WebCrypto is not available";
  try {
    await subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
  } catch {
    return "WebCrypto has no Ed25519 support; updating your OS or reinstalling Obsidian from obsidian.md usually fixes this";
  }
  try {
    if ((await verify(REPO, bundle)).kind !== "verified") {
      return "a known-good attestation did not verify";
    }
    if ((await verify(REPO, tampered())).kind !== "rejected") {
      return "a tampered attestation was not rejected";
    }
    return null;
  } catch (e) {
    return errorMessage(e);
  }
}

export function deviceVerifier(
  problem: () => Promise<string | null>,
  full: Verifier,
): Verifier {
  return async (repo, candidate) =>
    ((await problem()) === null ? full : presenceVerifier)(repo, candidate);
}
