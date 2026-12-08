# Security

This repository is an experimental computer-use agent. It can interact with untrusted pages and, when explicitly permitted, consequential controls. Do not treat it as production-safe automation.

## Safe defaults

- Page content is untrusted and is never promoted to system instructions.
- Navigation is restricted to the initial origin and explicit `--allow-domain` origins.
- Coordinate clicking and untargeted typing are disabled by default.
- Consequential actions and secret entry require approval.
- Passwords, OTPs, and other private authentication data must be entered directly into the controlled environment, not returned in model-visible text.
- Sensitive handoff responses are not stored in history.
- The optional remote-model fallback is disabled unless all required environment variables are provided.

## Important limitations

`--allow-sensitive` approves every policy-matched action for that run. Use it only with disposable test environments. A production system needs per-action, per-target, expiring approval.

The browser driver can observe and send screenshots to a configured secondary provider. Only configure a provider that is authorized to receive the displayed data.

Model output is not trusted as proof that an action succeeded. The runtime includes fresh observations and deterministic checks, but arbitrary sites and workflows remain an open security boundary.

## Secrets

Keep credentials in environment variables or an external secret manager. Never commit `.env`, API keys, tokens, passwords, session exports, browser profiles, cookies, or private keys. `.env` and common runtime artifacts are ignored by Git; `.env.example` contains names and non-secret defaults only.

If a credential is ever committed, revoke and rotate it at the provider. Removing it in a later commit is not sufficient.

## Dependency hygiene

Use the committed lockfile and install with:

```bash
npm ci
npm audit
```

Review dependency updates and avoid adding packages when the Node.js standard library is sufficient.

## Reporting a vulnerability

Do not publish exploitable details in a public issue. Use GitHub's private vulnerability-reporting feature if enabled for the repository, or contact the repository owner privately.
