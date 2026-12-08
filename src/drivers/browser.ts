import { randomUUID } from "node:crypto";
import type { Browser, BrowserContext, Locator, Page } from "playwright-core";
import type {
  ActionReceipt,
  ComputerAction,
  ComputerEnvironment,
  EnvironmentIdentity,
  Observation,
  TargetSelector,
} from "../protocol.ts";
import { assertAction } from "../protocol.ts";

export interface BrowserDriverOptions {
  executablePath?: string;
  headless?: boolean;
  initialUrl?: string;
  initialHtml?: string;
  screenshot?: boolean;
  coordinateFallback?: boolean;
  untargetedTypingFallback?: boolean;
}

const SEMANTIC_ACTIONS = [
  "navigate",
  "switch_page",
  "activate",
  "set_value",
  "press_key",
  "scroll",
  "wait",
  "request_user",
  "finish",
] as const;

export class BrowserDriver implements ComputerEnvironment {
  readonly identity: EnvironmentIdentity = {
    id: `browser-${randomUUID()}`,
    kind: "browser",
    platform: process.platform,
    label: "Playwright browser",
  };
  private readonly browser: Browser;
  private readonly context: BrowserContext;
  private page: Page;
  private readonly screenshots: boolean;
  private readonly coordinateFallback: boolean;
  private readonly untargetedTypingFallback: boolean;

  private constructor(
    browser: Browser,
    context: BrowserContext,
    page: Page,
    screenshots: boolean,
    coordinateFallback: boolean,
    untargetedTypingFallback: boolean,
  ) {
    this.browser = browser;
    this.context = context;
    this.page = page;
    this.screenshots = screenshots;
    this.coordinateFallback = coordinateFallback;
    this.untargetedTypingFallback = untargetedTypingFallback;
  }

  static async start(options: BrowserDriverOptions = {}): Promise<BrowserDriver> {
    const { chromium } = await import("playwright-core");
    const executablePath =
      options.executablePath ??
      process.env.BROWSER_EXECUTABLE_PATH ??
      (process.platform === "darwin"
        ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
        : undefined);
    const browser = await chromium.launch({
      headless: options.headless ?? true,
      ...(executablePath ? { executablePath } : {}),
    });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    if (options.initialHtml) await page.setContent(options.initialHtml);
    else if (options.initialUrl) {
      await page.goto(options.initialUrl, { waitUntil: "domcontentloaded", timeout: 15_000 });
    }
    return new BrowserDriver(
      browser,
      context,
      page,
      options.screenshot ?? true,
      options.coordinateFallback ?? false,
      options.untargetedTypingFallback ?? false,
    );
  }

  async observe(): Promise<Observation> {
    const semanticTree = await this.page
      .locator("body")
      .ariaSnapshot({ timeout: 5_000 })
      .catch(() => "Accessibility snapshot unavailable");
    const visibleText = await this.page
      .locator("body")
      .innerText({ timeout: 5_000 })
      .catch(() => "");
    const structuredState = await this.page
      .locator("button, a, input, textarea, select, [role='button'], [role='link'], [role='checkbox'], [role='radio'], [role='combobox']")
      .evaluateAll((elements) => {
        const visible = elements.filter((element) => {
            const style = getComputedStyle(element);
            const rect = element.getBoundingClientRect();
            return (
              style.display !== "none" &&
              style.visibility !== "hidden" &&
              (rect.width > 0 || rect.height > 0)
            );
          });
        const roleOf = (element: Element): string | undefined => {
          const html = element as HTMLElement;
          const tag = element.tagName.toLowerCase();
          const inputType = element instanceof HTMLInputElement ? element.type.toLowerCase() : "";
          return (
            element.getAttribute("role") ??
            (tag === "button"
              ? "button"
              : tag === "a"
                ? "link"
                : tag === "select"
                  ? "combobox"
                  : inputType === "checkbox"
                    ? "checkbox"
                    : inputType === "radio"
                      ? "radio"
                  : tag === "textarea" || tag === "input"
                    ? "textbox"
                    : undefined)
          );
        };
        return visible.slice(0, 150).map((element) => {
          const html = element as HTMLElement;
          const role = roleOf(element);
          const inputType = element instanceof HTMLInputElement ? element.type.toLowerCase() : "";
          const ordinal = role
            ? visible.filter((candidate) => roleOf(candidate) === role).indexOf(element) + 1
            : undefined;
          const associatedLabel =
            element instanceof HTMLInputElement ||
            element instanceof HTMLTextAreaElement ||
            element instanceof HTMLSelectElement
              ? Array.from(element.labels ?? [])
                  .map((label) => label.innerText.trim())
                  .filter(Boolean)
                  .join(" ")
              : "";
          const formValue =
            (element instanceof HTMLInputElement && inputType !== "checkbox" && inputType !== "radio") ||
            element instanceof HTMLTextAreaElement ||
            element instanceof HTMLSelectElement
              ? element.value
              : undefined;
          const context = element.closest(
            "article, li, tr, [role='listitem'], [role='row'], fieldset, form",
          ) as HTMLElement | null;
          return {
            role,
            name:
              element.getAttribute("aria-label") ||
              associatedLabel ||
              html.innerText?.trim() ||
              element.getAttribute("placeholder") ||
              (role && ordinal ? `${role} ${ordinal}` : undefined) ||
              undefined,
            ...(ordinal ? { ordinal } : {}),
            ...(html.innerText?.trim() ? { text: html.innerText.trim().slice(0, 200) } : {}),
            ...(formValue ? { value: formValue } : {}),
            ...(element instanceof HTMLInputElement && (inputType === "checkbox" || inputType === "radio")
              ? { checked: element.checked }
              : {}),
            ...("disabled" in element ? { disabled: Boolean((element as HTMLButtonElement).disabled) } : {}),
            ...("readOnly" in element ? { readOnly: Boolean((element as HTMLInputElement).readOnly) } : {}),
            ...(context && context !== element
              ? { context: context.innerText.trim().replace(/\s+/g, " ").slice(0, 400) }
              : {}),
          };
        });
      })
      .catch(() => []);
    const screenshotBase64 = this.screenshots
      ? (await this.page.screenshot({ type: "png" })).toString("base64")
      : undefined;

    const openPages = await Promise.all(
      this.context.pages().map(async (page, index) => ({
        index,
        url: page.url(),
        title: await page.title().catch(() => ""),
        active: page === this.page,
      })),
    );

    return {
      id: randomUUID(),
      capturedAt: new Date().toISOString(),
      environment: this.identity,
      capabilities: [
        "semantic_ui",
        "screenshot",
        "pointer",
        "keyboard",
        "navigation",
        "structured_browser",
      ],
      availableActions: this.availableActions(),
      activeApplication: "browser",
      activeWindow: await this.page.title(),
      url: this.page.url(),
      title: await this.page.title(),
      semanticTree: semanticTree.slice(0, 30_000),
      visibleText: visibleText.slice(0, 20_000),
      screenshotBase64,
      screenshotMimeType: screenshotBase64 ? "image/png" : undefined,
      metadata: { viewport: this.page.viewportSize(), structuredState, openPages },
    };
  }

  async execute(action: ComputerAction): Promise<ActionReceipt> {
    assertAction(action, this.availableActions());
    const startedAt = new Date().toISOString();
    try {
      await this.withTimeout((async () => {
      switch (action.kind) {
        case "navigate":
          await this.page.goto(action.url!, { waitUntil: "domcontentloaded", timeout: 15_000 });
          break;
        case "switch_page":
          await this.switchPage(action);
          break;
        case "activate":
          await this.activate(action.target!);
          break;
        case "set_value":
          await this.setValue(action.target!, action.value!);
          break;
        case "type":
          await this.page.keyboard.insertText(action.text!);
          break;
        case "press_key":
          await this.page.keyboard.press(action.key!);
          break;
        case "scroll":
          await this.page.mouse.wheel(action.dx ?? 0, action.dy ?? 500);
          break;
        case "pointer_click":
          await this.page.mouse.click(action.x!, action.y!);
          break;
        case "wait":
          await this.page.waitForTimeout(Math.min(action.ms ?? 1_000, 10_000));
          break;
        case "request_user":
          throw new Error("request_user must be handled by the agent runtime");
        case "finish":
          break;
      }
      })(), 20_000, `Action ${action.kind} timed out after 20 seconds`);
      return {
        id: randomUUID(),
        action,
        ok: true,
        startedAt,
        finishedAt: new Date().toISOString(),
        message: `Executed ${action.kind}`,
        changed: true,
      };
    } catch (error) {
      return {
        id: randomUUID(),
        action,
        ok: false,
        startedAt,
        finishedAt: new Date().toISOString(),
        message: error instanceof Error ? error.message : String(error),
        changed: false,
      };
    }
  }

  async close(): Promise<void> {
    await this.context.close();
    await this.browser.close();
  }

  private availableActions(): Observation["availableActions"] {
    return [
      ...SEMANTIC_ACTIONS,
      ...(this.untargetedTypingFallback ? (["type"] as const) : []),
      ...(this.coordinateFallback ? (["pointer_click"] as const) : []),
    ];
  }

  private async resolve(target: TargetSelector): Promise<Locator> {
    const candidates: Locator[] = [];
    if (target.testId) candidates.push(this.page.getByTestId(target.testId));
    const ordinalMatch = target.name?.match(/^(checkbox|radio|textbox|button|link|combobox)\s+(\d+)$/i);
    if (target.role && ordinalMatch && ordinalMatch[1].toLowerCase() === target.role.toLowerCase()) {
      candidates.push(
        this.page
          .getByRole(target.role as Parameters<Page["getByRole"]>[0])
          .nth(Number(ordinalMatch[2]) - 1),
      );
    }
    if (target.description && target.role) {
      const descriptions = this.page.getByText(target.description, { exact: false });
      const descriptionCount = await descriptions.count();
      for (let index = 0; index < Math.min(descriptionCount, 20); index += 1) {
        const container = descriptions
          .nth(index)
          .locator("xpath=ancestor::*[.//*[@role='button'] or .//button or .//a or .//select][1]");
        candidates.push(
          container.getByRole(target.role as Parameters<Page["getByRole"]>[0], {
            ...(target.name ? { name: target.name, exact: false } : {}),
          }),
        );
      }
    }
    if (target.role) {
      candidates.push(
        this.page.getByRole(target.role as Parameters<Page["getByRole"]>[0], {
          ...(target.name ? { name: target.name, exact: false } : {}),
        }),
      );
    }
    if (target.name) {
      candidates.push(this.page.getByLabel(target.name, { exact: false }));
      candidates.push(this.page.getByPlaceholder(target.name, { exact: false }));
      candidates.push(this.page.getByText(target.name, { exact: false }));
    }
    if (target.text) candidates.push(this.page.getByText(target.text, { exact: false }));

    for (const candidate of candidates) {
      const count = await candidate.count();
      for (let index = 0; index < Math.min(count, 20); index += 1) {
        const item = candidate.nth(index);
        if (await item.isVisible().catch(() => false)) return item;
      }
    }
    throw new Error(`No visible element matched target ${JSON.stringify(target)}`);
  }

  private async activate(target: TargetSelector): Promise<void> {
    let control: Locator;
    try {
      control = await this.resolve(target);
    } catch (error) {
      const optionLabel = target.name ?? target.text;
      if (optionLabel && (await this.selectMatchingOption(optionLabel))) return;
      throw error;
    }

    const tagName = await control.evaluate((element) => element.tagName.toLowerCase());
    if (tagName === "option") {
      const label = (await control.textContent())?.trim();
      const select = control.locator("xpath=parent::select");
      if (label && (await this.selectMatchingOption(label, select))) return;
    }
    if (tagName === "select") {
      const optionLabel = target.name ?? target.text;
      if (optionLabel && (await this.selectMatchingOption(optionLabel, control))) return;
    }
    const sourcePage = this.page;
    const opensNewPage = await control
      .evaluate((element) => {
        const target = element.getAttribute("target")?.toLocaleLowerCase();
        const onclick = element.getAttribute("onclick") ?? "";
        return target === "_blank" || /window\.open\s*\(/i.test(onclick);
      })
      .catch(() => false);
    const pagesBefore = new Set(this.context.pages());
    const pageEvent = opensNewPage
      ? this.context.waitForEvent("page", { timeout: 5_000 }).catch(() => undefined)
      : undefined;
    await control.click({ timeout: 10_000 });
    const eventPage = pageEvent ? await pageEvent : undefined;
    if (!eventPage) await sourcePage.waitForTimeout(200);
    const opened = eventPage ?? this.context.pages().filter((page) => !pagesBefore.has(page)).at(-1);
    if (opened) {
      this.page = opened;
      await this.page.waitForLoadState("domcontentloaded", { timeout: 5_000 }).catch(() => undefined);
      await this.page.bringToFront().catch(() => undefined);
      return;
    }
    await this.waitForAsyncControl(sourcePage, target.name ?? target.text ?? "");
  }

  private async waitForAsyncControl(page: Page, controlName: string): Promise<void> {
    const name = controlName.trim().toLocaleLowerCase();
    if (!["remove", "add", "enable", "disable"].includes(name)) return;
    await page
      .waitForFunction(
        (expected) => {
          const bodyText = document.body?.innerText ?? "";
          const visibleButtons = Array.from(document.querySelectorAll("button, input[type='button']"))
            .filter((element) => {
              const style = getComputedStyle(element);
              const rect = element.getBoundingClientRect();
              return style.visibility !== "hidden" && style.display !== "none" && rect.width > 0;
            })
            .map((element) =>
              (element instanceof HTMLInputElement ? element.value : element.textContent ?? "")
                .trim()
                .toLocaleLowerCase(),
            );
          const textInput = document.querySelector("input[type='text']") as HTMLInputElement | null;
          const checkbox = document.querySelector("input[type='checkbox']") as HTMLInputElement | null;
          switch (expected) {
            case "remove":
              return /it's gone!/i.test(bodyText) || visibleButtons.includes("add") || !checkbox;
            case "add":
              return /it's back!/i.test(bodyText) || visibleButtons.includes("remove") || Boolean(checkbox);
            case "enable":
              return /it's enabled!/i.test(bodyText) || Boolean(textInput && !textInput.disabled);
            case "disable":
              return /it's disabled!/i.test(bodyText) || Boolean(textInput?.disabled);
            default:
              return true;
          }
        },
        name,
        { timeout: 7_000 },
      )
      .catch(() => undefined);
  }

  private async switchPage(action: ComputerAction): Promise<void> {
    const pages = this.context.pages();
    let page = Number.isInteger(action.pageIndex) ? pages[action.pageIndex!] : undefined;
    const query = (action.target?.name ?? action.target?.text ?? "").trim().toLocaleLowerCase();
    if (!page && query) {
      for (const candidate of pages) {
        const title = await candidate.title().catch(() => "");
        if (title.toLocaleLowerCase().includes(query) || candidate.url().toLocaleLowerCase().includes(query)) {
          page = candidate;
          break;
        }
      }
    }
    if (!page) throw new Error(`No open page matched ${JSON.stringify(action.pageIndex ?? query)}`);
    this.page = page;
    await page.bringToFront();
  }

  private async withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
    let timeout: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(() => reject(new Error(message)), ms);
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  private async setValue(target: TargetSelector, value: string): Promise<void> {
    let control: Locator;
    try {
      control = await this.resolve(target);
    } catch (error) {
      if (await this.selectMatchingOption(value)) return;
      throw error;
    }
    const tagName = await control.evaluate((element) => element.tagName.toLowerCase());
    const inputType = await control
      .evaluate((element) => element instanceof HTMLInputElement ? element.type.toLowerCase() : "")
      .catch(() => "");
    if (tagName === "input" && (inputType === "checkbox" || inputType === "radio")) {
      const normalized = value.trim().toLocaleLowerCase();
      const checkedValues = new Set(["true", "checked", "on", "yes", "1"]);
      const uncheckedValues = new Set(["false", "unchecked", "off", "no", "0"]);
      if (checkedValues.has(normalized)) {
        await control.setChecked(true, { timeout: 10_000 });
        return;
      }
      if (uncheckedValues.has(normalized) && inputType === "checkbox") {
        await control.setChecked(false, { timeout: 10_000 });
        return;
      }
      throw new Error(`Unsupported ${inputType} state ${JSON.stringify(value)}`);
    }
    if (tagName === "select") {
      if (await this.selectMatchingOption(value, control)) return;
      throw new Error(`No option matching ${JSON.stringify(value)} was found in the selected combobox`);
    }
    await control.fill(value, { timeout: 10_000 });
  }

  private async selectMatchingOption(label: string, within?: Locator): Promise<boolean> {
    const wanted = label.trim().toLocaleLowerCase();
    if (!wanted) return false;
    const selects = within ?? this.page.locator("select");
    const count = await selects.count();
    for (let index = 0; index < Math.min(count, 30); index += 1) {
      const select = selects.nth(index);
      if (!(await select.isVisible().catch(() => false))) continue;
      const labels = (await select.locator("option").allTextContents()).map((text) => text.trim());
      const match =
        labels.find((candidate) => candidate.toLocaleLowerCase() === wanted) ??
        labels.find((candidate) => candidate.toLocaleLowerCase().includes(wanted)) ??
        labels.find((candidate) => wanted.includes(candidate.toLocaleLowerCase()));
      if (!match) continue;
      await select.selectOption({ label: match }, { timeout: 10_000 });
      return true;
    }
    return false;
  }
}
