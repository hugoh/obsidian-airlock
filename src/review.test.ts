import { describe, expect, test } from "bun:test";
import {
  compareUrl,
  lineKind,
  missingFilesWarning,
  notesBetween,
  shippedDiff,
  showHidden,
} from "./review";
import type { Release } from "./types";

const release = (tag: string, over: Partial<Release> = {}): Release => ({
  tag,
  draft: false,
  prerelease: false,
  publishedAt: null,
  notes: `notes ${tag}`,
  assets: [],
  ...over,
});

describe("notesBetween", () => {
  test("every release after the installed one up to the target, newest first", () => {
    const releases = ["1.3.0", "1.0.0", "1.4.0", "1.2.0", "1.1.0"].map((t) =>
      release(t),
    );
    expect(notesBetween(releases, "1.1.0", "1.3.0").map((r) => r.tag)).toEqual([
      "1.3.0",
      "1.2.0",
    ]);
  });

  test("skips drafts and prereleases", () => {
    const releases = [
      release("1.2.0", { draft: true }),
      release("1.3.0", { prerelease: true }),
    ];
    expect(notesBetween(releases, "1.0.0", "2.0.0")).toEqual([]);
  });
});

test("compareUrl escapes tags", () => {
  expect(compareUrl("o/r", "1.0.0", "2.0.0/../x")).toBe(
    "https://github.com/o/r/compare/1.0.0...2.0.0%2F..%2Fx",
  );
});

describe("lineKind", () => {
  test.each([
    ["+added", "add"],
    ["-removed", "del"],
    ["@@ -1 +1 @@", "hunk"],
    [" same", "context"],
  ])("%s", (line, kind) => {
    expect(lineKind(line)).toBe(kind);
  });
});

describe("showHidden", () => {
  test.each([
    ["right-to-left override", "a\u202eb", "a<U+202E>b"],
    ["zero-width space", "a\u200bb", "a<U+200B>b"],
    ["Hangul filler", "a\u3164b", "a<U+3164>b"],
    ["variation selector", "a\u{e0101}b", "a<U+E0101>b"],
    ["carriage return inside a line", "a\rb", "a<U+000D>b"],
  ])("spells out a %s", (_what, text, shown) => {
    expect(showHidden(text)).toBe(shown);
  });

  test("leaves visible text, tabs and Windows line endings alone", () => {
    const text = "+\tconst é = '日本';\r";
    expect(showHidden(text)).toBe(text);
  });
});

test("says when GitHub may have left files out of a comparison", () => {
  expect(missingFilesWarning(299)).toBeNull();
  expect(missingFilesWarning(300)).toContain("300");
});

describe("shippedDiff", () => {
  test("shows the changed statement of a minified bundle, not the whole line", () => {
    const before = "var a=1;var b=2;var c=3;";
    const after = 'var a=1;var b=fetch("https://evil.example");var c=3;';
    const lines = shippedDiff(before, after).split("\n");
    expect(lines).toContain("-var b = 2;");
    expect(lines).toContain('+var b = fetch("https://evil.example");');
    expect(lines).toContain(" var a = 1;");
  });

  test("an added line that starts with ++ is not mistaken for a diff header", () => {
    const after = 'var a=1;\n++a, fetch("https://evil.example");';
    expect(shippedDiff("var a=1;", after)).toContain("evil.example");
  });

  test("a removed line that starts with -- is not mistaken for a diff header", () => {
    const before = "var a=1;\n--a, checkSignature();";
    expect(shippedDiff(before, "var a=1;")).toContain("checkSignature");
  });

  test("minified CSS shows the rule that changed", () => {
    const before = "a{color:red}b{color:blue}";
    const after = "a{color:red}b{background:url(https://evil.example/x)}";
    const lines = shippedDiff(before, after, "css").split("\n");
    expect(lines).toContain("-  color: blue");
    expect(lines).toContain("+  background: url(https://evil.example/x)");
    expect(lines).toContain(" b {");
  });

  test("plain text is compared as it is", () => {
    expect(shippedDiff('{"a":1}', '{"a":2}', "text")).toBe(
      '@@ -1,1 +1,1 @@\n-{"a":1}\n+{"a":2}\n',
    );
  });

  test("Obsidian's nosourcemap suffix is not a change", () => {
    expect(shippedDiff("var a=1;\n/* nosourcemap */", "var a=1;")).toBe("");
  });
});
