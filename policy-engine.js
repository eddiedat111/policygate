// PolicyGate policy engine — a JavaScript port of the AgentGuard PolicyEngine
// (contracts/PolicyEngine.sol in the AgentGuard project). Same rules, same
// diagnostic bits, same rolling-window accounting, but running in the browser
// so an agent network can enforce spending policy before any purchase executes.
//
// Rules:
//   bit 0 (1) — per-transaction cap exceeded
//   bit 1 (2) — daily cap exceeded (rolling window)
//   bit 2 (4) — cooldown between transactions not elapsed
//   bit 3 (8) — merchant not on the allowlist
//
// A cap of 0 means "unlimited", exactly like the Solidity original.
// The clock is injectable so tests and demos can travel in time.

export const BIT_PER_TX = 1;
export const BIT_DAILY_CAP = 2;
export const BIT_COOLDOWN = 4;
export const BIT_NOT_ALLOWLISTED = 8;

export const BIT_NAMES = {
  [BIT_PER_TX]: "per-transaction cap exceeded",
  [BIT_DAILY_CAP]: "daily cap exceeded",
  [BIT_COOLDOWN]: "cooldown not elapsed",
  [BIT_NOT_ALLOWLISTED]: "merchant not on the allowlist",
};

/** Decode a bitmask into human-readable rule names. */
export function decodeBits(bits) {
  const names = [];
  for (const [bit, name] of Object.entries(BIT_NAMES)) {
    if (bits & Number(bit)) names.push(name);
  }
  return names;
}

export class PolicyEngine {
  /**
   * @param {object} policy
   * @param {number} policy.maxPerTx        max amount per transaction (0 = unlimited)
   * @param {number} policy.dailyCap        max amount per rolling window (0 = unlimited)
   * @param {number} policy.cooldownSeconds min seconds between transactions
   * @param {boolean} policy.allowlistEnabled
   * @param {string[]} policy.allowlist     merchant ids allowed when enabled
   * @param {number} policy.windowSeconds   rolling window length (default 24h)
   * @param {() => number} [now]            clock, seconds since epoch
   */
  constructor(policy = {}, now = () => Date.now() / 1000) {
    this.now = now;
    this.setPolicy(policy);
    this.accounting = { spentInWindow: 0, windowStart: 0, lastTxAt: 0 };
  }

  setPolicy(policy = {}) {
    this.policy = {
      maxPerTx: policy.maxPerTx ?? 0,
      dailyCap: policy.dailyCap ?? 0,
      cooldownSeconds: policy.cooldownSeconds ?? 0,
      allowlistEnabled: policy.allowlistEnabled ?? false,
      windowSeconds: policy.windowSeconds ?? 24 * 3600,
    };
    this.allowlist = new Set(policy.allowlist ?? []);
  }

  setAllowlisted(merchant, allowed) {
    if (allowed) this.allowlist.add(merchant);
    else this.allowlist.delete(merchant);
  }

  _currentWindowSpend() {
    const a = this.accounting;
    if (a.windowStart === 0 || this.now() >= a.windowStart + this.policy.windowSeconds) {
      return 0;
    }
    return a.spentInWindow;
  }

  /** Spend inside the active window (0 once it rolls over). */
  spentInCurrentWindow() {
    return this._currentWindowSpend();
  }

  /** Seconds until the cooldown allows the next transaction (0 = ready). */
  cooldownRemaining() {
    const a = this.accounting;
    if (!this.policy.cooldownSeconds || a.lastTxAt === 0) return 0;
    return Math.max(0, a.lastTxAt + this.policy.cooldownSeconds - this.now());
  }

  /**
   * Evaluate a prospective purchase.
   * @returns {number} 0 if allowed, otherwise a bitmask of violated rules.
   */
  check(merchant, value) {
    const p = this.policy;
    const a = this.accounting;
    let bits = 0;

    if (p.maxPerTx !== 0 && value > p.maxPerTx) bits |= BIT_PER_TX;

    const spent = this._currentWindowSpend();
    if (p.dailyCap !== 0 && spent + value > p.dailyCap) bits |= BIT_DAILY_CAP;

    if (p.cooldownSeconds !== 0 && a.lastTxAt !== 0) {
      if (this.now() < a.lastTxAt + p.cooldownSeconds) bits |= BIT_COOLDOWN;
    }

    if (p.allowlistEnabled && !this.allowlist.has(merchant)) bits |= BIT_NOT_ALLOWLISTED;

    return bits;
  }

  /** Record a successful spend. Call only after the purchase executed. */
  recordSpend(value) {
    const a = this.accounting;
    if (a.windowStart === 0 || this.now() >= a.windowStart + this.policy.windowSeconds) {
      a.windowStart = this.now();
      a.spentInWindow = 0;
    }
    a.spentInWindow += value;
    a.lastTxAt = this.now();
  }

  /** Snapshot for display / receipts. */
  state() {
    return {
      policy: { ...this.policy, allowlist: [...this.allowlist] },
      spentInWindow: this.spentInCurrentWindow(),
      windowStart: this.accounting.windowStart,
      lastTxAt: this.accounting.lastTxAt,
      cooldownRemaining: this.cooldownRemaining(),
    };
  }
}
