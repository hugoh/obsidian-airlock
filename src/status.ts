import {
  baseline,
  type Deps,
  type Installed,
  repoChangeReason,
} from "./assess";
import { type AssetStatus, decide, newerReleases, releaseDate } from "./policy";
import { INSTALLED_FILES, type Release } from "./types";

export type StatusDeps = Pick<
  Deps,
  | "releases"
  | "releaseByTag"
  | "status"
  | "readLocal"
  | "attestedMemory"
  | "remember"
  | "now"
  | "minAgeMs"
  | "mode"
  | "checkAttestations"
  | "pinRepo"
>;

interface VersionStatus {
  version: string;
  date: number | null;
  /** null when there is no published main.js to look up. */
  attestation: AssetStatus | null;
  /** Why the attestation could not be checked, when it could not. */
  problem?: string;
}

export interface PluginStatus {
  installed: VersionStatus;
  newest: VersionStatus | null;
  policy: {
    state: "up-to-date" | "met" | "too-new" | "blocked" | "unknown";
    reasons: string[];
  };
}

async function describe(
  repo: string,
  version: string,
  release: Release | null,
  deps: StatusDeps,
): Promise<VersionStatus> {
  const digest = release?.assets.find((a) => a.name === "main.js")?.digest;
  let attestation: AssetStatus | null = null;
  const problems: string[] = [];
  if (!deps.checkAttestations) attestation = "skipped";
  else if (digest) attestation = await deps.status(repo, digest, problems);
  return {
    version,
    date: release ? releaseDate(release) : null,
    attestation,
    ...(problems.length > 0 && { problem: [...new Set(problems)].join("; ") }),
  };
}

export async function pluginStatus(
  plugin: Installed,
  deps: StatusDeps,
): Promise<PluginStatus> {
  const releases = await deps.releases(plugin.repo);
  const installedRelease =
    releases.find((r) => r.tag === plugin.version) ??
    (await deps.releaseByTag(plugin.repo, plugin.version));
  const installed = await describe(
    plugin.repo,
    plugin.version,
    installedRelease,
    deps,
  );

  const newer = newerReleases(
    releases,
    plugin.version,
    deps.now(),
    deps.minAgeMs,
  );
  const candidate = newer[0];
  if (!candidate) {
    const published = releases.some((r) => !r.draft && !r.prerelease);
    return published
      ? {
          installed,
          newest: installed,
          policy: { state: "up-to-date", reasons: [] },
        }
      : {
          installed,
          newest: null,
          policy: { state: "unknown", reasons: ["no releases found"] },
        };
  }

  const newest = await describe(
    plugin.repo,
    candidate.release.tag,
    candidate.release,
    deps,
  );
  const moved = repoChangeReason(plugin.repo, await deps.pinRepo(plugin.repo));
  if (moved) {
    return {
      installed,
      newest,
      policy: { state: "blocked", reasons: [moved] },
    };
  }
  const assets: Record<string, AssetStatus> = {};
  for (const { name, digest } of candidate.release.assets) {
    if (!INSTALLED_FILES.includes(name)) continue;
    if (!deps.checkAttestations) assets[name] = "skipped";
    else if (name === "main.js") assets[name] = newest.attestation ?? "unknown";
    else
      assets[name] = digest
        ? await deps.status(plugin.repo, digest)
        : "unknown";
  }
  const before = deps.checkAttestations
    ? await baseline(plugin, deps)
    : { attested: deps.attestedMemory(), complete: true };
  const decision = decide(deps.mode, before.attested, assets);
  if (!before.complete && decision.action !== "block") {
    return {
      installed,
      newest,
      policy: {
        state: "unknown",
        reasons: ["could not check whether the installed version was attested"],
      },
    };
  }
  let state: PluginStatus["policy"]["state"] = "met";
  if (decision.action === "block") state = "blocked";
  else if (!candidate.oldEnough) state = "too-new";
  else if (decision.action === "retry") state = "unknown";
  return { installed, newest, policy: { state, reasons: decision.reasons } };
}
