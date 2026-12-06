// PolicyGate site actions — the operations the agent network may call on this
// site. Registered with the runtime from agent-manifest.json ("actions").
//
// The policy engine and the receipt ledger live here, in page state shared by
// the UI (app.js imports this same module URL). The agents never touch the
// engine directly: they propose, the actions decide. execute_purchase
// re-checks the policy itself (defense in depth, like AgentWallet.execute),
// so even a misbehaving model cannot spend past the visitor's rules.

import { PolicyEngine, decodeBits } from "./policy-engine.js";

export const DEFAULT_POLICY = {
  maxPerTx: 25, // USD per transaction
  dailyCap: 60, // USD per rolling 24h window
  cooldownSeconds: 20,
  allowlistEnabled: true,
  allowlist: ["policygate-store"],
  windowSeconds: 24 * 3600,
};

export const state = {
  engine: new PolicyEngine(DEFAULT_POLICY),
  receipts: [],
  lastHash: "0".repeat(64),
};

async function sha256Hex(text) {
  const buf = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function registerActions(actions) {
  actions.register({
    name: "get_policy_state",
    description:
      "Read the visitor's spending policy (per-transaction cap, daily cap, cooldown, allowlist) and current accounting (spent in window, cooldown remaining).",
    effect: "read",
    inputSchema: { type: "object", properties: {} },
    execute: async () => state.engine.state(),
  });

  actions.register({
    name: "preview_purchase",
    description:
      "Check a proposed purchase against the policy without executing it. Returns diagnostic bits (1 per-transaction cap, 2 daily cap, 4 cooldown, 8 merchant not allowlisted) and plain-language reasons.",
    effect: "read",
    inputSchema: {
      type: "object",
      properties: {
        merchant: { type: "string", description: "Merchant id selling the item" },
        amount: { type: "number", description: "Amount in USD" },
      },
      required: ["merchant", "amount"],
    },
    execute: async ({ merchant, amount }) => {
      const bits = state.engine.check(merchant, amount);
      return {
        bits,
        allowed: bits === 0,
        reasons: decodeBits(bits),
        spentInWindow: state.engine.spentInCurrentWindow(),
        cooldownRemaining: state.engine.cooldownRemaining(),
      };
    },
  });

  actions.register({
    name: "execute_purchase",
    description:
      "Execute an approved purchase: re-checks the policy, and only if bits = 0 records the spend and returns an order reference. If any rule fires, returns ok:false with the bits and changes nothing.",
    effect: "write",
    inputSchema: {
      type: "object",
      properties: {
        merchant: { type: "string" },
        itemId: { type: "string" },
        itemName: { type: "string" },
        amount: { type: "number" },
      },
      required: ["merchant", "itemId", "amount"],
    },
    execute: async ({ merchant, itemId, itemName, amount }) => {
      const bits = state.engine.check(merchant, amount);
      if (bits !== 0) {
        return { ok: false, bits, reasons: decodeBits(bits), spentInWindow: state.engine.spentInCurrentWindow() };
      }
      state.engine.recordSpend(amount);
      const orderRef = "PG-" + (await sha256Hex(`${merchant}|${itemId}|${amount}|${Date.now()}`)).slice(0, 10).toUpperCase();
      return { ok: true, bits: 0, orderRef, spentInWindow: state.engine.spentInCurrentWindow() };
    },
  });

  actions.register({
    name: "record_receipt",
    description:
      "Append a receipt for a purchase attempt (approved or rejected) to the hash-chained audit log.",
    effect: "write",
    inputSchema: {
      type: "object",
      properties: {
        merchant: { type: "string" },
        itemId: { type: "string" },
        itemName: { type: "string" },
        amount: { type: "number" },
        outcome: { type: "string", enum: ["approved", "rejected"] },
        bits: { type: "integer" },
        orderRef: { type: "string" },
      },
      required: ["merchant", "itemId", "amount", "outcome", "bits"],
    },
    execute: async (r) => {
      const receipt = {
        id: state.receipts.length + 1,
        at: new Date().toISOString(),
        merchant: r.merchant,
        itemId: r.itemId,
        itemName: r.itemName ?? r.itemId,
        amount: r.amount,
        outcome: r.outcome,
        bits: r.bits,
        reasons: decodeBits(r.bits),
        orderRef: r.orderRef ?? null,
        spentAfter: state.engine.spentInCurrentWindow(),
        prevHash: state.lastHash,
      };
      receipt.hash = await sha256Hex(JSON.stringify({ ...receipt, hash: undefined }));
      state.lastHash = receipt.hash;
      state.receipts.push(receipt);
      return { ok: true, receiptId: receipt.id, hash: receipt.hash.slice(0, 12) };
    },
  });

  actions.register({
    name: "get_audit_log",
    description: "Read all receipts recorded so far in this tab, oldest first.",
    effect: "read",
    inputSchema: { type: "object", properties: {} },
    execute: async () => ({ receipts: state.receipts }),
  });
}

/** Verify the receipt hash chain (used by the UI's "verify chain" button). */
export async function verifyChain() {
  let prev = "0".repeat(64);
  for (const receipt of state.receipts) {
    if (receipt.prevHash !== prev) return { ok: false, at: receipt.id };
    const hash = await sha256Hex(JSON.stringify({ ...receipt, hash: undefined }));
    if (hash !== receipt.hash) return { ok: false, at: receipt.id };
    prev = hash;
  }
  return { ok: true, count: state.receipts.length };
}
