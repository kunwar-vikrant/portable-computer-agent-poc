# Reproducing the POC

This guide starts from a clean machine and keeps the model, runtime, and browser replaceable.

## 1. Prerequisites

- macOS, Linux, or Windows
- Node.js 24 or newer
- Ollama 0.31 or newer
- Chrome or Chromium
- At least 8 GB free memory for the tested 5.2B model; more is recommended

The browser driver is portable. Native desktop drivers are interfaces and roadmap items, not implemented backends yet.

## 2. Install

```bash
git clone https://github.com/kunwar-vikrant/portable-computer-agent-poc.git
cd portable-computer-agent-poc
npm ci
cp .env.example .env
```

Edit `.env` for the local model and browser executable. `.env` is ignored by Git.

Pull one of the tested models:

```bash
ollama pull gemma4:e2b-mlx
# or
ollama pull gemma4:latest
```

`gemma4:e2b-mlx` was the memory-safe 5.2B semantic-DOM planner used for the final reduced-memory runs. Its local metadata did not advertise vision. Use a vision-capable model when screenshot fallback is required.

If Chrome is not found automatically, set `BROWSER_EXECUTABLE_PATH` to its executable.

## 3. Verify the checkout

```bash
npm test
npm run typecheck
npm run smoke:browser
```

The test suite does not require a model. `smoke:browser` launches a local headless browser fixture and validates checkbox grounding, asynchronous controls, popup tracking, and page switching.

The model smoke test requires Ollama:

```bash
npm run smoke:gemma
```

## 4. Run a task

```bash
OLLAMA_NUM_CTX=4096 OLLAMA_NUM_PREDICT=320 npm run agent -- \
  --model gemma4:e2b-mlx \
  --max-steps 8 \
  --headless \
  --url https://the-internet.herokuapp.com/checkboxes \
  --goal "Inspect both checkbox states. Make checkbox 1 checked and checkbox 2 unchecked, changing only controls whose state is wrong. Verify the final state and report how many clicks were necessary."
```

For tasks that may require sign-in, MFA, CAPTCHA, consent, or another manual step, omit `--headless`. The user completes private interaction directly in the controlled browser; secrets are not requested through model-visible text.

## 5. Keep memory bounded

Run one agent process at a time. On memory-constrained machines:

```bash
export OLLAMA_NUM_CTX=4096
export OLLAMA_NUM_PREDICT=320
ollama stop gemma4:e2b-mlx
```

Use a 6K context for denser form and table pages. The tests intentionally avoid parallel model calls.

## 6. Evaluate consistently

Use the goals and scoring rubric in [COMPLEX_EVALS.md](COMPLEX_EVALS.md). Run each scenario at least three times. A runtime status of `success` is not enough: strict evaluation also checks required actions, final facts, stopping boundaries, and fabricated evidence.

## 7. Optional compatible-model fallback

Set all three variables; otherwise the fallback is disabled:

```bash
export SECONDARY_MODEL="model-name"
export SECONDARY_BASE_URL="https://provider.example/v1"
export SECONDARY_API_KEY="..."
```

Never commit `.env` or credentials. The base URL is an outbound trust boundary and should point only to a provider you intend to send observations to.
