import { expect, mock, test } from "bun:test";

mock.module("obsidian", () => {
  class Stub {}
  return { Setting: Stub };
});

const { StatusTable } = await import("./statusTable");

test("a load that fails after a newer one finished changes nothing", async () => {
  let failFirst: (e: Error) => void = () => {};
  const lists = [
    new Promise<Map<string, string>>((_, reject) => {
      failFirst = reject;
    }),
    Promise.resolve(new Map([["a", "o/a"]])),
  ];
  const plugin = {
    resultsVersion: 0,
    checkConcurrency: 1,
    manager: { manifests: { a: { id: "a", name: "A", version: "1.0.0" } } },
    installedIds: () => ["a"],
    installedThemes: () => [],
    communityRepos: () => lists.shift(),
    statusOf: async () => ({}),
  };
  const table = new StatusTable(plugin as never, () => {});
  Object.assign(table, { draw: () => {} });
  const row = () => table["rows"].get("a")?.row.kind;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 1));

  table.render({} as never);
  plugin.resultsVersion++;
  table.render({} as never);
  await settle();
  expect(row()).toBe("ok");
  failFirst(new Error("offline"));
  await settle();
  expect(row()).toBe("ok");
});
