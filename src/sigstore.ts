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

export function sigstoreVerifier(
  loadRoot: () => Promise<TrustedRoot> = (() => {
    const provider = new TrustedRootProvider({ disableCache: true });
    return () => provider.getTrustedRoot();
  })(),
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
