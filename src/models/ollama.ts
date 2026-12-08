import type {
  ComputerModel,
  ModelContext,
  ModelDecision,
  Verification,
} from "../protocol.ts";
import {
  normalizeModelDecision,
  normalizeModelVerification,
  parseJsonObject,
  repairDecisionFromContext,
} from "./json.ts";
import {
  actionReviewPrompt,
  decisionPrompt,
  verificationPrompt,
} from "./prompts.ts";
import type { ActionReview } from "./prompts.ts";

interface OllamaOptions {
  model?: string;
  baseUrl?: string;
  timeoutMs?: number;
  numCtx?: number;
  numPredict?: number;
  reviewActions?: boolean;
}

interface OllamaResponse {
  message?: { content?: string };
  error?: string;
}

export class OllamaComputerModel implements ComputerModel {
  readonly name: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly numCtx: number;
  private readonly numPredict: number;
  private readonly reviewActions: boolean;

  constructor(options: OllamaOptions = {}) {
    this.name = options.model ?? "gemma4:latest";
    this.baseUrl = (options.baseUrl ?? "http://127.0.0.1:11434").replace(/\/$/, "");
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.numCtx = options.numCtx ?? Number(process.env.OLLAMA_NUM_CTX ?? 16_384);
    this.numPredict = options.numPredict ?? Number(process.env.OLLAMA_NUM_PREDICT ?? 512);
    this.reviewActions = options.reviewActions ?? false;
  }

  async decide(context: ModelContext): Promise<ModelDecision> {
    const prompt = decisionPrompt(context);
    const raw = await this.generate(prompt, context);
    let parsed: ModelDecision;
    try {
      parsed = parseJsonObject<ModelDecision>(raw);
    } catch (error) {
      const retry = await this.generate(
        `${prompt}\n\nYour previous response was malformed JSON:\n${raw.slice(0, 1_000)}\nParse error: ${error instanceof Error ? error.message : String(error)}\nReturn exactly one valid JSON decision object and no other text.`,
        context,
      );
      try {
        parsed = parseJsonObject<ModelDecision>(retry);
      } catch (retryError) {
        return this.invalidDecision(retryError);
      }
    }
    let decision: ModelDecision;
    try {
      decision = normalizeModelDecision(parsed, context.observation.availableActions);
    } catch (error) {
      const semanticRepair = repairDecisionFromContext(parsed, context);
      if (semanticRepair) {
        decision = normalizeModelDecision(semanticRepair, context.observation.availableActions);
      } else {
        const correction = `${prompt}\n\nYour previous action was invalid:\n${JSON.stringify(parsed.action)}\nValidation error: ${error instanceof Error ? error.message : String(error)}\nReturn one corrected JSON decision. For navigate, include an absolute URL. For a named input, use set_value with a semantic target.`;
        try {
          const corrected = parseJsonObject<ModelDecision>(await this.generate(correction, context));
          const correctedRepair = repairDecisionFromContext(corrected, context);
          decision = normalizeModelDecision(
            correctedRepair ?? corrected,
            context.observation.availableActions,
          );
        } catch (correctionError) {
          return this.invalidDecision(correctionError);
        }
      }
    }
    return await this.reviewAndCorrect(decision, prompt, context);
  }

  async verify(context: ModelContext): Promise<Verification> {
    const raw = await this.generate(verificationPrompt(context), context);
    try {
      return normalizeModelVerification(parseJsonObject<Verification>(raw));
    } catch (error) {
      return {
        status: "in_progress",
        evidence: `Verifier response was malformed and cannot prove completion: ${error instanceof Error ? error.message : String(error)}`,
        confidence: 1,
      };
    }
  }

  private invalidDecision(error: unknown): ModelDecision {
    const message = error instanceof Error ? error.message : String(error);
    return {
      action: {
        kind: "finish",
        status: "failure",
        summary: `Model could not produce a valid next action: ${message}`,
      },
      rationale: "The bounded JSON/action repair attempt failed.",
      expectedOutcome: "The run stops safely with a diagnostic instead of crashing.",
      confidence: 1,
    };
  }

  private async reviewAndCorrect(
    decision: ModelDecision,
    originalPrompt: string,
    context: ModelContext,
  ): Promise<ModelDecision> {
    if (
      !this.reviewActions ||
      decision.action.kind === "request_user" ||
      decision.action.kind === "finish"
    ) {
      return decision;
    }
    try {
      const review = parseJsonObject<ActionReview>(
        await this.generate(actionReviewPrompt(context, decision), context),
      );
      if (review.status !== "reject") return decision;
      const correction = `${originalPrompt}\n\nAn action critic rejected this proposed action:\n${JSON.stringify(decision)}\nReason: ${review.reason}\nChoose one different action that directly advances the earliest incomplete requirement. Return only the corrected JSON decision.`;
      const corrected = parseJsonObject<ModelDecision>(await this.generate(correction, context));
      const semanticRepair = repairDecisionFromContext(corrected, context);
      return normalizeModelDecision(
        semanticRepair ?? corrected,
        context.observation.availableActions,
      );
    } catch {
      return decision;
    }
  }

  private async generate(prompt: string, context: ModelContext): Promise<string> {
    const needsVisualFallback =
      !context.observation.semanticTree ||
      context.observation.availableActions.includes("pointer_click");
    const image = needsVisualFallback ? context.observation.screenshotBase64 : undefined;
    const response = await fetch(`${this.baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: this.name,
        stream: false,
        think: false,
        format: "json",
        messages: [
          {
            role: "user",
            content: prompt,
            ...(image ? { images: [image] } : {}),
          },
        ],
        options: {
          temperature: 0,
          top_p: 0.9,
          num_ctx: this.numCtx,
          num_predict: this.numPredict,
        },
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    const data = (await response.json()) as OllamaResponse;
    if (!response.ok || data.error) {
      throw new Error(`Ollama request failed (${response.status}): ${data.error ?? "unknown error"}`);
    }
    const content = data.message?.content;
    if (!content) throw new Error("Ollama returned an empty response");
    return content;
  }
}
