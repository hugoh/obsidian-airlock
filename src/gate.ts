import { around } from "monkey-around";
import type { Assessment } from "./assess";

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
