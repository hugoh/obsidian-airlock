import {
  type ButtonComponent,
  ItemView,
  Modal,
  Notice,
  Platform,
  Scope,
  Setting,
  type WorkspaceLeaf,
} from "obsidian";
import { ago } from "../ago";
import { type Assessment, errorMessage } from "../assess";
import type { Approval } from "../gate";
import { NEW_TOKEN_URL } from "../github";
import type AirlockPlugin from "../main";
import { type NoteBlock, parseNotes, type Span } from "../notes";
import { readyLabel } from "../readyLabel";
import {
  compareUrl,
  missingFilesWarning,
  notesBetween,
  shippedDiff,
  showHidden,
} from "../review";
import { type Filter, visibleRows } from "../rows";
import {
  assessTheme,
  NO_RELEASE,
  type ThemeInfo,
  themeChanges,
} from "../themes";
import {
  ATTESTATION_LABELS,
  ATTESTATION_TONES,
  ICONS,
  type Tone,
} from "./attestation";
import { focusedKey, focusKey, keepingFocus, keyed, moveFocus } from "./keys";
import { renderPatch } from "./patch";
import { renderProgress } from "./progressBar";
import { renderRows, STATUS_LABELS } from "./rowList";

export const REVIEW_VIEW = "airlock-review";

/** A plugin update, or a theme update; a theme's version is null when Obsidian would install it from obsidian.css. */
export type Target =
  | { id: string; repo: string; version: string }
  | { theme: ThemeInfo; version: string | null };

/** What the review page needs to know about the plugin or theme it shows. */
interface Subject {
  name: string;
  repo: string;
  installed: string;
  version: string | null;
  assess(onStep: (step: string) => void): Promise<Assessment>;
  install(
    approval: Approval,
  ): Promise<{ installed: boolean; assessment: Assessment }>;
  /** A tab showing what installing the downloaded files would change. */
  changes?: {
    label: string;
    render(into: HTMLElement, files: Record<string, Uint8Array>): Promise<void>;
  };
}

const FILTER_KEY = "filter";

const SHORTCUTS = [
  ["j / k", "Next or previous update, or file in Source changes"],
  ["Enter", "Press the selected button, or open the selected file"],
  ["Tab", "Move through every control"],
  ["1 2 3", "Switch lists or tabs"],
  ["/", "Filter by name"],
  ["Esc", "Back to the list, or clear the filter"],
  ["r", "Check now"],
  ["e", "Expand or collapse all files"],
  ["i", "Select Install; press Enter to run it"],
  ["a", "Select Install all ready; press Enter to run it"],
  ["?", "Show these keys"],
] as const;

const STATUS_TONES: Record<Assessment["status"], Tone> = {
  ready: "ok",
  warn: "warn",
  "too-new": "warn",
  blocked: "error",
  retry: "warn",
  incompatible: "error",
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
  private query = "";
  private unattested = false;
  private listEl: HTMLElement | null = null;
  private checkedEl: HTMLElement | null = null;
  private progressEl: HTMLElement | null = null;
  private checkButton: HTMLButtonElement | null = null;
  /** The item of the list a review was opened from. */
  private returnTo: string | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private plugin: AirlockPlugin,
  ) {
    super(leaf);
    this.scope = new Scope(plugin.app?.scope);
    this.bindKeys(this.scope);
  }

  private bindKeys(scope: Scope) {
    const typing = () => focusedKey(this.contentEl) === FILTER_KEY;
    const bind = (key: string, action: () => void) =>
      scope.register([], key, () => {
        if (typing() && key !== "Escape") return;
        action();
        return false;
      });
    const find = (selector: string) =>
      this.contentEl.querySelector<HTMLElement>(selector);
    const press = (key: string) => find(`[data-key="${key}"]`)?.click();
    // Installing takes a second key press, so that one stray key cannot run new code.
    const select = (key: string) => void focusKey(this.contentEl, key);

    bind("j", () => moveFocus(this.contentEl, 1));
    bind("k", () => moveFocus(this.contentEl, -1));
    for (const n of [1, 2, 3]) {
      bind(String(n), () =>
        find(`.airlock-tabs button:nth-of-type(${n})`)?.click(),
      );
    }
    bind("r", () => press("check"));
    bind("a", () => select("install-all"));
    bind("i", () => select("install"));
    bind("e", () => press("expand"));
    bind("/", () => void focusKey(this.contentEl, FILTER_KEY));
    bind("Escape", () => {
      if (typing()) this.clearFilter();
      else if (this.target) this.show(null);
    });
    // `?` needs Shift on most layouts, so take it with any modifier.
    scope.register(null, "?", () => {
      if (typing()) return;
      this.showShortcuts();
      return false;
    });
  }

  override getViewType() {
    return REVIEW_VIEW;
  }

  override getDisplayText() {
    return "Updates";
  }

  override getIcon() {
    return "shield-check";
  }

  override onOpen(): Promise<void> {
    this.refresh();
    this.registerInterval(
      window.setInterval(() => this.renderLastChecked(), 60_000),
    );
    return Promise.resolve();
  }

  /** Opens the page from elsewhere, where a filter left behind would hide what it is opened for. */
  showUnfiltered(target: Target | null, page: "updates" | "installed") {
    this.query = "";
    this.unattested = false;
    this.show(target, page);
  }

  show(target: Target | null, page = this.page) {
    if (target && !this.target) this.returnTo = focusedKey(this.contentEl);
    const back = !target && this.target ? this.returnTo : null;
    const key = back ?? focusedKey(this.contentEl);
    this.target = target;
    this.page = page;
    this.render();
    if (this.app.workspace.getActiveViewOfType(ReviewView) !== this) return;
    // Without a focused element, the arrow keys would not scroll the page.
    if (!focusKey(this.contentEl, key)) this.contentEl.focus();
  }

  /** A review page is not redrawn when results change: that would download and check the release again. */
  refresh() {
    if (!this.target) keepingFocus(this.contentEl, () => this.render());
  }

  private render() {
    const generation = ++this.generation;
    this.contentEl.empty();
    this.listEl = null;
    this.checkedEl = null;
    this.progressEl = null;
    this.checkButton = null;
    this.contentEl.addClass("airlock-review");
    this.contentEl.tabIndex = -1;
    if (this.target) void this.renderDetail(this.target, generation);
    else this.renderPage();
  }

  private showShortcuts() {
    const modal = new Modal(this.app);
    modal.setTitle("Keyboard shortcuts");
    const table = modal.contentEl.createEl("table", { cls: "airlock-keys" });
    for (const [key, action] of SHORTCUTS) {
      const row = table.createEl("tr");
      row.createEl("td").createEl("kbd", { text: key });
      row.createEl("td", { text: action });
    }
    modal.open();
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
    const rows = this.plugin.rows();
    for (const [page, label] of [
      ["updates", `Updates (${rows.filter((row) => row.isUpdate).length})`],
      ["installed", `All installed (${rows.length})`],
    ] as const) {
      const button = tabs.createEl("button", { text: label });
      button.toggleClass("mod-cta", page === this.page);
      keyed(button, `page:${page}`);
      button.addEventListener("click", () => this.show(null, page));
    }
    tabs.createSpan({
      cls: ["airlock-version", "airlock-muted"],
      text: `Airlock ${this.plugin.manifest.version}`,
    });
    this.renderHint();
    this.renderSummary();
    this.renderToolbar();
    this.listEl = this.contentEl.createDiv();
    this.renderList();
  }

  private renderHint() {
    if (Platform.isMobile) return;
    this.contentEl.createEl("p", {
      cls: ["airlock-hint", "airlock-muted"],
      text: "Press ? for keyboard shortcuts",
    });
  }

  private renderToolbar() {
    const bar = this.contentEl.createDiv({ cls: "airlock-toolbar" });
    const search = bar.createEl("input", {
      type: "search",
      placeholder: "Filter by name…",
      value: this.query,
      attr: { "aria-label": "Filter by name" },
    });
    keyed(search, FILTER_KEY);
    search.addEventListener("input", () => {
      this.query = search.value;
      this.renderList();
    });
    if (this.page === "installed" && this.plugin.hasToken()) {
      const label = bar.createEl("label");
      const box = label.createEl("input", { type: "checkbox" });
      label.appendText("No attestation only");
      keyed(box, "unattested");
      box.checked = this.unattested;
      box.addEventListener("change", () => {
        this.unattested = box.checked;
        this.renderList();
      });
    }
    this.checkedEl = bar.createSpan({ cls: "airlock-last-checked" });
    this.renderLastChecked();
    const button = bar.createEl("button", { text: "Check now" });
    keyed(button, "check");
    this.checkButton = button;
    this.renderProgress();
    button.addEventListener("click", () => {
      button.disabled = true;
      void this.plugin.checkWithFeedback();
    });
  }

  /** On its own, as redrawing the lists for every plugin checked would lose clicks. */
  renderProgress() {
    const { progress } = this.plugin;
    this.progressEl?.empty();
    if (this.progressEl && progress) renderProgress(this.progressEl, progress);
    if (this.checkButton) this.checkButton.disabled = progress !== null;
  }

  private renderLastChecked() {
    const last = this.plugin.lastChecked();
    if (last) this.checkedEl?.setText(`Last checked ${ago(last)}`);
  }

  private clearFilter() {
    this.query = "";
    this.render();
    this.contentEl.focus();
  }

  private renderSummary() {
    const el = this.contentEl;
    const ready = this.plugin.readyCount();
    const { installing } = this.plugin;
    if (ready > 0 || installing !== null) {
      new Setting(el)
        .setName(`${ready} ready to install`)
        .setDesc("Each one is checked again before it is installed.")
        .addButton((b) => {
          keyed(b.buttonEl, "install-all");
          b.setButtonText(installing ?? "Install all ready")
            .setCta()
            .setDisabled(installing !== null)
            .onClick(() => void this.plugin.installReady());
        });
    }
    this.progressEl = el.createDiv();
    if (!this.plugin.gateActive) {
      el.createDiv({
        cls: "airlock-warning",
        text: "Airlock is not attached to Obsidian's plugin updater. Updates can install without being checked.",
      });
    }
    for (const error of this.plugin.errors) {
      el.createDiv({ cls: "airlock-warning", text: error });
    }
  }

  /** Only filters what the last check found, so it can run on every key press. */
  private renderList() {
    const el = this.listEl;
    if (!el) return;
    el.empty();
    const all = this.page === "installed";
    const filter: Filter = {
      all,
      query: this.query,
      unattested: all && this.unattested && this.plugin.hasToken(),
    };
    const rows = visibleRows(this.plugin.rows(), filter);
    if (rows.length) {
      renderRows(el, rows, all, (target) => this.show(target));
      return;
    }
    const filtered = filter.query.trim() !== "" || filter.unattested;
    el.createEl("p", {
      text: filtered ? "Nothing matches this filter." : "No updates found.",
    });
  }

  private subject(target: Target): Subject | null {
    const { plugin } = this;
    if ("theme" in target) {
      const info = target.theme;
      const installed = plugin.themeVersion(info.name);
      if (installed === null) return null;
      return {
        name: info.name,
        repo: info.repo,
        installed,
        version: target.version,
        assess: () =>
          assessTheme(
            { name: info.name, version: installed },
            info,
            target.version,
            plugin.themeDeps(info.name),
          ),
        install: (approval) =>
          plugin.installThemeUpdate(info, target.version, approval),
        changes: {
          label: "Theme changes",
          render: async (into, files) => {
            const changes = themeChanges(
              await plugin.installedTheme(info.name),
              files,
            );
            for (const { name, patch, problem } of changes) {
              if (patch === null) {
                into.createEl("p", {
                  text: `${name}: could not show the changes (${problem ?? "unknown error"}).`,
                });
              } else if (!patch) {
                into.createEl("p", { text: `${name} is unchanged.` });
              } else {
                into.createEl("h4", { text: name });
                renderPatch(into, patch);
              }
            }
          },
        },
      };
    }
    const manifest = plugin.manager.manifests[target.id];
    if (!manifest) return null;
    return {
      name: manifest.name,
      repo: target.repo,
      installed: manifest.version,
      version: target.version,
      assess: (onStep) =>
        plugin.assessVersion(target.id, target.repo, target.version, onStep),
      install: (approval) =>
        plugin.install(target.id, target.repo, target.version, approval),
      ...(!Platform.isMobile && {
        changes: {
          label: "Shipped code",
          render: async (into, files) => {
            const candidate = files["main.js"];
            if (!candidate) return;
            const current = await this.app.vault.adapter.read(
              `${manifest.dir}/main.js`,
            );
            const patch = shippedDiff(
              current,
              new TextDecoder().decode(candidate),
            );
            if (patch) renderPatch(into, patch);
            else into.setText("main.js is unchanged.");
          },
        },
      }),
    };
  }

  private async renderDetail(target: Target, generation: number) {
    const subject = this.subject(target);
    if (!subject) return this.show(null);
    const { installed, version, repo } = subject;
    const el = this.contentEl;
    new Setting(el)
      .setName(`${subject.name}  ${installed} → ${version ?? "default branch"}`)
      .setHeading()
      .addButton((b) => b.setButtonText("Back").onClick(() => this.show(null)));
    this.renderHint();
    const loading = el.createEl("p", { text: "Downloading and checking…" });

    let assessment: Assessment;
    try {
      assessment = await subject.assess((step) => {
        if (generation === this.generation) loading.setText(`${step}…`);
      });
    } catch (e) {
      if (generation === this.generation) loading.setText(errorMessage(e));
      return;
    }
    if (generation !== this.generation) return;
    loading.remove();

    const summary = el.createDiv({ cls: "airlock-summary" });
    const tone = STATUS_TONES[assessment.status];
    check(summary, "strong", tone, STATUS_LABELS[assessment.status]);
    const facts = summary.createEl("ul");
    for (const reason of assessment.reasons) check(facts, "li", tone, reason);
    if (assessment.status === "too-new" && assessment.readyAt) {
      check(facts, "li", tone, readyLabel(assessment.readyAt));
    }
    for (const [name, status] of Object.entries(assessment.attestations)) {
      check(
        facts,
        "li",
        ATTESTATION_TONES[status],
        `${name}: ${ATTESTATION_LABELS[status]}`,
      );
    }
    if (version !== null) {
      summary.createEl("a", {
        text: "Compare on GitHub",
        href: compareUrl(repo, installed, version),
      });
    }

    if (assessment.files && assessment.status !== "incompatible") {
      const safe =
        assessment.status === "ready" || assessment.status === "warn";
      new Setting(el).addButton((b) => {
        keyed(b.buttonEl, "install");
        b.setButtonText(safe ? "Install" : "Install anyway").onClick(() => {
          if (safe) void this.install(target, subject, assessment, false, b);
          else this.confirm(target, subject, assessment, b);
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

    const fromRelease = !assessment.reasons.includes(NO_RELEASE);
    let first: (() => Promise<void>) | null = null;
    if (version !== null && fromRelease) {
      first = tab("Changelog", async (into) => {
        const releases = notesBetween(
          await this.plugin.github.releases(repo),
          installed,
          version,
        );
        if (releases.length === 0) into.setText("No release notes.");
        for (const release of releases) {
          into.createEl("h3", { text: release.tag });
          renderNotes(
            into.createDiv({ cls: "airlock-notes" }),
            release.notes || "No release notes.",
          );
        }
      });
      tab("Source changes", async (into) => {
        const files = await this.plugin.github.compare(
          repo,
          installed,
          version,
        );
        const missing = missingFilesWarning(files.length);
        if (missing) into.createDiv({ cls: "airlock-warning", text: missing });
        if (files.length === 0)
          into.setText("No source changes between these tags.");
        else addExpandToggle(into);
        for (const file of files) {
          const details = into.createEl("details");
          const summary = details.createEl("summary", {
            text: `${showHidden(file.filename)} (${file.status})`,
          });
          keyed(summary, `file:${file.filename}`, true);
          if (file.patch) renderPatch(details, file.patch);
          else
            details.createEl("p", {
              text: "GitHub did not return a diff for this file.",
            });
        }
      });
    }
    const { files } = assessment;
    const changes = subject.changes;
    if (files && changes) {
      const open = tab(changes.label, (into) => changes.render(into, files));
      first ??= open;
    }
    await first?.();
  }

  private confirm(
    target: Target,
    subject: Subject,
    assessment: Assessment,
    button: ButtonComponent,
  ) {
    const modal = new Modal(this.app);
    modal.setTitle("Install anyway?");
    modal.contentEl.createEl("p", {
      text: "Airlock would hold this update back:",
    });
    const list = modal.contentEl.createEl("ul");
    for (const reason of assessment.reasons)
      list.createEl("li", { text: reason });
    let cancel: HTMLElement | undefined;
    new Setting(modal.contentEl)
      .addButton((b) => {
        cancel = b.buttonEl;
        b.setButtonText("Cancel").onClick(() => modal.close());
      })
      .addButton((b) =>
        b
          .setButtonText(
            subject.version ? `Install ${subject.version}` : "Install",
          )
          .setDestructive()
          .onClick(() => {
            modal.close();
            void this.install(target, subject, assessment, true, button);
          }),
      );
    modal.open();
    cancel?.focus();
  }

  private async install(
    target: Target,
    subject: Subject,
    reviewed: Assessment,
    override: boolean,
    button: ButtonComponent,
  ) {
    const shown = subject.version ?? "the default branch";
    const label = button.buttonEl.textContent ?? "";
    // Downloading and checking again can take a while: say so, and take no second click.
    button.setDisabled(true).setButtonText("Installing…");
    try {
      const { installed, assessment } = await subject.install({
        digests: reviewed.digests,
        override,
      });
      new Notice(
        installed
          ? `Airlock: installed ${subject.name} ${subject.version ?? ""}`.trimEnd()
          : `Airlock did not install ${shown}: the release or its checks changed since you reviewed it.\n${assessment.reasons.join("\n")}`,
      );
      // Unless they moved on to another page meanwhile.
      if (this.target === target) this.show(installed ? null : target);
    } catch (e) {
      new Notice(`Airlock: installation failed. ${String(e)}`);
      button.setDisabled(false).setButtonText(label);
    }
  }
}

function addExpandToggle(container: HTMLElement) {
  const button = container.createEl("button");
  keyed(button, "expand");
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

// Built from DOM nodes, never MarkdownRenderer, which would run other plugins' code block processors on untrusted notes.
function renderNotes(into: HTMLElement, markdown: string): void {
  let list: HTMLElement | undefined;
  for (const block of parseNotes(markdown)) {
    if (block.kind === "item") {
      list ??= into.createEl("ul");
      renderSpans(list.createEl("li"), block.inline);
      continue;
    }
    list = undefined;
    renderBlock(into, block);
  }
}

function renderBlock(into: HTMLElement, block: NoteBlock): void {
  const el =
    block.kind === "heading"
      ? into.createEl(block.level <= 2 ? "h4" : "h5")
      : into.createEl("p");
  renderSpans(el, block.inline);
}

function renderSpans(into: HTMLElement, spans: Span[]): void {
  for (const span of spans) {
    if (span.href) into.createEl("a", { text: span.text, href: span.href });
    else if (span.code) into.createEl("code", { text: span.text });
    else if (span.bold) into.createEl("strong", { text: span.text });
    else into.appendText(span.text);
  }
}
