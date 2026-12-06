// End-to-end smoke test: serves the site, then drives the real runtime +
// demo model through the full buy flow (browse → quote → policy → execute →
// receipt) and the rejection paths. Run: node tests/smoke.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AgentRuntime } from "../runtime.js";
import { createDemoModel } from "../demo-model.js";
import { state, verifyChain } from "../site-actions.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const PORT = 18099;
const base = `http://127.0.0.1:${PORT}/`;
let server;

before(async () => {
  server = spawn("node", ["serve.mjs", String(PORT)], { cwd: root, stdio: "ignore" });
  // Wait until the server answers.
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(base + "agent-manifest.json");
      if (r.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server did not start");
});

after(() => server?.kill());

function makeRuntime() {
  return new AgentRuntime({
    model: createDemoModel(),
    consent: async () => true,
    confirm: async () => true,
  });
}

// In Node, load action modules from disk instead of over HTTP.
const actionModuleLoader = async (url) => {
  const path = new URL(url).pathname;
  return import(pathToFileURL(root + path.replace(/^\//, "")).href);
};

test("artifacts are published and valid", async () => {
  const manifest = await (await fetch(base + "agent-manifest.json")).json();
  assert.equal(manifest.networks[0].name, "policygate");
  assert.equal(manifest.networks[0].front_man, "policygate_assistant");
  const network = await (await fetch(base + "policygate.network.json")).json();
  assert.equal(network.tools.length, 4);
  const storeManifest = await (await fetch(base + "store/agent-manifest.json")).json();
  assert.equal(storeManifest.networks[0].name, "policygate_store");
});

test("full flow: approved purchase, per-tx rejection, allowlist rejection, audit", async () => {
  const rt = makeRuntime();
  const run = (q) => rt.run(base, "policygate", q, { actionModuleLoader });

  // Browse the peer store.
  let r = await run("What can I buy from the store?");
  assert.match(r.text, /API Credits Pack/);
  assert.match(r.text, /Dataset License/);

  // Approved: $8 within all caps, allowlisted merchant.
  r = await run("Buy the API Credits Pack");
  assert.match(r.text, /Bought/);
  assert.match(r.text, /bits = 0/);
  assert.equal(state.receipts.length, 1);
  assert.equal(state.receipts[0].outcome, "approved");
  assert.equal(state.engine.spentInCurrentWindow(), 8);

  // Rejected: $40 over the $25 per-transaction cap (and inside cooldown → bits 1|4).
  r = await run("Buy the Dataset License");
  assert.match(r.text, /blocked/);
  assert.equal(state.receipts.length, 2);
  assert.equal(state.receipts[1].outcome, "rejected");
  assert.ok(state.receipts[1].bits & 1, "per-tx bit set");
  assert.equal(state.engine.spentInCurrentWindow(), 8, "rejection spends nothing");

  // Rejected: merchant shadow-deals is not allowlisted (bit 8).
  r = await run("Buy the mystery box");
  assert.equal(state.receipts.length, 3);
  assert.ok(state.receipts[2].bits & 8, "allowlist bit set");

  // Policy + audit readouts.
  r = await run("Show my spending policy and remaining budget");
  assert.match(r.text, /per-transaction cap \$25\.00/);
  r = await run("Show the audit log");
  assert.match(r.text, /Audit log \(3 receipts\)/);

  // Hash chain intact.
  const v = await verifyChain();
  assert.equal(v.ok, true);
});

test("runtime rejects a malformed network", async () => {
  const { validateNetwork } = await import("../runtime.js");
  assert.throws(() => validateNetwork({ tools: [] }), /no agents/);
  assert.throws(
    () => validateNetwork({ tools: [{ name: "a" }, { name: "a" }] }),
    /Duplicate/
  );
  assert.throws(
    () => validateNetwork({ tools: [{ name: "a" }] }, "missing_front"),
    /Front agent/
  );
});
