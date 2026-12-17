import "obsidian";

declare module "obsidian" {
  interface App {
    setting: { close(): void };
  }
}
