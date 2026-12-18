import { type App, Modal, Setting } from "obsidian";
import type { Assessment } from "../assess";
import { readyLabel } from "../readyLabel";
import type { Change } from "../themes";
import { renderPatch } from "./patch";

/**
 * Says why a theme update was held, and shows what it would change. If there
 * are files to install, offers to install exactly those anyway.
 */
export class ThemeHoldModal extends Modal {
  constructor(
    app: App,
    private name: string,
    private assessment: Assessment,
    private changes: Change[],
    private installAnyway: () => Promise<void>,
  ) {
    super(app);
    this.modalEl.addClass("airlock-hold");
  }

  override onOpen() {
    const { name, assessment } = this;
    const version = assessment.version ? ` ${assessment.version}` : "";
    this.setTitle(`Airlock held back ${name}${version}`);
    const list = this.contentEl.createEl("ul");
    for (const reason of assessment.reasons) {
      list.createEl("li", { text: reason });
    }
    if (assessment.status === "too-new" && assessment.readyAt) {
      this.contentEl.createEl("p", { text: readyLabel(assessment.readyAt) });
    }
    if (this.changes.length) {
      new Setting(this.contentEl).setName("Changes").setHeading();
    }
    for (const { name, patch, problem } of this.changes) {
      if (patch === null) {
        this.contentEl.createEl("p", {
          text: `${name}: could not show the changes (${problem ?? "unknown error"}).`,
        });
      } else if (!patch) {
        this.contentEl.createEl("p", { text: `${name} is unchanged.` });
      } else {
        this.contentEl.createEl("h4", { text: name });
        renderPatch(this.contentEl, patch);
      }
    }
    const setting = new Setting(this.contentEl).addButton((b) =>
      b.setButtonText("Cancel").onClick(() => this.close()),
    );
    if (assessment.files && assessment.status !== "incompatible") {
      setting.addButton((b) =>
        b
          .setButtonText("Install anyway")
          .setDestructive()
          .onClick(() => {
            this.close();
            void this.installAnyway();
          }),
      );
    }
  }

  override onClose() {
    this.contentEl.empty();
  }
}
