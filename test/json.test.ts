import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeModelDecision,
  normalizeModelVerification,
  parseJsonObject,
  repairDecisionFromContext,
} from "../src/models/json.ts";

test("extracts JSON from fenced model output", () => {
  assert.deepEqual(parseJsonObject("```json\n{\"ok\":true}\n```"), { ok: true });
});

test("extracts a JSON object surrounded by incidental text", () => {
  assert.deepEqual(parseJsonObject("Result: {\"ok\":true} done"), { ok: true });
});

test("normalizes a model's recoverable failed verdict to in_progress", () => {
  assert.deepEqual(
    normalizeModelVerification({
      status: "failed",
      evidence: "The desired article is not open yet.",
      confidence: 1,
    }),
    {
      status: "in_progress",
      evidence: "The desired article is not open yet.",
      confidence: 1,
    },
  );
});

test("canonicalizes click with a semantic target to activate", () => {
  const decision = normalizeModelDecision(
    {
      action: {
        kind: "click" as "activate",
        target: { role: "button", name: "Search" },
      },
      rationale: "Search for the article.",
      expectedOutcome: "Search results appear.",
      confidence: 0.9,
    },
    ["activate", "set_value", "finish"],
  );
  assert.equal(decision.action.kind, "activate");
});

test("canonicalizes targeted type to set_value when raw typing is unavailable", () => {
  const decision = normalizeModelDecision(
    {
      action: {
        kind: "type",
        target: { role: "searchbox", name: "Search" },
        text: "Ada Lovelace",
      },
      rationale: "Enter the query.",
      expectedOutcome: "The search field contains the query.",
      confidence: 0.9,
    },
    ["activate", "set_value", "finish"],
  );
  assert.equal(decision.action.kind, "set_value");
  assert.equal(decision.action.value, "Ada Lovelace");
});

test("aligns explicit ask-user intent with request_user", () => {
  const decision = normalizeModelDecision(
    {
      action: { kind: "activate", target: { role: "button", name: "Search" } },
      rationale: "I need to ask the user which person they mean before proceeding.",
      expectedOutcome: "The user specifies the historical figure.",
      confidence: 1,
    },
    ["activate", "request_user", "finish"],
  );
  assert.equal(decision.action.kind, "request_user");
  assert.equal(decision.action.requestType, "clarification");
  assert.equal(decision.action.prompt, "Which person should I research?");
  assert.equal(decision.action.sensitive, false);
});

test("converts an attempted login click into a private sign-in handoff", () => {
  const decision = normalizeModelDecision(
    {
      action: { kind: "activate", target: { role: "button", name: "Login" } },
      rationale: "The user needs to log in by clicking the Login button.",
      expectedOutcome: "The user logs in with their private credentials.",
      confidence: 1,
    },
    ["activate", "request_user", "finish"],
  );

  assert.equal(decision.action.kind, "request_user");
  assert.equal(decision.action.requestType, "sign_in");
  assert.equal(decision.action.sensitive, true);
});

test("canonicalizes a mislabeled manual sign-in handoff", () => {
  const decision = normalizeModelDecision(
    {
      action: {
        kind: "request_user",
        requestType: "manual_step",
        prompt: "Please sign in directly in the browser.",
        completionCriteria: "The user has signed in.",
        sensitive: false,
      },
      rationale: "The user must complete sign-in privately.",
      expectedOutcome: "The account is authenticated.",
      confidence: 1,
    },
    ["request_user", "finish"],
  );

  assert.equal(decision.action.requestType, "sign_in");
  assert.equal(decision.action.sensitive, true);
});

test("grounds add-to-cart intent to a button within the named product", () => {
  const decision = normalizeModelDecision(
    {
      action: { kind: "activate", target: { role: "link", name: "Sauce Labs Onesie" } },
      rationale: "Add the Sauce Labs Onesie to the cart.",
      expectedOutcome: "The Onesie is added to the cart.",
      confidence: 1,
    },
    ["activate", "finish"],
  );

  assert.deepEqual(decision.action.target, {
    role: "button",
    name: "Add to cart",
    description: "Sauce Labs Onesie",
  });
});

test("aligns remove intent with the Remove button instead of a nearby checkbox", () => {
  const decision = normalizeModelDecision(
    {
      action: { kind: "activate", target: { role: "checkbox", name: "checkbox 1" } },
      rationale: "Click this to remove the checkbox control.",
      expectedOutcome: "The checkbox is removed from the page.",
      confidence: 1,
    },
    ["activate", "finish"],
  );
  assert.deepEqual(decision.action.target, { role: "button", name: "Remove" });
});

test("aligns sort intent with the column header instead of a data row", () => {
  const decision = normalizeModelDecision(
    {
      action: {
        kind: "activate",
        target: { role: "row", name: "Bach Frank $51 edit delete" },
      },
      rationale: "Sort by Due ascending exactly once.",
      expectedOutcome: "The table is sorted by Due.",
      confidence: 1,
    },
    ["activate", "finish"],
  );
  assert.deepEqual(decision.action.target, { role: "link", name: "Due" });
});

test("normalizes an accessibility description embedded in target fields", () => {
  const decision = normalizeModelDecision(
    {
      action: {
        kind: "activate",
        target: { role: "semantic_ui", name: 'searchbox "Search Wikipedia"' },
      },
      rationale: "Use the search field.",
      expectedOutcome: "The search field is focused.",
      confidence: 1,
    },
    ["activate", "finish"],
  );
  assert.deepEqual(decision.action.target, { role: "searchbox", name: "Search Wikipedia" });
});

test("normalizes accessibleName emitted by a model to target name", () => {
  const decision = normalizeModelDecision(
    {
      action: {
        kind: "activate",
        target: { role: "button", accessibleName: "Add to cart" } as never,
      },
      rationale: "Activate the control.",
      expectedOutcome: "The control activates.",
      confidence: 1,
    },
    ["activate", "finish"],
  );
  assert.deepEqual(decision.action.target, { role: "button", name: "Add to cart" });
});

test("repairs missing navigation URL with semantic search and user clarification", () => {
  const repaired = repairDecisionFromContext(
    {
      action: { kind: "navigate" },
      rationale: "Navigate to Nikola Tesla.",
      expectedOutcome: "The article opens.",
      confidence: 1,
    },
    {
      goal: "Research the selected person",
      observation: {
        id: "obs",
        capturedAt: new Date(0).toISOString(),
        environment: { id: "browser", kind: "browser", platform: "test" },
        capabilities: ["semantic_ui"],
        availableActions: ["navigate", "set_value", "finish"],
        semanticTree: '- searchbox "Search Wikipedia"',
      },
      history: [
        {
          step: 1,
          observation: {
            id: "before",
            capturedAt: new Date(0).toISOString(),
            environment: { id: "browser", kind: "browser", platform: "test" },
            capabilities: ["semantic_ui"],
            availableActions: ["request_user", "finish"],
          },
          receipt: {
            id: "receipt",
            action: { kind: "request_user" },
            ok: true,
            startedAt: new Date(0).toISOString(),
            finishedAt: new Date(0).toISOString(),
            message: "Clarified",
            data: { requestType: "clarification", response: "Nikola Tesla" },
          },
          verification: { status: "in_progress", evidence: "Research remains", confidence: 1 },
        },
      ],
    },
  );
  assert.deepEqual(repaired?.action, {
    kind: "set_value",
    target: { role: "searchbox", name: "Search Wikipedia" },
    value: "Nikola Tesla",
  });
});

test("repairs incomplete switch_page using authoritative open-page state", () => {
  const repaired = repairDecisionFromContext(
    {
      action: { kind: "switch_page" },
      rationale: "Return to the original page.",
      expectedOutcome: "The original page is active.",
      confidence: 1,
    },
    {
      goal: "Return to the original page",
      observation: {
        id: "popup",
        capturedAt: new Date(0).toISOString(),
        environment: { id: "browser", kind: "browser", platform: "test" },
        capabilities: ["structured_browser"],
        availableActions: ["switch_page", "finish"],
        metadata: {
          openPages: [
            { index: 0, title: "Original", url: "https://example.test", active: false },
            { index: 1, title: "Popup", url: "https://example.test/popup", active: true },
          ],
        },
      },
      history: [],
    },
  );
  assert.deepEqual(repaired?.action, { kind: "switch_page", pageIndex: 0 });
});
