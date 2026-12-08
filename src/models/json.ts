import { assertAction } from "../protocol.ts";
import type { ActionKind, ModelContext, ModelDecision, Verification } from "../protocol.ts";

export function parseJsonObject<T>(text: string): T {
  const trimmed = text.trim();
  const withoutFence = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();

  try {
    return JSON.parse(withoutFence) as T;
  } catch {
    const start = withoutFence.indexOf("{");
    const end = withoutFence.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(withoutFence.slice(start, end + 1)) as T;
    }
    throw new Error(`Model did not return a JSON object: ${text.slice(0, 300)}`);
  }
}

export function clampConfidence(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(value);
  return Number.isFinite(numeric) ? Math.max(0, Math.min(1, numeric)) : 0;
}

export function normalizeModelVerification(value: Partial<Verification>): Verification {
  return {
    // Model-level verification is evidential, not an authority to declare an
    // unrecoverable runtime failure. Anything not visibly complete stays active.
    status: value.status === "complete" ? "complete" : "in_progress",
    evidence: typeof value.evidence === "string" ? value.evidence : "Goal is not yet visibly complete",
    confidence: clampConfidence(value.confidence),
  };
}

export function normalizeModelDecision(
  value: ModelDecision,
  availableActions: ActionKind[],
): ModelDecision {
  const action = { ...value.action } as ModelDecision["action"] & { kind: string };
  const originalKind = String(action.kind).toLowerCase().trim();
  const aliases: Record<string, ActionKind> = {
    click: action.target ? "activate" : "pointer_click",
    tap: action.target ? "activate" : "pointer_click",
    fill: "set_value",
    input: "set_value",
    key: "press_key",
    keypress: "press_key",
    sleep: "wait",
    done: "finish",
    complete: "finish",
    fail: "finish",
  };
  action.kind = aliases[originalKind] ?? originalKind;

  if (action.target) {
    const target = { ...action.target } as typeof action.target & { accessibleName?: unknown };
    if (!target.name && typeof target.accessibleName === "string") {
      target.name = target.accessibleName;
    }
    delete target.accessibleName;
    const combined = `${target.role ?? ""} ${target.name ?? ""}`;
    const describedControl = combined.match(
      /\b(button|link|searchbox|textbox|checkbox|radio|combobox|option|tab|menuitem|heading)\s+["']([^"']+)["']/i,
    );
    if (describedControl) {
      target.role = describedControl[1].toLowerCase();
      target.name = describedControl[2];
    }
    if (target.role === "semantic_ui") delete target.role;
    action.target = target;
  }

  const humanIntent = `${value.rationale ?? ""} ${value.expectedOutcome ?? ""}`;
  const explicitlyNeedsUser =
    /\b(?:ask(?:ing|ed)?|prompt(?:ing|ed)?|need(?:s|ed)?|requir(?:e|es|ed|ing))\b.{0,80}\buser\b|\buser\b.{0,80}\b(?:provide|specify|clarif|sign|log|authenticat|complete|choose)\b/is.test(
      humanIntent,
    );
  if (
    action.kind !== "request_user" &&
    availableActions.includes("request_user") &&
    explicitlyNeedsUser
  ) {
    const requestType = /\b(?:mfa|2fa|otp|one[- ]time)\b/i.test(humanIntent)
      ? "mfa"
      : /\bcaptcha\b/i.test(humanIntent)
        ? "captcha"
        : /\b(?:sign[ -]?in|log[ -]?in|authenticat)\b/i.test(humanIntent)
          ? "sign_in"
          : /\b(?:consent|permission|approve)\b/i.test(humanIntent)
            ? "consent"
            : /\b(?:manual|interact directly|take over)\b/i.test(humanIntent)
              ? "manual_step"
              : "clarification";
    action.kind = "request_user";
    action.requestType = requestType;
    action.prompt =
      requestType === "clarification"
        ? /which person/i.test(humanIntent)
          ? "Which person should I research?"
          : "Please provide the missing information needed to continue."
        : requestType === "sign_in"
          ? "Please sign in directly in the controlled browser, then return here."
          : `User action is required to continue: ${value.rationale}`;
    action.completionCriteria =
      requestType === "clarification"
        ? "The user provides the missing information."
        : "The requested user action is visibly complete in the controlled environment.";
    action.sensitive = requestType !== "clarification";
  }

  if (action.kind === "request_user") {
    const requestIntent = `${humanIntent} ${action.prompt ?? ""} ${action.completionCriteria ?? ""}`;
    if (/\b(?:mfa|2fa|otp|one[- ]time|verification code|authenticator code)\b/i.test(requestIntent)) {
      action.requestType = "mfa";
    } else if (/\bcaptcha\b|\bnot a robot\b|\bverify (?:that )?you(?:'re| are) human\b/i.test(requestIntent)) {
      action.requestType = "captcha";
    } else if (/\b(?:sign[ -]?in|log[ -]?in|authenticat)\b/i.test(requestIntent)) {
      action.requestType = "sign_in";
    } else if (/\b(?:consent|permission|approve|allow access)\b/i.test(requestIntent)) {
      action.requestType = "consent";
    }
    if (action.requestType) action.sensitive = action.requestType !== "clarification";
  }

  if (
    action.kind === "activate" &&
    /\badd(?:ing)?\b.{0,50}\b(?:to (?:the )?)?cart\b/i.test(humanIntent)
  ) {
    const currentName = action.target?.name ?? action.target?.text;
    const productHint =
      currentName && !/\badd(?:ing)?\b.{0,30}\bcart\b/i.test(currentName)
        ? currentName
        : action.target?.description;
    action.target = {
      ...action.target,
      role: "button",
      name: "Add to cart",
      ...(productHint ? { description: productHint } : {}),
    };
  }

  if (action.kind === "activate") {
    const sortIntent = humanIntent.match(
      /\bsort(?:ing)?(?:\s+the\s+(?:table|items|results))?\s+by\s+(.+?)(?:\s+(?:ascending|descending|asc|desc)\b|[.,]|$)/i,
    );
    if (sortIntent && action.target?.role === "row") {
      action.target = { role: "link", name: sortIntent[1].trim() };
    }
  }

  if (
    action.kind === "activate" &&
    (action.target?.role === "checkbox" || action.target?.role === "radio")
  ) {
    const controlIntent = humanIntent.match(/\b(remove|delete|hide|enable|disable)\b/i)?.[1];
    if (controlIntent) {
      action.target = {
        role: "button",
        name: controlIntent[0].toUpperCase() + controlIntent.slice(1).toLowerCase(),
      };
    }
  }

  if (action.kind === "type" && action.target && availableActions.includes("set_value")) {
    action.kind = "set_value";
    action.value ??= action.text;
  }
  if (action.kind === "set_value") action.value ??= action.text;
  if (action.kind === "press_key") action.key ??= action.text;
  if (action.kind === "switch_page" && action.pageIndex !== undefined) {
    const numericPageIndex = Number(action.pageIndex);
    if (Number.isInteger(numericPageIndex)) action.pageIndex = numericPageIndex;
  }
  if (action.kind === "activate" && !action.target && action.text) {
    action.target = { text: action.text };
  }
  if (action.kind === "finish") {
    action.status ??= originalKind === "fail" ? "failure" : "success";
    action.summary ??= value.expectedOutcome || value.rationale;
  }

  const normalized: ModelDecision = {
    ...value,
    action: action as ModelDecision["action"],
    confidence: clampConfidence(value.confidence),
  };
  assertAction(normalized.action, availableActions);
  return normalized;
}

export function repairDecisionFromContext(
  value: ModelDecision,
  context: ModelContext,
): ModelDecision | undefined {
  if (
    value.action.kind === "switch_page" &&
    !Number.isInteger(value.action.pageIndex) &&
    !value.action.target?.name &&
    !value.action.target?.text &&
    context.observation.availableActions.includes("switch_page")
  ) {
    const openPages = Array.isArray(context.observation.metadata?.openPages)
      ? context.observation.metadata.openPages.filter(
          (page): page is Record<string, unknown> => typeof page === "object" && page !== null,
        )
      : [];
    const active = openPages.find((page) => page.active === true);
    const activeIndex = typeof active?.index === "number" ? active.index : undefined;
    const destination =
      activeIndex !== undefined && activeIndex !== 0
        ? openPages.find((page) => page.index === 0)
        : openPages.find((page) => page.active !== true && typeof page.index === "number");
    if (typeof destination?.index !== "number") return undefined;
    return {
      ...value,
      action: { kind: "switch_page", pageIndex: destination.index },
      rationale: `Recovered incomplete page switching from authoritative open-page state. ${value.rationale}`,
      expectedOutcome: "The selected existing browser page becomes active.",
      confidence: Math.min(clampConfidence(value.confidence), 0.8),
    };
  }

  if (
    value.action.kind !== "navigate" ||
    value.action.url ||
    !context.observation.availableActions.includes("set_value")
  ) {
    return undefined;
  }
  const searchTarget = context.observation.semanticTree?.match(
    /\b(searchbox|textbox)\s+["']([^"']+)["']/i,
  );
  const clarification = [...context.history]
    .reverse()
    .map((record) => record.receipt?.data?.response)
    .find((response): response is string => typeof response === "string" && Boolean(response.trim()));
  if (!searchTarget || !clarification) return undefined;

  return {
    ...value,
    action: {
      kind: "set_value",
      target: { role: searchTarget[1].toLowerCase(), name: searchTarget[2] },
      value: clarification.trim(),
    },
    rationale: `Recovered invalid navigation by entering the user-provided query in the semantic search field. ${value.rationale}`,
    expectedOutcome: "The search field contains the user-provided query.",
    confidence: Math.min(clampConfidence(value.confidence), 0.75),
  };
}
