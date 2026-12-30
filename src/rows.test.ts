import { describe, expect, test } from "bun:test";
import type { Assessment } from "./assess";
import type { PendingUpdate } from "./main";
import type { InstalledRecord } from "./record";
import { buildRows, cameOfAge, visibleRows } from "./rows";

const DAY = 86_400_000;
const NOW = Date.parse("2026-06-30T00:00:00Z");

const item = (id: string, theme = false) => ({
  key: theme ? `theme:${id}` : id,
  id,
  name: id,
  version: "1.0.0",
  theme,
});
const record = (over: Partial<InstalledRecord> = {}): InstalledRecord => ({
  version: "1.0.0",
  repo: "o/r",
  released: true,
  date: NOW - 90 * DAY,
  attestation: "valid",
  newest: null,
  beta: null,
  ...over,
});
const pending = (
  id: string,
  status: Assessment["status"],
  over: Partial<PendingUpdate> = {},
): PendingUpdate => ({
  id,
  name: id,
  repo: "o/r",
  installed: "1.0.0",
  latest: "1.1.0",
  assessment: {
    version: "1.1.0",
    status,
    reasons: [],
    readyAt: null,
    attestations: { "main.js": "valid" },
    digests: {},
  },
  ...over,
});
const build = (
  items: ReturnType<typeof item>[],
  updates: PendingUpdate[] = [],
  records: Record<string, InstalledRecord> = {},
) => buildRows(items, updates, records, { now: NOW, minAgeMs: () => 7 * DAY });
const only = (r?: InstalledRecord, p?: PendingUpdate) => {
  const [row] = build([item("a")], p ? [p] : [], r ? { a: r } : {});
  if (!row) throw new Error("no row");
  return row;
};

describe("a row's state", () => {
  test.each([
    ["up-to-date", record()],
    ["not-listed", record({ repo: null })],
    ["no-releases", record({ released: false })],
    ["retry", record({ failure: "offline" })],
    [
      "incompatible",
      record({
        newest: { version: "9.0.0", date: NOW - 30 * DAY, incompatible: true },
      }),
    ],
    ["too-new", record({ newest: { version: "1.1.0", date: NOW - DAY } })],
    [
      "unchecked",
      record({ newest: { version: "1.1.0", date: NOW - 30 * DAY } }),
    ],
    ["unchecked", record({ version: "0.9.0" })],
    ["unchecked", undefined],
  ] as const)("is %s", (state, r) => {
    expect(only(r).state).toBe(state);
  });

  test("is the assessment's when there is an update", () => {
    const row = only(record(), pending("a", "warn"));
    expect(row.state).toBe("warn");
    expect(row.candidate?.version).toBe("1.1.0");
    expect(row.candidate?.attestation).toBe("valid");
  });

  test("keeps the last update found when a check fails, and says so", () => {
    const row = only(record({ failure: "offline" }), pending("a", "ready"));
    expect(row.state).toBe("ready");
    expect(row.failure).toBe("offline");
  });
});

test("an incompatible release is an update only if the gate held it", () => {
  const newest = { version: "9.0.0", date: 1, incompatible: true as const };
  expect(only(record({ newest })).isUpdate).toBe(false);
  expect(only(record({ newest }), pending("a", "incompatible")).isUpdate).toBe(
    true,
  );
});

describe("a version newer than the one offered", () => {
  const row = (newest: InstalledRecord["newest"]) =>
    only(record({ newest }), pending("a", "ready", { latest: "1.2.0" }));

  test("says when it will be old enough", () => {
    expect(row({ version: "1.2.0", date: NOW - 2 * DAY }).newer).toEqual({
      version: "1.2.0",
      readyAt: NOW + 5 * DAY,
    });
  });

  test("does not when its age is not what holds it", () => {
    expect(row({ version: "1.2.0", date: NOW - 30 * DAY }).newer).toEqual({
      version: "1.2.0",
      readyAt: null,
    });
  });

  test("is absent when the newest is the one offered", () => {
    expect(only(record(), pending("a", "ready")).newer).toBeNull();
  });
});

test("an update held for something no longer among the items is still listed", () => {
  const old = pending("Old", "blocked", { theme: true });
  expect(build([item("a")], [old]).map((r) => r.key)).toContain("theme:Old");
});

test("a plugin and a theme of the same name keep their own updates", () => {
  const rows = build(
    [item("a"), item("a", true)],
    [pending("a", "ready", { theme: true })],
  );
  expect(rows.map((r) => [r.key, r.state])).toEqual([
    ["theme:a", "ready"],
    ["a", "unchecked"],
  ]);
});

describe("the rows shown", () => {
  const rows = build(
    ["quiet", "late", "stuck", "good", "failed", "Bare"].map((id) => item(id)),
    [pending("stuck", "blocked"), pending("late", "too-new")].concat(
      pending("good", "ready"),
    ),
    {
      quiet: record(),
      good: record(),
      failed: record({ failure: "offline" }),
      Bare: record({ attestation: "none" }),
    },
  );
  const names = (over: Partial<Parameters<typeof visibleRows>[1]>) =>
    visibleRows(rows, {
      all: false,
      query: "",
      unattested: false,
      ...over,
    }).map((r) => r.name);

  test("are the updates, ready first, including what could not be checked", () => {
    expect(names({})).toEqual(["good", "late", "stuck", "failed"]);
    expect(rows.filter((r) => r.isUpdate)).toHaveLength(4);
  });

  test("are followed by everything else when all are asked for", () => {
    expect(names({ all: true }).slice(4)).toEqual(["Bare", "quiet"]);
  });

  test("can be searched by name, whatever the case", () => {
    expect(names({ all: true, query: " bAR " })).toEqual(["Bare"]);
  });

  test("can be only those known to be installed without an attestation", () => {
    expect(names({ all: true, unattested: true })).toEqual(["Bare"]);
  });
});

describe("what came of age since the last check", () => {
  const since = NOW - DAY;
  const aged = (updates: PendingUpdate[], r: InstalledRecord = record()) => [
    ...cameOfAge(
      updates,
      { a: r },
      { since, now: NOW, minAgeMs: () => 7 * DAY },
    ),
  ];
  const tooNew = (readyAt: number) => {
    const p = pending("b", "too-new", { theme: true });
    return { ...p, assessment: { ...p.assessment, readyAt } };
  };

  test("is an update whose date passed in between", () => {
    expect(aged([tooNew(NOW)])).toEqual(["theme:b"]);
    expect(aged([tooNew(NOW + 1)])).toEqual([]);
    expect(aged([tooNew(since)])).toEqual([]);
  });

  test("is a newer release than the one offered, unless Obsidian cannot run it", () => {
    const newest = { version: "2.0.0", date: NOW - 7 * DAY };
    expect(aged([], record({ newest }))).toEqual(["a"]);
    expect(
      aged([], record({ newest: { ...newest, incompatible: true } })),
    ).toEqual([]);
  });
});
