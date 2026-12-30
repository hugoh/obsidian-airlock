import {
  type AssetStatus,
  type AttestationMode,
  compareVersions,
  type Decision,
  decide,
  newerReleases,
  releaseDate,
} from "./policy";
import { type Kind, PLUGIN, type Release } from "./types";

export interface Installed {
  /** A plugin's id, or a theme's name. */
  id: string;
  repo: string;
  version: string;
  /** Plugin when left out. */
  kind?: Kind;
}

export interface PinnedRepo {
  repo: string;
  id: string;
}

export interface Deps {
  releases(repo: string): Promise<Release[]>;
  releaseByTag(repo: string, tag: string): Promise<Release | null>;
  /** The version in manifest.json on the default branch, or null if unknown. */
  trunkVersion(repo: string): Promise<string | null>;
  download(url: string): Promise<Uint8Array>;
  status(
    repo: string,
    sha256: string,
    problems?: string[],
  ): Promise<AssetStatus>;
  readLocal(name: string): Promise<Uint8Array | null>;
  attestedMemory(): string[];
  remember(attested: string[]): Promise<void>;
  /** Identifies the repository and its owner, whatever they are called now. */
  repoId(repo: string): Promise<string>;
  /** The repository this plugin's updates have come from so far; this one becomes it if there is none. */
  pinRepo(repo: string, id: string): Promise<PinnedRepo>;
  now(): number;
  appVersion: string;
  minAgeMs: number;
  mode: AttestationMode;
  checkAttestations: boolean;
  /** Whether Obsidian refuses to run this version because it is known to cause issues. */
  isDeprecated?(version: string): boolean;
}

export interface Assessment {
  version: string;
  status: "ready" | "warn" | "too-new" | "blocked" | "retry" | "incompatible";
  reasons: string[];
  readyAt: number | null;
  /** When the release was published; absent when it was not looked at. */
  date?: number | null;
  attestations: Record<string, AssetStatus>;
  digests: Record<string, string>;
  repoId?: string;
  /** Present only when every file was downloaded and passed integrity checks. */
  files?: Record<string, Uint8Array>;
}

export async function sha256(data: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new Uint8Array(data));
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

// Obsidian appends this to every main.js it installs.
const OBSIDIAN_SUFFIX = new TextEncoder().encode("\n/* nosourcemap */");

function asPublished(data: Uint8Array): Uint8Array {
  const at = data.length - OBSIDIAN_SUFFIX.length;
  return at >= 0 && OBSIDIAN_SUFFIX.every((byte, i) => data[at + i] === byte)
    ? data.subarray(0, at)
    : data;
}

const isAttested = (status: AssetStatus) =>
  status === "valid" || status === "present";

async function baseline(
  plugin: Installed,
  deps: Pick<
    Deps,
    "releaseByTag" | "status" | "readLocal" | "attestedMemory" | "remember"
  >,
  problems: string[] = [],
) {
  const attested = new Set(deps.attestedMemory());
  let complete = true;
  let published: Release | null | undefined;
  for (const name of (plugin.kind ?? PLUGIN).files) {
    if (attested.has(name)) continue;
    const local = await deps.readLocal(name);
    let status: AssetStatus = "none";
    let localDigest: string | undefined;
    if (local) {
      const bytes = name === "main.js" ? asPublished(local) : local;
      localDigest = await sha256(bytes);
      status = await deps.status(plugin.repo, localDigest, problems);
    }
    if (!isAttested(status)) {
      try {
        published ??= await deps.releaseByTag(plugin.repo, plugin.version);
        const digest = published?.assets.find((a) => a.name === name)?.digest;
        if (digest && digest !== localDigest) {
          status = await deps.status(plugin.repo, digest, problems);
        }
      } catch (e) {
        problems.push(errorMessage(e));
        status = "unknown";
      }
    }
    if (isAttested(status)) attested.add(name);
    if (status === "unknown") complete = false;
  }
  if (attested.size > deps.attestedMemory().length) {
    await deps.remember([...attested]);
  }
  return { attested: [...attested], complete };
}

const failed = (
  version: string,
  status: Assessment["status"],
  reason: string,
): Assessment => ({
  version,
  status,
  reasons: [reason],
  readyAt: null,
  attestations: {},
  digests: {},
});

export const errorMessage = (e: unknown) =>
  e instanceof Error ? e.message : String(e);

const MAX_FILE_BYTES = 25 * 1024 * 1024;

export function repoChangeReason(
  repo: string,
  id: string,
  pinned: PinnedRepo,
): string | null {
  if (pinned.repo.toLowerCase() !== repo.toLowerCase()) {
    return `this update comes from ${repo}, but updates used to come from ${pinned.repo}. If it moved, forget the old repository in Airlock's settings`;
  }
  return pinned.id === id
    ? null
    : `${repo} changed owner, or is a new repository with the same name. If you trust it, forget the old repository in Airlock's settings`;
}

/**
 * With `fetchFiles` off, only manifest.json is downloaded and the other files
 * are taken at the digest GitHub lists for them, so no `files` come back.
 * Installing always assesses with the files.
 */
export async function assess(
  plugin: Installed,
  tag: string,
  deps: Deps,
  {
    fetchFiles = true,
    onStep,
  }: { fetchFiles?: boolean; onStep?: (step: string) => void } = {},
): Promise<Assessment> {
  const kind = plugin.kind ?? PLUGIN;
  let release: Release | null;
  let repoId: string;
  const files: Record<string, Uint8Array> = {};
  const digests: Record<string, string> = {};
  let skipped = false;
  try {
    onStep?.(`Looking up release ${tag}`);
    release = await deps.releaseByTag(plugin.repo, tag);
    if (!release)
      return failed(tag, "blocked", `${plugin.repo} has no release ${tag}`);
    repoId = await deps.repoId(plugin.repo);
    const installable = release.assets.filter((a) =>
      kind.files.includes(a.name),
    );
    if (!installable.some((a) => a.name === kind.primary)) {
      return failed(tag, "blocked", `the release has no ${kind.primary}`);
    }
    const huge = installable.find((a) => (a.size ?? 0) > MAX_FILE_BYTES);
    if (huge) {
      return failed(
        tag,
        "blocked",
        `${huge.name} is too large to check (${Math.round((huge.size ?? 0) / 1024 / 1024)} MB)`,
      );
    }
    for (const asset of installable) {
      if (!fetchFiles && asset.digest && asset.name !== "manifest.json") {
        digests[asset.name] = asset.digest;
        skipped = true;
        continue;
      }
      onStep?.(`Downloading ${asset.name}`);
      const data = await deps.download(asset.url);
      const digest = await sha256(data);
      if (asset.digest && asset.digest !== digest) {
        return failed(
          tag,
          "blocked",
          `${asset.name} does not match the digest GitHub lists for it`,
        );
      }
      files[asset.name] = data;
      digests[asset.name] = digest;
    }
  } catch (e) {
    return failed(tag, "retry", errorMessage(e));
  }

  let manifest: {
    id?: unknown;
    name?: unknown;
    version?: unknown;
    minAppVersion?: unknown;
  };
  try {
    manifest = JSON.parse(
      new TextDecoder().decode(files["manifest.json"]),
    ) as typeof manifest;
  } catch {
    return failed(tag, "blocked", "the release has no readable manifest.json");
  }
  if (manifest[kind.key] !== plugin.id) {
    return failed(
      tag,
      "blocked",
      `the manifest's ${kind.key} is ${String(manifest[kind.key])}, not ${plugin.id}`,
    );
  }
  if (manifest.version !== tag) {
    return failed(
      tag,
      "blocked",
      `the manifest's version is ${String(manifest.version)}, not ${tag}`,
    );
  }
  if (
    typeof manifest.minAppVersion === "string" &&
    compareVersions(manifest.minAppVersion, deps.appVersion) > 0
  ) {
    return failed(
      tag,
      "incompatible",
      `requires Obsidian ${manifest.minAppVersion}`,
    );
  }

  if (deps.isDeprecated?.(tag)) {
    return failed(
      tag,
      "incompatible",
      `Obsidian does not run ${tag}: it is reported to cause issues`,
    );
  }

  const problems: string[] = [];
  const attestations: Record<string, AssetStatus> = {};
  for (const [name, digest] of Object.entries(digests)) {
    if (deps.checkAttestations) {
      onStep?.(`Checking the attestation of ${name}`);
      attestations[name] = await deps.status(plugin.repo, digest, problems);
    } else {
      attestations[name] = "skipped";
    }
  }
  if (deps.checkAttestations) {
    onStep?.("Checking the attestation of the installed version");
  }
  const before = deps.checkAttestations
    ? await baseline(plugin, deps, problems)
    : { attested: deps.attestedMemory(), complete: true };
  let decision: Decision = decide(
    deps.mode,
    before.attested,
    attestations,
    kind.primary,
  );
  if (!before.complete && decision.action !== "block") {
    decision = {
      action: "retry",
      reasons: ["could not check whether the installed version was attested"],
    };
  }

  const date = releaseDate(release, kind.files);
  const readyAt = date === null ? null : date + deps.minAgeMs;
  const tooNew = readyAt === null || readyAt > deps.now();
  const refusals: string[] = [];
  const pinned = await deps.pinRepo(plugin.repo, repoId);
  const moved = repoChangeReason(plugin.repo, repoId, pinned);
  if (moved) refusals.push(moved);
  if (release.prerelease) refusals.push(`${tag} is marked as a prerelease`);
  if (compareVersions(tag, plugin.version) <= 0) {
    refusals.push(`${tag} is not newer than the installed ${plugin.version}`);
  }
  const reasons = [...refusals, ...decision.reasons];
  if (decision.action === "retry" && problems.length > 0) {
    reasons.push(
      `the attestation lookup failed: ${[...new Set(problems)].join("; ")}`,
    );
  }
  if (tooNew) {
    reasons.unshift(
      readyAt === null
        ? "the release date could not be determined"
        : "the release is younger than the minimum age",
    );
  }
  const status =
    decision.action === "block" || refusals.length
      ? "blocked"
      : tooNew
        ? "too-new"
        : decision.action === "allow"
          ? "ready"
          : decision.action;
  return {
    version: tag,
    status,
    reasons,
    readyAt,
    date,
    attestations,
    digests,
    repoId,
    ...(!skipped && { files }),
  };
}

export interface Update {
  latest: string;
  assessment: Assessment;
}

type Previous = Omit<Assessment, "files">;

/** `previous` is the last assessment made for this plugin at its installed version, if any. */
export async function findUpdate(
  plugin: Installed,
  deps: Deps,
  previous?: Previous,
): Promise<Update | null> {
  const update = await selectUpdate(plugin, deps, previous);
  const baselineChecked =
    update &&
    update.assessment !== previous &&
    Object.keys(update.assessment.attestations).length > 0;
  if (deps.checkAttestations && !baselineChecked) await baseline(plugin, deps);
  return update;
}

function stillWaiting(
  previous: Previous | undefined,
  tag: string,
  date: number | null,
  deps: Deps,
  primary: string,
): previous is Previous {
  return (
    previous?.status === "too-new" &&
    previous.version === tag &&
    date !== null &&
    previous.readyAt === date + deps.minAgeMs &&
    (previous.attestations[primary] === "skipped") !== deps.checkAttestations
  );
}

async function selectUpdate(
  plugin: Installed,
  deps: Deps,
  previous: Previous | undefined,
): Promise<Update | null> {
  const kind = plugin.kind ?? PLUGIN;
  const [releases, trunk] = await Promise.all([
    deps.releases(plugin.repo),
    deps.trunkVersion(plugin.repo),
  ]);
  const newer = newerReleases(
    releases,
    plugin.version,
    deps.now(),
    deps.minAgeMs,
    { trunk, kind },
  );
  const latest = newer[0]?.release.tag;
  if (!latest) return null;
  const maturing = newer
    .filter((c) => !c.oldEnough)
    .sort((a, b) => (a.date ?? Infinity) - (b.date ?? Infinity));
  for (const { release, date, oldEnough } of [
    ...newer.filter((c) => c.oldEnough),
    ...maturing,
  ]) {
    if (
      !oldEnough &&
      stillWaiting(previous, release.tag, date, deps, kind.primary)
    ) {
      return { latest, assessment: previous };
    }
    const assessment = await assess(plugin, release.tag, deps, {
      fetchFiles: false,
    });
    if (assessment.status !== "incompatible") return { latest, assessment };
  }
  return null;
}
