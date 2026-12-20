import {
  baseline,
  type Deps,
  type Installed,
  repoChangeReason,
} from "./assess";
import {
  type AssetStatus,
  compareVersions,
  decide,
  newerReleases,
  releaseDate,
} from "./policy";
import { NO_RELEASE } from "./themes";
import { type Kind, PLUGIN, type Release, THEME } from "./types";

export type StatusDeps = Pick<
  Deps,
  | "releases"
  | "releaseByTag"
  | "trunkVersion"
  | "status"
  | "readLocal"
  | "attestedMemory"
  | "remember"
  | "now"
  | "minAgeMs"
  | "mode"
  | "checkAttestations"
  | "repoId"
  | "pinRepo"
>;

interface VersionStatus {
  version: string;
  date: number | null;
  /** null when there is no published main.js (theme.css for a theme) to look up. */
  attestation: AssetStatus | null;
  /** Why the attestation could not be checked, when it could not. */
  problem?: string;
}

export interface PluginStatus {
  installed: VersionStatus;
  newest: VersionStatus | null;
  /** The newest release above the version on the default branch, which Obsidian does not offer. */
  beta: string | null;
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
  kind: Kind,
): Promise<VersionStatus> {
  const digest = release?.assets.find((a) => a.name === kind.primary)?.digest;
  let attestation: AssetStatus | null = null;
  const problems: string[] = [];
  if (!deps.checkAttestations) attestation = "skipped";
  else if (digest) attestation = await deps.status(repo, digest, problems);
  return {
    version,
    date: release ? releaseDate(release, kind.files) : null,
    attestation,
    ...(problems.length > 0 && { problem: [...new Set(problems)].join("; ") }),
  };
}

export async function pluginStatus(
  plugin: Installed,
  deps: StatusDeps,
): Promise<PluginStatus> {
  const kind = plugin.kind ?? PLUGIN;
  const [releases, trunk] = await Promise.all([
    deps.releases(plugin.repo),
    deps.trunkVersion(plugin.repo),
  ]);
  const installedRelease =
    releases.find((r) => r.tag === plugin.version) ??
    (await deps.releaseByTag(plugin.repo, plugin.version));
  const installed = await describe(
    plugin.repo,
    plugin.version,
    installedRelease,
    deps,
    kind,
  );

  const newer = newerReleases(
    releases,
    plugin.version,
    deps.now(),
    deps.minAgeMs,
    { trunk, kind },
  );
  const beta =
    newerReleases(releases, plugin.version, deps.now(), deps.minAgeMs, {
      trunk,
      betas: true,
      kind,
    })[0]?.release.tag ?? null;
  const candidate = newer[0];
  if (!candidate) {
    // Obsidian installs a theme from its default branch when no release matches.
    if (
      kind === THEME &&
      trunk !== null &&
      compareVersions(trunk, plugin.version) > 0
    ) {
      return {
        installed,
        newest: { version: trunk, date: null, attestation: null },
        beta,
        policy: { state: "blocked", reasons: [NO_RELEASE] },
      };
    }
    const published = releases.some((r) => !r.draft && !r.prerelease);
    return published
      ? {
          installed,
          newest: installed,
          beta,
          policy: { state: "up-to-date", reasons: [] },
        }
      : {
          installed,
          newest: null,
          beta,
          policy: { state: "unknown", reasons: ["no releases found"] },
        };
  }

  const newest = await describe(
    plugin.repo,
    candidate.release.tag,
    candidate.release,
    deps,
    kind,
  );
  const repoId = await deps.repoId(plugin.repo);
  const pinned = await deps.pinRepo(plugin.repo, repoId);
  const moved = repoChangeReason(plugin.repo, repoId, pinned);
  if (moved) {
    return {
      installed,
      newest,
      beta,
      policy: { state: "blocked", reasons: [moved] },
    };
  }
  const assets: Record<string, AssetStatus> = {};
  for (const { name, digest } of candidate.release.assets) {
    if (!kind.files.includes(name)) continue;
    if (!deps.checkAttestations) assets[name] = "skipped";
    else if (name === kind.primary)
      assets[name] = newest.attestation ?? "unknown";
    else
      assets[name] = digest
        ? await deps.status(plugin.repo, digest)
        : "unknown";
  }
  const before = deps.checkAttestations
    ? await baseline(plugin, deps)
    : { attested: deps.attestedMemory(), complete: true };
  const decision = decide(deps.mode, before.attested, assets, kind.primary);
  if (!before.complete && decision.action !== "block") {
    return {
      installed,
      newest,
      beta,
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
  return {
    installed,
    newest,
    beta,
    policy: { state, reasons: decision.reasons },
  };
}
