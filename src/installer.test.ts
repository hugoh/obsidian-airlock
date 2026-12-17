import { describe, expect, test } from "bun:test";
import { type Files, writePluginFiles } from "./installer";

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array | undefined) => b && new TextDecoder().decode(b);

function disk(initial: Record<string, string>, failOn?: string) {
  const files = new Map<string, Uint8Array>(
    Object.entries(initial).map(([k, v]) => [`p/${k}`, enc(v)]),
  );
  let failed = false;
  const fs: Files = {
    read: async (path) => files.get(path) ?? null,
    write: async (path, data) => {
      if (path === `p/${failOn}` && !failed) {
        failed = true;
        throw new Error("disk full");
      }
      files.set(path, data);
    },
    remove: async (path) => {
      files.delete(path);
    },
  };
  return {
    fs,
    state: () =>
      Object.fromEntries([...files].map(([k, v]) => [k.slice(2), dec(v)])),
  };
}

const old = { "main.js": "old", "manifest.json": "old", "styles.css": "old" };
const next = {
  "main.js": enc("new"),
  "manifest.json": enc("new"),
  "styles.css": enc("new"),
};

describe("writePluginFiles", () => {
  test("replaces the plugin's files and leaves its data alone", async () => {
    const d = disk({ ...old, "data.json": "mine" });
    await writePluginFiles(d.fs, "p", next);
    expect(d.state()).toEqual({
      "main.js": "new",
      "manifest.json": "new",
      "styles.css": "new",
      "data.json": "mine",
    });
  });

  test("removes a stylesheet the new release no longer ships", async () => {
    const d = disk(old);
    await writePluginFiles(d.fs, "p", {
      "main.js": enc("new"),
      "manifest.json": enc("new"),
    });
    expect(d.state()).toEqual({ "main.js": "new", "manifest.json": "new" });
  });

  test.each(["main.js", "manifest.json", "styles.css"])(
    "a failure writing %s restores every file",
    async (failOn) => {
      const d = disk(old, failOn);
      await expect(writePluginFiles(d.fs, "p", next)).rejects.toThrow(
        "disk full",
      );
      expect(d.state()).toEqual(old);
    },
  );

  test("a failure removes files that did not exist before", async () => {
    const d = disk(
      { "main.js": "old", "manifest.json": "old" },
      "manifest.json",
    );
    await expect(writePluginFiles(d.fs, "p", next)).rejects.toThrow();
    expect(d.state()).toEqual({ "main.js": "old", "manifest.json": "old" });
  });
});

test("two installs into the same folder do not interleave", async () => {
  const d = disk(old);
  const slow: Files = {
    ...d.fs,
    write: async (path, data) => {
      const delay = dec(data) === "a" && path === "p/manifest.json" ? 30 : 1;
      await new Promise((resolve) => setTimeout(resolve, delay));
      await d.fs.write(path, data);
    },
  };
  const release = (v: string) => ({
    "main.js": enc(v),
    "manifest.json": enc(v),
    "styles.css": enc(v),
  });
  await Promise.all([
    writePluginFiles(slow, "p", release("a")),
    writePluginFiles(slow, "p", release("b")),
  ]);
  expect(new Set(Object.values(d.state())).size).toBe(1);
});
