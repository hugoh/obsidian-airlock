import { describe, expect, test } from "bun:test";
import type { Assessment } from "./assess";
import { canInstall, installGate, installThemeGate } from "./gate";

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

describe("installThemeGate", () => {
  function setup(update = async () => {}) {
    const calls: string[] = [];
    const css = {
      themes: { Ink: {} } as Record<string, unknown>,
      oldThemes: ["Old"],
      installTheme: async (
        info: { name: string; repo: string },
        version?: string | null,
      ) => {
        calls.push(`stock ${info.name} ${String(version)}`);
      },
    };
    const uninstall = installThemeGate(css, async (info, version) => {
      calls.push(`gated ${info.name} ${String(version)}`);
      return update();
    });
    return { css, calls, uninstall };
  }

  test("an update to an installed theme goes to the handler", async () => {
    const { css, calls } = setup();
    await css.installTheme({ name: "Ink", repo: "o/ink" }, "1.1.0");
    expect(calls).toEqual(["gated Ink 1.1.0"]);
  });

  test("a theme without a version is passed on as null", async () => {
    const { css, calls } = setup();
    await css.installTheme({ name: "Ink", repo: "o/ink" });
    expect(calls).toEqual(["gated Ink null"]);
  });

  test("an old single-file theme counts as installed", async () => {
    const { css, calls } = setup();
    await css.installTheme({ name: "Old", repo: "o/old" }, "1.0.0");
    expect(calls).toEqual(["gated Old 1.0.0"]);
  });

  test("a fresh install goes to Obsidian", async () => {
    const { css, calls } = setup();
    await css.installTheme({ name: "New", repo: "o/new" }, "1.0.0");
    expect(calls).toEqual(["stock New 1.0.0"]);
  });

  test("a handler that throws installs nothing", async () => {
    const { css, calls } = setup(async () => {
      throw new Error("boom");
    });
    await css.installTheme({ name: "Ink", repo: "o/ink" }, "1.1.0");
    expect(calls).toEqual(["gated Ink 1.1.0"]);
  });

  test("uninstalling restores the stock updater", async () => {
    const { css, calls, uninstall } = setup();
    uninstall?.();
    await css.installTheme({ name: "Ink", repo: "o/ink" }, "1.1.0");
    expect(calls).toEqual(["stock Ink 1.1.0"]);
  });

  test.each([
    undefined,
    {},
    { themes: {}, oldThemes: "x", installTheme: () => {} },
  ])("reports an unexpected API shape: %p", (css) => {
    expect(installThemeGate(css as never, async () => {})).toBeNull();
  });
});
