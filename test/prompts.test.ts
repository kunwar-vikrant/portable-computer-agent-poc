import assert from "node:assert/strict";
import test from "node:test";
import { decisionPrompt, verificationPrompt } from "../src/models/prompts.ts";
import type { ModelContext, StepRecord } from "../src/protocol.ts";

test("resumed planner receives a non-sensitive clarification response", () => {
  const observation = {
    id: "after-handoff",
    capturedAt: new Date(0).toISOString(),
    environment: { id: "browser", kind: "browser" as const, platform: "test" },
    capabilities: ["semantic_ui" as const],
    availableActions: ["request_user" as const, "finish" as const],
    visibleText: "Wikipedia",
  };
  const record: StepRecord = {
    step: 1,
    observation,
    decision: {
      action: {
        kind: "request_user",
        requestType: "clarification",
        prompt: "Which person?",
        completionCriteria: "The user names a person.",
        sensitive: false,
      },
      rationale: "The requested person is unspecified.",
      expectedOutcome: "The user names a person.",
      confidence: 1,
    },
    receipt: {
      id: "receipt",
      action: { kind: "request_user" },
      ok: true,
      startedAt: new Date(0).toISOString(),
      finishedAt: new Date(0).toISOString(),
      message: "User completed the requested step",
      data: { requestType: "clarification", response: "Grace Hopper" },
    },
    verification: { status: "in_progress", evidence: "Research has not started", confidence: 1 },
  };
  const context: ModelContext = {
    goal: "Research the person I have in mind",
    observation,
    history: [record],
  };

  const prompt = decisionPrompt(context);
  assert.match(prompt, /Runtime and user-provided context \(authoritative/);
  assert.match(prompt, /Grace Hopper/);
});

test("resumed planner receives completed sign-in state without sensitive data", () => {
  const observation = {
    id: "inventory",
    capturedAt: new Date(0).toISOString(),
    environment: { id: "browser", kind: "browser" as const, platform: "test" },
    capabilities: ["semantic_ui" as const],
    availableActions: ["request_user" as const, "activate" as const],
    url: "https://www.saucedemo.com/inventory.html",
    visibleText: "Products",
  };
  const record: StepRecord = {
    step: 1,
    observation,
    receipt: {
      id: "sign-in-receipt",
      action: { kind: "request_user", requestType: "sign_in" },
      ok: true,
      startedAt: new Date(0).toISOString(),
      finishedAt: new Date(0).toISOString(),
      message: "User completed the requested step",
      data: { requestType: "sign_in", completed: true },
    },
    verification: { status: "in_progress", evidence: "Shopping remains", confidence: 1 },
  };

  const prompt = decisionPrompt({
    goal: "Sign in, then add products",
    observation,
    history: [record],
  });

  assert.match(prompt, /Completed handoff: sign_in/);
  assert.match(prompt, /Do not request it again/);
  assert.doesNotMatch(prompt, /must-not-be-stored/);
});

test("planner receives native combobox selection as explicit state", () => {
  const observation = {
    id: "inventory",
    capturedAt: new Date(0).toISOString(),
    environment: { id: "browser", kind: "browser" as const, platform: "test" },
    capabilities: ["semantic_ui" as const],
    availableActions: ["set_value" as const, "activate" as const, "finish" as const],
    semanticTree:
      '- combobox "Product Sort":\n  - option "Name (A to Z)"\n  - option "Price (low to high)" [selected]',
  };

  const prompt = decisionPrompt({ goal: "Sort products low to high", observation, history: [] });
  assert.match(prompt, /"selectedOptions": \[\s*"Price \(low to high\)"/);
});

test("verifier receives successful prior actions after navigating to the final page", () => {
  const inventory = {
    id: "inventory",
    capturedAt: new Date(0).toISOString(),
    environment: { id: "browser", kind: "browser" as const, platform: "test" },
    capabilities: ["semantic_ui" as const],
    availableActions: ["set_value" as const, "activate" as const, "finish" as const],
    url: "https://shop.test/inventory",
  };
  const cart = {
    ...inventory,
    id: "cart",
    url: "https://shop.test/cart",
    visibleText: "Your Cart\nSauce Labs Onesie\n$7.99\nSauce Labs Bike Light\n$9.99",
  };
  const sortRecord: StepRecord = {
    step: 1,
    observation: inventory,
    decision: {
      action: {
        kind: "set_value",
        target: { role: "combobox", name: "Product Sort" },
        value: "Price (low to high)",
      },
      rationale: "Sort the products.",
      expectedOutcome: "Products are sorted.",
      confidence: 1,
    },
    receipt: {
      id: "sorted",
      action: { kind: "set_value" },
      ok: true,
      startedAt: new Date(0).toISOString(),
      finishedAt: new Date(0).toISOString(),
      message: "Executed set_value",
    },
    verification: {
      status: "in_progress",
      evidence: "Products are sorted by price from low to high.",
      confidence: 1,
    },
  };

  const prompt = verificationPrompt({
    goal: "Sort products, add two cheapest, and report them from the cart",
    observation: cart,
    history: [sortRecord],
  });

  assert.match(prompt, /Verified action ledger/);
  assert.match(prompt, /Products are sorted by price from low to high/);
  assert.match(prompt, /Do not require a prior page's control/);
});
