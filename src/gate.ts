import { around } from "monkey-around";
import type { Assessment } from "./assess";
import type { ThemeInfo } from "./themes";

export interface Approval {
  /** The files the user was looking at. Nothing else installs. */
  digests: Record<string, string>;
  /** Only for a user who confirmed that they want a held update anyway. */
  override: boolean;
}

export function canInstall(
  assessment: Assessment,
  approval?: Approval,
): boolean {
  if (!assessment.files || assessment.status === "incompatible") return false;
  const passes = assessment.status === "ready" || assessment.status === "warn";
  if (!approval) return passes;
  const names = Object.keys(assessment.digests);
  return (
    (passes || approval.override) &&
    names.length === Object.keys(approval.digests).length &&
    names.every((name) => approval.digests[name] === assessment.digests[name])
  );
}

interface Target {
  manifests: Record<string, unknown>;
  installPlugin(
    repo: string,
    version: string,
    manifest: { id: string },
  ): Promise<boolean>;
}

interface ThemeTarget {
  themes: Record<string, unknown>;
  oldThemes: string[];
  installTheme(info: ThemeInfo, version?: string | null): Promise<void>;
}

/**
 * Gates updates of installed themes; fresh installs go through. Returns the
 * uninstaller, or null if Obsidian's internals are not what we expect.
 */
export function installThemeGate(
  css: ThemeTarget | undefined,
  update: (info: ThemeInfo, version: string | null) => Promise<unknown>,
): (() => void) | null {
  if (
    !css ||
    typeof css.installTheme !== "function" ||
    typeof css.themes !== "object" ||
    !Array.isArray(css.oldThemes)
  ) {
    return null;
  }
  return around(css, {
    installTheme: (stock) =>
      async function (this: ThemeTarget, info, version) {
        const installed =
          Object.hasOwn(css.themes, info.name) ||
          css.oldThemes.includes(info.name);
        if (!installed) return stock.call(this, info, version);
        try {
          await update(info, version ?? null);
        } catch (error) {
          console.error("Airlock: theme update stopped", error);
        }
      },
  });
}

/** Returns the uninstaller, or null if Obsidian's internals are not what we expect. */
export function installGate(
  manager: Target,
  update: (repo: string, version: string, id: string) => Promise<boolean>,
): (() => void) | null {
  if (
    typeof manager.installPlugin !== "function" ||
    typeof manager.manifests !== "object"
  ) {
    return null;
  }
  return around(manager, {
    installPlugin: (stock) =>
      async function (this: Target, repo, version, manifest) {
        if (!Object.hasOwn(manager.manifests, manifest.id)) {
          return stock.call(this, repo, version, manifest);
        }
        try {
          return await update(repo, version, manifest.id);
        } catch (error) {
          console.error("Airlock: update stopped", error);
          return false;
        }
      },
  });
}
