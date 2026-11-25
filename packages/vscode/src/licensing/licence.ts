import * as vscode from "vscode";
import { randomBytes } from "node:crypto";
import { CHECKOUT_URL, LICENSE_API, PRICE, PRODUCT_ID, REMINDER_DAYS } from "./config.js";
import { activateKey } from "./lemonSqueezy.js";

/** How the user said they use CodeStudy. Nothing is locked either way; commercial use asks for a licence. */
export type Use = "personal" | "commercial";

interface LicenceInfo {
  product: string;
  /** The key's last 4 characters, to recognise it. The key itself is in VS Code's secret storage. */
  keyHint: string;
  instanceId: string;
  activatedAt: string;
}

const KEYS = { use: "codestudy.licence.use", info: "codestudy.licence.info", installId: "codestudy.installId", reminded: "codestudy.licence.reminded" };
const SECRET = "codestudy.licence.key";

/**
 * Free for personal use, a one-time paid licence for commercial use. Choosing "personal" ends the matter. Choosing
 * "commercial" without a key shows a status bar item and, at most once a week, a reminder. Nothing is ever locked.
 */
export class Licensing implements vscode.Disposable {
  private readonly status = vscode.window.createStatusBarItem("codestudy.licence", vscode.StatusBarAlignment.Right, 10);
  private readonly disposables: vscode.Disposable[] = [this.status];

  constructor(private readonly context: vscode.ExtensionContext) {
    this.status.name = "CodeStudy Licence";
    this.status.command = "codestudy.licence.status";
    this.disposables.push(
      vscode.commands.registerCommand("codestudy.licence.chooseUse", () => this.askUse()),
      vscode.commands.registerCommand("codestudy.licence.enterKey", () => this.enterKey()),
      vscode.commands.registerCommand("codestudy.licence.buy", () => this.buy()),
      vscode.commands.registerCommand("codestudy.licence.status", () => this.showStatus()),
      vscode.commands.registerCommand("codestudy.licence.remove", () => this.removeKey()),
      // Hidden hooks for the integration tests.
      vscode.commands.registerCommand("codestudy._licence", () => ({ use: this.use, licensed: !!this.info, statusBar: this.status.text, info: this.info })),
      vscode.commands.registerCommand("codestudy._licenceSetUse", (use: Use) => this.setUse(use)),
      vscode.commands.registerCommand("codestudy._licenceEnterKey", (key: string) => this.activate(key)),
    );
    this.update();
  }

  private get use(): Use | undefined {
    return this.context.globalState.get<Use>(KEYS.use);
  }

  private get info(): LicenceInfo | undefined {
    return this.context.globalState.get<LicenceInfo>(KEYS.info);
  }

  /** On startup: ask once how CodeStudy is used; remind an unlicensed commercial user at most once a week. */
  greet() {
    if (!this.use) return void this.askUse();
    if (this.use === "commercial" && !this.info) {
      const last = this.context.globalState.get<number>(KEYS.reminded) ?? 0;
      if (Date.now() - last < REMINDER_DAYS * 86_400_000) return;
      void this.context.globalState.update(KEYS.reminded, Date.now());
      void this.offerLicence(`Using CodeStudy at work? A commercial licence is ${PRICE}, once, and keeps it developing.`);
    }
  }

  private async askUse() {
    const pick = await vscode.window.showInformationMessage(
      "Welcome to CodeStudy! Is it for personal or commercial use?",
      { detail: `Personal use is free. Commercial use (at a company, or for paid work) needs a one-time ${PRICE} licence.` },
      "Personal (free)",
      "Commercial",
    );
    if (pick === "Personal (free)") await this.setUse("personal");
    if (pick === "Commercial") {
      await this.setUse("commercial");
      if (!this.info) await this.offerLicence(`Thanks! A commercial licence is ${PRICE}, once.`);
    }
  }

  private async setUse(use: Use) {
    await this.context.globalState.update(KEYS.use, use);
    this.update();
  }

  private async offerLicence(message: string) {
    const pick = await vscode.window.showInformationMessage(message, `Buy Licence (${PRICE})`, "Enter Licence Key");
    if (pick === "Enter Licence Key") await this.enterKey();
    else if (pick) await this.buy();
  }

  private async buy() {
    if (!CHECKOUT_URL) {
      vscode.window.showInformationMessage("CodeStudy: the licence shop isn't open yet. Thanks for wanting to support it!");
      return;
    }
    await vscode.env.openExternal(vscode.Uri.parse(CHECKOUT_URL));
  }

  private async enterKey() {
    const key = await vscode.window.showInputBox({
      prompt: "Paste your CodeStudy licence key",
      placeHolder: "XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX",
      password: true,
      ignoreFocusOut: true,
    });
    if (key?.trim()) await this.activate(key.trim());
  }

  /** Checks the key once, online; afterwards CodeStudy works offline. Returns whether it was accepted. */
  private async activate(key: string): Promise<boolean> {
    let installId = this.context.globalState.get<string>(KEYS.installId);
    if (!installId) {
      installId = `codestudy-${randomBytes(6).toString("hex")}`; // anonymous: no machine or user name
      await this.context.globalState.update(KEYS.installId, installId);
    }
    const result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "CodeStudy: checking your licence key…" },
      () => activateKey(LICENSE_API, key, installId!, PRODUCT_ID),
    );
    if (!result.ok) {
      vscode.window.showErrorMessage(`CodeStudy: ${result.reason}`);
      return false;
    }
    await this.context.secrets.store(SECRET, key);
    const info: LicenceInfo = { product: result.product, keyHint: key.slice(-4), instanceId: result.instanceId, activatedAt: new Date().toISOString() };
    await this.context.globalState.update(KEYS.info, info);
    await this.setUse("commercial");
    vscode.window.showInformationMessage(`CodeStudy: licensed for commercial use${result.customer ? ` (${result.customer})` : ""}. Thank you!`);
    return true;
  }

  private async removeKey() {
    await this.context.secrets.delete(SECRET);
    await this.context.globalState.update(KEYS.info, undefined);
    this.update();
  }

  private async showStatus() {
    const info = this.info;
    const lines = info
      ? `Commercial licence: ${info.product}, key …${info.keyHint}, activated ${info.activatedAt.slice(0, 10)}.`
      : this.use === "personal"
        ? "Personal use: free."
        : this.use === "commercial"
          ? `Commercial use without a licence. A licence is ${PRICE}, once.`
          : "You haven't said yet whether you use CodeStudy for personal or commercial work.";
    const actions = info ? ["Change Use", "Remove Key"] : ["Change Use", "Enter Licence Key", `Buy Licence (${PRICE})`];
    const pick = await vscode.window.showInformationMessage(`CodeStudy: ${lines}`, ...actions);
    if (pick === "Change Use") await this.askUse();
    else if (pick === "Remove Key") await this.removeKey();
    else if (pick === "Enter Licence Key") await this.enterKey();
    else if (pick) await this.buy();
  }

  /** The status bar item shows only for commercial use without a licence. */
  private update() {
    if (this.use === "commercial" && !this.info) {
      this.status.text = "$(key) CodeStudy: unlicensed";
      this.status.tooltip = `Commercial use needs a ${PRICE} one-time licence. Click for options.`;
      this.status.show();
    } else {
      this.status.text = "";
      this.status.hide();
    }
  }

  dispose() {
    this.disposables.forEach((d) => d.dispose());
  }
}
