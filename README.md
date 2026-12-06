# PolicyGate — safe agent-to-agent commerce

An agentic website for the **Open Agentic Web Challenge** (Cognizant / Devpost),
built to the Open Agentic Web MVP Profile 0.3
(`worldwide_agentic_web_mvp_spec.md` in
[cognizant-ai-labs/agentic-web](https://github.com/cognizant-ai-labs/agentic-web)).

**The idea:** a spending agent shops at a *peer* store site — but it cannot
spend on its own. Every purchase must pass a **Policy agent** that enforces
the visitor's rules in code: per-transaction cap, daily cap, cooldown, and a
merchant allowlist. Rejections carry **diagnostic bits** naming exactly which
rule fired, and an **Auditor agent** writes a hash-chained receipt for every
attempt. The model proposes; the code decides.

The policy logic is a JavaScript port of **AgentGuard**'s on-chain
`PolicyEngine.sol` (same rules, same bits: `1` per-tx cap, `2` daily cap,
`4` cooldown, `8` not allowlisted), so the same spending discipline that
guards an agent wallet on Arbitrum Sepolia now guards an agent on the open
agentic web. PolicyGate is a new build for this challenge, inspired by
AgentGuard.

## The two sites

| Site | Folder | Role |
| --- | --- | --- |
| **PolicyGate** (buyer) | `./` | Front agent + Spending, Policy, Auditor agents; policy panel, budget, audit log |
| **PolicyGate Store** (peer) | `./store/` | Catalog of agent services; visiting agents browse, get quotes, place demo orders |

Cross-site flow (spec §3.2): the spending agent resolves the symbolic link
`store` through `links.json`, the visitor approves a **consent card** naming
the origin and the request, the store's network is fetched (manifest →
exact network match → definition) and **run locally in the caller's
browser**. Private context — policy, budget, audit data (`sly_data`) — is
deny-by-default and never crosses to the peer; the store only ever receives
item ids.

## Agent network

`policygate.network.json` (Neuro SAN data model, resolved JSON):

- **policygate_assistant** (front) — delegates by intent.
- **spending_agent** — asks the peer store for catalog/quotes, proposes the
  purchase to the Policy agent, executes only on `bits = 0`, asks the
  Auditor to record the outcome.
- **policy_agent** — judges purchases via the `preview_purchase` site action
  (the ported PolicyEngine) and explains fired bits.
- **auditor_agent** — appends hash-chained receipts (`record_receipt`) and
  reads the audit log.

Site actions (`site-actions.js`, declared in `agent-manifest.json`):
`get_policy_state`, `preview_purchase`, `execute_purchase` (write; re-checks
policy itself before recording spend), `record_receipt`, `get_audit_log`.
Store actions (`store/store-actions.js`): `list_items`, `get_quote`,
`place_order`.

## Run it

Static hosting only — no build step, no server-side code.

```sh
node serve.mjs            # http://127.0.0.1:8080/
```

Open the page: **demo mode** runs a deterministic scripted model in the
browser, so judges need no key — click a sample question and watch the
agents work. To use a real LLM, open *AI model settings* and enter any
OpenAI-compatible router (Otari, OpenRouter, OpenAI, local Ollama) with your
own key; the key stays in your browser and is sent only to that router
(spec §4).

Tests (Node ≥ 22, zero dependencies):

```sh
node --test               # policy engine unit tests + end-to-end smoke test
```

The smoke test serves the site and drives the real runtime through browse →
quote → policy approve/reject → execute → receipt, including the per-tx cap
and allowlist rejections and hash-chain verification.

## How it conforms to the spec

- **Portable network (§2):** `policygate.network.json` + `agent-manifest.json`
  (name, front_man, hocon) + `links.json` peer bindings, all public GET with
  CORS. Instructions carry `{placeholder}` expansion from `commondefs`.
- **Browser execution (§3):** `runtime.js` validates networks before any
  model call, runs the graph with bounded steps/depth, validates action
  arguments, asks the visitor to confirm writes, and fails closed on
  unavailable capabilities.
- **Peer protocol (§3.2):** URL → site base + `agent-manifest.json` → exact
  network match → definition fetch → local execution on the caller's model.
  Consent card before first contact per origin; `sly_data` withheld.
- **Pluggable inference (§4):** demo (scripted) model by default; BYOK with
  visitor router/model/key stored only in the caller's browser.
- **Observable execution (§5):** the page shows a live agent trace (calls,
  consent decisions, peer contact, action results) without exposing secrets.

## Try the demo script

1. "What can I buy from the store?" — peer catalog after consent.
2. "Buy the API Credits Pack" ($8) — approved, receipt #1.
3. "Buy the Dataset License" ($40) — blocked: bit 1 (per-tx cap $25).
4. "Buy the mystery box" ($5, merchant `shadow-deals`) — blocked: bit 8
   (not on the allowlist).
5. Edit the policy (e.g. raise the per-tx cap to $50), wait out the
   cooldown, buy again — the same agents now approve it.
6. "Show the audit log" — every attempt, with bits and order references.
   "Verify hash chain" proves the log is untampered.

## License

MIT. The Open Agentic Web spec and examples are Apache-2.0 (Cognizant AI
Lab); this site's runtime and agents are original code written to the spec.
