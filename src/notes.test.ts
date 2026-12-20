import { describe, expect, test } from "bun:test";
import { parseNotes } from "./notes";

describe("parseNotes", () => {
  test("parses headings, bullets and paragraphs", () => {
    expect(
      parseNotes("## 1.0.0\n\n### Features\n\n* one\n- two\n\nplain"),
    ).toEqual([
      { kind: "heading", level: 2, inline: [{ text: "1.0.0" }] },
      { kind: "heading", level: 3, inline: [{ text: "Features" }] },
      { kind: "item", inline: [{ text: "one" }] },
      { kind: "item", inline: [{ text: "two" }] },
      { kind: "para", inline: [{ text: "plain" }] },
    ]);
  });

  test("parses links, bold and code inline", () => {
    expect(
      parseNotes(
        "* **fix:** use `x` ([#12](https://github.com/a/b/pull/12))",
      )[0],
    ).toEqual({
      kind: "item",
      inline: [
        { text: "fix:", bold: true },
        { text: " use " },
        { text: "x", code: true },
        { text: " (" },
        { text: "#12", href: "https://github.com/a/b/pull/12" },
        { text: ")" },
      ],
    });
  });

  test("keeps the text of links that are not https", () => {
    expect(parseNotes("[x](javascript:alert)")[0]?.inline).toEqual([
      { text: "x" },
    ]);
  });

  test.each(["[", "[a]("])(
    "stays fast on a long line of %p, which is not a link",
    (piece) => {
      const line = piece.repeat(125_000 / piece.length);
      const start = performance.now();
      const [block] = parseNotes(line);
      expect(performance.now() - start).toBeLessThan(1000);
      expect(block?.inline.map((s) => s.text).join("")).toBe(line);
    },
  );

  test("leaves raw HTML as text", () => {
    expect(parseNotes("<img src=x>")[0]?.inline).toEqual([
      { text: "<img src=x>" },
    ]);
  });
});
