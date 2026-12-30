import type { Assessment } from "./assess";
import type { Item, PendingUpdate } from "./main";
import type { AssetStatus } from "./policy";
import type { InstalledRecord } from "./record";

type RowState =
  | Assessment["status"]
  | "up-to-date"
  | "not-listed"
  | "no-releases"
  | "unchecked";

interface Candidate {
  version: string;
  /** Undefined when nothing is known about its age. */
  date?: number | null;
  attestation?: AssetStatus;
  readyAt: number | null;
  reasons: string[];
}

/** Something installed, as the review page lists it. */
export interface Row {
  /** A plugin's id, or `theme:` and a theme's name. */
  key: string;
  id: string;
  name: string;
  theme: boolean;
  repo: string | null;
  installed: string;
  state: RowState;
  /** Whether it is an update, or could hide one because its check failed. */
  isUpdate: boolean;
  /** The version the state is about, when it is not the installed one. */
  candidate: Candidate | null;
  /** A version above the candidate; `readyAt` is set if it is only too new. */
  newer: { version: string; readyAt: number | null } | null;
  /** What is known about the installed version. */
  record: InstalledRecord | null;
  failure: string | null;
}

/** Where a theme's settings are kept, next to the plugins' ids. */
export const themeKey = (name: string) => `theme:${name}`;

export const pendingKey = (p: PendingUpdate) =>
  p.theme ? themeKey(p.id) : p.id;

const RANK: Partial<Record<RowState, number>> = {
  ready: 0,
  warn: 1,
  "too-new": 2,
  blocked: 3,
  retry: 4,
  incompatible: 5,
};
const rank = (row: Row) => RANK[row.state] ?? 6;

export function buildRows(
  items: Item[],
  pending: PendingUpdate[],
  records: Record<string, InstalledRecord>,
  { now, minAgeMs }: { now: number; minAgeMs: (key: string) => number },
): Row[] {
  const updates = new Map(pending.map((p) => [pendingKey(p), p]));
  /** When a release is old enough, if it is not yet. */
  const waitsUntil = (key: string, date: number | null) => {
    const readyAt = date === null ? null : date + minAgeMs(key);
    return readyAt !== null && readyAt > now ? readyAt : null;
  };
  const rowOf = (item: Item): Row => {
    const { key, id, name, theme, version } = item;
    const found = records[key];
    const record = found?.version === version ? found : null;
    const base = {
      key,
      id,
      name,
      theme,
      installed: version,
      record,
      failure: record?.failure ?? null,
    };
    const newest = record?.newest ?? null;
    const update = updates.get(key);
    if (update) {
      const { assessment, latest, repo } = update;
      return {
        ...base,
        repo,
        state: assessment.status,
        isUpdate: true,
        candidate: {
          version: assessment.version,
          date: assessment.date,
          attestation: assessment.attestations[theme ? "theme.css" : "main.js"],
          readyAt: assessment.readyAt,
          reasons: assessment.reasons,
        },
        newer:
          latest === assessment.version
            ? null
            : {
                version: latest,
                readyAt:
                  newest?.version === latest
                    ? waitsUntil(key, newest.date)
                    : null,
              },
      };
    }
    const readyAt = newest && waitsUntil(key, newest.date);
    const state = ((): RowState => {
      if (!record) return "unchecked";
      if (record.repo === null) return "not-listed";
      if (record.failure) return "retry";
      if (newest?.incompatible) return "incompatible";
      if (newest) return readyAt === null ? "unchecked" : "too-new";
      return record.released ? "up-to-date" : "no-releases";
    })();
    return {
      ...base,
      repo: record?.repo ?? null,
      state,
      isUpdate: state === "retry" || state === "too-new",
      candidate:
        newest && (state === "too-new" || state === "incompatible")
          ? {
              version: newest.version,
              date: newest.date,
              readyAt: state === "too-new" ? readyAt : null,
              reasons: [],
            }
          : null,
      newer: null,
    };
  };

  const listed = new Set(items.map((item) => item.key));
  // An old-style theme has no version to check, but the gate can still hold its update.
  const others = pending
    .filter((p) => !listed.has(pendingKey(p)))
    .map((p) => ({
      key: pendingKey(p),
      id: p.id,
      name: p.name,
      version: p.installed,
      theme: p.theme === true,
    }));
  return [...items, ...others]
    .map(rowOf)
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** What has a release that became old enough after `since`, so that its last result is out of date. */
export function cameOfAge(
  pending: PendingUpdate[],
  records: Record<string, InstalledRecord>,
  {
    since,
    now,
    minAgeMs,
  }: { since: number; now: number; minAgeMs: (key: string) => number },
): Set<string> {
  const passed = (at: number | null) => at !== null && at > since && at <= now;
  const updates = pending
    .filter(
      ({ assessment }) =>
        assessment.status === "too-new" && passed(assessment.readyAt),
    )
    .map(pendingKey);
  const newer = Object.entries(records)
    .filter(
      ([key, { newest }]) =>
        newest &&
        !newest.incompatible &&
        newest.date !== null &&
        passed(newest.date + minAgeMs(key)),
    )
    .map(([key]) => key);
  return new Set([...updates, ...newer]);
}

/** Known to come without a proof of where it was built; not merely unchecked. */
const isUnattested = ({ record }: Row) =>
  !!record?.repo &&
  (record.attestation === "none" || record.attestation === "invalid");

export interface Filter {
  /** Everything installed, not only updates. */
  all: boolean;
  query: string;
  /** Only what is installed without an attestation. */
  unattested: boolean;
}

export function visibleRows(
  rows: Row[],
  { all, query, unattested }: Filter,
): Row[] {
  const wanted = query.trim().toLowerCase();
  return rows.filter(
    (row) =>
      (all || row.isUpdate) &&
      (!unattested || isUnattested(row)) &&
      row.name.toLowerCase().includes(wanted),
  );
}
