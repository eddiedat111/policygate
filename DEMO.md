# PolicyGate — demo video script (under 2 minutes)

Rules: the video must be **under 2 minutes**, in **English**, and the
**entrant must speak** (no AI narration). Screen-record the browser while
reading the script below. Total spoken text ≈ 230 words ≈ 1:45 at a calm
pace. Record the screen actions in the same take if possible; otherwise
record the screen first and read over it.

**Before recording:** run `node serve.mjs`, open `http://127.0.0.1:8080/`,
fresh tab (empty audit log). Keep the policy panel and audit log visible —
use a wide window or scroll as noted.

---

## Script (read aloud) + screen actions

**[0:00–0:08 — HOOK. Screen: type "Buy the Dataset License" and send. The
rejection appears.]**

> "My AI agent just tried to buy a forty-dollar dataset license — and got
> blocked. Not by me. By policy. This is PolicyGate."

**[0:08–0:25 — Screen: point at the rejection message and the audit log
row: bits = 1, per-transaction cap.]**

> "PolicyGate is an agentic website for safe agent-to-agent commerce. A
> spending agent shops at a peer store site, but it cannot spend on its
> own. Every purchase must pass a Policy agent first — and the policy is
> code, not advice. When a rule fires, you get diagnostic bits that name
> the exact rule: bit one, per-transaction cap."

**[0:25–0:45 — Screen: click "Buy the API Credits Pack". Consent card
appears → Approve. Confirm dialog → Run it. Receipt appears.]**

> "Watch a purchase that passes. The agent asks the peer store for a
> quote — only after I approve this consent card. The Policy agent checks
> the price against my caps, cooldown and merchant allowlist. Bits equal
> zero, so it executes — and the Auditor agent writes a receipt."

**[0:45–1:05 — Screen: click "Buy the mystery box". Rejection with bit 8.
Then show the policy panel.]**

> "Now a five-dollar mystery box from a merchant I never approved.
> Blocked — bit eight, not on the allowlist. The same policy engine runs
> on-chain in my AgentGuard project; here it guards agents on the open
> web. I can edit the rules live, and the very next purchase is judged by
> them."

**[1:05–1:30 — Screen: scroll to audit log + agent trace. Click "Verify
hash chain".]**

> "Every attempt — approved or rejected — lands in a hash-chained audit
> log, so tampering is detectable. And the trace shows exactly what
> crossed to the peer site: an item id. My policy, my budget, my audit
> data never leave this browser."

**[1:30–1:50 — Screen: open "AI model settings", show the BYOK fields,
close. End on the chat with a sample question.]**

> "It runs with no API key in demo mode, or on your own LLM key — the key
> never leaves your browser. PolicyGate: agents that can shop, but cannot
> overspend. Thank you."

---

## Notes for recording

- Speak slowly; judges may stop at 2:00. If you run long, cut the
  hash-chain sentence first.
- The consent card and the confirm dialog are part of the story — don't
  rush past them; pause half a second on each.
- If a purchase hits the cooldown (bit 4) unexpectedly, that's fine — say
  "bit four, cooldown" and keep going; it still proves the point.
- Upload public to YouTube, English title, e.g.
  "PolicyGate — safe agent-to-agent commerce (Open Agentic Web Challenge)".
