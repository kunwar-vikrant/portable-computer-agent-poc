export type Capability =
  | "semantic_ui"
  | "screenshot"
  | "pointer"
  | "keyboard"
  | "navigation"
  | "structured_browser"
  | "shell"
  | "files";

export type ActionKind =
  | "navigate"
  | "switch_page"
  | "activate"
  | "set_value"
  | "type"
  | "press_key"
  | "scroll"
  | "pointer_click"
  | "wait"
  | "request_user"
  | "finish";

export type UserRequestType =
  | "sign_in"
  | "mfa"
  | "captcha"
  | "consent"
  | "manual_step"
  | "clarification";

export interface TargetSelector {
  role?: string;
  name?: string;
  text?: string;
  testId?: string;
  description?: string;
}

export interface ComputerAction {
  kind: ActionKind;
  target?: TargetSelector;
  url?: string;
  pageIndex?: number;
  value?: string;
  text?: string;
  key?: string;
  dx?: number;
  dy?: number;
  x?: number;
  y?: number;
  ms?: number;
  requestType?: UserRequestType;
  prompt?: string;
  completionCriteria?: string;
  sensitive?: boolean;
  status?: "success" | "failure";
  summary?: string;
}

export interface EnvironmentIdentity {
  id: string;
  kind: "browser" | "desktop" | "mobile" | "mock";
  platform: string;
  label?: string;
}

export interface Observation {
  id: string;
  capturedAt: string;
  environment: EnvironmentIdentity;
  capabilities: Capability[];
  availableActions: ActionKind[];
  activeApplication?: string;
  activeWindow?: string;
  url?: string;
  title?: string;
  semanticTree?: string;
  visibleText?: string;
  screenshotBase64?: string;
  screenshotMimeType?: "image/png" | "image/jpeg";
  metadata?: Record<string, unknown>;
}

export interface ModelDecision {
  action: ComputerAction;
  rationale: string;
  expectedOutcome: string;
  confidence: number;
}

export interface Verification {
  status: "complete" | "in_progress" | "failed";
  evidence: string;
  confidence: number;
}

export interface ActionReceipt {
  id: string;
  action: ComputerAction;
  ok: boolean;
  startedAt: string;
  finishedAt: string;
  message: string;
  changed?: boolean;
  data?: Record<string, unknown>;
}

export interface StepRecord {
  step: number;
  observation: Observation;
  decision?: ModelDecision;
  policy?: PolicyResult;
  receipt?: ActionReceipt;
  postObservation?: Observation;
  verification: Verification;
}

export interface PolicyResult {
  outcome: "allow" | "deny" | "needs_approval";
  reason: string;
}

export interface UserHandoffResult {
  status: "completed" | "cancelled";
  response?: string;
  message?: string;
}

export interface ComputerEnvironment {
  readonly identity: EnvironmentIdentity;
  observe(): Promise<Observation>;
  execute(action: ComputerAction): Promise<ActionReceipt>;
  close(): Promise<void>;
}

export interface ModelContext {
  goal: string;
  observation: Observation;
  history: StepRecord[];
  currentVerification?: Verification;
}

export interface ComputerModel {
  readonly name: string;
  decide(context: ModelContext): Promise<ModelDecision>;
  verify(context: ModelContext): Promise<Verification>;
}

export function publicObservation(observation: Observation): Omit<Observation, "screenshotBase64"> {
  const { screenshotBase64: _image, ...rest } = observation;
  return rest;
}

export function assertAction(action: ComputerAction, available: ActionKind[]): void {
  if (!available.includes(action.kind)) {
    throw new Error(`Driver does not support action: ${action.kind}`);
  }

  switch (action.kind) {
    case "navigate":
      if (!action.url) throw new Error("navigate requires url");
      break;
    case "switch_page":
      if (!Number.isInteger(action.pageIndex) && !action.target?.name && !action.target?.text) {
        throw new Error("switch_page requires pageIndex or a target name/text");
      }
      break;
    case "activate":
    case "set_value":
      if (!action.target) throw new Error(`${action.kind} requires target`);
      if (action.kind === "set_value" && action.value === undefined) {
        throw new Error("set_value requires value");
      }
      break;
    case "type":
      if (action.text === undefined) throw new Error("type requires text");
      break;
    case "press_key":
      if (!action.key) throw new Error("press_key requires key");
      break;
    case "pointer_click":
      if (!Number.isFinite(action.x) || !Number.isFinite(action.y)) {
        throw new Error("pointer_click requires numeric x and y");
      }
      break;
    case "request_user":
      if (!action.requestType || !action.prompt || !action.completionCriteria) {
        throw new Error("request_user requires requestType, prompt, and completionCriteria");
      }
      break;
    case "finish":
      if (!action.status) throw new Error("finish requires status");
      break;
  }
}
