import {
  AllOf,
  GITHUB_OIDC_ISSUER,
  OIDCIssuerV2,
  type SigstoreBundle,
  SigstoreVerifier,
  type TrustedRoot,
  TrustedRootProvider,
  type VerificationPolicy,
} from "@freedomofpress/sigstore-browser";
import type { Verifier } from "./attestation";

function builtFrom(repo: string): VerificationPolicy {
  const expected = `https://github.com/${repo}`.toLowerCase();
  return {
    verify(cert) {
      const actual = cert.extSourceRepositoryURI?.sourceRepositoryURI;
      if (actual?.toLowerCase() !== expected) {
        throw new Error(`Signed for ${actual ?? "no repository"}, not ${repo}`);
      }
    },
  };
}

const ROOT_TTL_MS = 3_600_000;

/**
 * Keeps Sigstore's trusted root for an hour, shared by simultaneous checks.
 *
 * Each fetch needs a new provider: tuf-browser 0.3.0 reorders the key ids of
 * the metadata it keeps in memory, whose signature then no longer verifies, so
 * a provider that is asked to refresh fails until Obsidian restarts.
 */
export function rootLoader(
  fetchRoot: () => Promise<TrustedRoot> = () =>
    new TrustedRootProvider({ disableCache: true }).getTrustedRoot(),
  now: () => number = Date.now,
): () => Promise<TrustedRoot> {
  let current: { root: Promise<TrustedRoot>; since: number } | null = null;
  return () => {
    if (current && now() - current.since < ROOT_TTL_MS) return current.root;
    const entry = { root: fetchRoot(), since: now() };
    current = entry;
    entry.root.catch(() => {
      if (current === entry) current = null;
    });
    return entry.root;
  };
}

export function sigstoreVerifier(
  loadRoot: () => Promise<TrustedRoot> = rootLoader(),
): Verifier {
  return async (repo, bundle) => {
    const verifier = new SigstoreVerifier();
    await verifier.loadSigstoreRoot(await loadRoot());
    try {
      const { payload } = await verifier.verifyDsse(
        bundle as SigstoreBundle,
        new AllOf([new OIDCIssuerV2(GITHUB_OIDC_ISSUER), builtFrom(repo)]),
      );
      return { kind: "verified", payload };
    } catch {
      return { kind: "rejected" };
    }
  };
}
