import { Setting } from "obsidian";
import { errorMessage } from "../assess";
import type AirlockPlugin from "../main";
import type { AssetStatus } from "../policy";
import { runPool } from "../pool";
import type { PluginStatus } from "../status";
import type { ThemeInfo } from "../themes";
import { keepingFocus, keyed } from "./keys";
import { renderProgress, type TimedProgress } from "./progressBar";
import type { Target } from "./reviewView";

/** A row of the table: an installed plugin, or an installed theme. */
interface Entry {
  /** A plugin's id, or a theme's name. */
  id: string;
  name: string;
  version: string;
  theme: boolean;
  row: Row;
}

type Row =
  | { kind: "loading" }
  | { kind: "not-listed" }
  | { kind: "error"; message: string }
  | { kind: "ok"; repo: string; status: PluginStatus };

const ATTESTATION: Record<AssetStatus, string> = {
  valid: "✓ verified",
  present: "present, not verified",
  none: "none",
  invalid: "✗ failed verification",
  unknown: "could not check",
  skipped: "not checked",
};

const POLICY: Record<PluginStatus["policy"]["state"], string> = {
  "up-to-date": "Up to date",
  met: "✓ Met",
  "too-new": "Too new",
  blocked: "✗ Blocked",
  unknown: "Unknown",
};

function age(date: number | null): string {
  if (date === null) return "age unknown";
  const days = Math.floor((Date.now() - date) / 86_400_000);
  if (days < 1) return "today";
  return days === 1 ? "1 day" : `${days} days`;
}

export class StatusTable {
  /** By plugin id, or `theme:` and a theme's name. */
  private rows = new Map<string, Entry>();
  private run = 0;
  private loadedVersion = -1;
  private container: HTMLElement | null = null;
  private progress: TimedProgress | null = null;

  constructor(
    private plugin: AirlockPlugin,
    private review: (target: Target) => void,
  ) {}

  /** What is installed now, keyed as `rows` is. */
  private installed(): Map<string, Omit<Entry, "row">> {
    const entries = new Map<string, Omit<Entry, "row">>();
    const manifests = this.plugin.manager.manifests;
    for (const id of this.plugin.installedIds()) {
      const m = manifests[id];
      if (m) {
        entries.set(id, { id, name: m.name, version: m.version, theme: false });
      }
    }
    for (const { name, version } of this.plugin.installedThemes()) {
      entries.set(`theme:${name}`, { id: name, name, version, theme: true });
    }
    return entries;
  }

  render(container: HTMLElement) {
    this.container = container;
    const installed = this.installed();
    const stale =
      this.loadedVersion !== this.plugin.resultsVersion ||
      installed.size !== this.rows.size ||
      [...installed].some(
        ([key, entry]) => this.rows.get(key)?.version !== entry.version,
      );
    if (stale) void this.load(installed);
    else this.draw();
  }

  private async load(installed: Map<string, Omit<Entry, "row">>) {
    const run = ++this.run;
    this.loadedVersion = this.plugin.resultsVersion;
    this.rows = new Map(
      [...installed].map(([key, entry]) => [
        key,
        { ...entry, row: { kind: "loading" } },
      ]),
    );
    const keys = [...this.rows.keys()];
    const startedAt = Date.now();
    this.progress = keys.length
      ? { done: 0, total: keys.length, startedAt }
      : null;
    this.draw();
    const hasThemes = [...this.rows.values()].some((e) => e.theme);
    let repos: Map<string, string>;
    let themes: Map<string, ThemeInfo> | Error;
    try {
      [repos, themes] = await Promise.all([
        this.plugin.communityRepos(),
        hasThemes
          ? this.plugin
              .communityThemes()
              .catch((e: unknown) =>
                e instanceof Error ? e : new Error(String(e)),
              )
          : new Map<string, ThemeInfo>(),
      ]);
    } catch (e) {
      if (run !== this.run) return;
      for (const entry of this.rows.values()) {
        entry.row = { kind: "error", message: String(e) };
      }
      this.progress = null;
      this.draw();
      return;
    }
    let done = 0;
    await runPool(
      keys,
      this.plugin.checkConcurrency,
      async (key) => {
        const entry = this.rows.get(key);
        if (!entry) return;
        let row: Row;
        if (entry.theme && themes instanceof Error) {
          row = { kind: "error", message: themes.message };
        } else {
          const repo = entry.theme
            ? (themes as Map<string, ThemeInfo>).get(entry.id)?.repo
            : repos.get(entry.id);
          if (!repo) {
            row = { kind: "not-listed" };
          } else {
            try {
              row = {
                kind: "ok",
                repo,
                status: entry.theme
                  ? await this.plugin.themeStatusOf(entry.id, repo)
                  : await this.plugin.statusOf(entry.id, repo),
              };
            } catch (e) {
              row = { kind: "error", message: errorMessage(e) };
            }
          }
        }
        if (run !== this.run) return;
        entry.row = row;
        this.progress =
          ++done < keys.length ? { done, total: keys.length, startedAt } : null;
        this.draw();
      },
      () => run !== this.run,
    );
  }

  private draw() {
    const el = this.container;
    if (el) keepingFocus(el, () => this.redraw(el));
  }

  private redraw(el: HTMLElement) {
    el.empty();
    new Setting(el)
      .setDesc(
        "Attestations are for main.js, or theme.css for a theme, as published in each release. Policy is whether the files of the newest version pass your minimum age and attestation settings.",
      )
      .addButton((b) => {
        keyed(b.buttonEl, "check");
        b.setButtonText("Refresh")
          .setDisabled(this.progress !== null)
          .onClick(() => void this.plugin.checkWithFeedback());
      });
    if (this.progress) renderProgress(el, this.progress);
    const entries = [...this.rows.values()];
    const themes = entries.filter((e) => e.theme);
    this.table(
      el,
      "Plugin",
      entries.filter((e) => !e.theme),
    );
    if (themes.length) {
      new Setting(el).setName("Themes").setHeading();
      this.table(el, "Theme", themes);
    }
  }

  private table(el: HTMLElement, what: string, entries: Entry[]) {
    const table = el
      .createDiv({ cls: "airlock-status-scroll" })
      .createEl("table", { cls: "airlock-status" });
    const head = table.createEl("thead").createEl("tr");
    for (const label of [what, "Installed", "Newest", "Policy"]) {
      head.createEl("th", { text: label });
    }
    const body = table.createEl("tbody");
    for (const { id, name, version, theme, row } of entries) {
      const tr = body.createEl("tr", {
        attr: theme ? { "data-theme": id } : { "data-plugin": id },
      });
      tr.createEl("td", { text: name });
      if (row.kind !== "ok") {
        tr.createEl("td", { text: version });
        tr.createEl("td", {
          attr: { colspan: 2 },
          cls: "airlock-muted",
          text:
            row.kind === "loading"
              ? "Checking…"
              : row.kind === "not-listed"
                ? "Not in the community directory"
                : row.message,
        });
        continue;
      }
      const { installed, newest, policy } = row.status;
      const upToDate = policy.state === "up-to-date";
      for (const v of upToDate ? [installed] : [installed, newest]) {
        const td = tr.createEl("td", upToDate ? { attr: { colspan: 2 } } : {});
        if (!v) {
          td.setText("—");
          continue;
        }
        td.createDiv({ text: `${v.version} · ${age(v.date)}` });
        const attestation = v.attestation
          ? ATTESTATION[v.attestation]
          : `no published ${theme ? "theme.css" : "main.js"}`;
        td.createDiv({
          cls: "airlock-attestation",
          text: `Attestation: ${attestation}`,
          attr: { "data-status": v.attestation ?? "" },
        });
        if (v.problem) {
          td.createDiv({ cls: "airlock-muted", text: v.problem });
        }
      }
      const td = tr.createEl("td");
      td.createDiv({
        text: POLICY[policy.state],
        attr: { "data-state": policy.state },
      });
      for (const reason of policy.reasons) {
        td.createDiv({ cls: "airlock-muted", text: reason });
      }
      const { beta } = row.status;
      if (beta) {
        const note = td.createDiv({
          cls: "airlock-muted airlock-beta",
          text: `Beta ${beta}: published, but not offered by Obsidian. `,
        });
        const target: Target = theme
          ? { theme: { name: id, repo: row.repo }, version: beta }
          : { id, repo: row.repo, version: beta };
        const button = note.createEl("button", { text: "Review" });
        keyed(button, `beta:${theme ? "theme:" : ""}${id}`, true);
        button.addEventListener("click", () => this.review(target));
      }
    }
  }
}
