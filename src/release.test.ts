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
  const audit = "hk check --all --profile audit --step audit";
  const hkConfig = readFileSync("hk.pkl", "utf8");

  test("joins the lint job of a pull request that changes dependencies", () => {
    expect(job("changes")).toContain("- '{package.json,bun.lock}'");
    expect(job("hk")).toContain("needs: changes");
    expect(job("hk")).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a GitHub Actions expression
      "extra-profile: ${{ needs.changes.outputs.deps == 'true' && 'audit' || '' }}",
    );
  });

  test("needs its profile, except in the local hooks", () => {
    expect(hkConfig).toContain(
      '["audit"] = (audit) {\n        profiles = List("audit")',
    );
    for (const hook of ["pre-commit", "pre-push"]) {
      const steps = hkConfig.split(`["${hook}"] {`)[1]?.split("\n    }\n")[0];
      expect(steps).toContain('["audit"] = audit');
    }
  });

  test("runs every week whatever changed", () => {
    const weekly = readFileSync(".github/workflows/audit.yml", "utf8");
    expect(weekly).toContain("schedule:");
    expect(weekly).toContain(`run: ${audit}`);
  });
});

describe("lint tools", () => {
  const lintTools = ".config/mise/conf.d/lint.toml";

  test("are apart from the tools that build and test the plugin", () => {
    expect(readFileSync(lintTools, "utf8")).toMatch(/^hk = /m);
    expect(readFileSync("mise.toml", "utf8")).toMatch(/^bun = /m);
    expect(readFileSync("mise.toml", "utf8")).not.toMatch(/^hk = /m);
  });

  test("do not start the slow jobs of a pull request", () => {
    expect(job("changes")).toContain(`- '!${lintTools}'`);
    expect(job("changes")).toContain("- '!hk.pkl'");
  });
});
