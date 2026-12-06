// Unit tests for the PolicyGate policy engine (AgentGuard PolicyEngine port).
// Run: node --test tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PolicyEngine,
  BIT_PER_TX,
  BIT_DAILY_CAP,
  BIT_COOLDOWN,
  BIT_NOT_ALLOWLISTED,
  decodeBits,
} from "../policy-engine.js";

function makeEngine(policyOverrides = {}) {
  let clock = 1_700_000_000;
  const engine = new PolicyEngine(
    {
      maxPerTx: 25,
      dailyCap: 60,
      cooldownSeconds: 20,
      allowlistEnabled: true,
      allowlist: ["policygate-store"],
      windowSeconds: 24 * 3600,
      ...policyOverrides,
    },
    () => clock
  );
  return { engine, advance: (s) => { clock += s; } };
}

test("allows an in-policy purchase", () => {
  const { engine } = makeEngine();
  assert.equal(engine.check("policygate-store", 8), 0);
});

test("per-tx cap: amount above maxPerTx sets bit 1", () => {
  const { engine } = makeEngine();
  assert.equal(engine.check("policygate-store", 40), BIT_PER_TX);
  assert.equal(engine.check("policygate-store", 25), 0); // exactly at cap passes
});

test("daily cap: cumulative spend inside the window sets bit 2", () => {
  const { engine, advance } = makeEngine({ cooldownSeconds: 0 });
  engine.recordSpend(20);
  advance(1);
  engine.recordSpend(20);
  advance(1);
  engine.recordSpend(20); // window total 60 = cap
  assert.equal(engine.spentInCurrentWindow(), 60);
  assert.equal(engine.check("policygate-store", 1), BIT_DAILY_CAP);
});

test("daily window rolls over after windowSeconds", () => {
  const { engine, advance } = makeEngine({ cooldownSeconds: 0 });
  engine.recordSpend(60);
  assert.equal(engine.check("policygate-store", 1), BIT_DAILY_CAP);
  advance(24 * 3600); // window expired
  assert.equal(engine.spentInCurrentWindow(), 0);
  assert.equal(engine.check("policygate-store", 25), 0);
});

test("cooldown: second purchase too soon sets bit 4, then clears", () => {
  const { engine, advance } = makeEngine();
  engine.recordSpend(8);
  assert.equal(engine.check("policygate-store", 8), BIT_COOLDOWN);
  assert.ok(engine.cooldownRemaining() > 0);
  advance(20);
  assert.equal(engine.cooldownRemaining(), 0);
  assert.equal(engine.check("policygate-store", 8), 0);
});

test("allowlist: unknown merchant sets bit 8; disabling allowlist clears it", () => {
  const { engine } = makeEngine();
  assert.equal(engine.check("shadow-deals", 5), BIT_NOT_ALLOWLISTED);
  engine.setAllowlisted("shadow-deals", true);
  assert.equal(engine.check("shadow-deals", 5), 0);
  engine.setAllowlisted("shadow-deals", false);
  assert.equal(engine.check("shadow-deals", 5), BIT_NOT_ALLOWLISTED);
  engine.setPolicy({ ...engine.policy, allowlistEnabled: false, allowlist: [] });
  assert.equal(engine.check("shadow-deals", 5), 0);
});

test("combined violations OR together and decode to names", () => {
  const { engine } = makeEngine();
  engine.recordSpend(50); // starts cooldown, 50/60 of daily cap used
  const bits = engine.check("shadow-deals", 40); // over per-tx, over daily, cooldown, not allowlisted
  assert.equal(bits, BIT_PER_TX | BIT_DAILY_CAP | BIT_COOLDOWN | BIT_NOT_ALLOWLISTED);
  assert.deepEqual(decodeBits(bits), [
    "per-transaction cap exceeded",
    "daily cap exceeded",
    "cooldown not elapsed",
    "merchant not on the allowlist",
  ]);
});

test("zero caps mean unlimited (Solidity semantics)", () => {
  const { engine } = makeEngine({ maxPerTx: 0, dailyCap: 0, cooldownSeconds: 0 });
  assert.equal(engine.check("policygate-store", 1_000_000), 0);
  engine.recordSpend(1_000_000);
  assert.equal(engine.check("policygate-store", 1_000_000), 0);
});

test("recordSpend resets the window when it has expired", () => {
  const { engine, advance } = makeEngine({ cooldownSeconds: 0 });
  engine.recordSpend(10);
  advance(24 * 3600 + 5);
  engine.recordSpend(7);
  assert.equal(engine.spentInCurrentWindow(), 7);
});

test("decodeBits(0) is empty", () => {
  assert.deepEqual(decodeBits(0), []);
});
