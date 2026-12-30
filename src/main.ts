import {
  apiVersion,
  Notice,
  Platform,
  Plugin,
  requestUrl,
  setIcon,
  setTooltip,
} from "obsidian";
import {
  type Assessment,
  assess,
  type Deps,
  errorMessage,
  findUpdate,
  type Installed,
  type Update,
} from "./assess";
import { assetStatus, rememberValid, type Verifier } from "./attestation";
import {
  type Approval,
  canInstall,
  installGate,
  installThemeGate,
} from "./gate";
import { GitHub, type Http, RateLimitError, trunkEntries } from "./github";
import { installAll } from "./installAll";
import { writePluginFiles } from "./installer";
import { restorePending } from "./pending";
import { runPool } from "./pool";
import { progressLabel } from "./progress";
import {
  afterInstall,
  askingOnce,
  emptyRecord,
  type InstalledRecord,
  recordOf,
  restoreRecords,
} from "./record";
import { buildRows, cameOfAge, pendingKey, type Row, themeKey } from "./rows";
import { dueForCheck, effective, normalize, type Settings } from "./settings";
import { AirlockSettingTab } from "./settingsTab";
import { sigstoreVerifier } from "./sigstore";
import { statusBarItem } from "./statusBar";
import { checkSummary } from "./summary";
import { deviceVerifier, verificationProblem } from "./support";
import {
  assessTheme,
  findThemeUpdate,
  type ThemeDeps,
  type ThemeInfo,
} from "./themes";
import { INSTALLED_FILES, type Kind, PLUGIN, THEME } from "./types";
import type { TimedProgress } from "./ui/progressBar";
import { REVIEW_VIEW, ReviewView, type Target } from "./ui/reviewView";

const COMMUNITY_LIST =
  "https://raw.githubusercontent.com/obsidianmd/obsidian-releases/HEAD/community-plugins.json";
const COMMUNITY_THEMES =
  "https://raw.githubusercontent.com/obsidianmd/obsidian-releases/HEAD/community-css-themes.json";

interface Manifest {
  id: string;
  name: string;
  version: string;
  dir?: string;
}

export interface PluginManager {
  manifests: Record<string, Manifest>;
  plugins: Record<string, unknown>;
  updates: Record<string, unknown>;
  installPlugin: (
    repo: string,
    version: string,
    manifest: Manifest,
  ) => Promise<boolean>;
  loadManifest(dir: string): Promise<void>;
  enablePlugin(id: string): Promise<unknown>;
  disablePlugin(id: string): Promise<unknown>;
  isDeprecated?(manifest: { id: string; version: string }): boolean;
}

export interface CustomCss {
  themes: Record<string, { version?: string }>;
  oldThemes: string[];
  updates: Record<string, unknown>;
  getThemeFolder(): string;
  readThemes(): Promise<void>;
  installTheme(info: ThemeInfo, version?: string | null): Promise<void>;
}

export interface PendingUpdate extends Update {
  /** A plugin's id, or a theme's name. */
  id: string;
  name: string;
  repo: string;
  installed: string;
  theme?: true;
}

/** Something installed that a check looks for updates to. */
export interface Item {
  /** Where its settings are kept: a plugin's id, or `theme:` and a theme's name. */
  key: string;
  id: string;
  name: string;
  version: string;
  theme: boolean;
}

/** Everything, what a rate limit left unchecked, or the items with these keys. */
type Scope = "all" | "left" | Set<string>;

type Outcome =
  | { kind: "skipped" }
  | { kind: "limited" }
  | {
      kind: "checked";
      repo: string;
      version: string;
      update: Update | null;
      record: InstalledRecord | null;
      failure: string | null;
    };

export default class AirlockPlugin extends Plugin {
  settings!: Settings;
  private loaded = false;
  pending: PendingUpdate[] = [];
  /** What the last check found about everything installed, by `Item.key`. */
  records: Record<string, InstalledRecord> = {};
  /** What went wrong with the last check as a whole. */
  errors: string[] = [];
  /** What went wrong with single plugins and themes in the last check. */
  private failures: string[] = [];
  private checked = 0;
  checkConcurrency = 4;
  progress: TimedProgress | null = null;
  /** What "Install all ready" is doing, while it runs. */
  installing: string | null = null;
  private progressListeners = new Set<(p: TimedProgress | null) => void>();
  private skipped: string[] = [];
  http: Http = async (url, headers) => {
    const res = await requestUrl({ url, headers, throw: false });
    return {
      status: res.status,
      headers: res.headers,
      body: new Uint8Array(res.arrayBuffer),
    };
  };
  verifier: Verifier = deviceVerifier(
    () => this.signatureProblem(),
    sigstoreVerifier(),
  );
  private selfTest: Promise<string | null> | null = null;
  verificationWarning: string | null = null;
  github = new GitHub(
    (url, headers) => this.http(url, headers),
    () => this.token(),
    {
      load: () => trunkEntries(this.app.loadLocalStorage("airlock-trunk")),
      save: (entries) => this.app.saveLocalStorage("airlock-trunk", entries),
    },
  );
  private attestationStatus = rememberValid((repo, digest, problems) =>
    assetStatus(
      repo,
      digest,
      (r, d) => this.github.attestations(r, d),
      this.verifier,
      problems,
    ),
  );
  private checking: Promise<void> | null = null;
  /** What the running check covers, and the policy it started with. */
  private running: { scope: Scope; policy: string } | null = null;
  /** The policy behind the current results. */
  private checkedPolicy: string | null = null;
  /** The last policy seen, once changes to it are watched. */
  private seenPolicy: string | null = null;
  private policyTimer: number | null = null;
  /** Long enough not to check with half a token or number. */
  policyDelayMs = 2000;
  /** Releases that came of age up to then were checked. */
  private agedUntil = 0;
  gateActive = false;
  private ribbonEl: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;

  signatureProblem(): Promise<string | null> {
    this.selfTest ??= verificationProblem().then((problem) => {
      this.verificationWarning =
        problem &&
        `This device cannot verify attestation signatures (${problem}). Airlock will only check that attestations exist, which does not detect a forged one.`;
      return problem;
    });
    return this.selfTest;
  }

  private token(): string | null {
    const id = this.settings.tokenSecret;
    return (id && this.app.secretStorage.getSecret(id)) || null;
  }

  /** Without a token, attestations are not looked up. */
  hasToken(): boolean {
    return this.token() !== null;
  }

  tokenWarning(): string | null {
    const plugins = this.installedIds().length;
    if (plugins <= 50 || this.token()) return null;
    return `You have ${plugins} plugins and no GitHub token. A token is strongly recommended: without one, GitHub allows 60 requests an hour, so update checks will stall and updates can be held until the limit resets.`;
  }

  get manager(): PluginManager {
    return (this.app as unknown as { plugins: PluginManager }).plugins;
  }

  get customCss(): CustomCss {
    return (this.app as unknown as { customCss: CustomCss }).customCss;
  }

  override async onload() {
    const uninstall = installGate(this.manager, (repo, version, id) =>
      this.gated(this.manager.manifests[id]?.name ?? id, () =>
        this.gatedUpdate(repo, version, id),
      ),
    );
    if (uninstall) {
      this.register(uninstall);
      this.gateActive = true;
    } else {
      new Notice(
        "Airlock could not attach to Obsidian's plugin updater. Updates are NOT being checked before they install.",
        0,
      );
    }
    const uninstallThemes = installThemeGate(this.customCss, (info, version) =>
      this.gated(info.name, () => this.gatedThemeUpdate(info, version)),
    );
    if (uninstallThemes) this.register(uninstallThemes);
    else {
      new Notice(
        "Airlock could not attach to Obsidian's theme updater. Theme updates are NOT being checked before they install.",
        0,
      );
    }
    try {
      this.settings = normalize(await this.loadData());
      this.loaded = true;
    } catch (error) {
      new Notice(
        `Airlock could not read its settings, so plugin and theme updates are on hold. ${String(error)}`,
        0,
      );
      throw error;
    }
    this.addSettingTab(new AirlockSettingTab(this.app, this));
    if (Platform.isMobile && !this.settings.enableMobile) return;

    this.registerView(REVIEW_VIEW, (leaf) => new ReviewView(leaf, this));
    this.ribbonEl = this.addRibbonIcon(
      "shield-check",
      "Review updates",
      () => void this.openReview(null),
    );
    this.ribbonEl.addClass("airlock-ribbon");
    if (!Platform.isMobile) {
      this.statusEl = this.addStatusBarItem();
      this.statusEl.addClass("mod-clickable", "airlock-status-bar");
      this.statusEl.addEventListener("click", () => void this.openReview(null));
    }
    this.renderBadges();
    this.addCommand({
      id: "review",
      name: "Review updates",
      callback: () => void this.openReview(null),
    });
    this.addCommand({
      id: "status",
      name: "Show all installed plugins and themes",
      callback: () => void this.openReview(null, "installed"),
    });
    this.addCommand({
      id: "check",
      name: "Check for updates",
      callback: () => void this.checkWithFeedback(),
    });
    this.app.workspace.onLayoutReady(() => {
      void this.signatureProblem().then((problem) => {
        if (problem) this.changed();
      });
      this.pending = restorePending(
        this.app.loadLocalStorage("airlock-pending"),
      );
      this.records = restoreRecords(
        this.app.loadLocalStorage("airlock-records"),
      );
      this.renderBadges();
      this.watchPolicy();
      void this.checkIfDue();
      this.registerInterval(
        window.setInterval(() => void this.checkIfDue(), 15 * 60_000),
      );
    });
  }

  installedIds(): string[] {
    return Object.keys(this.manager.manifests).sort();
  }

  async updateSettings(patch: Partial<Record<keyof Settings, unknown>>) {
    this.settings = normalize({ ...this.settings, ...patch });
    await this.saveData(this.settings);
    this.renderBadges();
    this.recheckIfPolicyChanged();
  }

  /** What decides the results besides the releases. In memory only: it has the token. */
  private policy(): string {
    const { minAgeDays, mode, overrides } = this.settings;
    return JSON.stringify([minAgeDays, mode, overrides, this.token()]);
  }

  private watchPolicy() {
    this.seenPolicy = this.policy();
    this.checkedPolicy = this.seenPolicy;
    this.register(() => {
      if (this.policyTimer !== null) window.clearTimeout(this.policyTimer);
      this.seenPolicy = null;
    });
  }

  private recheckIfPolicyChanged() {
    if (this.seenPolicy === null) return;
    const policy = this.policy();
    if (policy === this.seenPolicy) return;
    this.seenPolicy = policy;
    if (this.policyTimer !== null) window.clearTimeout(this.policyTimer);
    this.policyTimer = window.setTimeout(() => {
      this.policyTimer = null;
      void this.check();
    }, this.policyDelayMs);
  }

  override async onExternalSettingsChange() {
    let data: unknown;
    try {
      data = await this.loadData();
    } catch {
      return;
    }
    if (typeof data !== "object" || data === null) return;
    const incoming = normalize(data);
    for (const [id, names] of Object.entries(this.settings.attested)) {
      incoming.attested[id] = [
        ...new Set([...names, ...(incoming.attested[id] ?? [])]),
      ];
    }
    const { repos, repoIds } = this.settings;
    incoming.repos = { ...repos, ...incoming.repos };
    incoming.repoIds = { ...repoIds, ...incoming.repoIds };
    this.settings = incoming;
    this.renderBadges();
    this.recheckIfPolicyChanged();
  }

  deps(plugin: Installed): Deps {
    const { id } = plugin;
    return {
      ...this.depsFor(id, this.manager.manifests[id]?.dir),
      isDeprecated: (version) =>
        this.manager.isDeprecated?.({ id, version }) ?? false,
    };
  }

  /** `key` is where its settings are kept, `dir` where its files are installed. */
  private depsFor(key: string, dir: string | undefined): Deps {
    const adapter = this.app.vault.adapter;
    return {
      releases: (repo) => this.github.releases(repo),
      releaseByTag: (repo, tag) => this.github.releaseByTag(repo, tag),
      trunkVersion: (repo) => this.github.trunkVersion(repo),
      download: (url) => this.github.download(url),
      status: this.attestationStatus,
      readLocal: async (name) => {
        const path = `${dir}/${name}`;
        return dir && (await adapter.exists(path))
          ? new Uint8Array(await adapter.readBinary(path))
          : null;
      },
      attestedMemory: () => this.settings.attested[key] ?? [],
      remember: (names) => this.rememberAttested(key, names),
      repoId: (repo) => this.github.repoId(repo),
      pinRepo: async (repo, id) => {
        const { repos, repoIds } = this.settings;
        const pinned = { repo: repos[key] || repo, id: repoIds[key] || id };
        const same = pinned.repo.toLowerCase() === repo.toLowerCase();
        if (same && !(repos[key] && repoIds[key])) {
          await this.pin(key, pinned.repo, pinned.id);
        }
        return pinned;
      },
      now: () => Date.now(),
      appVersion: apiVersion,
      checkAttestations: this.hasToken(),
      ...effective(this.settings, key),
    };
  }

  private pin(id: string, repo: string, repoId = "") {
    return this.updateSettings({
      repos: { ...this.settings.repos, [id]: repo },
      repoIds: { ...this.settings.repoIds, [id]: repoId },
    });
  }

  /** Installed themes whose updates are tied to a repository. */
  pinnedThemes(): { key: string; name: string; repo: string }[] {
    const prefix = themeKey("");
    return Object.entries(this.settings.repos)
      .filter(([key, repo]) => key.startsWith(prefix) && repo)
      .map(([key, repo]) => ({ key, name: key.slice(prefix.length), repo }))
      .filter(({ name }) => this.themeVersion(name) !== null);
  }

  /** Left empty rather than removed, so that syncing tells it from a device that never had the pin. */
  forgetRepo(id: string) {
    return this.pin(id, "");
  }

  private async rememberAttested(id: string, names: string[]) {
    if (!names.length) return;
    const known = this.settings.attested[id] ?? [];
    await this.updateSettings({
      attested: {
        ...this.settings.attested,
        [id]: [...new Set([...known, ...names])],
      },
    });
  }

  /**
   * Remembers which installed files are attested. Someone who installed a held
   * update without an attestation accepted that: it is what later updates are
   * compared with, so those files are no longer expected to have one.
   */
  private async recordAttested(
    id: string,
    { files = {}, attestations }: Assessment,
    approval?: Approval,
  ) {
    const known = new Set(this.settings.attested[id]);
    for (const name of Object.keys(files)) {
      const status = attestations[name] ?? "none";
      if (status === "valid" || status === "present") known.add(name);
      else if (
        approval?.override &&
        (status === "none" || status === "invalid")
      )
        known.delete(name);
    }
    await this.updateSettings({
      attested: { ...this.settings.attested, [id]: [...known] },
    });
  }

  private async gatedUpdate(repo: string, version: string, id: string) {
    if (!this.loaded) return false;
    if (Platform.isMobile && !this.settings.enableMobile) {
      new Notice(
        "Airlock: plugin updates are turned off on mobile. Update on desktop, or allow them in Airlock's settings.",
        10_000,
      );
      return false;
    }
    const { installed, assessment } = await this.install(id, repo, version);
    const name = this.manager.manifests[id]?.name ?? id;
    if (!installed) {
      new Notice(
        `Airlock held back ${name} ${version}:\n${assessment.reasons.join("\n")}`,
        10_000,
      );
      this.hold({
        id,
        name,
        repo,
        installed: this.manager.manifests[id]?.version ?? "",
        latest: version,
        assessment,
      });
      this.onHeld({ id, repo, version });
    } else {
      new Notice(
        [`Airlock: updated ${name} to ${version}`, ...assessment.reasons].join(
          "\n",
        ),
      );
    }
    return installed;
  }

  private async gatedThemeUpdate(info: ThemeInfo, version: string | null) {
    if (!this.loaded) return;
    if (Platform.isMobile && !this.settings.enableMobile) {
      new Notice(
        "Airlock: theme updates are turned off on mobile. Update on desktop, or allow them in Airlock's settings.",
        10_000,
      );
      return;
    }
    const { installed, assessment } = await this.installThemeUpdate(
      info,
      version,
    );
    if (installed) {
      new Notice(
        [
          `Airlock: updated the theme ${info.name}${version ? ` to ${version}` : ""}`,
          ...assessment.reasons,
        ].join("\n"),
      );
      return;
    }
    const name = info.name;
    const shown = version ? ` ${version}` : "";
    new Notice(
      `Airlock held back the theme ${name}${shown}:\n${assessment.reasons.join("\n")}`,
      10_000,
    );
    this.hold({
      id: name,
      name,
      repo: info.repo,
      installed: this.customCss.themes[name]?.version ?? "",
      latest: assessment.version,
      assessment,
      theme: true,
    });
    this.onHeld({ theme: info, version });
  }

  /** Downloads and assesses the theme update again, and writes only the bytes that were assessed. */
  async installThemeUpdate(
    info: ThemeInfo,
    version: string | null,
    approval?: Approval,
  ): Promise<{ installed: boolean; assessment: Assessment }> {
    const css = this.customCss;
    const folder = css.getThemeFolder();
    const dir = `${folder}/${info.name}`;
    const key = themeKey(info.name);
    const assessment = await assessTheme(
      { name: info.name, version: this.themeVersion(info.name) ?? "0.0.0" },
      info,
      version,
      this.themeDeps(info.name),
    );
    if (!assessment.files || !canInstall(assessment, approval)) {
      return { installed: false, assessment };
    }
    const adapter = this.app.vault.adapter;
    if (!(await adapter.exists(dir))) await adapter.mkdir(dir);
    await writePluginFiles(
      this.vaultFiles(),
      dir,
      assessment.files,
      Object.keys(assessment.files),
    );
    // An old-style theme was a single file; Obsidian removes it too.
    const single = `${folder}/${info.name}.css`;
    if (await adapter.exists(single)) await adapter.remove(single);
    await this.recordAttested(key, assessment, approval);
    await this.pin(key, info.repo, assessment.repoId);
    delete css.updates[info.name];
    await css.readThemes();
    this.recordInstall(key, assessment, THEME);
    this.pending = this.pending.filter((p) => !(p.theme && p.id === info.name));
    this.changed();
    return { installed: true, assessment };
  }

  themeDeps(name: string): ThemeDeps {
    const dir = `${this.customCss.getThemeFolder()}/${name}`;
    return {
      ...this.depsFor(themeKey(name), dir),
      raw: (repo, path) => this.github.raw(repo, path),
    };
  }

  /** An old-style theme has no version, and counts as older than any. Null if not installed. */
  themeVersion(name: string): string | null {
    const { themes, oldThemes } = this.customCss;
    return themes[name]?.version ?? (oldThemes.includes(name) ? "0.0.0" : null);
  }

  /** Installed themes with a version: an old-style theme has none to compare. */
  installedThemes(): { name: string; version: string }[] {
    const themes = (this.app as unknown as { customCss?: Partial<CustomCss> })
      .customCss?.themes;
    if (typeof themes !== "object" || themes === null) return [];
    return Object.entries(themes)
      .flatMap(([name, t]) =>
        typeof t?.version === "string" ? [{ name, version: t.version }] : [],
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The installed theme's files, as text; null for a missing one. */
  async installedTheme(name: string): Promise<Record<string, string | null>> {
    const adapter = this.app.vault.adapter;
    const folder = this.customCss.getThemeFolder();
    const read = async (path: string) =>
      (await adapter.exists(path)) ? adapter.read(path) : null;
    return {
      "manifest.json": await read(`${folder}/${name}/manifest.json`),
      "theme.css":
        (await read(`${folder}/${name}/theme.css`)) ??
        // An old-style theme is a single file.
        (await read(`${folder}/${name}.css`)),
    };
  }

  private vaultFiles() {
    const adapter = this.app.vault.adapter;
    return {
      read: async (path: string) =>
        (await adapter.exists(path))
          ? new Uint8Array(await adapter.readBinary(path))
          : null,
      write: (path: string, data: Uint8Array) =>
        adapter.writeBinary(path, new Uint8Array(data).buffer),
      remove: (path: string) => adapter.remove(path),
    };
  }

  readyCount(): number {
    return this.ready().length;
  }

  async installReady() {
    if (this.installing !== null) return;
    if (Platform.isMobile && !this.settings.enableMobile) {
      new Notice(
        "Airlock: updates are turned off on mobile. Update on desktop, or allow them in Airlock's settings.",
        10_000,
      );
      return;
    }
    this.setInstalling("Installing…");
    try {
      await this.installEachReady();
    } finally {
      this.setInstalling(null);
    }
  }

  private setInstalling(text: string | null) {
    this.installing = text;
    this.refreshViews();
  }

  private async installEachReady() {
    // Updating Airlock starts a new copy, which would not know what this one installs after that.
    const isSelf = (p: PendingUpdate) => !p.theme && p.id === this.manifest.id;
    const { installed, held, failed } = await installAll(
      this.ready().sort((a, b) => Number(isSelf(a)) - Number(isSelf(b))),
      async (p) =>
        (p.theme
          ? await this.installThemeUpdate(
              { name: p.id, repo: p.repo },
              p.assessment.version,
            )
          : await this.install(p.id, p.repo, p.assessment.version)
        ).installed,
      (p, done, total) =>
        this.setInstalling(`Installing ${p.name} (${done + 1} of ${total})…`),
    );
    const lines = [
      `Airlock: installed ${installed.length} update${installed.length === 1 ? "" : "s"}`,
    ];
    if (held.length)
      lines.push(`Held back after a new check: ${held.join(", ")}`);
    if (failed.length) lines.push(`Failed: ${failed.join(", ")}`);
    new Notice(
      lines.join("\n"),
      held.length || failed.length ? 10_000 : undefined,
    );
  }

  /** Lists an update the gate held back, so it can be found again. */
  private hold(update: PendingUpdate) {
    const { files: _files, ...assessment } = update.assessment;
    const held = { ...update, assessment };
    this.pending = this.current();
    const at = this.pending.findIndex(
      (p) => pendingKey(p) === pendingKey(held),
    );
    const listed = this.pending[at];
    if (!listed) this.pending.push(held);
    else if (listed.assessment.version === assessment.version) {
      this.pending[at] = { ...held, latest: listed.latest };
    }
    this.changed();
  }

  /** Gate calls still running, and what they held back so far. */
  private gating = 0;
  private held: Target[] = [];
  private showHeldTimer: number | null = null;

  /**
   * Runs one call of the gate. Obsidian's Update all buttons install one
   * update after another, so what was held is shown once a moment has passed
   * without another starting: the review page of the one update held, or the
   * list if there were several.
   */
  private async gated<T>(name: string, run: () => Promise<T>): Promise<T> {
    this.gating++;
    if (this.showHeldTimer !== null) window.clearTimeout(this.showHeldTimer);
    this.showHeldTimer = null;
    try {
      return await run();
    } catch (e) {
      new Notice(
        `Airlock could not update ${name}: ${errorMessage(e)}`,
        10_000,
      );
      throw e;
    } finally {
      if (--this.gating === 0 && this.held.length) {
        this.showHeldTimer = window.setTimeout(() => this.showHeld(), 300);
      }
    }
  }

  private onHeld(target: Target) {
    this.held.push(target);
  }

  private showHeld() {
    const held = this.held;
    this.held = [];
    this.showHeldTimer = null;
    this.app.setting.close();
    void this.openReview(held.length === 1 ? (held[0] ?? null) : null);
  }

  async openReview(
    target: Target | null,
    page: "updates" | "installed" = "updates",
  ) {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(REVIEW_VIEW)[0];
    if (!leaf) {
      leaf = workspace.getLeaf("tab");
      await leaf.setViewState({ type: REVIEW_VIEW, active: true });
    }
    await workspace.revealLeaf(leaf);
    workspace.setActiveLeaf(leaf, { focus: true });
    if (leaf.view instanceof ReviewView) leaf.view.showUnfiltered(target, page);
  }

  private renderBadges() {
    const count = this.readyCount();
    if (this.ribbonEl) {
      this.ribbonEl.querySelector(".airlock-badge")?.remove();
      if (this.settings.ribbon && count) {
        this.ribbonEl.createSpan({ cls: "airlock-badge", text: String(count) });
      }
    }
    if (this.statusEl) {
      const item = statusBarItem({
        gateActive: this.gateActive,
        enabled: this.settings.statusBar,
        count,
      });
      this.statusEl.empty();
      this.statusEl.toggle(!!item);
      if (!item) return;
      this.statusEl.dataset.state = item.state;
      setTooltip(this.statusEl, item.tooltip, { placement: "top" });
      setIcon(
        this.statusEl.createSpan({ cls: "status-bar-item-icon" }),
        item.icon,
      );
      if (item.text) this.statusEl.createSpan({ text: item.text });
      if (item.badge) {
        this.statusEl.createSpan({ cls: "airlock-badge", text: item.badge });
      }
    }
  }

  assessVersion(
    id: string,
    repo: string,
    version: string,
    onStep?: (step: string) => void,
  ): Promise<Assessment> {
    const manifest = this.manager.manifests[id];
    if (!manifest) throw new Error(`${id} is not installed`);
    const installed = { id, repo, version: manifest.version };
    return assess(installed, version, this.deps(installed), { onStep });
  }

  /** Downloads and assesses the release again, and writes only the bytes that were assessed. */
  async install(
    id: string,
    repo: string,
    version: string,
    approval?: Approval,
  ): Promise<{ installed: boolean; assessment: Assessment }> {
    const assessment = await this.assessVersion(id, repo, version);
    const dir = this.manager.manifests[id]?.dir;
    if (!dir || !assessment.files || !canInstall(assessment, approval)) {
      return { installed: false, assessment };
    }
    const isSelf = id === this.manifest.id;
    const running = Object.hasOwn(this.manager.plugins, id);
    const previous = await this.installedFiles(dir);
    await writePluginFiles(this.vaultFiles(), dir, assessment.files);
    await this.manager.loadManifest(dir);
    if (running && !isSelf && !(await this.restart(id))) {
      await writePluginFiles(this.vaultFiles(), dir, previous);
      await this.manager.loadManifest(dir);
      const restored = await this.restart(id);
      throw new Error(
        `Obsidian did not start ${version}, so the previous version was put back${restored ? "" : ", but it did not start either"}`,
      );
    }
    await this.recordAttested(id, assessment, approval);
    await this.pin(id, repo, assessment.repoId);
    delete this.manager.updates[id];
    this.recordInstall(id, assessment, PLUGIN);
    this.pending = this.pending.filter((p) => p.theme || p.id !== id);
    this.changed();
    // Last: this copy of Airlock stops here.
    if (running && isSelf) await this.restartSelf();
    return { installed: true, assessment };
  }

  private recordInstall(key: string, assessment: Assessment, kind: Kind) {
    const before = this.records[key];
    if (!before) return;
    this.records = {
      ...this.records,
      [key]: afterInstall(before, assessment, kind.primary),
    };
  }

  private async installedFiles(dir: string) {
    const files: Record<string, Uint8Array> = {};
    for (const name of INSTALLED_FILES) {
      const data = await this.vaultFiles().read(`${dir}/${name}`);
      if (data) files[name] = data;
    }
    return files;
  }

  /** False if Obsidian refused to load it, for instance because of an organization's policy. */
  private async restart(id: string): Promise<boolean> {
    await this.manager.disablePlugin(id);
    await this.manager.enablePlugin(id);
    return Object.hasOwn(this.manager.plugins, id);
  }

  private async restartSelf() {
    // Disabling Airlock removes its gate, so something has to hold updates until it is back.
    const holds = [
      installGate(this.manager, () => Promise.resolve(false)),
      installThemeGate(this.customCss, () => Promise.resolve()),
    ];
    if (await this.restart(this.manifest.id)) {
      for (const hold of holds) hold?.();
    } else {
      new Notice(
        "Airlock did not start after updating itself. Plugin and theme updates are on hold until you restart Obsidian.",
        0,
      );
    }
  }

  private async checkIfDue() {
    const retryAt = Number(this.app.loadLocalStorage("airlock-retry-at") ?? 0);
    if (retryAt) {
      if (Date.now() >= retryAt) await this.check("left");
      return;
    }
    const last = this.lastChecked();
    // Earlier versions of Airlock saved only updates, so the page would have nothing else to list.
    const neverRecorded = Object.keys(this.records).length === 0;
    if (
      neverRecorded ||
      dueForCheck(last, this.settings.checkHours, Date.now())
    ) {
      await this.check();
      return;
    }
    const aged = cameOfAge(this.pending, this.records, {
      since: Math.max(last, this.agedUntil),
      now: Date.now(),
      minAgeMs: (key) => effective(this.settings, key).minAgeMs,
    });
    if (aged.size) await this.check(aged);
  }

  /** When everything was last checked; 0 if never. */
  lastChecked(): number {
    return Number(this.app.loadLocalStorage("airlock-last-check") ?? 0);
  }

  check(scope: Scope = "all"): Promise<void> {
    const { checking, running } = this;
    if (checking) {
      const covered =
        scope !== "all" ||
        (running?.scope === "all" && running.policy === this.policy());
      return covered ? checking : checking.then(() => this.check());
    }
    const policy = this.policy();
    this.running = { scope, policy };
    this.checking = this.runCheck(scope, policy).finally(() => {
      this.checking = null;
      this.running = null;
    });
    return this.checking;
  }

  async checkWithFeedback() {
    const notice = new Notice("Airlock: checking for updates…", 0);
    const stopListening = this.onProgress((p) => {
      if (p) {
        notice.setMessage(
          `Airlock: ${progressLabel(p, Date.now() - p.startedAt).toLowerCase()}`,
        );
      }
    });
    try {
      await this.check();
    } finally {
      stopListening();
    }
    notice.setMessage(
      checkSummary({
        pending: this.pending,
        errors: [...this.errors, ...this.failures],
        checked: this.checked,
        skipped: this.skipped,
      }),
    );
    window.setTimeout(() => notice.hide(), 8000);
  }

  async communityRepos(): Promise<Map<string, string>> {
    const list = (await this.community(COMMUNITY_LIST, "plugin")) as {
      id: string;
      repo: string;
    }[];
    return new Map(list.map(({ id, repo }) => [id, repo]));
  }

  /** Community themes by name. */
  async communityThemes(): Promise<Map<string, ThemeInfo>> {
    const list = (await this.community(COMMUNITY_THEMES, "theme")) as {
      name: string;
      repo: string;
      author?: string;
    }[];
    return new Map(
      list.map(({ name, repo, author }) => [name, { name, repo, author }]),
    );
  }

  private async community(url: string, what: string): Promise<unknown[]> {
    const res = await this.http(url, {});
    if (res.status !== 200) {
      throw new Error(
        `Could not load the community ${what} list (${res.status})`,
      );
    }
    const list: unknown = JSON.parse(new TextDecoder().decode(res.body));
    if (!Array.isArray(list)) {
      throw new Error(`The community ${what} list is not a list`);
    }
    return list as unknown[];
  }

  /** What a check looks at: installed plugins, then installed themes. */
  private items(): Item[] {
    return [
      ...Object.values(this.manager.manifests).map((m) => ({
        key: m.id,
        id: m.id,
        name: m.name,
        version: m.version,
        theme: false,
      })),
      ...this.installedThemes().map(({ name, version }) => ({
        key: themeKey(name),
        id: name,
        name,
        version,
        theme: true,
      })),
    ];
  }

  /** Everything installed, from what the last check found: this asks GitHub nothing. */
  rows(): Row[] {
    return buildRows(this.items(), this.current(), this.records, {
      now: Date.now(),
      minAgeMs: (key) => effective(this.settings, key).minAgeMs,
    });
  }

  /** Listed updates to what is installed now: Sync may have changed that since the last check. */
  private current(): PendingUpdate[] {
    // An old-style theme has no version; its update is listed with an empty one.
    return this.pending.filter(
      (p) =>
        (this.installedVersion(p) ?? (p.theme ? "" : null)) === p.installed,
    );
  }

  private ready(): PendingUpdate[] {
    return this.current().filter(isReady);
  }

  /** The version installed now, or null if it no longer is. */
  private installedVersion(p: PendingUpdate): string | null {
    if (!p.theme) return this.manager.manifests[p.id]?.version ?? null;
    return this.installedThemes().find((t) => t.name === p.id)?.version ?? null;
  }

  /**
   * Plugins a rate-limited check did not get to come first. A scheduled resume
   * checks only those: going round again would hit the limit again every time.
   */
  private toCheck(scope: Scope): Item[] {
    const items = this.items();
    if (scope instanceof Set) return items.filter((m) => scope.has(m.key));
    const unchecked = new Set(
      (this.app.loadLocalStorage("airlock-unchecked") as string[] | null) ?? [],
    );
    const left = items.filter((m) => unchecked.has(m.key));
    const rest = items.filter((m) => !unchecked.has(m.key));
    return scope === "left" ? left : [...left, ...rest];
  }

  private async runCheck(scope: Scope, policy: string) {
    const begun = Date.now();
    const samePolicy = policy === this.checkedPolicy;
    const known = new Set(this.pending.map(key));
    const pending: PendingUpdate[] = [];
    const errors: string[] = [];
    const failures: string[] = [];
    const found: Record<string, InstalledRecord> = {};
    this.checked = 0;
    this.skipped = [];
    try {
      const items = this.toCheck(scope);
      const [repos, themes] = await Promise.all([
        this.communityRepos(),
        items.some((item) => item.theme)
          ? this.communityThemes().catch((e: unknown) => {
              errors.push(errorMessage(e));
              return null;
            })
          : new Map<string, ThemeInfo>(),
      ]);
      const repoOf = (item: Item) =>
        item.theme ? themes?.get(item.id)?.repo : repos.get(item.id);
      // Without the theme list, themes keep the results they had.
      const manifests = items.filter((item) => !item.theme || themes);
      const included = new Set(manifests.map((m) => m.key));
      pending.push(...this.pending.filter((p) => !included.has(pendingKey(p))));
      const startedAt = Date.now();
      let finished = 0;
      const finish = () =>
        this.setProgress({
          done: ++finished,
          total: manifests.length,
          startedAt,
        });
      this.setProgress({ done: 0, total: manifests.length, startedAt });
      const limitsBefore = this.github.rateLimits;
      const outcomes = await runPool(
        manifests,
        this.checkConcurrency,
        async (item): Promise<Outcome> => {
          const repo = repoOf(item);
          if (!repo) {
            if (item.id !== this.manifest.id) this.skipped.push(item.name);
            finish();
            return { kind: "skipped" };
          }
          const limits = this.github.rateLimits;
          let update: Update | null = null;
          let record: InstalledRecord | null = null;
          let failure: string | null = null;
          try {
            const previous = this.pending.find(
              (p) =>
                samePolicy &&
                pendingKey(p) === item.key &&
                p.repo === repo &&
                p.installed === item.version,
            )?.assessment;
            const installed = { id: item.id, repo, version: item.version };
            const deps = askingOnce(
              item.theme ? this.themeDeps(item.id) : this.deps(installed),
            );
            update = item.theme
              ? await findThemeUpdate(
                  { name: item.id, repo, version: item.version },
                  deps,
                  previous,
                )
              : await findUpdate(installed, deps, previous);
            record = await recordOf(
              { ...installed, kind: item.theme ? THEME : PLUGIN },
              deps,
              update !== null,
            );
          } catch (e) {
            failure = String(e);
          }
          const limited = this.github.rateLimits > limits;
          finish();
          return limited
            ? { kind: "limited" }
            : {
                kind: "checked",
                repo,
                version: item.version,
                update,
                record,
                failure,
              };
        },
        () => this.github.rateLimits > limitsBefore,
      );
      // Plugins and themes that are no longer installed, or no longer in the directory.
      // A partial check may not have loaded the theme list, so it cannot tell.
      if (themes && scope === "all") {
        this.github.keepTrunkVersions(
          this.items().flatMap((item) => {
            const repo = repoOf(item);
            return repo ? [repo] : [];
          }),
        );
      }
      const unchecked: string[] = [];
      for (const [i, item] of manifests.entries()) {
        const outcome = outcomes[i];
        const before = this.pending.filter((p) => pendingKey(p) === item.key);
        if (outcome?.kind === "skipped") {
          found[item.key] = emptyRecord(item.version, null);
          continue;
        }
        if (!outcome || outcome.kind === "limited") {
          unchecked.push(item.key);
          pending.push(...before);
          continue;
        }
        this.checked++;
        if (outcome.failure) {
          failures.push(`${item.name}: ${outcome.failure}`);
          pending.push(...before);
          const known = this.records[item.key];
          found[item.key] = {
            ...(known?.version === item.version
              ? known
              : emptyRecord(item.version, outcome.repo)),
            repo: outcome.repo,
            failure: outcome.failure,
          };
          continue;
        }
        if (outcome.record) found[item.key] = outcome.record;
        if (outcome.update) {
          const { update, repo } = outcome;
          const { files: _files, ...assessment } = update.assessment;
          pending.push({
            latest: update.latest,
            assessment,
            id: item.id,
            name: item.name,
            repo,
            installed: outcome.version,
            ...(item.theme && { theme: true as const }),
          });
        }
      }
      if (unchecked.length) {
        errors.push(new RateLimitError(this.hasToken()).message);
      }
      if (scope instanceof Set) {
        if (!unchecked.length) this.agedUntil = begun;
      } else if (unchecked.length) {
        this.app.saveLocalStorage("airlock-unchecked", unchecked);
        this.app.saveLocalStorage(
          "airlock-retry-at",
          Math.max(this.github.blockedUntil(), Date.now() + 60_000),
        );
      } else {
        this.app.saveLocalStorage("airlock-unchecked", null);
        this.app.saveLocalStorage("airlock-retry-at", null);
        this.app.saveLocalStorage("airlock-last-check", Date.now());
        this.checkedPolicy = policy;
      }
    } catch (e) {
      this.setProgress(null);
      this.errors = [String(e)];
      this.failures = [];
      this.changed();
      return;
    }
    this.setProgress(null);
    this.pending = pending.filter(
      (p) => this.installedVersion(p) === p.installed,
    );
    this.errors = errors;
    this.failures = failures;
    // What was installed or removed while this ran is not what it looked at.
    this.records = Object.fromEntries(
      this.items().flatMap(({ key, version }) => {
        const record =
          found[key]?.version === version ? found[key] : this.records[key];
        return record ? [[key, record]] : [];
      }),
    );
    this.changed();
    const fresh = this.pending.filter((p) => isReady(p) && !known.has(key(p)));
    if (this.settings.notice && fresh.length) {
      new Notice(
        `Airlock: ${fresh.length} update${fresh.length === 1 ? " is" : "s are"} ready to review`,
      );
    }
  }

  changed() {
    this.app.saveLocalStorage("airlock-pending", this.pending);
    this.app.saveLocalStorage("airlock-records", this.records);
    this.renderBadges();
    this.refreshViews();
  }

  onProgress(listener: (p: TimedProgress | null) => void): () => void {
    this.progressListeners.add(listener);
    return () => void this.progressListeners.delete(listener);
  }

  private setProgress(progress: TimedProgress | null) {
    this.progress = progress;
    for (const listener of this.progressListeners) listener(progress);
    for (const view of this.reviewViews()) view.renderProgress();
  }

  private refreshViews() {
    for (const view of this.reviewViews()) view.refresh();
  }

  private reviewViews(): ReviewView[] {
    return this.app.workspace
      .getLeavesOfType(REVIEW_VIEW)
      .flatMap(({ view }) => (view instanceof ReviewView ? [view] : []));
  }
}

const key = (p: PendingUpdate) =>
  `${pendingKey(p)}@${p.assessment.version}:${p.assessment.status}`;

const isReady = (p: PendingUpdate) =>
  p.assessment.status === "ready" || p.assessment.status === "warn";
