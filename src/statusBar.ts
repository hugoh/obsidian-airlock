interface StatusBarItem {
  icon: string;
  state: "ready" | "unprotected";
  tooltip: string;
  text?: string;
  badge?: string;
}

export function statusBarItem({
  gateActive,
  enabled,
  count,
}: {
  gateActive: boolean;
  enabled: boolean;
  count: number;
}): StatusBarItem | null {
  if (!gateActive) {
    return {
      icon: "shield-alert",
      state: "unprotected",
      text: "Airlock: not protecting updates",
      tooltip:
        "Airlock could not attach to Obsidian's plugin updater. Updates install unchecked.",
    };
  }
  if (!enabled || !count) return null;
  return {
    icon: "shield-check",
    state: "ready",
    badge: String(count),
    tooltip: `${count} update${count === 1 ? "" : "s"} ready to review`,
  };
}
