import type { AssetStatus } from "../policy";

export type Tone = "ok" | "warn" | "error";

export const ICONS: Record<Tone, string> = { ok: "✓", warn: "⚠", error: "✗" };

export const ATTESTATION_LABELS: Record<AssetStatus, string> = {
  valid: "attestation verified",
  present: "attestation present, signature not verified",
  none: "no attestation",
  invalid: "attestation FAILED verification",
  unknown: "attestation could not be checked",
  skipped: "attestation not checked (no GitHub token)",
};

export const ATTESTATION_TONES: Record<AssetStatus, Tone> = {
  valid: "ok",
  present: "warn",
  none: "warn",
  invalid: "error",
  unknown: "warn",
  skipped: "error",
};
