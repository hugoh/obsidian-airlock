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
      } as never,
    );
    Object.assign(view, { contentEl: el(), page: "installed" });
    view["status"].render = () => {};

    view["renderPage"]();

    expect(created).toContainEqual({
      cls: ["airlock-version", "airlock-muted"],
      text: "Airlock 9.8.7",
    });
  });
});
