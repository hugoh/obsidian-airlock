import { apiVersion, Notice, Platform, Plugin, requestUrl } from "obsidian";
import {
  type Assessment,
  assess,
  type Deps,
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
import { dueForCheck, effective, normalize, type Settings } from "./settings";
import { AirlockSettingTab } from "./settingsTab";
import { sigstoreVerifier } from "./sigstore";
import { type PluginStatus, pluginStatus } from "./status";
import { checkSummary } from "./summary";
import { deviceVerifier, verificationProblem } from "./support";
import { assessTheme, type ThemeInfo, themeChanges } from "./themes";
import type { TimedProgress } from "./ui/progressBar";
import { REVIEW_VIEW, ReviewView } from "./ui/reviewView";
import { ThemeHoldModal } from "./ui/themeHoldModal";

const COMMUNITY_LIST =
  "https://raw.githubusercontent.com/obsidianmd/obsidian-releases/HEAD/community-plugins.json";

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
}

export interface CustomCss {
  themes: Record<string, { version?: string }>;
  oldThemes: string[];
  updates: Record<string, unknown>;
  getThemeFolder(): string;
  readThemes(): Promise<void>;
  installTheme(info: ThemeInfo, version?: string | null): Promise<void>;
}

/** Where a theme's settings are kept, next to the plugins' ids. */
const themeKey = (name: string) => `theme:${name}`;

export interface PendingUpdate extends Update {
  id: string;
  name: string;
  repo: string;
  installed: string;
}

type Outcome =
  | { kind: "skipped" }
  | { kind: "limited" }
  | {
      kind: "checked";
      repo: string;
      version: string;
      update: Update | null;
      failure: string | null;
    };

export default class AirlockPlugin extends Plugin {
  settings!: Settings;
  private loaded = false;
  pending: PendingUpdate[] = [];
  /** Goes up whenever results change, so views that cache their own data know to reload. */
  resultsVersion = 0;
  errors: string[] = [];
  private checked = 0;
  checkConcurrency = 4;
  progress: TimedProgress | null = null;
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
      this.gatedUpdate(repo, version, id),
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
      this.gatedThemeUpdate(info, version),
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
      "Review plugin updates",
      () => void this.openReview(null),
    );
    this.ribbonEl.addClass("airlock-ribbon");
    if (!Platform.isMobile) {
      this.statusEl = this.addStatusBarItem();
      this.statusEl.addClass("mod-clickable");
      this.statusEl.addEventListener("click", () => void this.openReview(null));
    }
    this.renderBadges();
    this.addCommand({
      id: "review",
      name: "Review plugin updates",
      callback: () => void this.openReview(null),
    });
    this.addCommand({
      id: "status",
      name: "Show installed plugin status",
      callback: () => void this.openReview(null, "installed"),
    });
    this.addCommand({
      id: "check",
      name: "Check for plugin updates",
      callback: () => void this.checkWithFeedback(),
    });
    this.app.workspace.onLayoutReady(() => {
      void this.signatureProblem().then((problem) => {
        if (problem) this.changed();
      });
      this.pending = restorePending(
        this.app.loadLocalStorage("airlock-pending"),
      );
      this.renderBadges();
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
    this.settings = incoming;
    this.renderBadges();
  }

  deps(plugin: Installed): Deps {
    return this.depsFor(plugin.id, this.manager.manifests[plugin.id]?.dir);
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
      pinRepo: async (repo) => {
        const pinned = this.settings.repos[key];
        if (pinned) return pinned;
        await this.pin(key, repo);
        return repo;
      },
      now: () => Date.now(),
      appVersion: apiVersion,
      checkAttestations: this.token() !== null,
      ...effective(this.settings, key),
    };
  }

  private pin(id: string, repo: string) {
    return this.updateSettings({
      repos: { ...this.settings.repos, [id]: repo },
    });
  }

  forgetRepo(id: string) {
    const { [id]: _forgotten, ...repos } = this.settings.repos;
    return this.updateSettings({ repos });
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
      this.onHeld(id, repo, version);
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
    const changes = assessment.files
      ? themeChanges(await this.installedTheme(info.name), assessment.files)
      : [];
    new ThemeHoldModal(this.app, info.name, assessment, changes, async () => {
      const again = await this.installThemeUpdate(info, version, {
        digests: assessment.digests,
        override: true,
      });
      new Notice(
        again.installed
          ? `Airlock: updated the theme ${info.name}`
          : `Airlock did not update ${info.name}: what it would install changed since you looked. Try again.`,
        again.installed ? undefined : 10_000,
      );
    }).open();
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
      { name: info.name, version: css.themes[info.name]?.version ?? "0.0.0" },
      info,
      version,
      {
        ...this.depsFor(key, dir),
        raw: (repo, path) => this.github.raw(repo, path),
      },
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
    const attested = Object.entries(assessment.attestations)
      .filter(([, status]) => status === "valid" || status === "present")
      .map(([name]) => name);
    await this.rememberAttested(key, attested);
    await this.pin(key, info.repo);
    delete css.updates[info.name];
    await css.readThemes();
    return { installed: true, assessment };
  }

  /** The installed theme's files, as text; null for a missing one. */
  private async installedTheme(
    name: string,
  ): Promise<Record<string, string | null>> {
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
    return this.pending.filter(isReady).length;
  }

  async installReady(onStep?: (text: string) => void) {
    if (Platform.isMobile && !this.settings.enableMobile) {
      new Notice(
        "Airlock: plugin updates are turned off on mobile. Update on desktop, or allow them in Airlock's settings.",
        10_000,
      );
      return;
    }
    const { installed, held, failed } = await installAll(
      this.pending.filter(isReady),
      async (p) =>
        (await this.install(p.id, p.repo, p.assessment.version)).installed,
      (p, done, total) =>
        onStep?.(`Installing ${p.name} (${done + 1} of ${total})…`),
    );
    const lines = [
      `Airlock: installed ${installed.length} plugin${installed.length === 1 ? "" : "s"}`,
    ];
    if (held.length)
      lines.push(`Held back after a new check: ${held.join(", ")}`);
    if (failed.length) lines.push(`Failed: ${failed.join(", ")}`);
    new Notice(
      lines.join("\n"),
      held.length || failed.length ? 10_000 : undefined,
    );
  }

  private onHeld(id: string, repo: string, version: string) {
    this.app.setting.close();
    void this.openReview({ id, repo, version });
  }

  async openReview(
    target: { id: string; repo: string; version: string } | null,
    page: "updates" | "installed" = "updates",
  ) {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(REVIEW_VIEW)[0];
    if (!leaf) {
      leaf = workspace.getLeaf("tab");
      await leaf.setViewState({ type: REVIEW_VIEW, active: true });
    }
    await workspace.revealLeaf(leaf);
    if (leaf.view instanceof ReviewView) leaf.view.show(target, page);
  }

  private renderBadges() {
    const count = this.pending.filter(isReady).length;
    if (this.ribbonEl) {
      this.ribbonEl.querySelector(".airlock-badge")?.remove();
      if (this.settings.ribbon && count) {
        this.ribbonEl.createSpan({ cls: "airlock-badge", text: String(count) });
      }
    }
    if (this.statusEl) {
      const text = this.gateActive
        ? this.settings.statusBar && count
          ? `Airlock: ${count} ready`
          : ""
        : "Airlock: updates are not being checked";
      this.statusEl.setText(text);
      this.statusEl.toggle(!!text);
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
    await writePluginFiles(this.vaultFiles(), dir, assessment.files);
    const attested = Object.entries(assessment.attestations)
      .filter(([, status]) => status === "valid" || status === "present")
      .map(([name]) => name);
    await this.rememberAttested(id, attested);
    await this.pin(id, repo);
    delete this.manager.updates[id];
    await this.manager.loadManifest(dir);
    this.pending = this.pending.filter((p) => p.id !== id);
    this.changed();
    if (Object.hasOwn(this.manager.plugins, id)) await this.reload(id);
    return { installed: true, assessment };
  }

  private async reload(id: string) {
    // Disabling Airlock removes its gate, so something has to hold updates until it is back.
    const holds =
      id === this.manifest.id
        ? [
            installGate(this.manager, () => Promise.resolve(false)),
            installThemeGate(this.customCss, () => Promise.resolve()),
          ]
        : [];
    const release = () => {
      for (const hold of holds) hold?.();
    };
    await this.manager.disablePlugin(id);
    await this.manager.enablePlugin(id);
    if (Object.hasOwn(this.manager.plugins, id)) release();
    else if (holds.length) {
      new Notice(
        "Airlock did not start after updating itself. Plugin and theme updates are on hold until you restart Obsidian.",
        0,
      );
    }
  }

  private async checkIfDue() {
    const retryAt = Number(this.app.loadLocalStorage("airlock-retry-at") ?? 0);
    if (retryAt) {
      if (Date.now() >= retryAt) await this.check(true);
      return;
    }
    const last = Number(this.app.loadLocalStorage("airlock-last-check") ?? 0);
    if (dueForCheck(last, this.settings.checkHours, Date.now())) {
      await this.check();
    }
  }

  check(resuming = false): Promise<void> {
    this.checking ??= this.runCheck(resuming).finally(() => {
      this.checking = null;
    });
    return this.checking;
  }

  async checkWithFeedback() {
    const notice = new Notice("Airlock: checking for plugin updates…", 0);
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
        errors: this.errors,
        checked: this.checked,
        skipped: this.skipped,
      }),
    );
    window.setTimeout(() => notice.hide(), 8000);
  }

  statusOf(id: string, repo: string): Promise<PluginStatus> {
    const version = this.manager.manifests[id]?.version;
    if (!version) throw new Error(`${id} is not installed`);
    const installed = { id, repo, version };
    return pluginStatus(installed, this.deps(installed));
  }

  async communityRepos(): Promise<Map<string, string>> {
    const res = await this.http(COMMUNITY_LIST, {});
    if (res.status !== 200) {
      throw new Error(
        `Could not load the community plugin list (${res.status})`,
      );
    }
    const list = JSON.parse(new TextDecoder().decode(res.body)) as {
      id: string;
      repo: string;
    }[];
    return new Map(list.map(({ id, repo }) => [id, repo]));
  }

  /**
   * Plugins a rate-limited check did not get to come first. A scheduled resume
   * checks only those: going round again would hit the limit again every time.
   */
  private toCheck(resuming: boolean): Manifest[] {
    const manifests = Object.values(this.manager.manifests);
    const unchecked = new Set(
      (this.app.loadLocalStorage("airlock-unchecked") as string[] | null) ?? [],
    );
    const left = manifests.filter((m) => unchecked.has(m.id));
    const rest = manifests.filter((m) => !unchecked.has(m.id));
    return resuming ? left : [...left, ...rest];
  }

  private async runCheck(resuming: boolean) {
    const known = new Set(this.pending.map(key));
    const pending: PendingUpdate[] = [];
    const errors: string[] = [];
    this.checked = 0;
    this.skipped = [];
    try {
      const repos = await this.communityRepos();
      const manifests = this.toCheck(resuming);
      const included = new Set(manifests.map((m) => m.id));
      pending.push(...this.pending.filter((p) => !included.has(p.id)));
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
        async (manifest): Promise<Outcome> => {
          const repo = repos.get(manifest.id);
          if (!repo) {
            if (manifest.id !== this.manifest.id)
              this.skipped.push(manifest.name);
            finish();
            return { kind: "skipped" };
          }
          const limits = this.github.rateLimits;
          let update: Update | null = null;
          let failure: string | null = null;
          const installed = {
            id: manifest.id,
            repo,
            version: manifest.version,
          };
          try {
            const previous = this.pending.find(
              (p) =>
                p.id === manifest.id &&
                p.repo === repo &&
                p.installed === manifest.version,
            );
            update = await findUpdate(
              installed,
              this.deps(installed),
              previous?.assessment,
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
                version: installed.version,
                update,
                failure,
              };
        },
        () => this.github.rateLimits > limitsBefore,
      );
      // Plugins that are no longer installed, or no longer in the directory.
      this.github.keepTrunkVersions(
        Object.keys(this.manager.manifests).flatMap((id) => {
          const repo = repos.get(id);
          return repo ? [repo] : [];
        }),
      );
      const unchecked: string[] = [];
      for (const [i, manifest] of manifests.entries()) {
        const outcome = outcomes[i];
        if (outcome?.kind === "skipped") continue;
        if (!outcome || outcome.kind === "limited") {
          unchecked.push(manifest.id);
          pending.push(...this.pending.filter((p) => p.id === manifest.id));
          continue;
        }
        this.checked++;
        if (outcome.failure) {
          errors.push(`${manifest.name}: ${outcome.failure}`);
          pending.push(...this.pending.filter((p) => p.id === manifest.id));
        } else if (outcome.update) {
          const { update, repo } = outcome;
          const { files: _files, ...assessment } = update.assessment;
          pending.push({
            latest: update.latest,
            assessment,
            id: manifest.id,
            name: manifest.name,
            repo,
            installed: outcome.version,
          });
        }
      }
      if (unchecked.length) {
        errors.push(new RateLimitError(this.token() !== null).message);
        this.app.saveLocalStorage("airlock-unchecked", unchecked);
        this.app.saveLocalStorage(
          "airlock-retry-at",
          Math.max(this.github.blockedUntil(), Date.now() + 60_000),
        );
      } else {
        this.app.saveLocalStorage("airlock-unchecked", null);
        this.app.saveLocalStorage("airlock-retry-at", null);
        this.app.saveLocalStorage("airlock-last-check", Date.now());
      }
    } catch (e) {
      this.setProgress(null);
      this.errors = [String(e)];
      this.changed();
      return;
    }
    this.setProgress(null);
    this.pending = pending.filter(
      (p) => this.manager.manifests[p.id]?.version === p.installed,
    );
    this.errors = errors;
    this.changed();
    const fresh = this.pending.filter((p) => isReady(p) && !known.has(key(p)));
    if (this.settings.notice && fresh.length) {
      new Notice(
        `Airlock: ${fresh.length} plugin update${fresh.length === 1 ? " is" : "s are"} ready to review`,
      );
    }
  }

  changed() {
    this.resultsVersion++;
    this.app.saveLocalStorage("airlock-pending", this.pending);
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
    this.refreshViews();
  }

  private refreshViews() {
    for (const leaf of this.app.workspace.getLeavesOfType(REVIEW_VIEW)) {
      if (leaf.view instanceof ReviewView) leaf.view.refresh();
    }
  }
}

const key = (p: PendingUpdate) =>
  `${p.id}@${p.assessment.version}:${p.assessment.status}`;

const isReady = (p: PendingUpdate) =>
  p.assessment.status === "ready" || p.assessment.status === "warn";
