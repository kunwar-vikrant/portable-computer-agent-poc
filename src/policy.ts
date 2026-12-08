import type { ComputerAction, Observation, PolicyResult } from "./protocol.ts";

const SENSITIVE_TARGET = /\b(delete|remove|erase|purchase|buy|pay|checkout|place order|send|submit|post|publish|confirm|transfer|sign|accept)\b/i;
const SECRET_TARGET = /\b(password|passcode|secret|token|credit.?card|cvv|otp|one.?time)\b/i;

export interface SafetyPolicyOptions {
  allowedOrigins?: string[];
  allowSensitive?: boolean;
  allowCoordinateClicks?: boolean;
}

export class SafetyPolicy {
  private readonly allowedOrigins: Set<string>;
  private readonly allowSensitive: boolean;
  private readonly allowCoordinateClicks: boolean;

  constructor(options: SafetyPolicyOptions = {}) {
    this.allowedOrigins = new Set(options.allowedOrigins ?? []);
    this.allowSensitive = options.allowSensitive ?? false;
    this.allowCoordinateClicks = options.allowCoordinateClicks ?? false;
  }

  evaluate(action: ComputerAction, observation: Observation): PolicyResult {
    if (action.kind === "navigate") {
      let destination: URL;
      try {
        destination = new URL(action.url!);
      } catch {
        return { outcome: "deny", reason: "Malformed navigation URL" };
      }

      if (!["http:", "https:", "data:"].includes(destination.protocol)) {
        return { outcome: "deny", reason: `Navigation scheme ${destination.protocol} is blocked` };
      }

      if (
        this.allowedOrigins.size > 0 &&
        destination.protocol !== "data:" &&
        !this.allowedOrigins.has(destination.origin)
      ) {
        return { outcome: "deny", reason: `Origin ${destination.origin} is not allowlisted` };
      }
    }

    if (action.kind === "pointer_click" && !this.allowCoordinateClicks) {
      return { outcome: "deny", reason: "Coordinate clicks are disabled by policy" };
    }

    const targetText = [
      action.target?.role,
      action.target?.name,
      action.target?.text,
      action.target?.description,
    ]
      .filter(Boolean)
      .join(" ");

    const sensitive = SENSITIVE_TARGET.test(targetText);
    const secret = action.kind === "set_value" && SECRET_TARGET.test(targetText);
    if ((sensitive || secret) && !this.allowSensitive) {
      return {
        outcome: "needs_approval",
        reason: secret
          ? "Entering a secret requires explicit approval"
          : `Potentially consequential action requires approval: ${targetText}`,
      };
    }

    if (observation.environment.kind === "browser" && action.kind === "type" && !this.allowSensitive) {
      return {
        outcome: "needs_approval",
        reason: "Untargeted browser typing requires approval; prefer set_value with a named field",
      };
    }

    return { outcome: "allow", reason: "Allowed by policy" };
  }
}
