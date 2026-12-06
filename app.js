// PolicyGate page wiring: builds the runtime, connects the chat, policy
// panel, budget status, audit log and trace to the agent network.

import { AgentRuntime } from "./runtime.js";
import { createDemoModel } from "./demo-model.js";
import { createByokModel } from "./byok-model.js";
import { state, verifyChain } from "./site-actions.js";

const base = new URL(".", location.href).href;
const $ = (id) => document.getElementById(id);
const money = (n) => `$${Number(n).toFixed(2)}`;

// --- modal (consent + write confirmation) -----------------------------------
let modalResolve = null;
function showModal(title, body, approveLabel = "Approve") {
  $("modalTitle").textContent = title;
  $("modalBody").textContent = body;
  $("modalApprove").textContent = approveLabel;
  $("modalBackdrop").hidden = false;
  return new Promise((resolve) => { modalResolve = resolve; });
}
$("modalApprove").addEventListener("click", () => { $("modalBackdrop").hidden = true; modalResolve?.(true); });
$("modalDecline").addEventListener("click", () => { $("modalBackdrop").hidden = true; modalResolve?.(false); });

// --- model selection ---------------------------------------------------------
const BYOK_KEY = "policygate.byok";
function currentModel() {
  try {
    const cfg = JSON.parse(localStorage.getItem(BYOK_KEY) ?? "null");
    if (cfg?.baseUrl && cfg?.model) {
      $("modeBadge").textContent = `LLM mode — ${cfg.model} (your key)`;
      return createByokModel(cfg);
    }
  } catch { /* fall through to demo */ }
  $("modeBadge").textContent = "Demo mode — no key needed";
  return createDemoModel();
}

$("byokSave").addEventListener("click", () => {
  const cfg = {
    baseUrl: $("byokUrl").value.trim(),
    model: $("byokModel").value.trim(),
    apiKey: $("byokKey").value.trim(),
  };
  if (!cfg.baseUrl || !cfg.model) { addMsg("system", "Enter a router base URL and a model name first."); return; }
  localStorage.setItem(BYOK_KEY, JSON.stringify(cfg));
  runtime.model = currentModel();
  addMsg("system", `LLM mode on: ${cfg.model} via ${cfg.baseUrl}. Your key stays in this browser.`);
});
$("byokClear").addEventListener("click", () => {
  localStorage.removeItem(BYOK_KEY);
  runtime.model = currentModel();
  addMsg("system", "Back to demo mode (deterministic scripted model).");
});

// --- runtime -----------------------------------------------------------------
const runtime = new AgentRuntime({
  model: currentModel(),
  onTrace: renderTrace,
  consent: ({ origin, purpose, requestPreview }) =>
    showModal(
      "Contact a peer agentic site?",
      `${purpose}\n\nOrigin: ${origin}\nRequest preview: "${requestPreview}"\n\nThe peer's network runs in your browser. Your policy, budget and audit data are NOT sent to it.`,
      "Allow"
    ),
  confirm: ({ action, args }) =>
    showModal(
      "Confirm action",
      `The agent wants to run "${action}" with:\n${JSON.stringify(args, null, 2)}`,
      "Run it"
    ),
});

const actionModuleLoader = (url) => import(url);

// --- chat --------------------------------------------------------------------
function mdLite(text) {
  return text
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\n/g, "<br>");
}
function addMsg(kind, text) {
  const div = document.createElement("div");
  div.className = `msg ${kind}`;
  div.innerHTML = kind === "agent" ? mdLite(text) : "";
  if (kind !== "agent") div.textContent = text;
  $("chatLog").appendChild(div);
  $("chatLog").scrollTop = $("chatLog").scrollHeight;
}

async function ask(text) {
  addMsg("user", text);
  $("sendBtn").disabled = true;
  try {
    const { text: reply } = await runtime.run(base, "policygate", text, {
      actionModuleLoader,
      slyData: { policy_state: state.engine.state() },
    });
    addMsg("agent", reply || "(no reply)");
  } catch (err) {
    addMsg("agent", `Something failed: ${err.message}`);
  } finally {
    $("sendBtn").disabled = false;
    renderAudit();
    renderBudget();
  }
}

$("chatForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("chatInput").value.trim();
  if (!text) return;
  $("chatInput").value = "";
  ask(text);
});

// Sample query chips from the manifest.
fetch(new URL("agent-manifest.json", base))
  .then((r) => r.json())
  .then((m) => {
    for (const q of m.networks[0].sample_queries ?? []) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip";
      b.textContent = q;
      b.addEventListener("click", () => ask(q));
      $("chips").appendChild(b);
    }
  })
  .catch(() => {});

// --- policy panel -------------------------------------------------------------
function fillPolicyInputs() {
  const p = state.engine.policy;
  $("polPerTx").value = p.maxPerTx;
  $("polDaily").value = p.dailyCap;
  $("polCooldown").value = p.cooldownSeconds;
  $("polAllowlistOn").checked = p.allowlistEnabled;
  $("polAllowlist").value = [...state.engine.allowlist].join(", ");
}
$("polApply").addEventListener("click", () => {
  state.engine.setPolicy({
    maxPerTx: Number($("polPerTx").value) || 0,
    dailyCap: Number($("polDaily").value) || 0,
    cooldownSeconds: Number($("polCooldown").value) || 0,
    allowlistEnabled: $("polAllowlistOn").checked,
    allowlist: $("polAllowlist").value.split(",").map((s) => s.trim()).filter(Boolean),
    windowSeconds: 24 * 3600,
  });
  addMsg("system", "Policy updated — the next purchase is judged by the new rules.");
  renderBudget();
});

// --- budget + audit rendering -------------------------------------------------
function renderBudget() {
  const s = state.engine.state();
  const cap = s.policy.dailyCap;
  const pct = cap ? Math.min(100, (s.spentInWindow / cap) * 100) : 0;
  $("budgetBox").innerHTML =
    `Spent in current 24h window: <strong>${money(s.spentInWindow)}</strong>` +
    (cap ? ` of ${money(cap)} (${money(Math.max(0, cap - s.spentInWindow))} left)` : " (no daily cap)") +
    `<div class="bar"><div class="fill" style="width:${pct}%"></div></div>` +
    `Per-transaction cap: ${s.policy.maxPerTx ? money(s.policy.maxPerTx) : "unlimited"} · ` +
    `Cooldown: ${s.cooldownRemaining > 0 ? `${Math.ceil(s.cooldownRemaining)}s remaining` : "ready"} · ` +
    `Receipts: ${state.receipts.length}`;
}
setInterval(renderBudget, 1000);

function renderAudit() {
  const tbody = $("auditTable").querySelector("tbody");
  if (state.receipts.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="hint">No purchase attempts yet.</td></tr>`;
    return;
  }
  tbody.innerHTML = state.receipts
    .map(
      (r) => `<tr>
        <td>${r.id}</td>
        <td>${new Date(r.at).toLocaleTimeString()}</td>
        <td>${r.itemName}</td>
        <td>${r.merchant}</td>
        <td>${money(r.amount)}</td>
        <td class="outcome-${r.outcome}">${r.outcome}</td>
        <td>${r.bits ? `bits ${r.bits} — ${r.reasons.join("; ")}` : "bits 0"}</td>
        <td>${r.orderRef ?? "—"}</td>
      </tr>`
    )
    .join("");
}
$("verifyBtn").addEventListener("click", async () => {
  const v = await verifyChain();
  $("verifyOut").textContent = v.ok ? `✓ chain intact (${v.count} receipts)` : `✗ chain broken at receipt ${v.at}`;
});

// --- trace --------------------------------------------------------------------
function renderTrace(ev) {
  const li = document.createElement("li");
  const label = {
    agent_start: `▶ <b>${ev.agent}</b> ← "${ev.request}"`,
    agent_done: `✔ <b>${ev.agent}</b> → "${ev.text}"`,
    action_call: `⚙ action <b>${ev.action}</b> ${JSON.stringify(ev.args)}`,
    action_result: `⚙ <b>${ev.action}</b> result: ${(JSON.stringify(ev.result) ?? "").slice(0, 160)}`,
    action_cancelled: `✋ <b>${ev.action}</b> declined by visitor`,
    action_error: `⚠ <b>${ev.action}</b> error: ${ev.error}`,
    consent: `🔐 consent for ${ev.origin}: ${ev.approved ? "approved" : "declined"}`,
    peer_call: `⇄ peer call → ${ev.peer} "${ev.request}" (private context forwarded: ${ev.slyDataForwarded})`,
    peer_result: `⇄ peer reply: "${ev.text}"`,
    tool_unavailable: `⚠ unavailable capability: ${ev.tool}`,
  }[ev.type] ?? `${ev.type}`;
  li.innerHTML = label;
  $("traceLog").appendChild(li);
  $("traceLog").scrollTop = $("traceLog").scrollHeight;
}

fillPolicyInputs();
renderBudget();
addMsg("system", "PolicyGate ready. Demo mode: deterministic agents, no key needed. Try a sample question above.");
