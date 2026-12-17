import {
  ItemView,
  Modal,
  Notice,
  Platform,
  Setting,
  type WorkspaceLeaf,
} from "obsidian";
import { type Assessment, errorMessage } from "../assess";
import { NEW_TOKEN_URL } from "../github";
import type AirlockPlugin from "../main";
import { compareUrl, lineKind, notesBetween, shippedDiff } from "../review";
import { progressLabel } from "../progress";
import { StatusTable } from "./statusTable";

export const REVIEW_VIEW = "airlock-review";

interface Target {
  id: string;
  repo: string;
  version: string;
}

const STATUS_LABELS: Record<Assessment["status"], string> = {
  ready: "Ready",
  warn: "Ready, with warnings",
  "too-new": "Too new",
  blocked: "Blocked",
  retry: "Could not check",
  incompatible: "Incompatible",
};

const ATTESTATION_LABELS = {
  valid: "attestation verified",
  present: "attestation present, signature not verified",
  none: "no attestation",
  invalid: "attestation FAILED verification",
  unknown: "attestation could not be checked",
  skipped: "attestation not checked (no GitHub token)",
};

type Tone = "ok" | "warn" | "error";

const ICONS: Record<Tone, string> = { ok: "✓", warn: "⚠", error: "✗" };

const STATUS_TONES: Record<Assessment["status"], Tone> = {
  ready: "ok",
  warn: "warn",
  "too-new": "warn",
  blocked: "error",
  retry: "warn",
  incompatible: "error",
};

const ATTESTATION_TONES: Record<keyof typeof ATTESTATION_LABELS, Tone> = {
  valid: "ok",
  present: "warn",
  none: "warn",
  invalid: "error",
  unknown: "warn",
  skipped: "error",
};

function check(
  parent: HTMLElement,
  tag: "strong" | "li",
  tone: Tone,
  text: string,
) {
  parent.createEl(tag, {
    cls: "airlock-check",
    text: `${ICONS[tone]} ${text}`,
    attr: { "data-tone": tone },
  });
}

export class ReviewView extends ItemView {
  private target: Target | null = null;
  private generation = 0;
  private page: "updates" | "installed" = "updates";
  private status: StatusTable;

  constructor(
    leaf: WorkspaceLeaf,
    private plugin: AirlockPlugin,
  ) {
    super(leaf);
    this.status = new StatusTable(plugin);
  }

  override getViewType() {
    return REVIEW_VIEW;
  }

  override getDisplayText() {
    return "Plugin updates";
  }

  override getIcon() {
    return "shield-check";
  }

  override onOpen(): Promise<void> {
    this.refresh();
    return Promise.resolve();
  }

  show(target: Target | null, page = this.page) {
    this.target = target;
    this.page = page;
    this.refresh();
  }

  refresh() {
    const generation = ++this.generation;
    this.contentEl.empty();
    this.contentEl.addClass("airlock-review");
    if (this.target) void this.renderDetail(this.target, generation);
    else this.renderPage();
  }

  private renderPage() {
    if (this.plugin.verificationWarning) {
      this.contentEl.createDiv({
        cls: "airlock-warning",
        text: this.plugin.verificationWarning,
      });
    }
    const tokenWarning = this.plugin.tokenWarning();
    if (tokenWarning) {
      this.contentEl
        .createDiv({ cls: "airlock-warning", text: `${tokenWarning} ` })
        .createEl("a", {
          text: "Create a token on GitHub",
          href: NEW_TOKEN_URL,
        });
    }
    const tabs = this.contentEl.createDiv({ cls: "airlock-tabs" });
    for (const [page, label] of [
      ["updates", "Updates"],
      ["installed", "Installed plugins"],
    ] as const) {
      const button = tabs.createEl("button", { text: label });
      button.toggleClass("mod-cta", page === this.page);
      button.addEventListener("click", () => this.show(null, page));
    }
    if (this.page === "installed")
      this.status.render(this.contentEl.createDiv());
    else this.renderList();
  }

  private renderList() {
    const el = this.contentEl;
    new Setting(el)
      .setName("Plugin updates")
      .setHeading()
      .addButton((b) =>
        b
          .setButtonText("Check now")
          .setDisabled(this.plugin.progress !== null)
          .onClick(async () => {
            b.setDisabled(true);
            await this.plugin.checkWithFeedback();
          }),
      );
    const { progress } = this.plugin;
    if (progress) {
      const bar = el.createDiv({ cls: "airlock-progress" });
      bar.createEl("progress", {
        attr: { max: String(progress.total), value: String(progress.done) },
      });
      bar.createSpan({
        text: progressLabel(progress, Date.now() - progress.startedAt),
      });
    }
    if (!this.plugin.gateActive) {
      el.createDiv({
        cls: "airlock-warning",
        text: "Airlock is not attached to Obsidian's plugin updater. Updates can install without being checked.",
      });
    }
    for (const error of this.plugin.errors) {
      el.createDiv({ cls: "airlock-warning", text: error });
    }
    if (this.plugin.pending.length === 0) {
      el.createEl("p", { text: "No updates found." });
    }
    for (const p of this.plugin.pending) {
      const { version, status, reasons, readyAt } = p.assessment;
      const desc = [STATUS_LABELS[status], ...reasons];
      if (status === "too-new" && readyAt) {
        desc.push(`Ready on ${new Date(readyAt).toLocaleDateString()}`);
      }
      const row = new Setting(el)
        .setName(`${p.name}  ${p.installed} → ${version}`)
        .setDesc(desc.join(" · "))
        .addButton((b) =>
          b
            .setButtonText("Review")
            .onClick(() => this.show({ id: p.id, repo: p.repo, version })),
        );
      if (p.latest !== version) {
        row.addButton((b) =>
          b
            .setButtonText(`Review ${p.latest}`)
            .onClick(() =>
              this.show({ id: p.id, repo: p.repo, version: p.latest }),
            ),
        );
      }
    }
  }

  private async renderDetail(target: Target, generation: number) {
    const manifest = this.plugin.manager.manifests[target.id];
    if (!manifest) return this.show(null);
    const installed = manifest.version;
    const el = this.contentEl;
    new Setting(el)
      .setName(`${manifest.name}  ${installed} → ${target.version}`)
      .setHeading()
      .addButton((b) => b.setButtonText("Back").onClick(() => this.show(null)));
    const loading = el.createEl("p", { text: "Downloading and checking…" });

    const assessment = await this.plugin.assessVersion(
      target.id,
      target.repo,
      target.version,
    );
    if (generation !== this.generation) return;
    loading.remove();

    const summary = el.createDiv({ cls: "airlock-summary" });
    const tone = STATUS_TONES[assessment.status];
    check(summary, "strong", tone, STATUS_LABELS[assessment.status]);
    const facts = summary.createEl("ul");
    for (const reason of assessment.reasons) check(facts, "li", tone, reason);
    for (const [name, status] of Object.entries(assessment.attestations)) {
      check(
        facts,
        "li",
        ATTESTATION_TONES[status],
        `${name}: ${ATTESTATION_LABELS[status]}`,
      );
    }
    summary.createEl("a", {
      text: "Compare on GitHub",
      href: compareUrl(target.repo, installed, target.version),
    });

    if (assessment.files && assessment.status !== "incompatible") {
      const safe =
        assessment.status === "ready" || assessment.status === "warn";
      new Setting(el).addButton((b) => {
        b.setButtonText(safe ? "Install" : "Install anyway").onClick(() => {
          if (safe) void this.install(target, assessment, false);
          else this.confirm(target, assessment);
        });
        if (safe) b.setCta();
        else b.setDestructive();
      });
    }

    const tabs = el.createDiv({ cls: "airlock-tabs" });
    const body = el.createDiv();
    let selection = 0;
    const tab = (
      label: string,
      render: (into: HTMLElement) => Promise<void>,
    ) => {
      const button = tabs.createEl("button", { text: label });
      const open = async () => {
        const mine = ++selection;
        for (const other of Array.from(tabs.children))
          other.removeClass("mod-cta");
        button.addClass("mod-cta");
        body.empty();
        const into = createDiv();
        into.setText("Loading…");
        body.appendChild(into);
        const content = createDiv();
        try {
          await render(content);
        } catch (e) {
          content.setText(errorMessage(e));
        }
        if (mine === selection) body.replaceChildren(content);
      };
      button.addEventListener("click", () => void open());
      return open;
    };

    const openNotes = tab("Changelog", async (into) => {
      const releases = notesBetween(
        await this.plugin.github.releases(target.repo),
        installed,
        target.version,
      );
      for (const release of releases) {
        into.createEl("h3", { text: release.tag });
        // Plain text on purpose: MarkdownRenderer would run other plugins' code block processors on untrusted notes.
        into.createDiv({
          cls: "airlock-notes",
          text: release.notes || "No release notes.",
        });
      }
    });
    tab("Source changes", async (into) => {
      const files = await this.plugin.github.compare(
        target.repo,
        installed,
        target.version,
      );
      if (files.length === 0)
        into.setText("No source changes between these tags.");
      else addExpandToggle(into);
      for (const file of files) {
        const details = into.createEl("details");
        details.createEl("summary", {
          text: `${file.filename} (${file.status})`,
        });
        if (file.patch) renderPatch(details, file.patch);
        else
          details.createEl("p", {
            text: "GitHub did not return a diff for this file.",
          });
      }
    });
    const candidate = assessment.files?.["main.js"];
    if (candidate && !Platform.isMobile) {
      tab("Shipped code", async (into) => {
        const current = await this.app.vault.adapter.read(
          `${manifest.dir}/main.js`,
        );
        const patch = shippedDiff(current, new TextDecoder().decode(candidate));
        if (patch) renderPatch(into, patch);
        else into.setText("main.js is unchanged.");
      });
    }
    await openNotes();
  }

  private confirm(target: Target, assessment: Assessment) {
    const modal = new Modal(this.app);
    modal.setTitle("Install anyway?");
    modal.contentEl.createEl("p", {
      text: "Airlock would hold this update back:",
    });
    const list = modal.contentEl.createEl("ul");
    for (const reason of assessment.reasons)
      list.createEl("li", { text: reason });
    new Setting(modal.contentEl)
      .addButton((b) => b.setButtonText("Cancel").onClick(() => modal.close()))
      .addButton((b) =>
        b
          .setButtonText(`Install ${target.version}`)
          .setDestructive()
          .onClick(() => {
            modal.close();
            void this.install(target, assessment, true);
          }),
      );
    modal.open();
  }

  private async install(
    target: Target,
    reviewed: Assessment,
    override: boolean,
  ) {
    try {
      const { installed, assessment } = await this.plugin.install(
        target.id,
        target.repo,
        target.version,
        { digests: reviewed.digests, override },
      );
      new Notice(
        installed
          ? `Airlock: installed ${target.id} ${target.version}`
          : `Airlock did not install ${target.version}: the release or its checks changed since you reviewed it.\n${assessment.reasons.join("\n")}`,
      );
      this.show(installed ? null : target);
    } catch (e) {
      new Notice(`Airlock: installation failed. ${String(e)}`);
    }
  }
}

function addExpandToggle(container: HTMLElement) {
  const button = container.createEl("button");
  const all = () => Array.from(container.querySelectorAll("details"));
  const allOpen = () => all().every((d) => d.open);
  const label = () => button.setText(allOpen() ? "Collapse all" : "Expand all");
  button.setText("Expand all");
  button.addEventListener("click", () => {
    const open = !allOpen();
    for (const d of all()) d.open = open;
    label();
  });
  // `toggle` does not bubble, so catch it on the way down.
  container.addEventListener("toggle", label, true);
}

function renderPatch(parent: HTMLElement, patch: string) {
  const pre = parent.createEl("pre", { cls: "airlock-diff" });
  for (const line of patch.split("\n")) {
    pre.createDiv({
      cls: `airlock-line airlock-${lineKind(line)}`,
      text: line || " ",
    });
  }
}
