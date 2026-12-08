# Findings and Evaluation History

Last updated: 2026-12-08

## Executive summary

The POC demonstrates a portable computer-agent core with replaceable model and environment adapters. Its implemented environment is a Playwright browser driver; native macOS, Windows, and Linux drivers remain future work.

The most important finding is that reliable computer use cannot come from a VLM prompt alone. Small local models frequently misread explicit state, repeat actions, fabricate attempt counts, skip mandatory steps, or declare success too early. The runtime therefore treats observations, action receipts, constraints, and deterministic verifiers as authorities rather than trusting model narration.

## Tested local models

| Model | Local size | Observed role | Finding |
|---|---:|---|---|
| `gemma4:e2b-mlx` | 6.5 GB, 5.2B parameters | Semantic-DOM planner | Memory-safe at 4K–6K context, but weak on open-ended multi-page planning; local metadata did not advertise vision. |
| `gemma4:latest` | 9.6 GB | Larger local planner/vision model | More capable, but slower and more memory intensive. |

The model names and sizes reflect the machine used for the experiments; availability may differ elsewhere.

## Failure classes reproduced

1. **False completion**: a verifier declared an initially incorrect checkbox state complete.
2. **No-op loops**: clicks were reported successful even when no observable state changed.
3. **Rejected correct answers**: facts visible on the page were repeatedly rejected because the verifier did not see the candidate final answer.
4. **Fabricated attempt counts**: notification retries were inferred from step numbers instead of executed receipts.
5. **Handoff repetition**: a completed sign-in or clarification could be requested again.
6. **Popup loss**: the driver remained on the opener or the model emitted an incomplete page switch.
7. **Async races**: Remove/Enable actions were followed immediately without waiting for their resulting states.
8. **Mandatory-step skipping**: a model reported table and form goals complete without sorting or selecting required controls.
9. **Contradictory summaries**: an answer contained `Hello World!` while claiming the expected text was absent.
10. **Action hangs**: form submission could wait indefinitely without an outer driver timeout.

## Runtime hardening added

- Stable ordinal grounding for unlabeled controls such as `checkbox 1` and `checkbox 2`.
- Explicit `checked`, `disabled`, `readOnly`, selected-option, and open-page state.
- Fresh-observation diffs that convert apparent successful clicks into no-op receipts when nothing changes.
- Bounded repeated-failure and repeated-no-op termination.
- Candidate-answer adjudication and rejection of self-contradictory success summaries.
- Runtime action counts and enforcement of explicit `at most N attempts` limits.
- Deterministic revealed-text extraction from before/after observations.
- Authoritative incomplete-state verification for recognized checkbox and loading goals.
- Receipt-ledger enforcement for mandatory fill, select, submit, and exactly-once sort actions.
- Pre-execution protection against a second exactly-once sort.
- Driver-level completion waits for known asynchronous Remove/Add/Enable/Disable controls.
- Popup tracking using Playwright page events, explicit `openPages`, portable `switch_page`, and repair from authoritative page state.
- Runtime-level private user handoff for sign-in, MFA, CAPTCHA, consent, manual steps, and clarification.
- A 20-second outer browser-action timeout.

## Strict end-to-end results

The first reduced-memory matrix with `gemma4:e2b-mlx` passed only 2 of 8 scenarios under strict scoring. After the hardening work, seven scenario classes passed; the remaining multi-page Wikipedia research task exposed a separate search/navigation-planning limitation.

| Scenario | Final observed result |
|---|---|
| Checkbox correction | Passed in 2 state-aware clicks. |
| Dynamic loading | Passed; reported `Hello World!` from observation diff. |
| Table sort and calculation | Passed after one Due-header activation; reported `$100 + $51 = $151`. |
| Dynamic controls | Passed in 3 actions; preserved `It's gone!` and `It's enabled!`. |
| Notification retry | Passed on the first actual click and reported one executed attempt. |
| Popup open and return | Passed in 2 actions; reported `New Window` and `Opening a new window`. |
| Mixed Selenium form | Passed in 4 ordered actions and reported `Received!`. |
| Multi-page Wikipedia research | Not yet reliable with the 5.2B planner; missing-URL navigation repair remains limited. |

These are development observations, not statistical reliability claims. Each complex scenario should be run at least three to five times per model.

## Memory findings

- Sequential runs with `OLLAMA_NUM_CTX=4096` or `6144` and `OLLAMA_NUM_PREDICT=320` or `384` did not exhaust the test laptop.
- Parallel browser/model runs should be avoided on constrained machines.
- Explicitly running `ollama stop <model>` between scenarios released the loaded model; `ollama ps` was empty after the final sweep.
- The 5.2B model was sufficiently capable once the runtime supplied authoritative, narrow next-step evidence, but remained unreliable for open-ended research planning.

## Security findings

- Page text is treated as untrusted data, not system instructions.
- Navigation is origin-allowlisted from the initial URL plus explicit `--allow-domain` entries.
- Consequential controls and secret entry require approval; `--allow-sensitive` is intentionally coarse and is not a production approval design.
- Authentication responses are not stored in model-visible history. Ordinary clarification responses are retained so planning can resume.
- Coordinate clicking and untargeted typing are disabled by default.
- Optional secondary-provider observations may include screenshots; enabling a remote fallback is a deliberate data-sharing boundary.

## Known limitations and next work

1. Replace task-specific regular-expression verifiers with a declarative goal contract containing ordered actions, required facts, state predicates, stopping boundaries, and evidence requirements.
2. Add multi-page fact/evidence memory and semantic search repair for research tasks.
3. Build a repeatable evaluation runner that stores strict scores, traces, duration, actions, handoffs, and memory settings.
4. Replace the coarse `--allow-sensitive` flag with scoped, per-action approval.
5. Add checkpoint/resume persistence for long tasks and authentication handoffs.
6. Implement a second `ComputerEnvironment` backend—preferably Linux AT-SPI in a disposable VM—to prove portability beyond the browser.
7. Add prompt-injection evaluation, outbound-provider data controls, dependency scanning, and production-grade audit logging before real account automation.
