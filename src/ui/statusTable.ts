import { Setting } from "obsidian";
import { errorMessage } from "../assess";
import type AirlockPlugin from "../main";
import type { AssetStatus } from "../policy";
import type { PluginStatus } from "../status";

type Row =
  | { kind: "loading" }
  | { kind: "not-listed" }
  | { kind: "error"; message: string }
  | { kind: "ok"; status: PluginStatus };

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
  private container: HTMLElement | null = null;

  constructor(private plugin: AirlockPlugin) {}

  render(container: HTMLElement) {
    this.container = container;
    const manifests = this.plugin.manager.manifests;
    const stale = this.plugin
      .installedIds()
      .some((id) => this.rows.get(id)?.version !== manifests[id]?.version);
    if (stale) void this.load();
    else this.draw();
  }

  private async load() {
    const run = ++this.run;
    const manifests = this.plugin.manager.manifests;
    const ids = this.plugin.installedIds();
    this.rows = new Map(
      ids.map((id) => [
        id,
        { version: manifests[id]?.version ?? "", row: { kind: "loading" } },
      ]),
    );
    this.draw();
    let repos: Map<string, string>;
    try {
      repos = await this.plugin.communityRepos();
    } catch (e) {
      for (const entry of this.rows.values()) {
        entry.row = { kind: "error", message: String(e) };
      }
      this.draw();
      return;
    }
    for (const id of ids) {
      const entry = this.rows.get(id);
      const repo = repos.get(id);
      if (!entry) continue;
      let row: Row;
      if (!repo) {
        row = { kind: "not-listed" };
      } else {
        try {
          row = { kind: "ok", status: await this.plugin.statusOf(id, repo) };
        } catch (e) {
          row = {
            kind: "error",
            message: errorMessage(e),
          };
        }
      }
      if (run !== this.run) return;
      entry.row = row;
      this.draw();
    }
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
        b.setButtonText("Refresh").onClick(() => void this.load()),
      );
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
      for (const v of [installed, newest]) {
        const td = tr.createEl("td");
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
      }
      const td = tr.createEl("td");
      td.createDiv({
        text: POLICY[policy.state],
        attr: { "data-state": policy.state },
      });
      for (const reason of policy.reasons) {
        td.createDiv({ cls: "airlock-muted", text: reason });
      }
    }
  }
}
