import { type Assessment, assess, type Deps, type Installed } from "./assess";
import {
  type AssetStatus,
  compareVersions,
  newerReleases,
  releaseDate,
} from "./policy";
import { NO_RELEASE } from "./themes";
import { type Kind, PLUGIN, type Release, THEME } from "./types";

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

const STATES: Record<Assessment["status"], PluginStatus["policy"]["state"]> = {
  ready: "met",
  warn: "met",
  "too-new": "too-new",
  blocked: "blocked",
  incompatible: "blocked",
  retry: "unknown",
};

async function describe(
  repo: string,
  version: string,
  release: Release | null,
  deps: Deps,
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
  deps: Deps,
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
  const { status, reasons } = await assess(
    plugin,
    candidate.release.tag,
    {
      ...deps,
      releaseByTag: async (repo, tag) =>
        releases.find((r) => r.tag === tag) ?? deps.releaseByTag(repo, tag),
    },
    { fetchFiles: false },
  );
  return {
    installed,
    newest,
    beta,
    policy: { state: STATES[status], reasons },
  };
}
