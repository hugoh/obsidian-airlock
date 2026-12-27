import { describe, expect, test } from "bun:test";
import { statusBarItem } from "./statusBar";

describe("the status bar item", () => {
  test.each([
    [1, "1 update ready to review"],
    [3, "3 updates ready to review"],
  ])("badges %p ready", (count, tooltip) => {
    expect(statusBarItem({ gateActive: true, enabled: true, count })).toEqual({
      icon: "shield-check",
      state: "ready",
      badge: String(count),
      tooltip,
    });
  });

  test.each([
    { enabled: true, count: 0 },
    { enabled: false, count: 3 },
  ])("is hidden for %p", (options) => {
    expect(statusBarItem({ gateActive: true, ...options })).toBeNull();
  });

  test.each([
    { enabled: true, count: 3 },
    { enabled: false, count: 0 },
  ])("warns that updates are unprotected for %p", (options) => {
    expect(statusBarItem({ gateActive: false, ...options })).toEqual({
      icon: "shield-alert",
      state: "unprotected",
      text: "Airlock: not protecting updates",
      tooltip:
        "Airlock could not attach to Obsidian's plugin updater. Updates install unchecked.",
    });
  });
});
