import { INSTALLED_FILES, type Release } from "./types";

export type AssetStatus =
  | "valid"
  | "present"
  | "none"
  | "invalid"
  | "unknown"
  | "skipped";
export type AttestationMode = "regressions" | "warn" | "require";

export interface Decision {
  action: "allow" | "warn" | "block" | "retry";
  reasons: string[];
}

export function compareVersions(a: string, b: string): number {
  const [coreA = "", preA] = a.split(/-(.*)/s);
  const [coreB = "", preB] = b.split(/-(.*)/s);
  const x = coreA.split(".").map(Number);
  const y = coreB.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0);
    if (diff) return diff;
  }
  if (preA === preB) return 0;
  if (preA === undefined) return 1;
  if (preB === undefined) return -1;
  return preA.localeCompare(preB, "en", { numeric: true });
}

export function releaseDate(release: Release): number | null {
  const dates = [
    release.publishedAt,
    ...release.assets
      .filter((asset) => INSTALLED_FILES.includes(asset.name))
      .map((asset) => asset.updatedAt),
  ].map((date) => (date ? Date.parse(date) : NaN));
  return dates.some(Number.isNaN) ? null : Math.max(...dates);
}

export function newerReleases(
  releases: Release[],
  installed: string,
  now: number,
  minAgeMs: number,
) {
  return releases
    .filter(
      (r) =>
        !r.draft &&
        !r.prerelease &&
        compareVersions(r.tag, installed) > 0 &&
        ["main.js", "manifest.json"].every((name) =>
          r.assets.some((asset) => asset.name === name),
        ),
    )
    .sort((a, b) => compareVersions(b.tag, a.tag))
    .map((release) => {
      const date = releaseDate(release);
      return {
        release,
        date,
        oldEnough: date !== null && now - date >= minAgeMs,
      };
    });
}

export function decide(
  mode: AttestationMode,
  attestedBefore: string[],
  assets: Record<string, AssetStatus>,
): Decision {
  const block: string[] = [];
  const retry: string[] = [];
  const warn: string[] = [];
  if (!assets["main.js"]) block.push("the release has no main.js");
  if (assets["main.js"] === "skipped") {
    const unchecked = attestedBefore.filter(
      (name) => assets[name] === "skipped",
    );
    if (mode === "require") {
      block.push(
        "this plugin requires an attestation, and checking one needs a GitHub token",
      );
    } else if (mode === "regressions" && unchecked.length) {
      block.push(
        `${unchecked.join(", ")} was attested before, and checking this update needs a GitHub token: add one in Airlock's settings`,
      );
    } else {
      warn.push("attestations were not checked: no GitHub token is set");
    }
  }
  if (assets["main.js"] === "present") {
    (mode === "require" ? block : warn).push(
      "main.js has an attestation, but this device could not verify its signature",
    );
  }
  for (const [name, status] of Object.entries(assets)) {
    if (status === "invalid") {
      block.push(`${name} has an attestation that failed verification`);
    } else if (status === "unknown") {
      retry.push(`${name}: the attestation could not be checked`);
    } else if (status === "none") {
      if (attestedBefore.includes(name)) {
        (mode === "warn" ? warn : block).push(
          `${name} has no attestation, but the installed version did`,
        );
      } else if (name === "main.js") {
        (mode === "require" ? block : warn).push("main.js has no attestation");
      }
    }
  }
  if (block.length) return { action: "block", reasons: block };
  if (retry.length) return { action: "retry", reasons: retry };
  if (warn.length) return { action: "warn", reasons: warn };
  return { action: "allow", reasons: [] };
}
