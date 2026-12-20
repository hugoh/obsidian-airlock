export interface Span {
  text: string;
  href?: string;
  bold?: boolean;
  code?: boolean;
}

export type NoteBlock =
  | { kind: "heading"; level: number; inline: Span[] }
  | { kind: "item" | "para"; inline: Span[] };

// Neither part of a link may contain its own opening bracket: otherwise a long
// run of them is scanned to the end of the line from each one.
const INLINE = /\[([^[\]]+)\]\(([^()\s]+)\)|\*\*([^*]+)\*\*|`([^`]+)`/g;

function parseInline(line: string): Span[] {
  const spans: Span[] = [];
  let last = 0;
  for (const m of line.matchAll(INLINE)) {
    if (m.index > last) spans.push({ text: line.slice(last, m.index) });
    if (m[1] !== undefined) {
      const href = m[2];
      spans.push(
        href?.startsWith("https://") ? { text: m[1], href } : { text: m[1] },
      );
    } else if (m[3] !== undefined) spans.push({ text: m[3], bold: true });
    else if (m[4] !== undefined) spans.push({ text: m[4], code: true });
    last = m.index + m[0].length;
  }
  if (last < line.length) spans.push({ text: line.slice(last) });
  return spans;
}

export function parseNotes(markdown: string): NoteBlock[] {
  const blocks: NoteBlock[] = [];
  for (const raw of markdown.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    const item = /^[*-]\s+(.*)$/.exec(line);
    if (heading?.[1] !== undefined)
      blocks.push({
        kind: "heading",
        level: heading[1].length,
        inline: parseInline(heading[2] ?? ""),
      });
    else if (item)
      blocks.push({ kind: "item", inline: parseInline(item[1] ?? "") });
    else blocks.push({ kind: "para", inline: parseInline(line) });
  }
  return blocks;
}
