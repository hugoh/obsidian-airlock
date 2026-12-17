import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test("the shipped main.js does not use web storage", () => {
  const root = join(import.meta.dir, "..");
  const build = Bun.spawnSync(["node", "esbuild.config.mjs", "production"], {
    cwd: root,
  });
  expect(build.exitCode).toBe(0);
  const uses = readFileSync(join(root, "main.js"), "utf8").match(
    /.{0,40}\b(localStorage|sessionStorage)\b.{0,40}/g,
  );
  expect(uses).toBeNull();
});
