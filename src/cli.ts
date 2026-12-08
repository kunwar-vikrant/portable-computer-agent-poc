import { stdin as input, stdout as output } from "node:process";
import { createInterface } from "node:readline/promises";
import { ComputerAgent } from "./agent.ts";
import { normalizeUrlArgument } from "./cli-args.ts";
import { BrowserDriver } from "./drivers/browser.ts";
import { CascadeComputerModel } from "./models/cascade.ts";
import { OllamaComputerModel } from "./models/ollama.ts";
import { OpenAICompatibleComputerModel } from "./models/openai-compatible.ts";
import { SafetyPolicy } from "./policy.ts";

function valueAfter(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const goal = valueAfter("--goal");
const url = normalizeUrlArgument(valueAfter("--url") ?? "https://example.com");
const requestedModel = valueAfter("--model") ?? process.env.OLLAMA_MODEL ?? "gemma4:latest";
const maxSteps = Number(valueAfter("--max-steps") ?? process.env.MAX_STEPS ?? 10);
const headless = process.argv.includes("--headless");
const allowSensitive = process.argv.includes("--allow-sensitive");
const allowCoordinateClicks = process.argv.includes("--allow-coordinate-clicks");
const allowUntargetedTyping = process.argv.includes("--allow-untargeted-typing");
const reviewActions = process.argv.includes("--review-actions");
const allowDomains = process.argv
  .flatMap((value, index, all) => (value === "--allow-domain" ? [all[index + 1]] : []))
  .filter((value): value is string => Boolean(value));

if (!goal) {
  console.error(
    'Usage: npm run agent -- --goal "Describe the page" --url https://example.com [--model gemma4:e2b-mlx] [--max-steps 15] [--headless]',
  );
  process.exit(2);
}

const origins = new Set<string>();
for (const candidate of [url, ...allowDomains]) {
  try {
    origins.add(new URL(candidate).origin);
  } catch {
    console.error(`Invalid URL or origin: ${candidate}`);
    process.exit(2);
  }
}

const primary = new OllamaComputerModel({
  model: requestedModel,
  baseUrl: process.env.OLLAMA_BASE_URL,
  reviewActions,
});
const secondary =
  process.env.SECONDARY_MODEL && process.env.SECONDARY_BASE_URL && process.env.SECONDARY_API_KEY
    ? new OpenAICompatibleComputerModel({
        name: process.env.SECONDARY_MODEL,
        baseUrl: process.env.SECONDARY_BASE_URL,
        apiKey: process.env.SECONDARY_API_KEY,
      })
    : undefined;
const model = new CascadeComputerModel(primary, secondary);
const driver = await BrowserDriver.start({
  initialUrl: url,
  headless,
  coordinateFallback: allowCoordinateClicks,
  untargetedTypingFallback: allowUntargetedTyping,
});
const policy = new SafetyPolicy({
  allowedOrigins: [...origins],
  allowSensitive,
  allowCoordinateClicks,
});
const agent = new ComputerAgent(model, driver, {
  maxSteps,
  policy,
  approve: async () => allowSensitive,
  requestUser: async (request) => {
    if (headless && request.requestType !== "clarification") {
      return {
        status: "cancelled",
        message: "User takeover was requested, but the browser is headless. Rerun without --headless.",
      };
    }
    console.log(`\nUSER ACTION REQUIRED [${request.requestType}]`);
    console.log(request.prompt);
    console.log(`Resume condition: ${request.completionCriteria}`);
    const readline = createInterface({ input, output });
    try {
      const answer = await readline.question(
        request.requestType === "clarification"
          ? "Response (or type cancel): "
          : "Complete this directly in the browser, then press Enter (or type cancel): ",
      );
      if (answer.trim().toLowerCase() === "cancel") return { status: "cancelled" };
      return {
        status: "completed",
        ...(request.requestType === "clarification" ? { response: answer } : {}),
      };
    } finally {
      readline.close();
    }
  },
  onEvent: (event) => console.log(JSON.stringify(event)),
});

try {
  const startedAt = performance.now();
  const result = await agent.run(goal);
  console.log(
    JSON.stringify(
      {
        status: result.status,
        summary: result.summary,
        steps: result.history.length,
        model: model.name,
        durationSeconds: Number(((performance.now() - startedAt) / 1_000).toFixed(2)),
      },
      null,
      2,
    ),
  );
  process.exitCode = result.status === "success" ? 0 : 1;
} catch (error) {
  console.error(
    JSON.stringify({
      status: "runtime_error",
      summary: error instanceof Error ? error.message : String(error),
    }),
  );
  process.exitCode = 1;
} finally {
  await driver.close();
}
