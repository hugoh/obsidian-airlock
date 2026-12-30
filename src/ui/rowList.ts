import { Setting } from "obsidian";
import type { Assessment } from "../assess";
import type { AssetStatus } from "../policy";
import { readyLabel } from "../readyLabel";
import type { Row } from "../rows";
import { ATTESTATION_LABELS, ICONS } from "./attestation";
import { keyed } from "./keys";
import type { Target } from "./reviewView";

export const STATUS_LABELS: Record<Assessment["status"], string> = {
  ready: "Ready",
  warn: "Ready, with warnings",
  "too-new": "Too new",
  blocked: "Blocked",
  retry: "Could not check",
  incompatible: "Incompatible",
};

const QUIET_LABELS: Record<
  Exclude<Row["state"], Assessment["status"]>,
  string
> = {
  "up-to-date": "Up to date",
  "not-listed": "Not in the community directory",
  "no-releases": "No releases found",
  unchecked: "Not checked yet",
};

const LABELS = { ...STATUS_LABELS, ...QUIET_LABELS };

const MARKS: Partial<Record<AssetStatus, string>> = {
  valid: `${ICONS.ok} `,
  invalid: `${ICONS.error} `,
};

function age(date: number | null | undefined, now = Date.now()): string | null {
  if (date === undefined) return null;
  if (date === null) return "age unknown";
  const days = Math.floor((now - date) / 86_400_000);
  if (days < 1) return "less than a day old";
  return days === 1 ? "1 day old" : `${days} days old`;
}

/** The review target for a row at `version`; null for the default branch of a theme without a version there. */
function targetOf(row: Row, version: string): Target | null {
  const { id, repo } = row;
  if (repo === null) return null;
  return row.theme
    ? { theme: { name: id, repo }, version: version || null }
    : { id, repo, version };
}

function line(
  into: HTMLElement,
  parts: (string | null)[],
  attestation?: AssetStatus | null,
) {
  const texts = parts.filter((part) => part !== null);
  if (!texts.length && !attestation) return;
  const el = into.createDiv({ text: texts.join(" · ") });
  if (!attestation) return;
  if (texts.length) el.appendText(" · ");
  el.createSpan({
    cls: "airlock-attestation",
    text: `${MARKS[attestation] ?? ""}${ATTESTATION_LABELS[attestation]}`,
    attr: { "data-status": attestation },
  });
}

function describe(into: HTMLElement, row: Row, all: boolean) {
  const { candidate, newer, record, state, failure } = row;
  if (candidate) {
    // The reasons of any other state already say what matters about the attestation.
    const passes = state === "ready" || state === "too-new";
    line(
      into,
      [
        age(candidate.date),
        candidate.readyAt !== null && state === "too-new"
          ? readyLabel(candidate.readyAt)
          : null,
      ],
      passes ? candidate.attestation : null,
    );
    if (!passes) line(into, candidate.reasons);
  }
  if (state === "incompatible" && !candidate?.reasons.length) {
    line(into, ["It does not work with this version of Obsidian"]);
  }
  if (newer) {
    line(into, [
      newer.readyAt === null
        ? `${newer.version} is newer, but not offered`
        : `${newer.version} is too new · ${readyLabel(newer.readyAt)}`,
    ]);
  }
  if (failure) line(into, [`The last check failed: ${failure}`]);
  if (!all || !record?.repo) return;
  const known = record.date !== null || record.attestation !== null;
  if (known) {
    line(
      into,
      [candidate ? `Installed ${row.installed}` : null, age(record.date)],
      record.attestation,
    );
  }
  if (record.beta) {
    line(into, [`Beta ${record.beta}: published, but not offered by Obsidian`]);
  }
}

function renderRow(
  into: HTMLElement,
  row: Row,
  all: boolean,
  review: (target: Target) => void,
) {
  const { key, state, candidate, newer, record } = row;
  const versions = candidate
    ? `${row.installed} → ${candidate.version || "default branch"}`
    : row.installed;
  const setting = new Setting(into).setName(`${row.name}  ${versions} `);
  const { settingEl, nameEl, descEl } = setting;
  settingEl.addClass("airlock-row");
  settingEl.dataset.state = state;
  settingEl.dataset.row = key;
  nameEl.createSpan(
    state in QUIET_LABELS
      ? { cls: "airlock-quiet", text: LABELS[state] }
      : { cls: "airlock-state", text: LABELS[state] },
  );
  describe(descEl, row, all);

  const button = (name: string, text: string, version: string) => {
    const target = targetOf(row, version);
    if (!target) return;
    setting.addButton((b) => {
      keyed(b.buttonEl, `${name}:${key}`, true);
      b.setButtonText(text).onClick(() => review(target));
    });
  };
  if (candidate) button("review", "Review", candidate.version);
  if (newer) button("latest", `Review ${newer.version}`, newer.version);
  if (all && record?.beta) button("beta", "Review beta", record.beta);
}

/** `all` also shows what is known about the installed versions, and betas. */
export function renderRows(
  into: HTMLElement,
  rows: Row[],
  all: boolean,
  review: (target: Target) => void,
) {
  for (const [heading, theme] of [
    ["Plugins", false],
    ["Themes", true],
  ] as const) {
    const group = rows.filter((row) => row.theme === theme);
    if (!group.length) continue;
    new Setting(into).setName(heading).setHeading();
    for (const row of group) renderRow(into, row, all, review);
  }
}
