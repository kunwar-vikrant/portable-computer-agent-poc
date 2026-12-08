import { ComputerAgent } from "./agent.ts";
import { BrowserDriver } from "./drivers/browser.ts";
import { OllamaComputerModel } from "./models/ollama.ts";
import { SafetyPolicy } from "./policy.ts";

const driver = await BrowserDriver.start({
  headless: true,
  initialHtml: `<!doctype html>
    <html><head><title>Agent Test</title></head>
    <body style="font: 24px system-ui; padding: 80px">
      <h1>Counter test</h1>
      <p id="result" aria-live="polite">Count: 0</p>
      <button aria-label="Increment" onclick="result.textContent = 'Count: 1'">Increment</button>
    </body></html>`,
});
const model = new OllamaComputerModel({ model: process.env.OLLAMA_MODEL ?? "gemma4:latest" });
const agent = new ComputerAgent(model, driver, {
  maxSteps: 3,
  policy: new SafetyPolicy(),
  onEvent: (event) => console.log(JSON.stringify(event)),
});

try {
  const result = await agent.run("Make the displayed counter equal 1.");
  console.log(JSON.stringify({ status: result.status, summary: result.summary }, null, 2));
  process.exitCode = result.status === "success" ? 0 : 1;
} finally {
  await driver.close();
}
