import { randomUUID } from "node:crypto";
import { assertAction } from "./protocol.ts";
import type {
  ComputerEnvironment,
  ComputerAction,
  ComputerModel,
  ModelContext,
  Observation,
  PolicyResult,
  StepRecord,
  UserHandoffResult,
  UserRequestType,
  Verification,
} from "./protocol.ts";
import { SafetyPolicy } from "./policy.ts";

function observationExplicitlyRequires(
  requestType: UserRequestType,
  observation: Observation,
): boolean {
  const url = observation.url ?? "";
  const page = `${observation.title ?? ""}\n${observation.visibleText ?? ""}\n${observation.semanticTree ?? ""}`;

  switch (requestType) {
    case "sign_in":
      return (
        /\/(?:login|log-in|signin|sign-in|auth)(?:[/?#]|$)/i.test(url) ||
        (/\b(?:password|passcode)\b/i.test(page) &&
          /\b(?:user ?name|email|sign[ -]?in|log[ -]?in)\b/i.test(page))
      );
    case "mfa":
      return /\b(?:mfa|2fa|two[- ]factor|one[- ]time (?:password|code)|verification code|authenticator code)\b/i.test(
        page,
      );
    case "captcha":
      return /\b(?:captcha|verify (?:that )?you(?:'re| are) human|not a robot)\b/i.test(page);
    case "consent":
      return /\b(?:consent required|grant (?:access|permission)|approve (?:access|request)|allow access)\b/i.test(
        page,
      );
    case "clarification":
    case "manual_step":
      return false;
  }
}

function actionFingerprint(action: import("./protocol.ts").ComputerAction): string {
  const target = action.target;
  const targetIdentity = (target?.name ?? target?.text ?? target?.testId ?? target?.description ?? "")
    .trim()
    .toLocaleLowerCase();
  return JSON.stringify({
    kind: action.kind,
    target: targetIdentity,
    url: action.url,
    pageIndex: action.pageIndex,
    value: action.value,
    text: action.text,
    key: action.key,
    x: action.x,
    y: action.y,
  });
}

function observableState(observation: Observation): Record<string, unknown> {
  return {
    url: observation.url,
    title: observation.title,
    activeApplication: observation.activeApplication,
    activeWindow: observation.activeWindow,
    semanticTree: observation.semanticTree,
    visibleText: observation.visibleText,
    structuredState: observation.metadata?.structuredState,
    openPages: observation.metadata?.openPages,
  };
}

export function observationsDiffer(before: Observation, after: Observation): boolean {
  return JSON.stringify(observableState(before)) !== JSON.stringify(observableState(after));
}

export function structuredControlVerification(
  goal: string,
  observation: Observation,
  history: StepRecord[],
): Verification | undefined {
  const requirements = [...goal.matchAll(/\bcheckbox\s+(\d+)\s+(?:to\s+be\s+|is\s+|be\s+)?(un)?checked\b/gi)]
    .map((match) => ({ name: `checkbox ${match[1]}`.toLocaleLowerCase(), checked: Boolean(match[2]) === false }));
  if (requirements.length === 0) return undefined;

  const controls = Array.isArray(observation.metadata?.structuredState)
    ? observation.metadata.structuredState
    : [];
  const states = requirements.map((requirement) => {
    const control = controls.find(
      (candidate): candidate is Record<string, unknown> =>
        typeof candidate === "object" &&
        candidate !== null &&
        (candidate as Record<string, unknown>).role === "checkbox" &&
        String((candidate as Record<string, unknown>).name ?? "").toLocaleLowerCase() === requirement.name,
    );
    return { requirement, actual: typeof control?.checked === "boolean" ? control.checked : undefined };
  });
  const unresolved = states.filter(
    ({ requirement, actual }) => actual === undefined || actual !== requirement.checked,
  );
  if (unresolved.length > 0) {
    return {
      status: "in_progress",
      evidence: unresolved
        .map(({ requirement, actual }) =>
          actual === undefined
            ? `${requirement.name} state is not observable yet`
            : `${requirement.name} is ${actual ? "checked" : "unchecked"} but must be ${requirement.checked ? "checked" : "unchecked"}`,
        )
        .join("; "),
      confidence: 1,
    };
  }

  const checkboxClicks = history.filter(
    (record) =>
      record.receipt?.ok === true &&
      record.receipt.changed !== false &&
      record.receipt.action.kind === "activate" &&
      record.receipt.action.target?.role === "checkbox",
  ).length;
  const stateEvidence = states
    .map(({ requirement }) => `${requirement.name} is ${requirement.checked ? "checked" : "unchecked"}`)
    .join("; ");
  return {
    status: "complete",
    evidence: `${stateEvidence}. ${checkboxClicks} checkbox click${checkboxClicks === 1 ? " was" : "s were"} executed.`,
    confidence: 1,
  };
}

function normalizedVisibleLines(text: string | undefined): string[] {
  return (text ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/\s+/g, " "))
    .filter(Boolean);
}

export function revealedTextVerification(
  goal: string,
  observation: Observation,
  history: StepRecord[],
): Verification | undefined {
  const isRevealedTextGoal =
    /\b(?:dynamic|load(?:ing|ed)?)\b/i.test(goal) &&
    /\b(?:revealed|appearing|loaded)\s+text\b|\breport\b.{0,80}\btext\b/is.test(goal);
  if (!isRevealedTextGoal) return undefined;
  if (/\bloading\.{0,3}\b/i.test(observation.visibleText ?? "")) {
    return { status: "in_progress", evidence: "Loading is still visible.", confidence: 1 };
  }

  const trigger = history.find(
    (record) =>
      record.receipt?.ok === true &&
      record.receipt.action.kind === "activate" &&
      /\b(?:start|load|show|reveal)\b/i.test(
        record.receipt.action.target?.name ?? record.receipt.action.target?.text ?? "",
      ),
  );
  if (!trigger) {
    return { status: "in_progress", evidence: "The loading trigger has not been activated yet.", confidence: 1 };
  }

  const before = new Set(normalizedVisibleLines(trigger.observation.visibleText));
  const revealed = normalizedVisibleLines(observation.visibleText).filter(
    (line) =>
      !before.has(line) &&
      !/^loading\.{0,3}$/i.test(line) &&
      !/^(?:start|load|show|reveal)$/i.test(line),
  );
  if (revealed.length === 0) {
    return { status: "in_progress", evidence: "No newly revealed text is observable yet.", confidence: 1 };
  }
  return {
    status: "complete",
    evidence: `The loading finished and revealed: ${revealed.join(" ")}`,
    confidence: 1,
  };
}

export function dynamicControlsVerification(
  goal: string,
  observation: Observation,
  history: StepRecord[],
): Verification | undefined {
  if (!/\bremove\b.{0,80}\bcheckbox\b/is.test(goal) || !/\benable\b.{0,80}\btext field\b/is.test(goal)) {
    return undefined;
  }
  const expectedValue = goal.match(/\benter\s+(.+?)(?=,\s*verify|\.|$)/i)?.[1]?.trim();
  const controls = Array.isArray(observation.metadata?.structuredState)
    ? observation.metadata.structuredState.filter(
        (control): control is Record<string, unknown> => typeof control === "object" && control !== null,
      )
    : [];
  const textbox = controls.find((control) => control.role === "textbox");
  const removeReceipt = history.find(
    (record) =>
      record.receipt?.ok === true &&
      record.receipt.action.kind === "activate" &&
      /^remove$/i.test(normalizedActionTarget(record)),
  );
  if (!removeReceipt) {
    return { status: "in_progress", evidence: "Click Remove and wait for the checkbox-removal confirmation.", confidence: 1 };
  }
  const enableReceipt = history.find(
    (record) =>
      record.receipt?.ok === true &&
      record.receipt.action.kind === "activate" &&
      /^enable$/i.test(normalizedActionTarget(record)),
  );
  if (!enableReceipt || textbox?.disabled !== false) {
    return { status: "in_progress", evidence: "The checkbox removal completed; click Enable and wait for the textbox to become enabled.", confidence: 1 };
  }
  if (expectedValue && String(textbox.value ?? "") !== expectedValue) {
    return {
      status: "in_progress",
      evidence: `The textbox is enabled; set textbox 1 to ${JSON.stringify(expectedValue)}.`,
      confidence: 1,
    };
  }

  const evidenceText = [
    ...history.map((record) => record.postObservation?.visibleText ?? ""),
    observation.visibleText ?? "",
  ].join("\n");
  const confirmations = [...new Set(evidenceText.match(/It's (?:gone|enabled)!/gi) ?? [])];
  if (confirmations.length < 2) {
    return { status: "in_progress", evidence: "Both async control states are complete, but both confirmation messages are not yet proven.", confidence: 1 };
  }
  return {
    status: "complete",
    evidence: `Checkbox removed; textbox enabled${expectedValue ? ` with value ${JSON.stringify(expectedValue)}` : ""}. Confirmation messages: ${confirmations.join("; ")}`,
    confidence: 1,
  };
}

function firstObservedHeading(observation: Observation | undefined): string | undefined {
  return observation?.semanticTree?.match(/\bheading\s+"([^"]+)"/i)?.[1] ??
    observation?.visibleText?.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
}

export function popupWorkflowVerification(
  goal: string,
  observation: Observation,
  history: StepRecord[],
): Verification | undefined {
  if (
    !/\bopen\b.{0,40}\bnew (?:window|page)\b/is.test(goal) ||
    !/\bswitch back\b/i.test(goal) ||
    !/\breport\b.{0,50}\bheading\b/is.test(goal)
  ) {
    return undefined;
  }
  const opened = history.find(
    (record) =>
      record.receipt?.ok === true &&
      record.receipt.action.kind === "activate" &&
      /\bclick here\b/i.test(normalizedActionTarget(record)) &&
      Array.isArray(record.postObservation?.metadata?.openPages) &&
      record.postObservation.metadata.openPages.length > 1,
  );
  if (!opened?.postObservation) {
    return { status: "in_progress", evidence: "Activate Click Here to open the new browser page.", confidence: 1 };
  }
  const popupHeading = firstObservedHeading(opened.postObservation);
  const originalUrl = opened.observation.url;
  const switchedBack = history.find(
    (record) =>
      record.step > opened.step &&
      record.receipt?.ok === true &&
      record.receipt.action.kind === "switch_page" &&
      record.postObservation?.url === originalUrl,
  );
  if (!switchedBack || observation.url !== originalUrl) {
    return {
      status: "in_progress",
      evidence: `New-page heading observed as ${JSON.stringify(popupHeading ?? "unknown")}; switch back to the original page with switch_page pageIndex 0.`,
      confidence: 1,
    };
  }
  const originalHeading = firstObservedHeading(observation);
  if (!popupHeading || !originalHeading) {
    return { status: "in_progress", evidence: "Both pages were visited, but both headings are not observable yet.", confidence: 1 };
  }
  return {
    status: "complete",
    evidence: `New-page heading: ${popupHeading}. Original-page heading: ${originalHeading}.`,
    confidence: 1,
  };
}

export function candidateSignalsFailure(summary: string): boolean {
  return /\b(?:could not|cannot|can't|unable to|failed to|not (?:visible|found|available|present)|does not (?:show|contain)|doesn't (?:show|contain)|did not (?:show|reveal|load)|expected\b.{0,60}\b(?:not|missing|absent))\b/i.test(
    summary,
  );
}

interface MandatoryActionRequirement {
  index: number;
  label: string;
  satisfied: (record: StepRecord) => boolean;
  exactCount?: number;
}

function normalizedActionTarget(record: StepRecord): string {
  const action = record.receipt?.action;
  return (action?.target?.name ?? action?.target?.text ?? action?.target?.description ?? "")
    .trim()
    .toLocaleLowerCase();
}

export function mandatoryActionVerification(
  goal: string,
  history: StepRecord[],
): Verification | undefined {
  const requirements: MandatoryActionRequirement[] = [];
  for (const match of goal.matchAll(/\bsort\s+by\s+(.+?)\s+(ascending|descending)\s+exactly once\b/gi)) {
    const target = match[1].trim().toLocaleLowerCase();
    requirements.push({
      index: match.index,
      label: `activate the ${match[1].trim()} column-header control to sort ${match[2].toLocaleLowerCase()} exactly once; do not click a table data row`,
      exactCount: 1,
      satisfied: (record) =>
        record.receipt?.ok === true &&
        record.receipt.action.kind === "activate" &&
        normalizedActionTarget(record).includes(target),
    });
  }
  for (const match of goal.matchAll(/\bfill\s+(.+?)\s+with\s+(.+?)(?=\.|,\s*(?:fill|select|ensure|leave|submit)\b|$)/gi)) {
    const target = match[1].trim().toLocaleLowerCase();
    const value = match[2].trim().toLocaleLowerCase();
    requirements.push({
      index: match.index,
      label: `fill ${match[1].trim()} with ${match[2].trim()}`,
      satisfied: (record) =>
        record.receipt?.ok === true &&
        record.receipt.action.kind === "set_value" &&
        normalizedActionTarget(record).includes(target) &&
        (record.receipt.action.value ?? "").trim().toLocaleLowerCase() === value,
    });
  }
  for (const match of goal.matchAll(/\bselect\s+(.+?)\s+from\s+(.+?)(?=\.|,\s*(?:fill|select|ensure|leave|submit)\b|$)/gi)) {
    const value = match[1].trim().toLocaleLowerCase();
    const target = match[2].trim().toLocaleLowerCase();
    requirements.push({
      index: match.index,
      label: `select ${match[1].trim()} from ${match[2].trim()}`,
      satisfied: (record) =>
        record.receipt?.ok === true &&
        record.receipt.action.kind === "set_value" &&
        normalizedActionTarget(record).includes(target) &&
        (record.receipt.action.value ?? "").trim().toLocaleLowerCase() === value,
    });
  }
  for (const match of goal.matchAll(/\bsubmit(?:\s+the)?\s+form\b/gi)) {
    requirements.push({
      index: match.index,
      label: "submit the form",
      satisfied: (record) =>
        record.receipt?.ok === true &&
        record.receipt.action.kind === "activate" &&
        /\bsubmit\b/i.test(normalizedActionTarget(record)),
    });
  }
  requirements.sort((left, right) => left.index - right.index);
  if (requirements.length === 0) return undefined;

  for (const requirement of requirements) {
    const count = history.filter(requirement.satisfied).length;
    if (requirement.exactCount !== undefined && count > requirement.exactCount) {
      return {
        status: "failed",
        evidence: `Mandatory action violated: ${requirement.label}; executed ${count} times.`,
        confidence: 1,
      };
    }
    if (count < (requirement.exactCount ?? 1)) {
      return {
        status: "in_progress",
        evidence: `Earliest mandatory action not yet proven by a receipt: ${requirement.label}.`,
        confidence: 1,
      };
    }
  }
  return undefined;
}

function exceedsExactlyOnceAction(
  goal: string,
  action: ComputerAction,
  history: StepRecord[],
): string | undefined {
  for (const match of goal.matchAll(/\bsort\s+by\s+(.+?)\s+(ascending|descending)\s+exactly once\b/gi)) {
    const target = match[1].trim().toLocaleLowerCase();
    const proposedTarget = (action.target?.name ?? action.target?.text ?? "").trim().toLocaleLowerCase();
    if (action.kind !== "activate" || !proposedTarget.includes(target)) continue;
    const priorCount = history.filter(
      (record) =>
        record.receipt?.ok === true &&
        record.receipt.action.kind === "activate" &&
        normalizedActionTarget(record).includes(target),
    ).length;
    if (priorCount >= 1) {
      return `Denied a second sort by ${match[1].trim()}; the goal requires this action exactly once.`;
    }
  }
  return undefined;
}

function deterministicVerification(
  goal: string,
  observation: Observation,
  history: StepRecord[],
): Verification | undefined {
  const mandatory = mandatoryActionVerification(goal, history);
  if (mandatory) return mandatory;
  return (
    structuredControlVerification(goal, observation, history) ??
    revealedTextVerification(goal, observation, history) ??
    dynamicControlsVerification(goal, observation, history) ??
    popupWorkflowVerification(goal, observation, history)
  );
}

function explicitAttemptLimit(goal: string): number | undefined {
  const words: Record<string, number> = {
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
  };
  const match = goal.match(/\bat most\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:attempts?|tries|times)\b/i);
  if (!match) return undefined;
  return /^\d+$/.test(match[1]) ? Number(match[1]) : words[match[1].toLocaleLowerCase()];
}

export interface AgentOptions {
  maxSteps?: number;
  policy?: SafetyPolicy;
  approve?: (result: PolicyResult) => Promise<boolean>;
  requestUser?: (request: {
    requestType: NonNullable<import("./protocol.ts").ComputerAction["requestType"]>;
    prompt: string;
    completionCriteria: string;
    sensitive: boolean;
  }) => Promise<UserHandoffResult>;
  onEvent?: (event: AgentEvent) => void;
}

export type AgentEvent =
  | { type: "observation"; step: number; url?: string; title?: string }
  | { type: "verification"; step: number; verification: Verification }
  | {
      type: "decision";
      step: number;
      action: string;
      details: ComputerAction;
      confidence: number;
      rationale: string;
    }
  | { type: "user_request"; step: number; requestType: string; prompt: string }
  | { type: "user_resumed"; step: number; status: "completed" | "cancelled" }
  | { type: "receipt"; step: number; ok: boolean; message: string };

export interface AgentResult {
  status: "success" | "failure" | "max_steps";
  summary: string;
  history: StepRecord[];
}

export class ComputerAgent {
  private readonly model: ComputerModel;
  private readonly environment: ComputerEnvironment;
  private readonly options: AgentOptions;

  constructor(
    model: ComputerModel,
    environment: ComputerEnvironment,
    options: AgentOptions = {},
  ) {
    this.model = model;
    this.environment = environment;
    this.options = options;
  }

  async run(goal: string): Promise<AgentResult> {
    const maxSteps = this.options.maxSteps ?? 12;
    const policy = this.options.policy ?? new SafetyPolicy();
    const history: StepRecord[] = [];
    let effectiveGoal = goal;
    let observation = await this.environment.observe();

    for (let step = 1; step <= maxSteps; step += 1) {
      this.options.onEvent?.({
        type: "observation",
        step,
        url: observation.url,
        title: observation.title,
      });

      const context: ModelContext = { goal: effectiveGoal, observation, history };
      const modelPreVerification = await this.model.verify(context);
      const preVerification =
        deterministicVerification(effectiveGoal, observation, history) ?? modelPreVerification;
      this.options.onEvent?.({ type: "verification", step, verification: preVerification });

      if (preVerification.status === "complete") {
        history.push({ step, observation, verification: preVerification });
        return { status: "success", summary: preVerification.evidence, history };
      }
      if (preVerification.status === "failed") {
        history.push({ step, observation, verification: preVerification });
        return { status: "failure", summary: preVerification.evidence, history };
      }

      const decision = await this.model.decide({
        ...context,
        currentVerification: preVerification,
      });
      assertAction(decision.action, observation.availableActions);
      this.options.onEvent?.({
        type: "decision",
        step,
        action: decision.action.kind,
        details: decision.action,
        confidence: decision.confidence,
        rationale: decision.rationale,
      });

      if (decision.action.kind === "finish") {
        if (decision.action.status === "success") {
          const candidateSummary = decision.action.summary?.trim() || decision.rationale.trim();
          const candidateSelfReportsFailure = candidateSignalsFailure(candidateSummary);
          const candidateVerification = candidateSelfReportsFailure
            ? ({
                status: "in_progress",
                evidence: "The proposed success summary says required evidence is missing, absent, or unavailable.",
                confidence: 1,
              } satisfies Verification)
            : await this.model.verify({
                goal: `${effectiveGoal}\n\nCandidate final answer (returning this answer fulfills any requirement to report or state the result): ${candidateSummary}`,
                observation,
                history,
                currentVerification: preVerification,
              });
          this.options.onEvent?.({
            type: "verification",
            step,
            verification: candidateVerification,
          });
          if (candidateVerification.status === "complete") {
            history.push({ step, observation, decision, verification: candidateVerification });
            return {
              status: "success",
              summary: candidateSummary || candidateVerification.evidence,
              history,
            };
          }
          const policyResult: PolicyResult = {
            outcome: "deny",
            reason: candidateSelfReportsFailure
              ? `Successful finish rejected because the candidate self-reports failure: ${candidateVerification.evidence}`
              : `Successful finish rejected because the observation and candidate answer do not verify the goal: ${candidateVerification.evidence}`,
          };
          history.push({
            step,
            observation,
            decision,
            policy: policyResult,
            verification: candidateVerification,
          });
          const priorIdenticalRejections = history.slice(0, -1).filter(
            (record) =>
              record.decision?.action.kind === "finish" &&
              record.decision.action.status === "success" &&
              (record.decision.action.summary?.trim() || record.decision.rationale.trim()) === candidateSummary &&
              record.policy?.outcome === "deny",
          ).length;
          const priorSelfReportedFailures = history.slice(0, -1).filter((record) =>
            record.policy?.reason.startsWith(
              "Successful finish rejected because the candidate self-reports failure",
            ),
          ).length;
          if (priorIdenticalRejections >= 1 || (candidateSelfReportsFailure && priorSelfReportedFailures >= 1)) {
            return {
              status: "failure",
              summary: candidateSelfReportsFailure
                ? `Two proposed success answers admitted the requested result was missing or unavailable: ${candidateVerification.evidence}`
                : `The same unverified final answer was rejected twice: ${candidateVerification.evidence}`,
              history,
            };
          }
          continue;
        }
        const status = "failure" as const;
        const statedSummary = decision.action.summary?.trim();
        const rationale = decision.rationale.trim();
        const summary =
          statedSummary && rationale && statedSummary !== rationale
            ? `${statedSummary} ${rationale}`
            : statedSummary || rationale || preVerification.evidence;
        history.push({ step, observation, decision, verification: preVerification });
        return {
          status,
          summary,
          history,
        };
      }

      if (decision.action.kind === "request_user") {
        const requestType = decision.action.requestType!;
        const completedIndex = history.findLastIndex(
          (record) =>
            record.receipt?.data?.requestType === requestType &&
            record.receipt.data.completed === true,
        );
        const actedSinceCompletion =
          completedIndex >= 0 &&
          history.slice(completedIndex + 1).some(
            (record) => record.receipt?.ok && record.receipt.action.kind !== "request_user",
          );
        const requirementReturned = observationExplicitlyRequires(requestType, observation);
        const completed = completedIndex >= 0 ? history[completedIndex] : undefined;
        const repeatsSameManualStep =
          requestType === "manual_step" &&
          completed?.receipt?.action.prompt === decision.action.prompt;
        const shouldRejectRepeat =
          completedIndex >= 0 &&
          (requestType === "sign_in"
            ? !requirementReturned
            : requestType === "clarification"
              ? !actedSinceCompletion
              : requestType === "manual_step"
                ? repeatsSameManualStep && !actedSinceCompletion
                : !requirementReturned);

        if (shouldRejectRepeat) {
          const priorResponse = completed?.receipt?.data?.response;
          const policyResult: PolicyResult = {
            outcome: "deny",
            reason:
              requestType === "clarification" && typeof priorResponse === "string"
                ? `Repeated clarification rejected; the user already answered: ${priorResponse}. Use this answer before asking another question.`
                : `Repeated ${requestType} handoff rejected; the user already completed it and the current observation does not show that it is required again. Continue from the current page.`,
          };
          history.push({
            step,
            observation,
            decision,
            policy: policyResult,
            verification: preVerification,
          });
          continue;
        }
        const request = {
          requestType: decision.action.requestType!,
          prompt: decision.action.prompt!,
          completionCriteria: decision.action.completionCriteria!,
          // Clarification must be available to the resumed planner. Secrets and
          // authentication material must use dedicated sensitive handoffs.
          sensitive:
            decision.action.requestType === "clarification"
              ? false
              : (decision.action.sensitive ?? true),
        };
        this.options.onEvent?.({
          type: "user_request",
          step,
          requestType: request.requestType,
          prompt: request.prompt,
        });
        const startedAt = new Date().toISOString();
        const handoff = this.options.requestUser
          ? await this.options.requestUser(request)
          : ({ status: "cancelled", message: "No user-handoff handler is configured" } satisfies UserHandoffResult);
        this.options.onEvent?.({ type: "user_resumed", step, status: handoff.status });
        const ok = handoff.status === "completed";
        if (
          ok &&
          request.requestType === "clarification" &&
          typeof handoff.response === "string" &&
          handoff.response.trim()
        ) {
          effectiveGoal += `\nUser clarification (authoritative): ${handoff.response.trim()}. Do not ask this clarification again; continue the task using it.`;
        } else if (ok) {
          effectiveGoal += `\nRuntime handoff state (authoritative): the user completed the ${request.requestType} handoff at step ${step}. Do not request it again unless the current observation explicitly shows that it is required again.`;
        }
        const receipt = {
          id: randomUUID(),
          action: decision.action,
          ok,
          startedAt,
          finishedAt: new Date().toISOString(),
          message: handoff.message ?? (ok ? "User completed the requested step" : "User cancelled the requested step"),
          changed: ok,
          data: {
            requestType: request.requestType,
            completed: ok,
            // Sensitive responses are deliberately neither stored nor shown to the model.
            ...(!request.sensitive && handoff.response ? { response: handoff.response } : {}),
          },
        };
        const postObservation = await this.environment.observe();
        const policyResult: PolicyResult = { outcome: "allow", reason: "User handoff is a runtime action" };
        const provisional: StepRecord = {
          step,
          observation,
          decision,
          policy: policyResult,
          receipt,
          postObservation,
          verification: preVerification,
        };
        const postVerification = ok
          ? await this.model.verify({
              goal: effectiveGoal,
              observation: postObservation,
              history: [...history, provisional],
            })
          : ({ status: "failed", evidence: receipt.message, confidence: 1 } satisfies Verification);
        const record = { ...provisional, verification: postVerification };
        history.push(record);
        this.options.onEvent?.({ type: "verification", step, verification: postVerification });

        if (!ok) return { status: "failure", summary: receipt.message, history };
        if (postVerification.status === "complete") {
          return { status: "success", summary: postVerification.evidence, history };
        }
        observation = postObservation;
        continue;
      }

      const fingerprint = actionFingerprint(decision.action);
      const exactlyOnceViolation = exceedsExactlyOnceAction(
        effectiveGoal,
        decision.action,
        history,
      );
      if (exactlyOnceViolation) {
        const previousDenials = history.filter(
          (record) => record.policy?.reason === exactlyOnceViolation,
        ).length;
        const policyResult: PolicyResult = { outcome: "deny", reason: exactlyOnceViolation };
        history.push({
          step,
          observation,
          decision,
          policy: policyResult,
          verification: preVerification,
        });
        if (previousDenials >= 1) {
          return { status: "failure", summary: exactlyOnceViolation, history };
        }
        continue;
      }
      const attemptLimit = explicitAttemptLimit(effectiveGoal);
      const executedIdenticalActions = history.filter(
        (record) =>
          record.receipt?.ok === true &&
          actionFingerprint(record.receipt.action) === fingerprint,
      ).length;
      if (attemptLimit !== undefined && executedIdenticalActions >= attemptLimit) {
        const policyResult: PolicyResult = {
          outcome: "deny",
          reason: `Explicit attempt limit reached: ${attemptLimit} executions of this action; refusing another attempt.`,
        };
        history.push({
          step,
          observation,
          decision,
          policy: policyResult,
          verification: preVerification,
        });
        return { status: "failure", summary: policyResult.reason, history };
      }
      const repeatedFailures = history.filter(
        (record) =>
          (record.receipt?.ok === false || record.receipt?.changed === false) &&
          record.observation.url === observation.url &&
          actionFingerprint(record.receipt.action) === fingerprint,
      ).length;
      if (repeatedFailures >= 2) {
        const policyResult: PolicyResult = {
          outcome: "deny",
          reason: `Stalled action rejected after ${repeatedFailures} identical failures or no-ops on this page: ${decision.action.kind} ${decision.action.target?.name ?? decision.action.target?.text ?? ""}`.trim(),
        };
        history.push({
          step,
          observation,
          decision,
          policy: policyResult,
          verification: preVerification,
        });
        return { status: "failure", summary: policyResult.reason, history };
      }

      const policyResult = policy.evaluate(decision.action, observation);
      if (policyResult.outcome === "deny") {
        history.push({ step, observation, decision, policy: policyResult, verification: preVerification });
        return { status: "failure", summary: policyResult.reason, history };
      }

      if (policyResult.outcome === "needs_approval") {
        const approved = await this.options.approve?.(policyResult);
        if (!approved) {
          history.push({ step, observation, decision, policy: policyResult, verification: preVerification });
          return { status: "failure", summary: `Approval denied: ${policyResult.reason}`, history };
        }
      }

      const receipt = await this.environment.execute(decision.action);
      const postObservation = await this.environment.observe();
      receipt.changed = receipt.ok && observationsDiffer(observation, postObservation);
      if (receipt.ok && !receipt.changed) {
        receipt.message = `${receipt.message}; no observable state change`;
      }
      this.options.onEvent?.({ type: "receipt", step, ok: receipt.ok, message: receipt.message });
      const postContext: ModelContext = {
        goal: effectiveGoal,
        observation: postObservation,
        history: [
          ...history,
          {
            step,
            observation,
            decision,
            policy: policyResult,
            receipt,
            postObservation,
            verification: preVerification,
          },
        ],
      };
      const modelPostVerification = receipt.ok
        ? await this.model.verify(postContext)
        : ({ status: "in_progress", evidence: receipt.message, confidence: 1 } satisfies Verification);
      const postVerification =
        deterministicVerification(effectiveGoal, postObservation, postContext.history) ??
        modelPostVerification;

      const record: StepRecord = {
        step,
        observation,
        decision,
        policy: policyResult,
        receipt,
        postObservation,
        verification: postVerification,
      };
      history.push(record);
      this.options.onEvent?.({ type: "verification", step, verification: postVerification });

      if (postVerification.status === "complete") {
        return { status: "success", summary: postVerification.evidence, history };
      }
      if (postVerification.status === "failed") {
        return { status: "failure", summary: postVerification.evidence, history };
      }
      observation = postObservation;
    }

    return {
      status: "max_steps",
      summary: `Goal was not verified after ${maxSteps} steps`,
      history,
    };
  }
}
