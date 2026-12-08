import type { ComputerModel, ModelContext, ModelDecision, Verification } from "../protocol.ts";
import {
  normalizeModelDecision,
  normalizeModelVerification,
  parseJsonObject,
  repairDecisionFromContext,
} from "./json.ts";
import { decisionPrompt, verificationPrompt } from "./prompts.ts";

export interface OpenAICompatibleOptions {
  name: string;
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
}

export class OpenAICompatibleComputerModel implements ComputerModel {
  readonly name: string;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;

  constructor(options: OpenAICompatibleOptions) {
    this.name = options.name;
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs ?? 120_000;
  }

  async decide(context: ModelContext): Promise<ModelDecision> {
    const prompt = decisionPrompt(context);
    const parsed = parseJsonObject<ModelDecision>(await this.generate(prompt, context));
    try {
      return normalizeModelDecision(parsed, context.observation.availableActions);
    } catch (error) {
      const semanticRepair = repairDecisionFromContext(parsed, context);
      if (semanticRepair) {
        return normalizeModelDecision(semanticRepair, context.observation.availableActions);
      }
      const correction = `${prompt}\n\nYour previous action was invalid:\n${JSON.stringify(parsed.action)}\nValidation error: ${error instanceof Error ? error.message : String(error)}\nReturn one corrected JSON decision. For navigate, include an absolute URL. For a named input, use set_value with a semantic target.`;
      const corrected = parseJsonObject<ModelDecision>(await this.generate(correction, context));
      const correctedRepair = repairDecisionFromContext(corrected, context);
      return normalizeModelDecision(
        correctedRepair ?? corrected,
        context.observation.availableActions,
      );
    }
  }

  async verify(context: ModelContext): Promise<Verification> {
    return normalizeModelVerification(
      parseJsonObject<Verification>(await this.generate(verificationPrompt(context), context)),
    );
  }

  private async generate(prompt: string, context: ModelContext): Promise<string> {
    const content: Array<Record<string, unknown>> = [{ type: "text", text: prompt }];
    const needsVisualFallback =
      !context.observation.semanticTree ||
      context.observation.availableActions.includes("pointer_click");
    if (needsVisualFallback && context.observation.screenshotBase64) {
      content.push({
        type: "image_url",
        image_url: {
          url: `data:${context.observation.screenshotMimeType ?? "image/png"};base64,${context.observation.screenshotBase64}`,
        },
      });
    }

    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.name,
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [{ role: "user", content }],
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const data = (await response.json()) as {
      error?: { message?: string };
      choices?: Array<{ message?: { content?: string } }>;
    };
    if (!response.ok) {
      throw new Error(`Compatible model request failed (${response.status}): ${data.error?.message ?? "unknown error"}`);
    }
    const text = data.choices?.[0]?.message?.content;
    if (!text) throw new Error("Compatible model returned an empty response");
    return text;
  }
}
