import type { Assessment, Deps, Installed } from "./assess";
import {
  type AssetStatus,
  compareVersions,
  newerReleases,
  releaseDate,
} from "./policy";
import { PLUGIN } from "./types";

/** What the last check found about something installed, whether or not it has an update. */
export interface InstalledRecord {
  /** The installed version this is about. */
  version: string;
  /** null when it is not in the community directory. */
  repo: string | null;
  /** Whether the repository has any published release. */
  released: boolean;
  date: number | null;
  /** Of the published main.js, or theme.css for a theme; null when there is none to look up. */
  attestation: AssetStatus | null;
  /** The newest release above the installed version. */
  newest: {
    version: string;
    date: number | null;
    /** Obsidian cannot run it, so it is not offered as an update. */
    incompatible?: true;
  } | null;
  /** The newest release above the version on the default branch, which Obsidian does not offer. */
  beta: string | null;
  /** Why the last check failed; the rest is then from an earlier one. */
  failure?: string;
}

export const emptyRecord = (
  version: string,
  repo: string | null,
): InstalledRecord => ({
  version,
  repo,
  released: false,
  date: null,
  attestation: null,
  newest: null,
  beta: null,
});

function memo<A extends string[], R>(ask: (...args: A) => Promise<R>) {
  const answers = new Map<string, Promise<R>>();
  return (...args: A): Promise<R> => {
    const key = args.join("\n");
    const answer = answers.get(key) ?? ask(...args);
    answers.set(key, answer);
    return answer;
  };
}

/** The same `deps`, asking GitHub only once for what both an update and a record need. */
export function askingOnce(deps: Deps): Deps {
  const status = memo(async (repo: string, digest: string) => {
    const problems: string[] = [];
    return { result: await deps.status(repo, digest, problems), problems };
  });
  return {
    ...deps,
    releases: memo((repo: string) => deps.releases(repo)),
    trunkVersion: memo((repo: string) => deps.trunkVersion(repo)),
    releaseByTag: memo((repo: string, tag: string) =>
      deps.releaseByTag(repo, tag),
    ),
    status: async (repo, digest, problems) => {
      const answer = await status(repo, digest);
      problems?.push(...answer.problems);
      return answer.result;
    },
  };
}

/** `offered` is whether the check found an update to offer. */
export async function recordOf(
  plugin: Installed,
  deps: Deps,
  offered: boolean,
): Promise<InstalledRecord> {
  const { repo, version, kind = PLUGIN } = plugin;
  const [releases, trunk] = await Promise.all([
    deps.releases(repo),
    deps.trunkVersion(repo),
  ]);
  let release = releases.find((r) => r.tag === version) ?? null;
  // Without a token, requests are too scarce to spend one on a date.
  if (!release && deps.checkAttestations) {
    release = await deps.releaseByTag(repo, version).catch(() => null);
  }
  const digest = release?.assets.find((a) => a.name === kind.primary)?.digest;
  let attestation: AssetStatus | null = null;
  if (!deps.checkAttestations) attestation = "skipped";
  else if (digest) attestation = await deps.status(repo, digest);

  const newestOf = (betas: boolean) =>
    newerReleases(releases, version, deps.now(), deps.minAgeMs, {
      trunk,
      betas,
      kind,
    })[0];
  const newest = newestOf(false);
  return {
    version,
    repo,
    released: releases.some((r) => !r.draft && !r.prerelease),
    date: release && releaseDate(release, kind.files),
    attestation,
    newest: newest
      ? {
          version: newest.release.tag,
          date: newest.date,
          ...(!offered && { incompatible: true as const }),
        }
      : null,
    beta: newestOf(true)?.release.tag ?? null,
  };
}

/** The record once `assessment` is installed, without another check. */
export function afterInstall(
  before: InstalledRecord,
  { version, date, attestations }: Assessment,
  primary: string,
): InstalledRecord {
  const { repo, newest, beta } = before;
  const isNewer = (other: string) => compareVersions(other, version) > 0;
  return {
    version,
    repo,
    released: true,
    date: date ?? null,
    attestation: attestations[primary] ?? null,
    newest: newest && isNewer(newest.version) ? newest : null,
    beta: beta && isNewer(beta) ? beta : null,
  };
}

const ATTESTATIONS: unknown[] = [
  "valid",
  "present",
  "none",
  "invalid",
  "unknown",
  "skipped",
  null,
] satisfies (AssetStatus | null)[];

const isText = (v: unknown) => typeof v === "string";
const isDate = (v: unknown) => v === null || typeof v === "number";
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function isRecord(v: unknown): v is InstalledRecord {
  if (!isObject(v)) return false;
  const { newest } = v;
  return (
    isText(v.version) &&
    (v.repo === null || isText(v.repo)) &&
    typeof v.released === "boolean" &&
    isDate(v.date) &&
    ATTESTATIONS.includes(v.attestation) &&
    (newest === null ||
      (isObject(newest) && isText(newest.version) && isDate(newest.date))) &&
    (v.beta === null || isText(v.beta)) &&
    (v.failure === undefined || isText(v.failure))
  );
}

/** What another version saved may not have the shape this one reads. */
export function restoreRecords(
  saved: unknown,
): Record<string, InstalledRecord> {
  if (!isObject(saved)) return {};
  return Object.fromEntries(
    Object.entries(saved).filter((e): e is [string, InstalledRecord] =>
      isRecord(e[1]),
    ),
  );
}
