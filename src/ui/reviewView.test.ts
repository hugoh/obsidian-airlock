import { describe, expect, mock, test } from "bun:test";

mock.module("obsidian", () => {
  class Stub {}
  class Scope {
    register() {}
  }
  return {
    apiVersion: "1.15.1",
    debounce: (fn: unknown) => fn,
    ItemView: Stub,
    Modal: Stub,
    Notice: Stub,
    Platform: { isMobile: false },
    Plugin: Stub,
    PluginSettingTab: Stub,
    Scope,
    Setting: Stub,
    requestUrl: () => Promise.reject(new Error("no network in unit tests")),
  };
});

const { default: AirlockPlugin } = await import("../main");
const { ReviewView } = await import("./reviewView");

describe("the review page of a theme", () => {
  const plugin = Object.assign(
    new (
      AirlockPlugin as unknown as new () => InstanceType<typeof AirlockPlugin>
    )(),
    {
      app: {
        customCss: {
          themes: { Ink: { version: "1.0.0" } },
          oldThemes: ["Old"],
        },
      },
    },
  );
  const installed = (name: string) =>
    new ReviewView({} as never, plugin)["subject"]({
      theme: { name, repo: "o/r" },
      version: null,
    })?.installed;

  test("shows the installed version", () => {
    expect(installed("Ink")).toBe("1.0.0");
  });

  test("works for an old single-file theme, which has no version", () => {
    expect(installed("Old")).toBe("0.0.0");
  });

  test("has nothing to show once the theme is gone", () => {
    expect(installed("Gone")).toBeUndefined();
  });
});

describe("when an install ends", () => {
  async function shownAfter(installed: boolean, moveTo?: object | null) {
    const target = { id: "a", repo: "o/a", version: "2.0.0" };
    const view = new ReviewView({} as never, {} as never);
    const shown: unknown[] = [];
    Object.assign(view, { target, show: (t: unknown) => shown.push(t) });
    const button = {
      buttonEl: { textContent: "Install" },
      setDisabled: () => button,
      setButtonText: () => button,
    };
    const subject = {
      name: "A",
      version: "2.0.0",
      install: async () => {
        if (moveTo !== undefined) Object.assign(view, { target: moveTo });
        return { installed, assessment: { reasons: [] } };
      },
    };
    await view["install"](
      target,
      subject as never,
      { digests: {} } as never,
      false,
      button as never,
    );
    return { shown, target };
  }

  test("goes back to the list", async () => {
    expect((await shownAfter(true)).shown).toEqual([null]);
  });

  test("shows the review again if nothing was installed", async () => {
    const { shown, target } = await shownAfter(false);
    expect(shown).toEqual([target]);
  });

  test.each([null, { id: "b", repo: "o/b", version: "2.0.0" }])(
    "stays on the page the user went to meanwhile (%p)",
    async (page) => {
      expect((await shownAfter(true, page)).shown).toEqual([]);
      expect((await shownAfter(false, page)).shown).toEqual([]);
    },
  );
});

describe("the tab row", () => {
  test("shows the Airlock version", () => {
    const created: unknown[] = [];
    const el = (): object => ({
      createDiv: el,
      createSpan: (options: unknown) => created.push(options),
      createEl: () => ({
        toggleClass() {},
        addEventListener() {},
        setAttribute() {},
      }),
    });
    const view = new ReviewView(
      {} as never,
      {
        manifest: { version: "9.8.7" },
        tokenWarning: () => null,
        rows: () => [],
      } as never,
    );
    Object.assign(view, { contentEl: el(), page: "installed" });
    for (const part of ["renderSummary", "renderToolbar", "renderList"])
      Object.assign(view, { [part]: () => {} });

    view["renderPage"]();

    expect(created).toContainEqual({
      cls: ["airlock-version", "airlock-muted"],
      text: "Airlock 9.8.7",
    });
  });
});
