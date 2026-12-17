import type { Assessment } from "./assess";

const GROUPS: [string, Assessment["status"][]][] = [
  ["ready", ["ready", "warn"]],
  ["too new", ["too-new"]],
  ["blocked", ["blocked"]],
  ["could not be checked", ["retry"]],
];

export function checkSummary(result: {
  pending: { assessment: Pick<Assessment, "status"> }[];
  errors: string[];
  checked: number;
  skipped: string[];
}): string {
  const { pending, errors, checked, skipped } = result;
  if (checked === 0 && errors.length) {
    return ["Airlock: the update check failed", ...errors].join("\n");
  }
  const counts = GROUPS.map(([label, statuses]) => {
    const n = pending.filter((p) =>
      statuses.includes(p.assessment.status),
    ).length;
    return n ? `${n} ${label}` : "";
  }).filter(Boolean);
  const lines = [
    `Airlock: ${counts.join(", ") || "no updates found"} (${checked} plugin${checked === 1 ? "" : "s"} checked)`,
  ];
  if (skipped.length) {
    lines.push(
      `Not in the community directory, so not checked: ${skipped.join(", ")}`,
    );
  }
  return [...lines, ...errors].join("\n");
}
