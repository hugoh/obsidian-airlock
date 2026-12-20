import { createTwoFilesPatch } from "diff";
import beautify from "js-beautify";
import { compareVersions } from "./policy";
import type { Release } from "./types";

export function notesBetween(
  releases: Release[],
  installed: string,
  target: string,
): Release[] {
  return releases
    .filter(
      (r) =>
        !r.draft &&
        !r.prerelease &&
        compareVersions(r.tag, installed) > 0 &&
        compareVersions(r.tag, target) <= 0,
    )
    .sort((a, b) => compareVersions(b.tag, a.tag));
}

export function compareUrl(repo: string, base: string, head: string): string {
  return `https://github.com/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`;
}

export function lineKind(line: string) {
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return "context";
}

const HIDDEN =
  /(?!\t|\r$)[\p{Cc}\p{Cf}\p{Bidi_Control}\p{Default_Ignorable_Code_Point}]/gu;

/** Spells out the characters that are invisible or reorder a line, which can make code look like other code. */
export const showHidden = (line: string) =>
  line.replace(
    HIDDEN,
    (c) =>
      `<U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}>`,
  );

/** The most files GitHub lists in a comparison. It does not say when there are more. */
const COMPARE_LIMIT = 300;

export const missingFilesWarning = (files: number) =>
  files < COMPARE_LIMIT
    ? null
    : `GitHub lists at most ${COMPARE_LIMIT} files, so some changes may be missing here. Compare the tags in a clone of the repository to see them all.`;

const FORMAT = {
  js: (code: string) =>
    beautify.js(code.replace(/\n\/\* nosourcemap \*\/$/, ""), {
      indent_size: 2,
    }),
  css: (code: string) => beautify.css(code, { indent_size: 2 }),
  text: (code: string) => code,
};

/**
 * Formatted first, so that a change in minified code shows as the statement or
 * rule that changed. Empty when nothing changed. Throws if the diff takes too
 * long to compute.
 */
export function shippedDiff(
  installed: string,
  candidate: string,
  format: keyof typeof FORMAT = "js",
): string {
  const pretty = (code: string) => `${FORMAT[format](code).trimEnd()}\n`;
  const [before, after] = [pretty(installed), pretty(candidate)];
  if (before === after) return "";
  const patch = createTwoFilesPatch(
    "installed",
    "update",
    before,
    after,
    "",
    "",
    {
      context: 3,
      timeout: 10_000,
    },
  );
  if (patch === undefined)
    throw new Error("The diff is too large to compute here");
  return patch.slice(patch.indexOf("@@"));
}
