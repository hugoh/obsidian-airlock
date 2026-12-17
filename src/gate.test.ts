import { describe, expect, test } from "bun:test";
import type { Assessment } from "./assess";
import { canInstall, installGate } from "./gate";

const a = (status: Assessment["status"], files = true): Assessment => ({
  version: "1.1.0",
  status,
  reasons: [],
  readyAt: null,
  attestations: {},
  digests: { "main.js": "aa", "manifest.json": "bb" },
  files: files ? {} : undefined,
});

describe("canInstall", () => {
  test.each<[Assessment["status"], boolean]>([
    ["ready", true],
    ["warn", true],
    ["too-new", false],
    ["blocked", false],
    ["retry", false],
    ["incompatible", false],
  ])("%s without approval → %p", (status, expected) => {
    expect(canInstall(a(status))).toBe(expected);
  });

  const reviewed = { "main.js": "aa", "manifest.json": "bb" };

  test.each(["too-new", "blocked", "retry"] as const)(
    "%s with approval of these exact files",
    (status) => {
      expect(canInstall(a(status), { digests: reviewed, override: true })).toBe(
        true,
      );
    },
  );

  test.each(["too-new", "blocked", "retry"] as const)(
    "%s at click time does not install from the plain Install button",
    (status) => {
      expect(
        canInstall(a(status), { digests: reviewed, override: false }),
      ).toBe(false);
    },
  );

  test.each(["ready", "warn"] as const)(
    "%s installs from the plain Install button",
    (status) => {
      expect(
        canInstall(a(status), { digests: reviewed, override: false }),
      ).toBe(true);
    },
  );

  test("approval does not carry over to different bytes", () => {
    expect(
      canInstall(a("too-new"), {
        digests: { ...reviewed, "main.js": "cc" },
        override: true,
      }),
    ).toBe(false);
  });

  test("approval does not cover an added file", () => {
    expect(
      canInstall(a("too-new"), {
        digests: { "main.js": "aa" },
        override: true,
      }),
    ).toBe(false);
  });

  test.each(["ready", "warn"] as const)(
    "%s, but not the files that were on screen when Install was clicked",
    (status) => {
      expect(
        canInstall(a(status), {
          digests: { ...reviewed, "main.js": "cc" },
          override: true,
        }),
      ).toBe(false);
    },
  );

  test("nothing installs without integrity-checked files", () => {
    expect(
      canInstall(a("blocked", false), { digests: reviewed, override: true }),
    ).toBe(false);
  });

  test("approval does not override incompatibility", () => {
    expect(
      canInstall(a("incompatible"), { digests: reviewed, override: true }),
    ).toBe(false);
  });
});

describe("installGate", () => {
  function setup(handler = async () => true) {
    const calls: string[] = [];
    const manager = {
      manifests: { demo: {} } as Record<string, unknown>,
      installPlugin: async (
        _repo: string,
        _version: string,
        _manifest: { id: string },
      ) => {
        calls.push("stock");
        return true;
      },
    };
    const uninstall = installGate(manager, async (repo, version, id) => {
      calls.push(`gated ${repo} ${version} ${id}`);
      return handler();
    });
    return { manager, calls, uninstall };
  }

  test("an update to an installed plugin goes to the handler", async () => {
    const { manager, calls } = setup();
    await manager.installPlugin("o/r", "1.1.0", { id: "demo" });
    expect(calls).toEqual(["gated o/r 1.1.0 demo"]);
  });

  test("a fresh install goes to Obsidian", async () => {
    const { manager, calls } = setup();
    await manager.installPlugin("o/r", "1.0.0", { id: "other" });
    expect(calls).toEqual(["stock"]);
  });

  test("a handler that throws fails closed", async () => {
    const { manager, calls } = setup(async () => {
      throw new Error("boom");
    });
    expect(await manager.installPlugin("o/r", "1.1.0", { id: "demo" })).toBe(
      false,
    );
    expect(calls).not.toContain("stock");
  });

  test("uninstalling restores the stock updater", async () => {
    const { manager, calls, uninstall } = setup();
    uninstall?.();
    await manager.installPlugin("o/r", "1.1.0", { id: "demo" });
    expect(calls).toEqual(["stock"]);
  });

  test.each([{}, { manifests: {} }, { installPlugin: () => 1 }])(
    "reports an unexpected API shape: %p",
    (manager) => {
      expect(installGate(manager as never, async () => true)).toBeNull();
    },
  );
});
