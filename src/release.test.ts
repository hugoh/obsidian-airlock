import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

const workflow = readFileSync(".github/workflows/ci.yml", "utf8");

const job = (name: string) =>
  workflow.split(/\n(?= {2}[\w-]+:\n)/).find((j) => j.startsWith(`  ${name}:`));

describe("release workflow", () => {
  test("uploads every file Obsidian installs from a release", () => {
    const upload = workflow
      .split("\n")
      .find((line) => line.includes("gh release create"));
    expect(upload).toBeDefined();
    for (const file of ["main.js", "manifest.json", "styles.css"]) {
      expect(upload).toContain(file);
    }
  });

  test("the stylesheet it uploads exists", () => {
    expect(existsSync("styles.css")).toBe(true);
  });

  test("runs the whole test suite before publishing", () => {
    expect(readFileSync("hk.pkl", "utf8")).toContain("bun run test");
    expect(job("ci-gate")).toMatch(/needs: \[.*\bhk\b.*\]/);
    expect(job("version")).toContain("needs: ci-gate");
  });

  test("runs no tests or lint where the release files are built", () => {
    expect(job("build")).toContain("bun run build");
    expect(job("build")).not.toMatch(/bun (run )?(test|lint)/);
  });
});

describe("dependency audit", () => {
  test("blocks a pull request only when it changes dependencies", () => {
    expect(job("changes")).toContain("- '{package.json,bun.lock}'");
    expect(job("audit")).toContain("if: needs.changes.outputs.deps == 'true'");
    expect(job("audit")).toContain("bun audit");
    expect(job("ci-gate")).toMatch(/needs: \[.*\baudit\b.*\]/);
    expect(job("ci-gate")).toMatch(/allowed-skips: .*\baudit\b/);
  });

  test("stays out of the lint job", () => {
    const step = readFileSync("hk.pkl", "utf8").match(
      /\["audit"\] \{[^}]*\}/,
    )?.[0];
    expect(step).toContain('profiles = List("!ci")');
  });

  test("runs every week whatever changed", () => {
    const weekly = readFileSync(".github/workflows/audit.yml", "utf8");
    expect(weekly).toContain("schedule:");
    expect(weekly).toContain("bun audit");
  });
});
