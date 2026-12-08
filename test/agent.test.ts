import assert from "node:assert/strict";
import test from "node:test";
import {
  candidateSignalsFailure,
  ComputerAgent,
  dynamicControlsVerification,
  mandatoryActionVerification,
  observationsDiffer,
  popupWorkflowVerification,
  revealedTextVerification,
  structuredControlVerification,
} from "../src/agent.ts";
import { CounterMockDriver } from "../src/drivers/mock.ts";
import type {
  ActionReceipt,
  ComputerAction,
  ComputerEnvironment,
  ComputerModel,
  EnvironmentIdentity,
  ModelContext,
  ModelDecision,
  Observation,
  StepRecord,
  Verification,
} from "../src/protocol.ts";

class CounterModel implements ComputerModel {
  readonly name = "deterministic-counter-model";

  async decide(_context: ModelContext): Promise<ModelDecision> {
    return {
      action: { kind: "activate", target: { role: "button", name: "Increment" } },
      rationale: "The increment button changes the counter.",
      expectedOutcome: "The counter reads 1.",
      confidence: 1,
    };
  }

  async verify(context: ModelContext): Promise<Verification> {
    const complete = context.observation.visibleText === "Count: 1";
    return {
      status: complete ? "complete" : "in_progress",
      evidence: context.observation.visibleText ?? "No counter text",
      confidence: 1,
    };
  }
}

test("agent completes a goal through the portable driver protocol", async () => {
  const driver = new CounterMockDriver();
  const agent = new ComputerAgent(new CounterModel(), driver, { maxSteps: 2 });
  const result = await agent.run("Make the counter equal 1");
  assert.equal(result.status, "success");
  assert.equal(driver.count, 1);
  assert.equal(result.history.length, 1);
  assert.equal(result.history[0].receipt?.ok, true);
});

class AuthenticationDriver implements ComputerEnvironment {
  readonly identity: EnvironmentIdentity = {
    id: "authentication-test",
    kind: "browser",
    platform: "portable",
  };
  signedIn = false;

  async observe(): Promise<Observation> {
    return {
      id: crypto.randomUUID(),
      capturedAt: new Date().toISOString(),
      environment: this.identity,
      capabilities: ["semantic_ui"],
      availableActions: ["request_user", "finish"],
      visibleText: this.signedIn ? "Signed in as test user" : "Sign in required",
      semanticTree: this.signedIn ? '- text "Signed in as test user"' : '- heading "Sign in required"',
    };
  }

  async execute(_action: ComputerAction): Promise<ActionReceipt> {
    throw new Error("The runtime must handle request_user without sending it to the driver");
  }

  async close(): Promise<void> {}
}

class AuthenticationModel implements ComputerModel {
  readonly name = "authentication-model";

  async decide(_context: ModelContext): Promise<ModelDecision> {
    return {
      action: {
        kind: "request_user",
        requestType: "sign_in",
        prompt: "Sign in directly in the controlled browser.",
        completionCriteria: "The page displays the signed-in account.",
        sensitive: true,
      },
      rationale: "Authentication requires private user interaction.",
      expectedOutcome: "The page displays a signed-in session.",
      confidence: 1,
    };
  }

  async verify(context: ModelContext): Promise<Verification> {
    const complete = context.observation.visibleText?.startsWith("Signed in") ?? false;
    return {
      status: complete ? "complete" : "in_progress",
      evidence: context.observation.visibleText ?? "No authentication state",
      confidence: 1,
    };
  }
}

test("agent pauses for private sign-in, resumes, and does not retain secrets", async () => {
  const driver = new AuthenticationDriver();
  let requests = 0;
  const agent = new ComputerAgent(new AuthenticationModel(), driver, {
    requestUser: async (request) => {
      requests += 1;
      assert.equal(request.requestType, "sign_in");
      driver.signedIn = true;
      return { status: "completed", response: "must-not-be-stored" };
    },
  });

  const result = await agent.run("Open my authenticated account");
  assert.equal(result.status, "success");
  assert.equal(requests, 1);
  assert.equal(result.history[0].receipt?.data?.requestType, "sign_in");
  assert.equal(result.history[0].receipt?.data?.completed, true);
  assert.equal(result.history[0].receipt?.data?.response, undefined);
});

class RepeatingSignInModel extends AuthenticationModel {
  override async verify(_context: ModelContext): Promise<Verification> {
    return { status: "in_progress", evidence: "Shopping remains to be done", confidence: 1 };
  }
}

test("agent does not repeat a completed sign-in handoff on an authenticated page", async () => {
  const driver = new AuthenticationDriver();
  let requests = 0;
  const result = await new ComputerAgent(new RepeatingSignInModel(), driver, {
    maxSteps: 2,
    requestUser: async () => {
      requests += 1;
      driver.signedIn = true;
      return { status: "completed", response: "must-not-be-stored" };
    },
  }).run("Sign in, then continue shopping");

  assert.equal(result.status, "max_steps");
  assert.equal(requests, 1);
  assert.match(result.history[1].policy?.reason ?? "", /already completed it/);
  assert.equal(result.history[0].receipt?.data?.response, undefined);
});

class PrematureFinishModel implements ComputerModel {
  readonly name = "premature-finish-model";

  async decide(_context: ModelContext): Promise<ModelDecision> {
    return {
      action: { kind: "finish", status: "success", summary: "I will do the work next." },
      rationale: "I will now perform the requested research.",
      expectedOutcome: "The research will be completed.",
      confidence: 1,
    };
  }

  async verify(_context: ModelContext): Promise<Verification> {
    return { status: "in_progress", evidence: "The requested facts are not present", confidence: 1 };
  }
}

test("agent rejects premature model-declared success", async () => {
  const driver = new CounterMockDriver();
  const result = await new ComputerAgent(new PrematureFinishModel(), driver, { maxSteps: 2 }).run(
    "Perform unfinished research",
  );
  assert.equal(result.status, "failure");
  assert.equal(result.history.length, 2);
  assert.match(result.history[0].policy?.reason ?? "", /do not verify/);
});

class CandidateAwareModel implements ComputerModel {
  readonly name = "candidate-aware-model";

  async decide(): Promise<ModelDecision> {
    return {
      action: {
        kind: "finish",
        status: "success",
        summary: "Jason Doe owes $100 and Frank Bach owes $51, for a total of $151.",
      },
      rationale: "The visible table contains both requested rows.",
      expectedOutcome: "The answer is returned to the user.",
      confidence: 1,
    };
  }

  async verify(context: ModelContext): Promise<Verification> {
    const candidateIsVisibleToVerifier = context.goal.includes("Candidate final answer");
    return {
      status: candidateIsVisibleToVerifier ? "complete" : "in_progress",
      evidence: candidateIsVisibleToVerifier ? "The table and candidate answer agree." : "The answer must be returned.",
      confidence: 1,
    };
  }
}

test("agent adjudicates a proposed informational answer instead of rejecting it blindly", async () => {
  const result = await new ComputerAgent(new CandidateAwareModel(), new CounterMockDriver(), {
    maxSteps: 3,
  }).run("Report the two balances and their total");
  assert.equal(result.status, "success");
  assert.equal(result.history.length, 1);
  assert.match(result.summary, /\$151/);
});

class ContradictoryCandidateModel implements ComputerModel {
  readonly name = "contradictory-candidate-model";

  async decide(): Promise<ModelDecision> {
    return {
      action: {
        kind: "finish",
        status: "success",
        summary: "Hello World! is visible, but the expected dynamically loaded text is not visible.",
      },
      rationale: "Finish with the visible text.",
      expectedOutcome: "The result is reported.",
      confidence: 1,
    };
  }

  async verify(context: ModelContext): Promise<Verification> {
    return {
      status: context.goal.includes("Candidate final answer") ? "complete" : "in_progress",
      evidence: "A permissive model verifier would approve this candidate.",
      confidence: 1,
    };
  }
}

test("agent rejects a success summary that self-reports missing required evidence", async () => {
  const result = await new ComputerAgent(
    new ContradictoryCandidateModel(),
    new CounterMockDriver(),
    { maxSteps: 3 },
  ).run("Report the dynamically loaded text");
  assert.equal(result.status, "failure");
  assert.equal(result.history.length, 2);
  assert.match(result.history[0].policy?.reason ?? "", /candidate self-reports failure/);
});

class ClarificationModel implements ComputerModel {
  readonly name = "clarification-model";

  async decide(_context: ModelContext): Promise<ModelDecision> {
    return {
      action: {
        kind: "request_user",
        requestType: "clarification",
        prompt: "Which person?",
        completionCriteria: "The user names a person.",
        // Simulate a small model incorrectly marking clarification sensitive.
        sensitive: true,
      },
      rationale: "A name is required.",
      expectedOutcome: "The user provides a name.",
      confidence: 1,
    };
  }

  async verify(context: ModelContext): Promise<Verification> {
    const answer = context.history.at(-1)?.receipt?.data?.response;
    const answerIsInGoal = typeof answer === "string" && context.goal.includes(answer);
    return {
      status: answer && answerIsInGoal ? "complete" : "in_progress",
      evidence: answer && answerIsInGoal ? `Received ${answer}` : "No name provided",
      confidence: 1,
    };
  }
}

test("clarification propagates even when the model incorrectly marks it sensitive", async () => {
  const driver = new CounterMockDriver();
  const result = await new ComputerAgent(new ClarificationModel(), driver, {
    maxSteps: 2,
    requestUser: async () => ({ status: "completed", response: "Nikola Tesla" }),
  }).run("Ask which person");
  assert.equal(result.status, "success");
  assert.equal(result.summary, "Received Nikola Tesla");
  assert.equal(result.history[0].receipt?.data?.response, "Nikola Tesla");
});

class RepeatingClarificationModel extends ClarificationModel {
  override async verify(_context: ModelContext): Promise<Verification> {
    return { status: "in_progress", evidence: "More work remains", confidence: 1 };
  }
}

test("agent does not ask the same clarification twice", async () => {
  const driver = new CounterMockDriver();
  let requests = 0;
  const result = await new ComputerAgent(new RepeatingClarificationModel(), driver, {
    maxSteps: 2,
    requestUser: async () => {
      requests += 1;
      return { status: "completed", response: "Nikola Tesla" };
    },
  }).run("Ask which person");
  assert.equal(result.status, "max_steps");
  assert.equal(requests, 1);
  assert.match(result.history[1].policy?.reason ?? "", /already answered: Nikola Tesla/);
});

class RepeatingFailedActionModel implements ComputerModel {
  readonly name = "repeating-failed-action-model";

  async decide(_context: ModelContext): Promise<ModelDecision> {
    return {
      action: {
        kind: "activate",
        target: { role: "combobox", name: "Price (low to high)" },
      },
      rationale: "Retry the same unavailable sorting target.",
      expectedOutcome: "Products become sorted.",
      confidence: 1,
    };
  }

  async verify(_context: ModelContext): Promise<Verification> {
    return { status: "in_progress", evidence: "Products are not sorted", confidence: 1 };
  }
}

test("agent stops after two identical failed actions instead of looping", async () => {
  const driver = new CounterMockDriver();
  const result = await new ComputerAgent(new RepeatingFailedActionModel(), driver, {
    maxSteps: 20,
  }).run("Sort products");

  assert.equal(result.status, "failure");
  assert.equal(result.history.length, 3);
  assert.match(result.summary, /after 2 identical failures or no-ops/);
});

class NoOpDriver implements ComputerEnvironment {
  readonly identity: EnvironmentIdentity = { id: "no-op", kind: "mock", platform: "portable" };

  async observe(): Promise<Observation> {
    return {
      id: crypto.randomUUID(),
      capturedAt: new Date().toISOString(),
      environment: this.identity,
      capabilities: ["semantic_ui"],
      availableActions: ["activate", "finish"],
      url: "https://example.test/unchanged",
      visibleText: "Checkbox remains checked",
      semanticTree: '- checkbox "checkbox 2" [checked]',
    };
  }

  async execute(action: ComputerAction): Promise<ActionReceipt> {
    const now = new Date().toISOString();
    return {
      id: crypto.randomUUID(),
      action,
      ok: true,
      startedAt: now,
      finishedAt: now,
      message: "Click dispatched",
      changed: true,
    };
  }

  async close(): Promise<void> {}
}

test("agent detects driver-reported success that produced no observable change", async () => {
  const result = await new ComputerAgent(new RepeatingFailedActionModel(), new NoOpDriver(), {
    maxSteps: 10,
  }).run("Change the checkbox state");
  assert.equal(result.status, "failure");
  assert.equal(result.history[0].receipt?.ok, true);
  assert.equal(result.history[0].receipt?.changed, false);
  assert.match(result.history[0].receipt?.message ?? "", /no observable state change/);
  assert.equal(result.history.length, 3);
});

test("observation diff ignores capture identity but detects control-state changes", () => {
  const base: Observation = {
    id: "one",
    capturedAt: new Date(0).toISOString(),
    environment: { id: "test", kind: "mock", platform: "portable" },
    capabilities: ["semantic_ui"],
    availableActions: ["activate"],
    visibleText: "Controls",
    metadata: { structuredState: [{ role: "checkbox", name: "checkbox 1", checked: false }] },
  };
  assert.equal(observationsDiffer(base, { ...base, id: "two", capturedAt: new Date(1).toISOString() }), false);
  assert.equal(
    observationsDiffer(base, {
      ...base,
      metadata: { structuredState: [{ role: "checkbox", name: "checkbox 1", checked: true }] },
    }),
    true,
  );
});

test("runtime verifies explicit checkbox end states without trusting a contradictory VLM verdict", () => {
  const observation: Observation = {
    id: "checkboxes",
    capturedAt: new Date(0).toISOString(),
    environment: { id: "browser", kind: "browser", platform: "portable" },
    capabilities: ["semantic_ui"],
    availableActions: ["activate", "finish"],
    metadata: {
      structuredState: [
        { role: "checkbox", name: "checkbox 1", checked: true },
        { role: "checkbox", name: "checkbox 2", checked: false },
      ],
    },
  };
  const verification = structuredControlVerification(
    "Make checkbox 1 checked and checkbox 2 unchecked, then report the clicks.",
    observation,
    [],
  );
  assert.equal(verification?.status, "complete");
  assert.match(verification?.evidence ?? "", /checkbox 2 is unchecked/);
});

test("recognized unsatisfied checkbox state overrides a false model-complete verdict", async () => {
  class FalseCompleteModel implements ComputerModel {
    readonly name = "false-complete";
    async verify(): Promise<Verification> {
      return { status: "complete", evidence: "Incorrect model claim", confidence: 1 };
    }
    async decide(): Promise<ModelDecision> {
      return {
        action: { kind: "finish", status: "failure", summary: "Deterministic state remains incomplete." },
        rationale: "Stop the test.",
        expectedOutcome: "The false success is not accepted.",
        confidence: 1,
      };
    }
  }
  const result = await new ComputerAgent(new FalseCompleteModel(), new CounterMockDriver(), {
    maxSteps: 1,
  }).run("Make checkbox 1 checked and checkbox 2 unchecked");
  assert.equal(result.status, "failure");
  assert.notEqual(result.summary, "Incorrect model claim");
});

test("mandatory action ledger blocks completion until fill, select, and submit receipts exist", () => {
  const observation: Observation = {
    id: "form",
    capturedAt: new Date(0).toISOString(),
    environment: { id: "browser", kind: "browser", platform: "test" },
    capabilities: ["semantic_ui"],
    availableActions: ["set_value", "activate", "finish"],
  };
  const record = (step: number, action: ComputerAction): StepRecord => ({
    step,
    observation,
    receipt: {
      id: `receipt-${step}`,
      action,
      ok: true,
      startedAt: new Date(0).toISOString(),
      finishedAt: new Date(0).toISOString(),
      message: "Executed",
      changed: true,
    },
    verification: { status: "in_progress", evidence: "More remains", confidence: 1 },
  });
  const goal = "Fill Text input with Portable agent. Select Two from Dropdown (select). Submit the form.";
  const filled = [
    record(1, {
      kind: "set_value",
      target: { role: "textbox", name: "Text input" },
      value: "Portable agent",
    }),
  ];
  assert.match(mandatoryActionVerification(goal, filled)?.evidence ?? "", /select Two/);
  const selected = [
    ...filled,
    record(2, {
      kind: "set_value",
      target: { role: "combobox", name: "Dropdown (select)" },
      value: "Two",
    }),
  ];
  assert.match(mandatoryActionVerification(goal, selected)?.evidence ?? "", /submit the form/);
  assert.equal(
    mandatoryActionVerification(goal, [
      ...selected,
      record(3, { kind: "activate", target: { role: "button", name: "Submit" } }),
    ]),
    undefined,
  );
});

test("mandatory ledger requires an exactly-once sort receipt", () => {
  const verification = mandatoryActionVerification(
    "Sort by Due ascending exactly once. Then report the total.",
    [],
  );
  assert.equal(verification?.status, "in_progress");
  assert.match(verification?.evidence ?? "", /Due column-header control/);
});

test("runtime extracts newly revealed text from before and after observations", () => {
  const before: Observation = {
    id: "before-load",
    capturedAt: new Date(0).toISOString(),
    environment: { id: "browser", kind: "browser", platform: "portable" },
    capabilities: ["semantic_ui"],
    availableActions: ["activate", "wait", "finish"],
    visibleText: "Dynamically Loaded Page Elements\nExample 2\nStart\nPowered by Example",
  };
  const after: Observation = {
    ...before,
    id: "after-load",
    capturedAt: new Date(1).toISOString(),
    visibleText: "Dynamically Loaded Page Elements\nExample 2\nHello World!\nPowered by Example",
  };
  const history = [
    {
      step: 1,
      observation: before,
      receipt: {
        id: "start-receipt",
        action: { kind: "activate" as const, target: { role: "button", name: "Start" } },
        ok: true,
        startedAt: new Date(0).toISOString(),
        finishedAt: new Date(0).toISOString(),
        message: "Started",
        changed: true,
      },
      verification: { status: "in_progress" as const, evidence: "Loading...", confidence: 1 },
    },
  ];
  const verification = revealedTextVerification(
    "Wait for the dynamic loading to finish and report the revealed text.",
    after,
    history,
  );
  assert.equal(verification?.status, "complete");
  assert.equal(verification?.evidence, "The loading finished and revealed: Hello World!");
});

test("runtime verifies async remove/enable workflow from state and historical messages", () => {
  const observation: Observation = {
    id: "dynamic-controls",
    capturedAt: new Date(2).toISOString(),
    environment: { id: "browser", kind: "browser", platform: "test" },
    capabilities: ["semantic_ui"],
    availableActions: ["activate", "set_value", "finish"],
    visibleText: "Disable\nIt's enabled!",
    metadata: {
      structuredState: [
        { role: "textbox", name: "textbox 1", value: "Portable agent", disabled: false },
        { role: "button", name: "Disable" },
      ],
    },
  };
  const makeRecord = (step: number, name: string, postText: string): StepRecord => ({
    step,
    observation,
    receipt: {
      id: `receipt-${step}`,
      action: { kind: "activate", target: { role: "button", name } },
      ok: true,
      startedAt: new Date(step).toISOString(),
      finishedAt: new Date(step).toISOString(),
      message: "Executed",
      changed: true,
    },
    postObservation: { ...observation, id: `post-${step}`, visibleText: postText },
    verification: { status: "in_progress", evidence: "More remains", confidence: 1 },
  });
  const verification = dynamicControlsVerification(
    "Click Remove to remove the checkbox. Then click Enable for the text field, enter Portable agent, verify it, and report both messages.",
    observation,
    [makeRecord(1, "Remove", "Add\nIt's gone!"), makeRecord(2, "Enable", "Disable\nIt's enabled!")],
  );
  assert.equal(verification?.status, "complete");
  assert.match(verification?.evidence ?? "", /It's gone!; It's enabled!/i);
});

test("runtime verifies popup heading and return from historical page observations", () => {
  const original: Observation = {
    id: "original",
    capturedAt: new Date(0).toISOString(),
    environment: { id: "browser", kind: "browser", platform: "test" },
    capabilities: ["structured_browser"],
    availableActions: ["activate", "switch_page", "finish"],
    url: "https://example.test/windows",
    semanticTree: '- heading "Opening a new window"\n- link "Click Here"',
    metadata: { openPages: [{ index: 0, active: true }] },
  };
  const popup: Observation = {
    ...original,
    id: "popup",
    url: "https://example.test/windows/new",
    semanticTree: '- heading "New Window"',
    metadata: { openPages: [{ index: 0, active: false }, { index: 1, active: true }] },
  };
  const history: StepRecord[] = [
    {
      step: 1,
      observation: original,
      receipt: {
        id: "open",
        action: { kind: "activate", target: { role: "link", name: "Click Here" } },
        ok: true,
        startedAt: new Date(0).toISOString(),
        finishedAt: new Date(0).toISOString(),
        message: "Opened",
      },
      postObservation: popup,
      verification: { status: "in_progress", evidence: "Return remains", confidence: 1 },
    },
    {
      step: 2,
      observation: popup,
      receipt: {
        id: "switch",
        action: { kind: "switch_page", pageIndex: 0 },
        ok: true,
        startedAt: new Date(1).toISOString(),
        finishedAt: new Date(1).toISOString(),
        message: "Switched",
      },
      postObservation: original,
      verification: { status: "in_progress", evidence: "Verify", confidence: 1 },
    },
  ];
  const verification = popupWorkflowVerification(
    "Open the new window, report its heading, then switch back and report the original heading.",
    original,
    history,
  );
  assert.equal(verification?.status, "complete");
  assert.equal(
    verification?.evidence,
    "New-page heading: New Window. Original-page heading: Opening a new window.",
  );
});

test("failure-language guard distinguishes contradiction from a valid negative state", () => {
  assert.equal(candidateSignalsFailure("The expected text is not visible."), true);
  assert.equal(candidateSignalsFailure("Checkbox 2 is not checked."), false);
});

class AttemptDriver extends NoOpDriver {
  attempts = 0;

  override async observe(): Promise<Observation> {
    const observation = await super.observe();
    return {
      ...observation,
      visibleText: `Attempts: ${this.attempts}`,
      semanticTree: `- link "Try again"\n- text "Attempts: ${this.attempts}"`,
    };
  }

  override async execute(action: ComputerAction): Promise<ActionReceipt> {
    this.attempts += 1;
    return super.execute(action);
  }
}

test("agent enforces an explicit at-most-N attempt limit", async () => {
  const driver = new AttemptDriver();
  const result = await new ComputerAgent(new RepeatingFailedActionModel(), driver, {
    maxSteps: 10,
  }).run("Try the same action at most two attempts");
  assert.equal(result.status, "failure");
  assert.equal(driver.attempts, 2);
  assert.match(result.summary, /attempt limit reached: 2/);
});
