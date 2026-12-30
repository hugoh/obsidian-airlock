import {
  afterEach,
  describe,
  expect,
  mock,
  setSystemTime,
  test,
} from "bun:test";

const notices: string[] = [];

mock.module("obsidian", () => {
  class Stub {}
  class Notice {
    constructor(text: string) {
      notices.push(text);
    }
  }
  class Scope {
    register() {}
  }
  return {
    apiVersion: "1.15.1",
    debounce: (fn: unknown) => fn,
    ItemView: Stub,
    Modal: Stub,
    Notice,
    Platform: { isMobile: false },
    Plugin: Stub,
    PluginSettingTab: Stub,
    Scope,
    Setting: Stub,
    requestUrl: () => Promise.reject(new Error("no network in unit tests")),
    setIcon: () => {},
    setTooltip: () => {},
  };
});

const { default: AirlockPlugin } = await import("./main");
const { normalize } = await import("./settings");
const { AirlockSettingTab } = await import("./settingsTab");
const { RateLimitError } = await import("./github");

function make() {
  let disk: unknown = null;
  const plugin = Object.assign(
    new (
      AirlockPlugin as unknown as new () => InstanceType<typeof AirlockPlugin>
    )(),
    {
      loadData: () => Promise.resolve(disk),
      saveData: (data: unknown) => {
        disk = structuredClone(data);
        return Promise.resolve();
      },
    },
  );
  plugin.settings = normalize(null);
  return {
    plugin,
    disk: () => normalize(disk),
    sync: (data: unknown) => {
      disk = data;
    },
  };
}

describe("settings changed on disk by sync", () => {
  test("are picked up, so the next save does not undo them", async () => {
    const { plugin, disk, sync } = make();
    sync({
      mode: "require",
      attested: { x: ["main.js"] },
      repos: { x: "o/x" },
    });
    await plugin.onExternalSettingsChange();
    await plugin.updateSettings({ notice: false });
    expect(disk()).toMatchObject({
      mode: "require",
      notice: false,
      attested: { x: ["main.js"] },
      repos: { x: "o/x" },
    });
  });

  test("never make this device forget an attestation it has seen", async () => {
    const { plugin, sync } = make();
    await plugin.updateSettings({ attested: { x: ["main.js"] } });
    sync({ attested: { x: ["styles.css"], y: ["main.js"] } });
    await plugin.onExternalSettingsChange();
    expect(plugin.settings.attested).toEqual({
      x: ["main.js", "styles.css"],
      y: ["main.js"],
    });
  });

  test("never drop a pinned repository the other device did not know", async () => {
    const { plugin, sync } = make();
    await plugin.updateSettings({
      repos: { x: "o/x" },
      repoIds: { x: "1/1" },
    });
    sync({ repos: { y: "o/y" }, repoIds: { y: "2/2" } });
    await plugin.onExternalSettingsChange();
    expect(plugin.settings.repos).toEqual({ x: "o/x", y: "o/y" });
    expect(plugin.settings.repoIds).toEqual({ x: "1/1", y: "2/2" });
  });

  test("forget a repository that was forgotten on the other device", async () => {
    const pins = { repos: { x: "o/x" }, repoIds: { x: "1/1" } };
    const [here, there] = [make(), make()];
    await here.plugin.updateSettings(pins);
    await there.plugin.updateSettings(pins);
    await there.plugin.forgetRepo("x");
    here.sync(there.disk());
    await here.plugin.onExternalSettingsChange();
    expect(here.plugin.settings.repos.x).toBeFalsy();
    expect(here.plugin.settings.repoIds.x).toBeFalsy();
  });

  test.each([null, "garbage"])(
    "are ignored when data.json is %p",
    async (data) => {
      const { plugin, sync } = make();
      await plugin.updateSettings({ mode: "require" });
      sync(data);
      await plugin.onExternalSettingsChange();
      expect(plugin.settings.mode).toBe("require");
    },
  );
});

function withPlugins(ids: string[]) {
  const { plugin } = make();
  const manifests = Object.fromEntries(
    ids.map((id) => [id, { id, name: id, version: "1.0.0" }]),
  );
  const local = new Map<string, unknown>();
  const asked: string[] = [];
  let onReleases = (_id: string): Promise<void> => Promise.resolve();
  Object.assign(plugin, {
    checkConcurrency: 1,
    manifest: { id: "airlock" },
    app: {
      plugins: { manifests },
      loadLocalStorage: (key: string) => local.get(key) ?? null,
      saveLocalStorage: (key: string, value: unknown) => {
        local.set(key, value);
      },
      workspace: { getLeavesOfType: () => [] },
    },
    communityRepos: () =>
      Promise.resolve(new Map(ids.map((id) => [id, `o/${id}`]))),
    deps: ({ id }: { id: string }) => ({
      releases: async () => {
        asked.push(id);
        await onReleases(id);
        return [
          {
            tag: "2.0.0",
            draft: false,
            prerelease: false,
            publishedAt: "2020-01-01",
            notes: "",
            assets: ["main.js", "manifest.json"].map((name) => ({
              name,
              url: name,
              updatedAt: "2020-01-01",
            })),
          },
        ];
      },
      releaseByTag: () => Promise.reject(new Error("not needed")),
      trunkVersion: async () => null,
      attestedMemory: () => [],
      now: () => Date.now(),
      minAgeMs: 0,
      checkAttestations: false,
    }),
  });
  return {
    plugin,
    manifests,
    local,
    asked,
    onReleases: (hook: typeof onReleases) => {
      onReleases = hook;
    },
  };
}

describe("a check", () => {
  test("forgets default-branch versions of plugins no longer installed", async () => {
    const w = withPlugins(["a"]);
    w.local.set("airlock-trunk", {
      "o/a": { version: "1.0.0" },
      "o/removed": { version: "1.0.0" },
    });
    await w.plugin.check();
    expect(w.local.get("airlock-trunk")).toEqual({
      "o/a": { version: "1.0.0" },
    });
  });

  test("does not bring back an update that was installed while it ran", async () => {
    const w = withPlugins(["a", "b"]);
    w.onReleases(async (id) => {
      if (id === "b") (w.manifests.a as { version: string }).version = "2.0.0";
    });
    await w.plugin.check();
    expect(w.plugin.pending.map((p) => p.id)).toEqual(["b"]);
  });
});

describe("a check with a theme installed", () => {
  function withTheme() {
    const w = withPlugins(["a"]);
    const css = { themes: { Ink: { version: "1.0.0" } }, oldThemes: [] };
    let themes: () => Promise<Map<string, unknown>> = async () =>
      new Map([["Ink", { name: "Ink", repo: "o/ink" }]]);
    Object.assign(w.plugin.app, { customCss: css });
    Object.assign(w.plugin, {
      communityThemes: () => themes(),
      themeDeps: () => ({
        releases: async () => [],
        releaseByTag: async () => null,
        trunkVersion: async () => "1.1.0",
        attestedMemory: () => [],
        now: () => Date.now(),
        minAgeMs: 0,
        checkAttestations: false,
      }),
    });
    return {
      ...w,
      css,
      themesFail: () => {
        themes = () => Promise.reject(new Error("no theme list"));
      },
    };
  }

  test("lists its update with the plugins', held when it has no release", async () => {
    const w = withTheme();
    await w.plugin.check();
    expect(w.plugin.pending.map((p) => [p.id, p.theme])).toEqual([
      ["a", undefined],
      ["Ink", true],
    ]);
    expect(w.plugin.pending[1]?.assessment.status).toBe("blocked");
  });

  test("without the theme list, keeps the theme's previous result and says why", async () => {
    const w = withTheme();
    await w.plugin.check();
    w.themesFail();
    await w.plugin.check();
    expect(w.plugin.pending.map((p) => p.id).sort()).toEqual(["Ink", "a"]);
    expect(w.plugin.errors.join()).toContain("no theme list");
  });

  test("resumed for plugins only, keeps the theme's default-branch version", async () => {
    const w = withTheme();
    const trunk = {
      "o/a": { version: "1.0.0" },
      "o/ink": { version: "1.0.0" },
    };
    w.local.set("airlock-trunk", trunk);
    w.local.set("airlock-unchecked", ["a"]);
    await w.plugin.check("left");
    expect(w.asked).toEqual(["a"]);
    expect(w.local.get("airlock-trunk")).toEqual(trunk);
  });

  test("drops the theme's update once another version is installed", async () => {
    const w = withTheme();
    await w.plugin.check();
    w.css.themes.Ink.version = "1.1.0";
    w.themesFail();
    await w.plugin.check();
    expect(w.plugin.pending.map((p) => p.id)).toEqual(["a"]);
  });
});

describe("a check with several plugins at once", () => {
  test("asks about them together", async () => {
    const w = withPlugins(["a", "b", "c", "d"]);
    w.plugin.checkConcurrency = 4;
    let running = 0;
    let peak = 0;
    w.onReleases(async () => {
      peak = Math.max(peak, ++running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running--;
    });
    await w.plugin.check();
    expect(peak).toBe(4);
  });

  test("lists updates in the order of the installed plugins", async () => {
    const w = withPlugins(["a", "b", "c"]);
    w.plugin.checkConcurrency = 3;
    w.onReleases(async (id) => {
      await new Promise((resolve) => setTimeout(resolve, id === "a" ? 5 : 1));
    });
    await w.plugin.check();
    expect(w.plugin.pending.map((p) => p.id)).toEqual(["a", "b", "c"]);
  });

  test("stops starting new ones at the rate limit and leaves them for later", async () => {
    const w = withPlugins(["a", "b", "c", "d"]);
    w.plugin.checkConcurrency = 2;
    w.onReleases(async (id) => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      if (id !== "a") return;
      w.plugin.github.rateLimits++;
      throw new RateLimitError(false);
    });
    await w.plugin.check();
    expect(w.asked).toEqual(["a", "b"]);
    expect(w.local.get("airlock-unchecked")).toEqual(["a", "b", "c", "d"]);
  });
});

describe("a check's progress listener", () => {
  test("hears each plugin finish, then nothing is left in progress", async () => {
    const w = withPlugins(["a", "b", "c"]);
    const heard: (number | undefined)[] = [];
    w.plugin.onProgress((p) => heard.push(p?.done));
    await w.plugin.check();
    expect(heard).toEqual([0, 1, 2, 3, undefined]);
    expect(w.plugin.progress).toBeNull();
  });

  test("stops hearing once removed", async () => {
    const w = withPlugins(["a", "b"]);
    const heard: unknown[] = [];
    w.plugin.onProgress((p) => heard.push(p))();
    await w.plugin.check();
    expect(heard).toEqual([]);
  });
});

describe("a check that hits GitHub's rate limit", () => {
  const limitAt = (w: ReturnType<typeof withPlugins>, at: string) =>
    w.onReleases(async (id) => {
      if (id !== at) return;
      w.plugin.github.rateLimits++;
      throw new RateLimitError(false);
    });

  test("stops asking", async () => {
    const w = withPlugins(["a", "b", "c"]);
    limitAt(w, "b");
    await w.plugin.check();
    expect(w.asked).toEqual(["a", "b"]);
    expect(w.plugin.errors.join()).toContain("rate limit");
  });

  test("starts from where it stopped next time", async () => {
    const w = withPlugins(["a", "b", "c"]);
    limitAt(w, "b");
    await w.plugin.check();
    w.asked.length = 0;
    w.onReleases(() => Promise.resolve());
    await w.plugin.check();
    expect(w.asked).toEqual(["b", "c", "a"]);
  });

  test("keeps the previous results for the plugins it did not get to", async () => {
    const w = withPlugins(["a", "b", "c"]);
    await w.plugin.check();
    const before = w.plugin.pending;
    limitAt(w, "b");
    await w.plugin.check();
    expect(w.plugin.pending).toEqual(before);
  });

  test("notices a limit that an assessment turned into a retry", async () => {
    const w = withPlugins(["a", "b", "c"]);
    w.onReleases(async (id) => {
      if (id === "b") w.plugin.github.rateLimits++;
    });
    await w.plugin.check();
    expect(w.asked).toEqual(["a", "b"]);
  });
});

describe("after a check was stopped by the rate limit", () => {
  const T0 = Date.parse("2026-06-30T12:00:00Z");
  const MINUTE = 60_000;
  afterEach(() => {
    setSystemTime();
  });

  async function stoppedAt(at: string) {
    setSystemTime(new Date(T0));
    const w = withPlugins(["a", "b", "c", "d"]);
    await w.plugin.check();
    let limited: string | null = at;
    w.plugin.http = () =>
      Promise.resolve({
        status: 429,
        headers: { "retry-after": "1800" },
        body: new Uint8Array(),
      });
    w.onReleases(async (id) => {
      if (id === limited) await w.plugin.github.releases(`o/${id}`);
    });
    w.local.set("airlock-last-check", T0 - 24 * 60 * MINUTE);
    w.asked.length = 0;
    await w.plugin.check();
    w.asked.length = 0;
    return {
      ...w,
      limitAt: (id: string | null) => {
        limited = id;
      },
      tickAt: async (minutes: number) => {
        setSystemTime(new Date(T0 + minutes * MINUTE));
        w.asked.length = 0;
        await (
          w.plugin as unknown as { checkIfDue(): Promise<void> }
        ).checkIfDue();
        return [...w.asked];
      },
    };
  }

  test("nothing runs before the limit resets, however overdue a check is", async () => {
    const w = await stoppedAt("c");
    expect(await w.tickAt(29)).toEqual([]);
  });

  test("once it has reset, only the plugins that were left are checked", async () => {
    const w = await stoppedAt("c");
    w.limitAt(null);
    expect(await w.tickAt(30)).toEqual(["c", "d"]);
    expect(w.plugin.pending.map((p) => p.id).sort()).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
  });

  test("a resume that is stopped again picks up further along", async () => {
    const w = await stoppedAt("b");
    w.limitAt("d");
    expect(await w.tickAt(30)).toEqual(["b", "c", "d"]);
    w.limitAt(null);
    expect(await w.tickAt(61)).toEqual(["d"]);
  });

  test("once everything is checked, the normal interval applies again", async () => {
    const w = await stoppedAt("c");
    w.limitAt(null);
    await w.tickAt(30);
    expect(await w.tickAt(31)).toEqual([]);
    expect(await w.tickAt(30 + 12 * 60)).toEqual(["a", "b", "c", "d"]);
  });

  test("someone who has a token is not told to add one", async () => {
    const w = await stoppedAt("c");
    Object.assign(w.plugin, { token: () => "t" });
    w.limitAt("c");
    setSystemTime(new Date(T0 + 30 * MINUTE));
    await w.plugin.check();
    expect(w.plugin.errors.join()).toContain("once it resets");
    expect(w.plugin.errors.join()).not.toContain("Add a token");
  });

  test("a manual check still covers every plugin", async () => {
    const w = await stoppedAt("c");
    w.limitAt(null);
    setSystemTime(new Date(T0 + 30 * MINUTE));
    await w.plugin.check();
    expect(w.asked).toEqual(["c", "d", "a", "b"]);
  });
});

describe("an update that Sync already brought", () => {
  async function synced() {
    const w = withPlugins(["a", "b"]);
    await w.plugin.check();
    for (const p of w.plugin.pending) p.assessment.status = "ready";
    (w.manifests.a as { version: string }).version = "2.0.0";
    return w;
  }

  test("is no longer listed, counted or installed", async () => {
    const w = await synced();
    const states = w.plugin.rows().map((r) => [r.id, r.state]);
    expect(states).toEqual([
      ["b", "ready"],
      ["a", "unchecked"],
    ]);
    expect(w.plugin.readyCount()).toBe(1);
    const installed: string[] = [];
    Object.assign(w.plugin, {
      install: async (id: string) => {
        installed.push(id);
        return { installed: true };
      },
    });
    await w.plugin.installReady();
    expect(installed).toEqual(["b"]);
  });

  test("does not keep a later one that is held from being listed", async () => {
    const w = await synced();
    const [old] = w.plugin.pending;
    if (!old) throw new Error("no update");
    (w.plugin as unknown as { hold(update: unknown): void }).hold({
      ...old,
      installed: "2.0.0",
      latest: "3.0.0",
      assessment: { ...old.assessment, version: "3.0.0", status: "blocked" },
    });
    const row = w.plugin.rows().find((r) => r.id === "a");
    expect(row?.candidate?.version).toBe("3.0.0");
  });
});

test("a check redraws the lists once, when it has results", async () => {
  const w = withPlugins(["a", "b", "c"]);
  let redraws = 0;
  Object.assign(w.plugin, { refreshViews: () => redraws++ });
  await w.plugin.check();
  expect(redraws).toBe(1);
});

describe("between regular checks", () => {
  const T0 = Date.parse("2026-06-30T12:00:00Z");
  const HOUR = 3_600_000;
  afterEach(() => {
    setSystemTime();
  });
  async function checked() {
    setSystemTime(new Date(T0));
    const w = withPlugins(["a", "b"]);
    await w.plugin.check();
    w.asked.length = 0;
    const record = w.plugin.records.b;
    if (!record) throw new Error("not recorded");
    // Old enough an hour from now.
    const date = T0 + HOUR - 7 * 24 * HOUR;
    w.plugin.records.b = { ...record, newest: { version: "3.0.0", date } };
    const tick = async (hours: number) => {
      setSystemTime(new Date(T0 + hours * HOUR));
      await (
        w.plugin as unknown as { checkIfDue(): Promise<void> }
      ).checkIfDue();
      return w.asked.splice(0);
    };
    return { ...w, tick };
  }

  test("only what came of age is checked again, once", async () => {
    const w = await checked();
    w.onReleases(() => Promise.reject(new Error("offline")));
    expect(await w.tick(0.5)).toEqual([]);
    expect(await w.tick(1)).toEqual(["b"]);
    expect(await w.tick(1.25)).toEqual([]);
    expect(w.plugin.pending.map((p) => p.id).sort()).toEqual(["a", "b"]);
  });

  test("that does not count as the regular check", async () => {
    const w = await checked();
    await w.tick(1);
    expect(w.plugin.lastChecked()).toBe(T0);
    expect(await w.tick(12)).toEqual(["a", "b"]);
  });

  test("a rate limit leaves it for the next time, and nothing else", async () => {
    const w = await checked();
    w.onReleases(async () => {
      w.plugin.github.rateLimits++;
      throw new RateLimitError(false);
    });
    expect(await w.tick(1)).toEqual(["b"]);
    expect(w.local.get("airlock-retry-at")).toBeNull();
    expect(await w.tick(1.25)).toEqual(["b"]);
  });

  test("asking for a full check during it still gets one", async () => {
    const w = await checked();
    setSystemTime(new Date(T0 + HOUR));
    const partial = w.plugin.check(new Set(["b"]));
    await Promise.all([partial, w.plugin.check()]);
    expect(w.asked).toEqual(["b", "a", "b"]);
  });
});

describe("changing the policy", () => {
  globalThis.window ??= globalThis as unknown as Window & typeof globalThis;
  const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 20));
  function watching() {
    const w = withPlugins(["a"]);
    Object.assign(w.plugin, { policyDelayMs: 5, register: () => {} });
    (w.plugin as unknown as { watchPolicy(): void }).watchPolicy();
    return w;
  }

  test.each([
    [{ minAgeDays: 3 }],
    [{ mode: "require" }],
    [{ overrides: { a: { minAgeDays: 1 } } }],
  ])("to %p checks everything again, once", async (patch) => {
    const w = watching();
    await w.plugin.updateSettings({ minAgeDays: 30 });
    await w.plugin.updateSettings(patch);
    await settled();
    expect(w.asked).toEqual(["a"]);
  });

  test("a new token does too, even under the same name", async () => {
    const w = watching();
    Object.assign(w.plugin, { token: () => "typed" });
    await w.plugin.updateSettings({ tokenSecret: "" });
    await settled();
    expect(w.asked).toEqual(["a"]);
  });

  test("other settings do not", async () => {
    const w = watching();
    await w.plugin.updateSettings({ notice: false, checkHours: 3 });
    await w.plugin.updateSettings({ repos: { a: "o/a" } });
    await settled();
    expect(w.asked).toEqual([]);
  });

  test("during a check starts another, as that one used the old policy", async () => {
    const w = watching();
    w.onReleases(settled);
    const running = w.plugin.check();
    await w.plugin.updateSettings({ mode: "require" });
    await running;
    await settled();
    await settled();
    expect(w.asked).toEqual(["a", "a"]);
  });

  test("does not reuse what was decided under the old one", async () => {
    const w = watching();
    const deps = w.plugin.deps.bind(w.plugin);
    let old = true;
    Object.assign(w.plugin, {
      deps: (installed: never) => ({
        ...deps(installed),
        minAgeMs: Number.MAX_SAFE_INTEGER / 2,
        releaseByTag: () => {
          if (old) return Promise.reject(new Error("not needed"));
          return Promise.resolve(null);
        },
      }),
    });
    await w.plugin.check();
    const [first] = w.plugin.pending;
    if (!first) throw new Error("no update");
    first.assessment = {
      ...first.assessment,
      status: "too-new",
      readyAt: Date.parse("2020-01-01") + Number.MAX_SAFE_INTEGER / 2,
      attestations: { "main.js": "skipped" },
    };
    old = false;
    await w.plugin.check();
    expect(w.plugin.pending[0]?.assessment.status).toBe("too-new");
    await w.plugin.updateSettings({ mode: "require" });
    await settled();
    expect(w.plugin.pending[0]?.assessment.status).toBe("blocked");
  });
});

describe("the recommendation to add a token", () => {
  const warning = (plugins: number, token: string | null) => {
    const w = withPlugins(Array.from({ length: plugins }, (_, i) => `p${i}`));
    Object.assign(w.plugin, { token: () => token });
    return w.plugin.tokenWarning();
  };

  test("is shown with more than 50 plugins and no token", () => {
    expect(warning(51, null)).toBe(
      "You have 51 plugins and no GitHub token. A token is strongly recommended: without one, GitHub allows 60 requests an hour, so update checks will stall and updates can be held until the limit resets.",
    );
  });

  test.each([0, 50])("is not shown with %i plugins", (plugins) => {
    expect(warning(plugins, null)).toBeNull();
  });

  test("is not shown once there is a token", () => {
    expect(warning(200, "t")).toBeNull();
  });
});

describe("what a check saves about each installed plugin", () => {
  test("covers those with an update, and those not in the directory", async () => {
    const w = withPlugins(["a", "b"]);
    w.plugin.communityRepos = async () => new Map([["a", "o/a"]]);
    await w.plugin.check();
    expect(w.plugin.records.a?.newest?.version).toBe("2.0.0");
    expect(w.plugin.records.b?.repo).toBeNull();
    expect(w.local.get("airlock-records")).toEqual(w.plugin.records);
  });

  test("keeps what was known when a plugin fails, with the reason", async () => {
    const w = withPlugins(["a"]);
    await w.plugin.check();
    w.onReleases(() => Promise.reject(new Error("offline")));
    await w.plugin.check();
    expect(w.plugin.records.a?.newest?.version).toBe("2.0.0");
    expect(w.plugin.records.a?.failure).toContain("offline");
    w.onReleases(() => Promise.resolve());
    await w.plugin.check();
    expect(w.plugin.records.a?.failure).toBeUndefined();
  });

  test("forgets plugins that are gone", async () => {
    const w = withPlugins(["a", "b"]);
    await w.plugin.check();
    delete w.manifests.b;
    await w.plugin.check();
    expect(Object.keys(w.plugin.records)).toEqual(["a"]);
  });

  test("does not describe a version that was replaced while it ran", async () => {
    const w = withPlugins(["a"]);
    w.onReleases(async () => {
      (w.manifests.a as { version: string }).version = "2.0.0";
    });
    await w.plugin.check();
    expect(w.plugin.records.a).toBeUndefined();
  });

  test("is gathered soon after updating from a version that did not save it", async () => {
    const w = withPlugins(["a"]);
    w.local.set("airlock-last-check", Date.now());
    const tick = () =>
      (w.plugin as unknown as { checkIfDue(): Promise<void> }).checkIfDue();
    await tick();
    expect(w.asked).toEqual(["a"]);
    await tick();
    expect(w.asked).toEqual(["a"]);
  });
});

test("a first check that fails is tried again soon", async () => {
  const w = withPlugins(["a"]);
  w.local.set("airlock-last-check", Date.now());
  const repos = w.plugin.communityRepos;
  w.plugin.communityRepos = () => Promise.reject(new Error("offline"));
  const tick = () =>
    (w.plugin as unknown as { checkIfDue(): Promise<void> }).checkIfDue();
  await tick();
  w.plugin.communityRepos = repos;
  await tick();
  expect(w.asked).toEqual(["a"]);
});

describe("forgetting a pinned repository", () => {
  test("lets the plugin update from another repository", async () => {
    const { plugin } = make();
    await plugin.updateSettings({
      repos: { a: "o/a", b: "o/b" },
      repoIds: { a: "1/1", b: "2/2" },
    });
    await plugin.forgetRepo("a");
    expect(plugin.settings.repos.a).toBeFalsy();
    expect(plugin.settings.repoIds.a).toBeFalsy();
    expect(plugin.settings.repos.b).toBe("o/b");
    expect(plugin.settings.repoIds.b).toBe("2/2");
  });
});

describe("pinned repositories of themes", () => {
  async function pinned(repos: Record<string, string>) {
    const { plugin } = make();
    Object.assign(plugin, {
      app: {
        plugins: { manifests: {} },
        customCss: {
          themes: { Ink: { version: "1.0.0" } },
          oldThemes: ["Old"],
        },
      },
    });
    await plugin.updateSettings({ repos });
    return plugin;
  }

  test("are listed for installed themes until forgotten", async () => {
    const plugin = await pinned({
      demo: "o/demo",
      "theme:Ink": "o/ink",
      "theme:Old": "o/old",
      "theme:Gone": "o/gone",
    });
    expect(plugin.pinnedThemes()).toEqual([
      { key: "theme:Ink", name: "Ink", repo: "o/ink" },
      { key: "theme:Old", name: "Old", repo: "o/old" },
    ]);
    await plugin.forgetRepo("theme:Ink");
    expect(plugin.pinnedThemes().map((t) => t.name)).toEqual(["Old"]);
  });

  test.each([
    [{ "theme:Ink": "o/ink" }, ["Ink"]],
    [{ demo: "o/demo" }, undefined],
  ])("with %p, the settings offer to forget %p", async (repos, names) => {
    const tab = new AirlockSettingTab({} as never, {} as never);
    Object.assign(tab, { plugin: await pinned(repos as never) });
    const groups = tab.getSettingDefinitions() as {
      heading?: string;
      items: { name: string }[];
    }[];
    const group = groups.find((g) => g.heading === "Theme repositories");
    expect(group?.items.slice(1).map((i) => i.name)).toEqual(names as never);
  });
});

describe("a theme update without a release", () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  const dec = (b?: Uint8Array) => new TextDecoder().decode(b);
  const info = { name: "Ink", repo: "o/ink" };

  function theme() {
    const { plugin } = make();
    const fs = new Map<string, Uint8Array>([
      ["themes/Ink/theme.css", enc("old{}")],
      ["themes/Ink.css", enc("single{}")],
    ]);
    const head: Record<string, string> = {
      "manifest.json": JSON.stringify({ name: "Ink", version: "1.1.0" }),
      "theme.css": "new{}",
    };
    const github = { id: 1, owner: { id: 2 } };
    const css = {
      themes: { Ink: { version: "1.0.0" } },
      oldThemes: [],
      updates: { Ink: {} } as Record<string, unknown>,
      reads: 0,
      getThemeFolder: () => "themes",
      readThemes: async () => {
        css.reads++;
      },
      installTheme: async () => {},
    };
    Object.assign(plugin, {
      app: {
        customCss: css,
        saveLocalStorage: () => {},
        workspace: { getLeavesOfType: () => [] },
        vault: {
          adapter: {
            exists: async (path: string) =>
              fs.has(path) || path === "themes/Ink",
            mkdir: async () => {},
            readBinary: async (path: string) =>
              (fs.get(path) as Uint8Array).slice().buffer,
            writeBinary: async (path: string, data: ArrayBuffer) => {
              fs.set(path, new Uint8Array(data));
            },
            remove: async (path: string) => {
              fs.delete(path);
            },
          },
        },
      },
      http: async (url: string) => {
        if (url === "https://api.github.com/repos/o/ink") {
          return {
            status: 200,
            headers: {},
            body: enc(JSON.stringify(github)),
          };
        }
        const path = url.match(
          /raw\.githubusercontent\.com\/o\/ink\/HEAD\/(.+)$/,
        )?.[1];
        const body = path ? head[path] : undefined;
        return body === undefined
          ? { status: 404, headers: {}, body: enc("{}") }
          : { status: 200, headers: {}, body: enc(body) };
      },
    });
    return { plugin, fs, head, css, github };
  }

  test("is held, then installs exactly the files that were approved", async () => {
    const { plugin, fs, css } = theme();
    const held = await plugin.installThemeUpdate(info, "1.1.0");
    expect(held.installed).toBe(false);
    expect(held.assessment.status).toBe("blocked");
    expect(dec(fs.get("themes/Ink/theme.css"))).toBe("old{}");

    const approved = await plugin.installThemeUpdate(info, "1.1.0", {
      digests: held.assessment.digests,
      override: true,
    });
    expect(approved.installed).toBe(true);
    expect(dec(fs.get("themes/Ink/theme.css"))).toBe("new{}");
    expect(JSON.parse(dec(fs.get("themes/Ink/manifest.json"))).name).toBe(
      "Ink",
    );
    expect(fs.has("themes/Ink.css")).toBe(false);
    expect(css.updates).toEqual({});
    expect(css.reads).toBe(1);
    expect(plugin.settings.repos["theme:Ink"]).toBe("o/ink");
    expect(plugin.settings.repoIds["theme:Ink"]).toBe("1/2");
  });

  test("says when the repository changed owner, until that is approved", async () => {
    const { plugin, github } = theme();
    await plugin.installThemeUpdate(info, "1.1.0");
    github.owner.id = 3;
    const moved = await plugin.installThemeUpdate(info, "1.1.0");
    expect(moved.assessment.reasons.join(" ")).toContain("changed owner");

    await plugin.installThemeUpdate(info, "1.1.0", {
      digests: moved.assessment.digests,
      override: true,
    });
    expect(plugin.settings.repoIds["theme:Ink"]).toBe("1/3");
    const after = await plugin.installThemeUpdate(info, "1.1.0");
    expect(after.assessment.reasons.join(" ")).not.toContain("changed owner");
  });

  test("is identified even if its name was pinned by an earlier version", async () => {
    const { plugin } = theme();
    await plugin.updateSettings({ repos: { "theme:Ink": "o/ink" } });
    await plugin.installThemeUpdate(info, "1.1.0");
    expect(plugin.settings.repoIds["theme:Ink"]).toBe("1/2");
  });

  test("does not install files that changed after they were approved", async () => {
    const { plugin, fs, head } = theme();
    const held = await plugin.installThemeUpdate(info, "1.1.0");
    head["theme.css"] = "evil{}";
    const approved = await plugin.installThemeUpdate(info, "1.1.0", {
      digests: held.assessment.digests,
      override: true,
    });
    expect(approved.installed).toBe(false);
    expect(dec(fs.get("themes/Ink/theme.css"))).toBe("old{}");
  });
});

test("installing a plugin keeps the update of a theme with the same name", async () => {
  const { plugin } = make();
  const digests = { "main.js": "x" };
  Object.assign(plugin, {
    manifest: { id: "airlock" },
    pending: [{ id: "ink" }, { id: "ink", theme: true }],
    assessVersion: async () => ({
      status: "ready",
      digests,
      attestations: {},
      files: { "main.js": new Uint8Array() },
    }),
    app: {
      plugins: {
        manifests: { ink: { dir: "plugins/ink" } },
        plugins: {},
        updates: {},
        loadManifest: async () => {},
      },
      saveLocalStorage: () => {},
      workspace: { getLeavesOfType: () => [] },
      vault: {
        adapter: { exists: async () => false, writeBinary: async () => {} },
      },
    },
    renderBadges: () => {},
  });
  expect((await plugin.install("ink", "o/ink", "2.0.0")).installed).toBe(true);
  expect(plugin.pending).toEqual([{ id: "ink", theme: true }] as never);
});

describe("after an update without an attestation", () => {
  async function remembered(
    status: string,
    approval?: { digests: Record<string, string>; override: boolean },
  ) {
    const { plugin } = make();
    plugin.settings.attested = { demo: ["main.js", "manifest.json"] };
    const digests = { "main.js": "x" };
    Object.assign(plugin, {
      manifest: { id: "airlock" },
      assessVersion: async () => ({
        status: approval?.override ? "blocked" : "warn",
        digests,
        attestations: { "main.js": status },
        files: { "main.js": new Uint8Array() },
      }),
      renderBadges: () => {},
      app: {
        plugins: {
          manifests: { demo: { dir: "plugins/demo" } },
          plugins: {},
          updates: {},
          loadManifest: async () => {},
        },
        saveLocalStorage: () => {},
        workspace: { getLeavesOfType: () => [] },
        vault: {
          adapter: { exists: async () => false, writeBinary: async () => {} },
        },
      },
    });
    const result = await plugin.install("demo", "o/demo", "2.0.0", approval);
    expect(result.installed).toBe(true);
    return plugin.settings.attested.demo;
  }
  const approved = { digests: { "main.js": "x" }, override: true };

  test.each(["none", "invalid"])(
    "installed anyway (%p), the next one is not expected to have it",
    async (status) => {
      expect(await remembered(status, approved)).toEqual(["manifest.json"]);
    },
  );

  test.each(["unknown", "skipped"])(
    "that could not be checked (%p), it still is",
    async (status) => {
      expect(await remembered(status, approved)).toContain("main.js");
    },
  );

  test("installed without a confirmation, it still is", async () => {
    expect(await remembered("none")).toContain("main.js");
  });
});

describe("an update Obsidian does not start", () => {
  const enc = (text: string) => new TextEncoder().encode(text);
  function running(refused: string[]) {
    const { plugin } = make();
    const dir = "plugins/demo";
    const manifest = (version: string) =>
      JSON.stringify({ id: "demo", version, dir });
    const disk = new Map([
      [`${dir}/main.js`, enc("old")],
      [`${dir}/manifest.json`, enc(manifest("1.0.0"))],
      [`${dir}/styles.css`, enc("old styles")],
    ]);
    const plugins: Record<string, unknown> = { demo: {} };
    const manifests: Record<string, { version: string }> = {
      demo: JSON.parse(manifest("1.0.0")),
    };
    Object.assign(plugin, {
      manifest: { id: "airlock" },
      assessVersion: async () => ({
        version: "2.0.0",
        status: "ready",
        digests: {},
        attestations: { "main.js": "valid" },
        files: {
          "main.js": enc("new"),
          "manifest.json": enc(manifest("2.0.0")),
        },
      }),
      renderBadges: () => {},
      app: {
        plugins: {
          manifests,
          plugins,
          updates: {},
          loadManifest: async () => {
            const data = disk.get(`${dir}/manifest.json`);
            manifests.demo = JSON.parse(new TextDecoder().decode(data));
          },
          disablePlugin: async () => {
            delete plugins.demo;
          },
          enablePlugin: async () => {
            if (!refused.includes(manifests.demo?.version ?? ""))
              plugins.demo = {};
          },
        },
        saveLocalStorage: () => {},
        workspace: { getLeavesOfType: () => [] },
        vault: {
          adapter: {
            exists: async (path: string) => disk.has(path),
            readBinary: async (path: string) => disk.get(path)?.slice().buffer,
            writeBinary: async (path: string, data: ArrayBuffer) => {
              disk.set(path, new Uint8Array(data));
            },
            remove: async (path: string) => {
              disk.delete(path);
            },
          },
        },
      },
    });
    const file = (name: string) =>
      new TextDecoder().decode(disk.get(`${dir}/${name}`));
    return { plugin, plugins, manifests, file };
  }

  test("is undone, and the previous version runs again", async () => {
    const w = running(["2.0.0"]);
    await expect(w.plugin.install("demo", "o/demo", "2.0.0")).rejects.toThrow(
      "Obsidian did not start 2.0.0, so the previous version was put back",
    );
    expect(w.file("main.js")).toBe("old");
    expect(w.file("styles.css")).toBe("old styles");
    expect(w.manifests.demo?.version).toBe("1.0.0");
    expect(w.plugins).toHaveProperty("demo");
    expect(w.plugin.settings.attested).toEqual({});
  });

  test("one that starts stays", async () => {
    const w = running([]);
    w.plugin.records = {
      demo: {
        version: "1.0.0",
        repo: "o/demo",
        released: true,
        date: null,
        attestation: "none",
        newest: null,
        beta: null,
      },
    };
    await w.plugin.install("demo", "o/demo", "2.0.0");
    expect(w.plugin.records.demo).toMatchObject({
      version: "2.0.0",
      attestation: "valid",
    });
    expect(w.file("main.js")).toBe("new");
    expect(w.manifests.demo?.version).toBe("2.0.0");
    expect(w.plugins).toHaveProperty("demo");
  });
});

describe("installing all ready updates", () => {
  const ready = (id: string, theme?: true) => ({
    id,
    name: id,
    repo: `o/${id}`,
    installed: "1.0.0",
    latest: "2.0.0",
    assessment: {
      version: "2.0.0",
      status: "ready" as const,
      reasons: [],
      readyAt: null,
      attestations: {},
      digests: {},
    },
    ...(theme && { theme }),
  });
  const app = {
    plugins: {
      manifests: Object.fromEntries(
        ["a", "b", "airlock"].map((id) => [id, { id, version: "1.0.0" }]),
      ),
    },
    customCss: { themes: { Ink: { version: "1.0.0" } } },
  };

  test("leaves Airlock for last, as updating it replaces the running copy", async () => {
    const { plugin } = make();
    const order: string[] = [];
    const install = async (name: string) => {
      order.push(name);
      return { installed: true, assessment: ready(name).assessment };
    };
    Object.assign(plugin, {
      manifest: { id: "airlock" },
      app,
      pending: [ready("a"), ready("airlock"), ready("b"), ready("Ink", true)],
      install: (id: string) => install(id),
      installThemeUpdate: ({ name }: { name: string }) => install(name),
      refreshViews: () => {},
    });
    await plugin.installReady();
    expect(order).toEqual(["a", "b", "Ink", "airlock"]);
  });

  test("runs once at a time, and says what it is doing until it ends", async () => {
    const { plugin } = make();
    const order: string[] = [];
    const steps: (string | null)[] = [];
    let second: Promise<void> | undefined;
    Object.assign(plugin, {
      manifest: { id: "airlock" },
      app,
      pending: [ready("a"), ready("b")],
      refreshViews: () => steps.push(plugin.installing),
      install: async (id: string) => {
        order.push(id);
        second ??= plugin.installReady();
        await second;
        return { installed: true, assessment: ready(id).assessment };
      },
    });
    await plugin.installReady();
    expect(order).toEqual(["a", "b"]);
    expect(steps).toEqual([
      "Installing…",
      "Installing a (1 of 2)…",
      "Installing b (2 of 2)…",
      null,
    ]);
  });
});

describe("updates the gate holds back", () => {
  globalThis.window ??= globalThis as unknown as Window & typeof globalThis;
  const shown = () => new Promise((resolve) => setTimeout(resolve, 350));
  function gate() {
    const { plugin } = make();
    const opened: unknown[] = [];
    Object.assign(plugin, {
      app: {
        plugins: { manifests: {} },
        customCss: { themes: { Ink: { version: "1.0.0" } } },
        setting: { close: () => {} },
        saveLocalStorage: () => {},
        workspace: { getLeavesOfType: () => [] },
      },
      openReview: async (target: unknown) => {
        opened.push(target);
      },
    });
    const held = plugin as unknown as {
      hold(update: unknown): void;
      onHeld(target: unknown): void;
      gated(name: string, run: () => Promise<void>): Promise<void>;
    };
    return { plugin, held, opened };
  }
  const assessment = (version: string) => ({
    version,
    status: "too-new" as const,
    reasons: ["too new"],
    readyAt: null,
    attestations: {},
    digests: {},
  });
  const ink = (version: string) => ({
    id: "Ink",
    name: "Ink",
    repo: "o/ink",
    installed: "1.0.0",
    latest: version,
    assessment: { ...assessment(version), files: {} },
    theme: true,
  });

  test("are listed, without the files that were downloaded", () => {
    const { plugin, held } = gate();
    held.hold(ink("1.1.0"));
    expect(plugin.pending).toHaveLength(1);
    expect(plugin.pending[0]?.assessment).toEqual(assessment("1.1.0"));
  });

  test("replace the listed result for the same version, not another one", () => {
    const { plugin, held } = gate();
    held.hold({ ...ink("1.1.0"), latest: "1.2.0" });
    held.hold(ink("1.1.0"));
    expect(plugin.pending.map((p) => p.latest)).toEqual(["1.2.0"]);
    held.hold(ink("1.2.0"));
    expect(plugin.pending.map((p) => p.assessment.version)).toEqual(["1.1.0"]);
  });

  test("say so when an update fails, and still count as failed", async () => {
    const { held } = gate();
    notices.length = 0;
    const update = held.gated("Demo", () =>
      Promise.reject(new Error("disk full")),
    );
    await expect(update).rejects.toThrow("disk full");
    expect(notices).toEqual(["Airlock could not update Demo: disk full"]);
  });

  test("open the review page of the one update held", async () => {
    const { held, opened } = gate();
    await held.gated("a", async () => {
      held.onHeld({ id: "a", repo: "o/a", version: "2.0.0" });
    });
    await shown();
    expect(opened).toEqual([{ id: "a", repo: "o/a", version: "2.0.0" }]);
  });

  test("open the list once, when Update all holds several", async () => {
    const { held, opened } = gate();
    for (const id of ["a", "b"]) {
      await held.gated("a", async () => {
        held.onHeld({ id, repo: `o/${id}`, version: "2.0.0" });
      });
    }
    await shown();
    expect(opened).toEqual([null]);
  });

  test("open each review page when updated one at a time", async () => {
    const { held, opened } = gate();
    for (const id of ["a", "b"]) {
      await held.gated("a", async () => {
        held.onHeld({ id, repo: `o/${id}`, version: "2.0.0" });
      });
      await shown();
    }
    expect(opened).toEqual([
      { id: "a", repo: "o/a", version: "2.0.0" },
      { id: "b", repo: "o/b", version: "2.0.0" },
    ]);
  });
});
