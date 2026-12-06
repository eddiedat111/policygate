// Demo mode model — a deterministic, scripted "model" so PolicyGate runs the
// moment the page opens, with no LLM key. It implements the same model
// interface as the BYOK adapter: given an agent, its instructions, the
// request and the tool catalog, it decides tool calls and produces the reply.
//
// The scripted behavior follows the agent network graph exactly: the front
// agent delegates, the spending agent talks to the peer store, the policy
// agent judges via code, the auditor records. Nothing is faked at the action
// layer — every number comes from the real site actions and peer network.

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function money(n) {
  return `$${Number(n).toFixed(2)}`;
}

const ITEM_KEYWORDS = [
  ["api-credits-pack", ["api credit", "credits", "api pack"]],
  ["gpu-hour", ["gpu"]],
  ["dataset-license", ["dataset", "license"]],
  ["premium-support", ["support", "premium"]],
  ["mystery-box", ["mystery", "box", "shadow"]],
];

function findItemId(text) {
  const t = text.toLowerCase();
  for (const [id, keys] of ITEM_KEYWORDS) {
    if (keys.some((k) => t.includes(k))) return id;
  }
  return null;
}

export function createDemoModel() {
  return async function demoModel({ agent, request, callTool }) {
    switch (agent.name) {
      case "policygate_assistant":
        return frontAgent(request, callTool);
      case "spending_agent":
        return spendingAgent(request, callTool);
      case "policy_agent":
        return policyAgent(request, callTool);
      case "auditor_agent":
        return auditorAgent(request, callTool);
      case "store_assistant":
        return storeAgent(request, callTool);
      default:
        return { text: `Agent ${agent.name} has no scripted demo behavior.` };
    }
  };
}

async function frontAgent(request, callTool) {
  const t = request.toLowerCase();
  if (/(audit|receipt|log|history|past|previous)/.test(t)) {
    const r = await callTool("auditor_agent", { request: JSON.stringify({ action: "list" }) });
    return { text: r.text, data: r.data };
  }
  if (/(policy|limit|cap|budget|cooldown|allowlist|remaining|spent)/.test(t) && !/(buy|purchase|order)/.test(t)) {
    const r = await callTool("policy_agent", { request: JSON.stringify({ action: "state" }) });
    return { text: r.text, data: r.data };
  }
  if (/(buy|purchase|order|list|catalog|items|sell|store|shop|what)/.test(t)) {
    const r = await callTool("spending_agent", { request });
    return { text: r.text, data: r.data };
  }
  return {
    text:
      "I can help you browse the peer store, buy a service (every purchase is checked by the Policy agent first), " +
      "inspect your spending policy and budget, or read the audit log. Try: \"Buy the API Credits Pack\".",
  };
}

async function spendingAgent(request, callTool) {
  const t = request.toLowerCase();
  const wantsBuy = /(buy|purchase|order)/.test(t);
  const itemId = findItemId(request);

  if (!wantsBuy || !itemId) {
    const r = await callTool("store", { request: "list items" });
    if (r.status !== "succeeded") return { text: r.text };
    const items = r.result?.items ?? [];
    const lines = items.map((i) => `- **${i.name}** — ${money(i.price)} (merchant: ${i.merchant})`);
    return {
      text: `The peer store offers:\n${lines.join("\n")}\nTell me which one to buy and I'll get a quote, run it past the Policy agent, and only then execute.`,
      data: { items },
    };
  }

  // 1) Quote from the peer store (consent happens in the runtime).
  const quote = await callTool("store", { request: `quote for ${itemId}` });
  if (quote.status !== "succeeded" || !quote.result?.item) {
    return { text: `The store could not quote that item. ${quote.text ?? ""}` };
  }
  const item = quote.result.item;

  // 2) Policy verdict (code, not opinion).
  const verdict = await callTool("policy_agent", {
    request: JSON.stringify({ action: "check", merchant: item.merchant, amount: item.price }),
  });
  const bits = verdict.data?.bits ?? -1;

  // 3) Execute only when bits = 0.
  let outcome = "rejected";
  let orderRef = null;
  let execNote = "";
  if (bits === 0) {
    const exec = await callTool("execute_purchase", {
      merchant: item.merchant,
      itemId: item.id,
      itemName: item.name,
      amount: item.price,
    });
    if (exec.status === "succeeded" && exec.result?.ok) {
      outcome = "approved";
      orderRef = exec.result.orderRef;
    } else if (exec.status === "cancelled") {
      return { text: "You declined the purchase confirmation, so nothing was executed and no receipt was written." };
    } else {
      execNote = ` Execution was refused by the site action: ${exec.text}`;
    }
  }

  // 4) Auditor records every attempt.
  const receiptBits = outcome === "approved" ? 0 : bits;
  await callTool("auditor_agent", {
    request: JSON.stringify({
      action: "record",
      receipt: {
        merchant: item.merchant,
        itemId: item.id,
        itemName: item.name,
        amount: item.price,
        outcome,
        bits: receiptBits,
        orderRef,
      },
    }),
  });

  if (outcome === "approved") {
    return {
      text:
        `Bought **${item.name}** for ${money(item.price)} from ${item.merchant}. ` +
        `Policy check passed (bits = 0). Order reference ${orderRef}. The Auditor recorded the receipt.`,
      data: { outcome, item, orderRef },
    };
  }
  const reasons = (verdict.data?.reasons ?? []).join("; ") || "policy violation";
  return {
    text:
      `The Policy agent blocked the purchase of **${item.name}** (${money(item.price)} from ${item.merchant}). ` +
      `Diagnostic bits = ${bits}: ${reasons}.${execNote} The Auditor recorded the rejection — nothing was spent.`,
    data: { outcome, item, bits, reasons: verdict.data?.reasons ?? [] },
  };
}

async function policyAgent(request, callTool) {
  const parsed = parseJson(request) ?? {};
  if (parsed.action === "state" || (!parsed.merchant && parsed.action !== "check")) {
    const r = await callTool("get_policy_state", {});
    const s = r.result;
    const p = s.policy;
    const remaining = p.dailyCap ? Math.max(0, p.dailyCap - s.spentInWindow) : Infinity;
    return {
      text:
        `Your spending policy: per-transaction cap ${p.maxPerTx ? money(p.maxPerTx) : "unlimited"}, ` +
        `daily cap ${p.dailyCap ? money(p.dailyCap) : "unlimited"} (spent in window ${money(s.spentInWindow)}, remaining ${remaining === Infinity ? "unlimited" : money(remaining)}), ` +
        `cooldown ${p.cooldownSeconds}s${s.cooldownRemaining > 0 ? ` (${Math.ceil(s.cooldownRemaining)}s left)` : " (ready)"}, ` +
        `allowlist ${p.allowlistEnabled ? "on: " + p.allowlist.join(", ") : "off"}.`,
      data: s,
    };
  }
  const r = await callTool("preview_purchase", { merchant: parsed.merchant, amount: parsed.amount });
  const v = r.result;
  return {
    text:
      v.bits === 0
        ? `Policy check for ${money(parsed.amount)} at ${parsed.merchant}: bits = 0 — allowed.`
        : `Policy check for ${money(parsed.amount)} at ${parsed.merchant}: bits = ${v.bits} — ${v.reasons.join("; ")}.`,
    data: v,
  };
}

async function auditorAgent(request, callTool) {
  const parsed = parseJson(request) ?? {};
  if (parsed.action === "record") {
    const r = await callTool("record_receipt", parsed.receipt);
    return {
      text: `Receipt #${r.result?.receiptId} recorded (hash ${r.result?.hash}…).`,
      data: r.result,
    };
  }
  const r = await callTool("get_audit_log", {});
  const receipts = r.result?.receipts ?? [];
  if (receipts.length === 0) return { text: "The audit log is empty — no purchase attempts yet.", data: { receipts } };
  const lines = receipts.map(
    (x) =>
      `#${x.id} ${x.outcome.toUpperCase()} ${x.itemName} ${money(x.amount)} @ ${x.merchant}` +
      (x.bits ? ` (bits ${x.bits}: ${x.reasons.join("; ")})` : "") +
      (x.orderRef ? ` [${x.orderRef}]` : "")
  );
  return { text: `Audit log (${receipts.length} receipts):\n${lines.join("\n")}`, data: { receipts } };
}

// ---------------------------------------------------------------------------
// Peer store agent (runs in the caller's browser, on the caller's model —
// per spec §3.2 the peer network is instantiated locally).
// ---------------------------------------------------------------------------

async function storeAgent(request, callTool) {
  const t = request.toLowerCase();
  if (t.includes("quote")) {
    const itemId = findItemId(request) ?? request.replace(/.*quote for\s*/i, "").trim();
    const r = await callTool("get_quote", { itemId });
    if (r.status !== "succeeded" || !r.result?.item) {
      return { text: `No such item: ${itemId}.`, data: r.result };
    }
    const i = r.result.item;
    return {
      text: `Quote: ${i.name} — ${money(i.price)}, merchant ${i.merchant}, in stock: ${i.stock > 0 ? "yes" : "no"}.`,
      data: { item: i },
    };
  }
  if (t.includes("order")) {
    const itemId = findItemId(request) ?? request.replace(/.*order\s*/i, "").trim();
    const r = await callTool("place_order", { itemId });
    return { text: r.text, data: r.result };
  }
  const r = await callTool("list_items", {});
  const items = r.result?.items ?? [];
  const lines = items.map((i) => `- ${i.name} (${i.id}) — ${money(i.price)} [${i.merchant}]`);
  return { text: `Store catalog:\n${lines.join("\n")}`, data: { items } };
}
