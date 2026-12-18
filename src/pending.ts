import type { PendingUpdate } from "./main";

const isText = (v: unknown): v is string => typeof v === "string";

function isPending(v: unknown): v is PendingUpdate {
  if (typeof v !== "object" || v === null) return false;
  const p = v as Record<string, unknown>;
  const a = p.assessment as Record<string, unknown> | null | undefined;
  return (
    isText(p.id) &&
    isText(p.name) &&
    isText(p.repo) &&
    isText(p.installed) &&
    isText(p.latest) &&
    (p.theme === undefined || p.theme === true) &&
    typeof a === "object" &&
    a !== null &&
    isText(a.version) &&
    isText(a.status) &&
    Array.isArray(a.reasons) &&
    a.reasons.every(isText) &&
    typeof a.attestations === "object" &&
    a.attestations !== null &&
    typeof a.digests === "object" &&
    a.digests !== null
  );
}

/** What an earlier version saved may not have the shape this one reads. */
export function restorePending(saved: unknown): PendingUpdate[] {
  return Array.isArray(saved) ? saved.filter(isPending) : [];
}
