import type { AssetStatus } from "./policy";

type Verification =
  { kind: "verified" | "present"; payload: Uint8Array } | { kind: "rejected" };

/** Resolves to `rejected` for a bad bundle; throws if verification itself is unavailable. */
export type Verifier = (repo: string, bundle: unknown) => Promise<Verification>;

const BUILD_PROVENANCE = "https://slsa.dev/provenance/v1";

// GitHub signs these for immutable releases; they say nothing about how a file was built.
function isReleaseAttestation(bundle: unknown): boolean {
  try {
    const { dsseEnvelope } = bundle as { dsseEnvelope: { payload: string } };
    const { predicateType } = JSON.parse(atob(dsseEnvelope.payload)) as {
      predicateType?: string;
    };
    return !!predicateType?.startsWith(
      "https://in-toto.io/attestation/release/",
    );
  } catch {
    return false;
  }
}

/** What a verified statement says of the file; an SBOM, for one, is about it but says nothing of its build. */
function claim(
  payload: Uint8Array,
  sha256: string,
): "build" | "other" | "unrelated" {
  try {
    const statement = JSON.parse(new TextDecoder().decode(payload)) as {
      predicateType?: string;
      subject?: { digest?: { sha256?: string } }[];
    };
    if (
      !statement.predicateType ||
      !statement.subject?.some((s) => s.digest?.sha256 === sha256)
    ) {
      return "unrelated";
    }
    return statement.predicateType === BUILD_PROVENANCE ? "build" : "other";
  } catch {
    return "unrelated";
  }
}

export async function assetStatus(
  repo: string,
  sha256: string,
  lookup: (repo: string, sha256: string) => Promise<unknown[]>,
  verify: Verifier,
  problems: string[] = [],
): Promise<AssetStatus> {
  let bundles: unknown[];
  try {
    bundles = (await lookup(repo, sha256)).filter(
      (bundle) => !isReleaseAttestation(bundle),
    );
  } catch (e) {
    problems.push(e instanceof Error ? e.message : String(e));
    return "unknown";
  }
  let unavailable = false;
  let invalid = false;
  for (const bundle of bundles) {
    try {
      const result = await verify(repo, bundle);
      const said =
        result.kind === "rejected"
          ? "unrelated"
          : claim(result.payload, sha256);
      if (said === "build") {
        return result.kind === "verified" ? "valid" : "present";
      }
      if (said === "unrelated") invalid = true;
    } catch (e) {
      problems.push(e instanceof Error ? e.message : String(e));
      unavailable = true;
    }
  }
  if (unavailable) return "unknown";
  return invalid ? "invalid" : "none";
}

export const presenceVerifier: Verifier = async (_repo, bundle) => {
  const payload = (bundle as { dsseEnvelope?: { payload?: string } })
    .dsseEnvelope?.payload;
  if (!payload) return { kind: "rejected" };
  return {
    kind: "present",
    payload: Uint8Array.from(atob(payload), (c) => c.charCodeAt(0)),
  };
};

type Status = (
  repo: string,
  sha256: string,
  problems?: string[],
) => Promise<AssetStatus>;

/**
 * Remembers, while Airlock runs, which files verified. An attestation covers
 * the file's exact bytes, so one that verified once verifies again: the lookup
 * and the verification are skipped. Nothing else is remembered: an attestation
 * can be published later, and "present" depends on this device.
 */
export function rememberValid(status: Status): Status {
  const valid = new Set<string>();
  return async (repo, sha256, problems) => {
    const key = `${repo.toLowerCase()} ${sha256}`;
    if (valid.has(key)) return "valid";
    const result = await status(repo, sha256, problems);
    if (result === "valid") valid.add(key);
    return result;
  };
}
