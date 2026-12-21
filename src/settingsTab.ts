import {
  type App,
  debounce,
  PluginSettingTab,
  type Setting,
  type SettingDefinitionItem,
  type SettingGroupItem,
} from "obsidian";
import { NEW_TOKEN_URL, type TokenCheck } from "./github";
import type AirlockPlugin from "./main";
import { MODES, normalize, type Settings } from "./settings";

type Key = keyof Settings;

const TOKEN_SECRET = "airlock-github-token";

function describeToken(check: TokenCheck): string {
  switch (check.state) {
    case "valid":
      return `✓ Token is valid (signed in as ${check.login}). Attestation checks are on.`;
    case "invalid":
      return "✗ GitHub rejected this token. It may have expired or been revoked.";
    case "missing":
      return "⚠ No token on this device. Attestation checks are off.";
    case "unreachable":
      return `Could not check the token: ${check.reason}`;
  }
}

export class AirlockSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private plugin: AirlockPlugin,
  ) {
    super(app, plugin);
  }

  private addForgetButton(setting: Setting, key: string, repo: string) {
    setting.setDesc(repo);
    const button = setting.descEl.createDiv().createEl("button", {
      text: "Forget repository",
      attr: {
        title: `Airlock only takes updates from ${repo}. Forget it if it moved.`,
      },
    });
    button.addEventListener("click", () => {
      void this.plugin.forgetRepo(key).then(() => {
        button.setText("Forgotten");
        button.disabled = true;
      });
    });
  }

  override getSettingDefinitions(): SettingDefinitionItem[] {
    const overrides: SettingGroupItem[] = this.plugin
      .installedIds()
      .map((id) => ({
        name: id,
        render: (setting) => {
          const current = () => this.plugin.settings.overrides[id] ?? {};
          const save = (patch: object) =>
            this.plugin.updateSettings({
              overrides: {
                ...this.plugin.settings.overrides,
                [id]: { ...current(), ...patch },
              },
            });
          setting
            .addText((text) =>
              text
                .setPlaceholder("Default days")
                .setValue(current().minAgeDays?.toString() ?? "")
                .onChange((value) =>
                  save({
                    minAgeDays: value.trim() === "" ? undefined : Number(value),
                  }),
                ),
            )
            .addDropdown((dropdown) =>
              dropdown
                .addOptions({ "": "Default policy", ...MODES })
                .setValue(current().mode ?? "")
                .onChange((value) => save({ mode: value || undefined })),
            );
          const pinned = this.plugin.settings.repos[id];
          if (pinned) this.addForgetButton(setting, id, pinned);
          else setting.setDesc("No repository pinned yet.");
        },
      }));
    const themes: SettingGroupItem[] = this.plugin
      .pinnedThemes()
      .map(({ key, name, repo }) => ({
        name,
        desc: repo,
        render: (setting) => this.addForgetButton(setting, key, repo),
      }));

    return [
      {
        type: "group",
        heading: "Update policy",
        items: [
          {
            name: "How Airlock works",
            desc: "Airlock checks each plugin and theme update before it installs: it must be old enough, come from the repository it always came from, and pass attestation checks. Updates that pass show as Ready on the Updates page. The rest are held back until they do.",
          },
          {
            name: "Minimum release age (days)",
            desc: "Updates are held until the release and its files are at least this old.",
            control: { type: "number", key: "minAgeDays", min: 0 },
          },
          {
            name: "Attestations",
            desc: "What to do about GitHub build attestations. Checked only when a GitHub token is set. A failed verification always blocks.",
            control: { type: "dropdown", key: "mode", options: MODES },
          },
          {
            name: "Signature verification",
            render: (setting) => {
              setting.setDesc(
                "Checking whether this device can verify signatures…",
              );
              void this.plugin.signatureProblem().then(() => {
                const warning = this.plugin.verificationWarning;
                setting.setDesc(
                  warning ?? "✓ This device can verify attestation signatures.",
                );
                setting.descEl.toggleClass("airlock-warning", !!warning);
              });
            },
          },
          {
            name: "Check for updates every (hours)",
            control: { type: "number", key: "checkHours", min: 1 },
          },
          {
            name: "GitHub token",
            render: (setting) => {
              setting.setDesc(
                "Required for attestation checks. A token with no permissions is enough. ",
              );
              setting.descEl.createEl("a", {
                text: "Create one on GitHub",
                href: NEW_TOKEN_URL,
              });
              const warning = setting.descEl.createDiv({
                cls: "airlock-warning airlock-token-warning",
              });
              const showWarning = () => {
                const text = this.plugin.tokenWarning();
                warning.setText(text ?? "");
                warning.toggle(!!text);
              };
              const status = setting.descEl.createDiv({
                cls: "airlock-token-status",
              });
              let latest = 0;
              const validate = async () => {
                const mine = ++latest;
                showWarning();
                status.setText("Checking token…");
                status.dataset.state = "checking";
                const check = await this.plugin.github.checkToken();
                if (mine !== latest) return;
                status.setText(describeToken(check));
                status.dataset.state = check.state;
              };
              const validateSoon = debounce(() => void validate(), 500, true);
              const id = this.plugin.settings.tokenSecret;
              setting.settingEl.addClass("airlock-token");
              setting
                .addText((text) => {
                  text.inputEl.type = "password";
                  text
                    .setPlaceholder("github_pat_…")
                    .setValue(
                      (id && this.app.secretStorage.getSecret(id)) || "",
                    )
                    .onChange((value) => {
                      this.app.secretStorage.setSecret(
                        TOKEN_SECRET,
                        value.trim(),
                      );
                      void this.plugin
                        .updateSettings({ tokenSecret: TOKEN_SECRET })
                        .then(() => validateSoon());
                    });
                })
                .addExtraButton((button) =>
                  button
                    .setIcon("refresh-cw")
                    .setTooltip("Check token again")
                    .onClick(() => void validate()),
                );
              void validate();
            },
          },
        ],
      },
      {
        type: "group",
        heading: "Notifications",
        items: [
          {
            name: "Show a notice when updates are ready",
            control: { type: "toggle", key: "notice" },
          },
          {
            name: "Badge the ribbon icon",
            control: { type: "toggle", key: "ribbon" },
          },
          {
            name: "Show a count in the status bar",
            desc: "Desktop only.",
            control: { type: "toggle", key: "statusBar" },
          },
        ],
      },
      {
        type: "group",
        heading: "Mobile",
        items: [
          {
            name: "Allow updates on mobile",
            desc: "When off, Airlock blocks plugin and theme updates on mobile. When on, they are checked like on desktop, without the shipped-code diff. Restart Obsidian on mobile after turning this on to get the review page.",
            control: { type: "toggle", key: "enableMobile" },
          },
        ],
      },
      {
        type: "group",
        heading: "Per-plugin overrides",
        items: [
          {
            name: "Override the policy for one plugin",
            desc: "Set a different minimum age or attestation mode for a plugin. Leave blank to use the defaults above. Forget repository is for a plugin whose repository moved: Airlock only takes updates from the repository it first saw, and forgetting it lets the next update pin the new one.",
          },
          ...overrides,
        ],
      },
      ...(themes.length
        ? [
            {
              type: "group" as const,
              heading: "Theme repositories",
              items: [
                {
                  name: "Pinned theme repositories",
                  desc: "Airlock only takes updates for a theme from the repository listed here. Forget it only if the theme moved.",
                },
                ...themes,
              ],
            },
          ]
        : []),
    ];
  }

  override getControlValue(key: string): unknown {
    return this.plugin.settings[key as Key];
  }

  override async setControlValue(key: string, value: unknown): Promise<void> {
    const next = normalize({ ...this.plugin.settings, [key]: value });
    await this.plugin.updateSettings({ [key]: next[key as Key] });
  }
}
