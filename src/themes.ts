import {
  type Assessment,
  assess,
  type Deps,
  errorMessage,
  findUpdate,
  repoChangeReason,
  sha256,
  type Update,
} from "./assess";
import { compareVersions } from "./policy";
import { shippedDiff } from "./review";
import { THEME } from "./types";

/** A theme as Obsidian's community theme list describes it. */
export interface ThemeInfo {
  name: string;
  repo: string;
  author?: string;
}

export interface ThemeDeps extends Deps {
  /** A file on the default branch. */
  raw(repo: string, path: string): Promise<Uint8Array>;
}

export const NO_RELEASE =
  "there is no release to check, so Obsidian would install this theme from its default branch: its age and attestation cannot be checked";

const enc = (s: string) => new TextEncoder().encode(s);

/**
 * Assesses the theme update Obsidian is about to install. `version` is what
 * Obsidian chose; null for a theme without a manifest.json on its default
 * branch, which Obsidian installs from obsidian.css there.
 *
 * Where Obsidian would install from the default branch instead of a release
 * (no version, no release, or a release without manifest.json), the files
 * come from the default branch too, and the update is held: it installs only
 * once the user approves these exact files.
 */
export async function assessTheme(
  installed: { name: string; version: string },
  info: ThemeInfo,
  version: string | null,
  deps: ThemeDeps,
): Promise<Assessment> {
  const theme = {
    id: info.name,
    repo: info.repo,
    version: installed.version,
    kind: THEME,
  };
  if (version !== null) {
    let hasManifest: boolean;
    try {
      const release = await deps.releaseByTag(info.repo, version);
      hasManifest = !!release?.assets.some((a) => a.name === "manifest.json");
    } catch (e) {
      return held(version, "retry", [errorMessage(e)]);
    }
    if (hasManifest) return assess(theme, version, deps);
  }
  return fromDefaultBranch(info, version, deps);
}

/**
 * The update a background check offers for an installed theme: the newest
 * release Obsidian would offer, as for a plugin, or else the version on the
 * default branch, which Obsidian would install from there. That one is held
 * without downloading anything: reviewing it downloads and shows its files.
 */
export async function findThemeUpdate(
  installed: { name: string; repo: string; version: string },
  deps: Deps,
  previous?: Omit<Assessment, "files">,
): Promise<Update | null> {
  // Asked once each: the release list and the default branch decide both cases.
  const releases = deps.releases(installed.repo);
  const trunkVersion = deps.trunkVersion(installed.repo);
  const asked = {
    ...deps,
    releases: () => releases,
    trunkVersion: () => trunkVersion,
  };
  const theme = { ...installed, id: installed.name, kind: THEME };
  const update = await findUpdate(theme, asked, previous);
  if (update) return update;
  const trunk = await trunkVersion;
  if (trunk === null || compareVersions(trunk, installed.version) <= 0) {
    return null;
  }
  // A release Obsidian would install was found too old for this Obsidian.
  const release = (await releases).find((r) => r.tag === trunk);
  if (release?.assets.some((a) => a.name === "manifest.json")) return null;
  return { latest: trunk, assessment: held(trunk, "blocked", [NO_RELEASE]) };
}

function held(
  version: string | null,
  status: Assessment["status"],
  reasons: string[],
  files?: Record<string, Uint8Array>,
  digests: Record<string, string> = {},
): Assessment {
  return {
    version: version ?? "",
    status,
    reasons,
    readyAt: null,
    attestations: {},
    digests,
    ...(files && { files }),
  };
}

async function fromDefaultBranch(
  info: ThemeInfo,
  version: string | null,
  deps: ThemeDeps,
): Promise<Assessment> {
  let manifest: Uint8Array;
  let css: Uint8Array;
  let repoId: string;
  try {
    repoId = await deps.repoId(info.repo);
    if (version === null) {
      // What Obsidian writes for a theme that has no manifest.json.
      css = await deps.raw(info.repo, "obsidian.css");
      manifest = enc(
        JSON.stringify(
          {
            name: info.name,
            version: "0.0.0",
            minAppVersion: "0.16.0",
            author: info.author,
          },
          null,
          4,
        ),
      );
    } else {
      manifest = await deps.raw(info.repo, "manifest.json");
      css = await deps.raw(info.repo, "theme.css");
    }
  } catch (e) {
    return held(version, "retry", [errorMessage(e)]);
  }
  let parsed: { name?: unknown; minAppVersion?: unknown };
  try {
    parsed = JSON.parse(new TextDecoder().decode(manifest)) as typeof parsed;
  } catch {
    return held(version, "blocked", [
      "the theme has no readable manifest.json",
    ]);
  }
  if (parsed.name !== info.name) {
    return held(version, "blocked", [
      `the manifest's name is ${String(parsed.name)}, not ${info.name}`,
    ]);
  }
  if (
    typeof parsed.minAppVersion === "string" &&
    compareVersions(parsed.minAppVersion, deps.appVersion) > 0
  ) {
    return held(version, "incompatible", [
      `requires Obsidian ${parsed.minAppVersion}`,
    ]);
  }
  const reasons = [NO_RELEASE];
  const pinned = await deps.pinRepo(info.repo, repoId);
  const moved = repoChangeReason(info.repo, repoId, pinned);
  if (moved) reasons.unshift(moved);
  const files = { "manifest.json": manifest, "theme.css": css };
  const digests = {
    "manifest.json": await sha256(manifest),
    "theme.css": await sha256(css),
  };
  return { ...held(version, "blocked", reasons, files, digests), repoId };
}

export interface Change {
  name: string;
  /** Empty when the file is unchanged; null when it could not be compared. */
  patch: string | null;
  problem?: string;
}

/** What installing `files` would change, against what is installed now (null if missing). */
export function themeChanges(
  installed: Record<string, string | null>,
  files: Record<string, Uint8Array>,
): Change[] {
  return Object.entries(files).map(([name, data]) => {
    try {
      return {
        name,
        patch: shippedDiff(
          installed[name] ?? "",
          new TextDecoder().decode(data),
          name.endsWith(".css") ? "css" : "text",
        ),
      };
    } catch (e) {
      return { name, patch: null, problem: errorMessage(e) };
    }
  });
}
