import { Setting } from "obsidian";
import { errorMessage } from "../assess";
import type AirlockPlugin from "../main";
import type { AssetStatus } from "../policy";
import { runPool } from "../pool";
import type { PluginStatus } from "../status";
import { renderProgress, type TimedProgress } from "./progressBar";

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
  private rows = new Map<string, { version: string; row: Row }>();
  private run = 0;
  private loadedVersion = -1;
  private container: HTMLElement | null = null;
  private progress: TimedProgress | null = null;

  constructor(
    private plugin: AirlockPlugin,
    private review: (target: {
      id: string;
      repo: string;
      version: string;
    }) => void,
  ) {}

  render(container: HTMLElement) {
    this.container = container;
    const manifests = this.plugin.manager.manifests;
    const stale =
      this.loadedVersion !== this.plugin.resultsVersion ||
      this.plugin
        .installedIds()
        .some((id) => this.rows.get(id)?.version !== manifests[id]?.version);
    if (stale) void this.load();
    else this.draw();
  }

  private async load() {
    const run = ++this.run;
    this.loadedVersion = this.plugin.resultsVersion;
    const manifests = this.plugin.manager.manifests;
    const ids = this.plugin.installedIds();
    this.rows = new Map(
      ids.map((id) => [
        id,
        { version: manifests[id]?.version ?? "", row: { kind: "loading" } },
      ]),
    );
    const startedAt = Date.now();
    this.progress = ids.length
      ? { done: 0, total: ids.length, startedAt }
      : null;
    this.draw();
    let repos: Map<string, string>;
    try {
      repos = await this.plugin.communityRepos();
    } catch (e) {
      for (const entry of this.rows.values()) {
        entry.row = { kind: "error", message: String(e) };
      }
      this.progress = null;
      this.draw();
      return;
    }
    let done = 0;
    await runPool(
      ids,
      this.plugin.checkConcurrency,
      async (id) => {
        const entry = this.rows.get(id);
        const repo = repos.get(id);
        if (!entry) return;
        let row: Row;
        if (!repo) {
          row = { kind: "not-listed" };
        } else {
          try {
            row = {
              kind: "ok",
              repo,
              status: await this.plugin.statusOf(id, repo),
            };
          } catch (e) {
            row = { kind: "error", message: errorMessage(e) };
          }
        }
        if (run !== this.run) return;
        entry.row = row;
        this.progress =
          ++done < ids.length ? { done, total: ids.length, startedAt } : null;
        this.draw();
      },
      () => run !== this.run,
    );
  }

  private draw() {
    const el = this.container;
    if (!el) return;
    el.empty();
    new Setting(el)
      .setDesc(
        "Attestations are for main.js as published in each release. Policy is whether the files of the newest version pass your minimum age and attestation settings.",
      )
      .addButton((b) =>
        b
          .setButtonText("Refresh")
          .setDisabled(this.progress !== null)
          .onClick(() => void this.plugin.checkWithFeedback()),
      );
    if (this.progress) renderProgress(el, this.progress);
    const table = el
      .createDiv({ cls: "airlock-status-scroll" })
      .createEl("table", { cls: "airlock-status" });
    const head = table.createEl("thead").createEl("tr");
    for (const label of ["Plugin", "Installed", "Newest", "Policy"]) {
      head.createEl("th", { text: label });
    }
    const body = table.createEl("tbody");
    const manifests = this.plugin.manager.manifests;
    for (const [id, { version, row }] of this.rows) {
      const tr = body.createEl("tr", { attr: { "data-plugin": id } });
      tr.createEl("td", { text: manifests[id]?.name ?? id });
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
          : "no published main.js";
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
        note
          .createEl("button", { text: "Review" })
          .addEventListener("click", () =>
            this.review({ id, repo: row.repo, version: beta }),
          );
      }
    }
  }
}
