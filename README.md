# Portable Computer Agent POC

This is an OS-independent computer-agent runtime. The core knows nothing about macOS, Windows, Linux, or browser internals. It communicates with replaceable environment drivers through normalized observations, semantic actions, action receipts, and explicit verification.

The included POC uses:

- `gemma4:latest` through Ollama as the default local multimodal model.
- Playwright as the first real environment driver.
- A deterministic mock driver proving that the agent core is independent of Playwright and the host OS.
- An optional OpenAI-compatible secondary vision model for low-confidence escalation.
- A safety policy requiring approval for consequential controls and secrets.

## Architecture

```text
task/API/scheduler
        |
portable agent runtime -- model adapter (Ollama or compatible API)
        |
computer environment protocol
        |
  +-----+---------+----------+----------+
browser driver  macOS     Windows     Linux      ...
  Playwright    sidecar     sidecar    sidecar
```

The model emits semantic actions such as:

```json
{
  "kind": "activate",
  "target": { "role": "button", "name": "Save" }
}
```

The driver resolves the target through its strongest structured interface. Pixel coordinates remain a fallback, not the default.

## Requirements

- Node.js 24 or newer
- Ollama running locally
- A vision-capable Ollama model (default: `gemma4:latest`)
- Chrome/Chromium, or `BROWSER_EXECUTABLE_PATH` set to another Chromium executable

## Install and verify

```bash
npm ci
npm test
npm run typecheck
ollama show gemma4:latest
```

For a clean-machine walkthrough, browser configuration, and memory-safe settings, see [REPRODUCING.md](REPRODUCING.md). Experimental history, strict benchmark results, failure classes, and remaining limitations are recorded in [FINDINGS.md](FINDINGS.md). Security boundaries and responsible-use guidance are in [SECURITY.md](SECURITY.md).

Run the deterministic local vision smoke test:

```bash
npm run smoke:gemma
```

The model must inspect a local browser page, activate a semantic button, and verify that the visible counter changed to `1`.

Run the real-driver regression for unlabeled controls and popup switching:

```bash
npm run smoke:browser
```

This launches a local headless browser fixture, verifies stable `checkbox 1` / `checkbox 2` grounding and checked state, follows a newly opened page, and switches back by page index.

The Ollama adapter requests a 16K context by default rather than Ollama's smaller runtime default. Override it with `OLLAMA_NUM_CTX` if memory pressure or longer tasks require a different tradeoff.
Responses are capped at 512 generated tokens by default; override this with `OLLAMA_NUM_PREDICT` only when a task genuinely needs longer JSON evidence.

Observation budgets prevent large pages from exhausting that context. When a structured semantic tree is available, the prompt receives a compact tree and text sample without the screenshot. Screenshots are attached when semantic structure is unavailable or coordinate fallback is explicitly enabled.

## Run a browser task

```bash
npm run agent -- \
  --url https://example.com \
  --goal "Tell me whether this page contains a More information link"
```

Select and compare local models directly:

```bash
npm run agent -- --model gemma4:e2b-mlx --max-steps 15 --url https://example.com --goal "Describe the page"
```

`gemma4:e2b-mlx` is useful for simple semantic-page tests, but its local Ollama metadata does not advertise vision and it has not been reliable on ordered multi-step workflows. Prefer `gemma4:latest` among the currently installed models for complex browser tests. A 12B-or-larger planner is recommended for serious evaluation.

For memory-constrained sequential testing, the installed 5.2B model remained stable with:

```bash
OLLAMA_NUM_CTX=4096 OLLAMA_NUM_PREDICT=320 npm run agent -- \
  --model gemma4:e2b-mlx --headless --url URL --goal "GOAL"
ollama stop gemma4:e2b-mlx
```

Run only one model/browser task at a time and unload Ollama between scenarios. A 6K context can be used for denser form/table pages; the 4K setting is safer when memory pressure is the priority.

An extra model action-review pass is available with `--review-actions`. It can catch skipped prerequisites with a capable, fast model, but it is disabled by default because local Gemma review calls can add substantial latency.

See `COMPLEX_EVALS.md` for multi-step research, state manipulation, dynamic loading, authentication handoff, safety stop-condition, and model-comparison scenarios.

The CLI accepts either a plain URL or a Markdown-wrapped URL copied from rich text, although a plain URL is preferred.

The browser is visible by default so the agent can hand control to the user for sign-in, MFA, CAPTCHA, consent, or another private/manual step. Use `--headless` only for tasks that cannot require takeover. The initial URL's origin is automatically allowlisted. Add another origin explicitly when a task needs it:

```bash
--allow-domain https://www.iana.org
```

Structured drivers do not expose coordinate clicking by default. For a canvas or another inaccessible surface, enable it explicitly with `--allow-coordinate-clicks`. Semantic actions should be exhausted first.

Untargeted keyboard typing is also hidden by default because it depends on fragile focus state. For an inaccessible editor or canvas, enable it explicitly with `--allow-untargeted-typing`; named inputs should use `set_value`.

Potentially consequential actions are rejected unless the process is started with `--allow-sensitive`. A production implementation should replace that coarse flag with an interactive, scoped approval service.

## Human handoff and sign-in

`request_user` is a runtime-level action shared by every environment driver. It supports:

- Sign-in
- MFA
- CAPTCHA
- Consent
- A manual physical or application step
- Clarification when required information is missing

For private authentication steps, the runtime pauses and asks the user to interact directly with the controlled browser. The user presses Enter when finished, the agent captures a fresh observation, verifies the completion condition, and resumes the same task and browser session. Passwords and OTPs are never requested as model-visible text and sensitive handoff responses are not retained in history.

Example flow:

```text
Agent: USER ACTION REQUIRED [sign_in]
       Sign in directly in the controlled browser.
User:  completes sign-in and presses Enter
Agent: observes authenticated page, verifies it, and continues
```

## Optional accuracy escalation

The local model remains primary. If it throws an error or reports confidence below `0.62`, the cascade can call any endpoint implementing the OpenAI chat-completions image format:

```bash
export SECONDARY_MODEL="your-vision-model"
export SECONDARY_BASE_URL="https://provider.example/v1"
export SECONDARY_API_KEY="..."
npm run smoke:gemma
```

No provider is coupled to the agent or driver protocol.

For a future native cloud fallback, Gemini's current Computer Use interface is a particularly close match for this protocol because it supports browser, mobile, and desktop environments plus action safety decisions and prompt-injection detection. It should be integrated as its own adapter rather than disguised behind the OpenAI-compatible adapter.

## What this POC establishes

- The planner/model is replaceable.
- The controlled environment is replaceable.
- Observations and actions are normalized.
- Actions are policy-checked before execution.
- Action receipts are reconciled with a fresh observation, so a dispatched click with no observable effect is recorded as a no-op and repeated no-ops are stopped.
- Informational final answers are verified together with current page evidence instead of being rejected merely because the answer is not rendered into the webpage.
- Dynamic revealed-text tasks can be verified from the normalized before/after page diff, excluding transient loading indicators, so the reported text does not depend on model interpretation.
- A proposed `finish:success` is rejected when its own summary says required evidence is missing, absent, or unavailable.
- Open browser pages are explicit state and can be selected with the portable `switch_page` action.
- Goals that explicitly specify an `at most N attempts` bound are enforced by the runtime's executed-action ledger.
- Recognized deterministic requirements remain authoritative while incomplete, so a model cannot declare an incorrect checkbox/loading state complete.
- Explicit mandatory actions such as ordered fills, selections, submission, and an exactly-once sort are checked against successful receipts.
- Known asynchronous Remove/Enable controls wait for their resulting state, and popup workflows preserve headings across page switches.
- A secondary model can be used only when the local model is uncertain.

## Next drivers

Implement each as a sidecar conforming to `ComputerEnvironment`:

1. Linux: AT-SPI plus PipeWire screenshot capture.
2. macOS: AXUIElement plus ScreenCaptureKit.
3. Windows: UI Automation plus Windows Graphics Capture.

The second implementation should be Linux in a disposable VM. Running the same conformance suite against browser, Linux, and macOS drivers will prove portability.
