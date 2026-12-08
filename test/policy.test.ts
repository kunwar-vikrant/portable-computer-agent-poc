import assert from "node:assert/strict";
import test from "node:test";
import { SafetyPolicy } from "../src/policy.ts";
import type { Observation } from "../src/protocol.ts";

const observation: Observation = {
  id: "obs",
  capturedAt: new Date(0).toISOString(),
  environment: { id: "browser", kind: "browser", platform: "test" },
  capabilities: ["semantic_ui"],
  availableActions: ["activate", "navigate", "set_value", "finish"],
  url: "https://example.com",
};

test("policy requires approval for consequential controls", () => {
  const policy = new SafetyPolicy();
  const result = policy.evaluate(
    { kind: "activate", target: { role: "button", name: "Delete account" } },
    observation,
  );
  assert.equal(result.outcome, "needs_approval");
});

test("policy rejects navigation outside allowlisted origins", () => {
  const policy = new SafetyPolicy({ allowedOrigins: ["https://example.com"] });
  const result = policy.evaluate({ kind: "navigate", url: "https://other.example/path" }, observation);
  assert.equal(result.outcome, "deny");
});

test("policy permits safe semantic controls", () => {
  const policy = new SafetyPolicy();
  const result = policy.evaluate(
    { kind: "activate", target: { role: "button", name: "Increment" } },
    observation,
  );
  assert.equal(result.outcome, "allow");
});
