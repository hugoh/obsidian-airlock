import { type App, Modal, Setting } from "obsidian";
import type { Assessment } from "../assess";
import { readyLabel } from "../readyLabel";

/**
 * Says why a theme update was held. If there are files to install, offers to
 * install exactly those anyway.
 */
export class ThemeHoldModal extends Modal {
  constructor(
    app: App,
    private name: string,
    private assessment: Assessment,
    private installAnyway: () => Promise<void>,
  ) {
    super(app);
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
