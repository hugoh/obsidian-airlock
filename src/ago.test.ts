import { expect, test } from "bun:test";
import { ago } from "./ago";

const MINUTE = 60_000;
const NOW = Date.parse("2026-06-30T12:00:00Z");

test.each([
  [0, "just now"],
  [-5, "just now"],
  [1, "1 minute ago"],
  [59, "59 minutes ago"],
  [60, "1 hour ago"],
  [23 * 60 + 59, "23 hours ago"],
  [24 * 60, "1 day ago"],
  [72 * 60, "3 days ago"],
])("%i minutes back is %p", (minutes, label) => {
  expect(ago(NOW - minutes * MINUTE, NOW)).toBe(label);
});
