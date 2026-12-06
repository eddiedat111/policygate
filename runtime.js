// PolicyGate browser runtime — a compact implementation of the Open Agentic
// Web MVP Profile (worldwide_agentic_web_mvp_spec.md, MVP Profile 0.3).
//
// What it does, per the spec:
//  - Loads a site's agent-manifest.json and the resolved network definition
//    (<name>.network.json, Neuro SAN data model) and validates them before
//    any model call (§3.1 parse and validate).
//  - Runs the agent graph in JavaScript: front agent, internal delegation,
//    registered site actions with argument validation and confirmation for
//    writes (§3.1), bounded steps/depth (§3.1 bound execution).
//  - Loads a peer site's network by URL after a consent check, runs it
//    locally in the caller's browser, and returns only its answer — private
//    context (sly_data) is deny-by-default across the boundary (§3.2, §5).
//  - Pluggable inference (§4): demo mode uses a deterministic scripted model
//    (no key needed); BYOK mode calls an OpenAI-compatible router with the
//    visitor's key, which is attached only to router requests.
//
// This file is DOM-free so it can also run under Node for smoke tests; the
// page (app.js) injects fetch, consent, confirmation and trace callbacks.

export class RuntimeError extends Error {}

// ---------------------------------------------------------------------------
// Loading and validation
// ---------------------------------------------------------------------------

function joinUrl(base, path) {
  return new URL(path, base.endsWith("/") ? base : base + "/").href;
}

/** Split a peer network URL into { siteBase, networkName } per spec §3.2.1. */
export function splitPeerUrl(url) {
  const u = new URL(url);
  const parts = u.pathname.split("/").filter(Boolean);
  const networkName = parts.pop();
  if (!networkName) throw new RuntimeError(`Peer URL has no network name: ${url}`);
  const siteBase = u.origin + (parts.length ? "/" + parts.join("/") : "") + "/";
  return { siteBase, networkName };
}

export function validateNetwork(network, frontMan) {
  if (!network || !Array.isArray(network.tools) || network.tools.length === 0) {
    throw new RuntimeError("Network definition has no agents (tools).");
  }
  const names = new Set();
  for (const agent of network.tools) {
    if (!agent.name) throw new RuntimeError("Agent without a name.");
    if (names.has(agent.name)) throw new RuntimeError(`Duplicate agent name: ${agent.name}`);
    names.add(agent.name);
  }
  if (frontMan && !names.has(frontMan)) {
    throw new RuntimeError(`Front agent "${frontMan}" not found in network.`);
  }
  for (const agent of network.tools) {
    for (const tool of agent.tools ?? []) {
      if (typeof tool === "string" && !tool.startsWith("http") && !names.has(tool)) {
        // May be a site action or a symbolic peer link; resolved at run time.
        continue;
      }
    }
  }
  return network;
}

/** Expand {placeholder} tokens from commondefs.replacement_strings (once). */
export function expandInstructions(network, agent) {
  const defs = network.commondefs?.replacement_strings ?? {};
  let text = agent.instructions ?? "";
  for (const [key, value] of Object.entries(defs)) {
    text = text.split(`{${key}}`).join(value);
  }
  return text;
}

// ---------------------------------------------------------------------------
// Runtime
// ---------------------------------------------------------------------------

export class AgentRuntime {
  /**
   * @param {object} opts
   * @param {Function} opts.fetchImpl   fetch-compatible function
   * @param {Function} opts.model       model adapter: async ({agent, instructions, request, tools, history, callTool}) => {text}
   * @param {Function} [opts.onTrace]   (event) => void — observable execution (§5)
   * @param {Function} [opts.consent]   async ({origin, purpose, requestPreview}) => boolean
   * @param {Function} [opts.confirm]   async ({action, args}) => boolean — for write actions
   * @param {number}   [opts.maxDepth]  composition depth limit
   * @param {number}   [opts.maxSteps]  agent invocations per run
   */
  constructor(opts) {
    this.fetch = opts.fetchImpl ?? ((...a) => fetch(...a));
    this.model = opts.model;
    this.onTrace = opts.onTrace ?? (() => {});
    this.consent = opts.consent ?? (async () => false); // fail closed by default
    this.confirm = opts.confirm ?? (async () => false);
    this.maxDepth = opts.maxDepth ?? 4;
    this.maxSteps = opts.maxSteps ?? 24;
    this.sites = new Map(); // siteBase -> { manifest, networks: Map, actions }
    this.consentedOrigins = new Set();
    this.stepsUsed = 0;
  }

  trace(event) {
    this.onTrace({ at: new Date().toISOString(), ...event });
  }

  async fetchJson(url) {
    const res = await this.fetch(url);
    if (!res.ok) throw new RuntimeError(`Fetch failed ${res.status}: ${url}`);
    return res.json();
  }

  /** Load a site's manifest + one network + its action module (if same-origin code is allowed). */
  async loadSite(siteBase, networkName, { actionModuleLoader = null } = {}) {
    const base = siteBase.endsWith("/") ? siteBase : siteBase + "/";
    let site = this.sites.get(base);
    if (!site) {
      const manifest = await this.fetchJson(joinUrl(base, "agent-manifest.json"));
      site = { base, manifest, networks: new Map(), actions: new Map(), data: {} };
      this.sites.set(base, site);
      // Public data artifacts declared by the site (e.g. a store catalog).
      for (const [key, path] of Object.entries(manifest.data ?? {})) {
        site.data[key] = await this.fetchJson(joinUrl(base, path));
      }
      if (actionModuleLoader && manifest.actions?.module) {
        const mod = await actionModuleLoader(joinUrl(base, manifest.actions.module));
        const registry = { register: (def) => site.actions.set(def.name, def) };
        mod.registerActions(registry, { data: site.data, site });
      }
    }
    if (networkName && !site.networks.has(networkName)) {
      const entry = (site.manifest.networks ?? []).find((n) => n.name === networkName);
      if (!entry) throw new RuntimeError(`Network "${networkName}" not in manifest at ${base}`);
      const network = await this.fetchJson(joinUrl(base, entry.hocon));
      validateNetwork(network, entry.front_man);
      site.networks.set(networkName, { entry, network });
    }
    return site;
  }

  /** Resolve a symbolic peer link through links.json (spec §3.3). */
  async resolveLink(site, networkName, symbolic) {
    try {
      const links = await this.fetchJson(joinUrl(site.base, "links.json"));
      const url = links?.networks?.[networkName]?.[symbolic];
      if (url) return new URL(url, site.base).href;
    } catch {
      /* no links.json — fall through */
    }
    return null;
  }

  /** Run a network's front agent with a plain-language request. */
  async run(siteBase, networkName, request, opts = {}) {
    this.stepsUsed = 0;
    const site = await this.loadSite(siteBase, networkName, opts);
    const { entry } = site.networks.get(networkName);
    return this.runAgent(site, networkName, entry.front_man, request, {
      depth: 0,
      slyData: opts.slyData ?? {},
      actionModuleLoader: opts.actionModuleLoader ?? null,
    });
  }

  async runAgent(site, networkName, agentName, request, ctx) {
    if (ctx.depth > this.maxDepth) throw new RuntimeError("Composition depth limit exceeded.");
    if (++this.stepsUsed > this.maxSteps) throw new RuntimeError("Agent invocation budget exceeded.");
    const { network } = site.networks.get(networkName);
    const agent = network.tools.find((a) => a.name === agentName);
    if (!agent) throw new RuntimeError(`Agent not found: ${agentName}`);

    this.trace({ type: "agent_start", site: site.base, network: networkName, agent: agentName, request: String(request).slice(0, 200) });

    const callTool = (toolName, args) =>
      this.callTool(site, networkName, agent, toolName, args, ctx);

    const result = await this.model({
      agent,
      instructions: expandInstructions(network, agent),
      request,
      tools: this.describeTools(site, network, agent),
      slyData: ctx.slyData,
      callTool,
      runtime: this,
    });

    const text = typeof result === "string" ? result : result?.text ?? "";
    this.trace({ type: "agent_done", agent: agentName, text: String(text).slice(0, 300) });
    return { text, data: typeof result === "object" ? result.data : undefined };
  }

  /** Tools visible to an agent: sub-agents, site actions, peer links. */
  describeTools(site, network, agent) {
    const out = [];
    for (const tool of agent.tools ?? []) {
      if (typeof tool === "string") {
        const sub = network.tools.find((a) => a.name === tool);
        if (sub) {
          out.push({ kind: "agent", name: tool, description: sub.function?.description ?? "", parameters: sub.function?.parameters });
        } else if (site.actions.has(tool)) {
          const def = site.actions.get(tool);
          out.push({ kind: "action", name: tool, description: def.description, parameters: def.inputSchema, effect: def.effect });
        } else if (tool.startsWith("http")) {
          out.push({ kind: "peer", name: tool, description: `Peer agent network at ${tool}`, parameters: { type: "object", properties: { request: { type: "string" } }, required: ["request"] } });
        } else {
          out.push({ kind: "peer", name: tool, description: `Peer agent network (symbolic link "${tool}")`, parameters: { type: "object", properties: { request: { type: "string" } }, required: ["request"] } });
        }
      } else if (tool && typeof tool === "object" && tool.url) {
        out.push({ kind: "mcp", name: tool.url, description: "MCP server (not executed by this runtime)", parameters: {} });
      }
    }
    return out;
  }

  async callTool(site, networkName, fromAgent, toolName, args = {}, ctx) {
    const { network } = site.networks.get(networkName);

    // 1) Internal agent delegation.
    if (network.tools.some((a) => a.name === toolName)) {
      const request = typeof args === "string" ? args : args.request ?? JSON.stringify(args);
      return this.runAgent(site, networkName, toolName, request, { ...ctx, depth: ctx.depth + 1 });
    }

    // 2) Registered site action (same origin).
    if (site.actions.has(toolName)) {
      const def = site.actions.get(toolName);
      this.trace({ type: "action_call", action: toolName, args });
      if (def.effect === "write") {
        const ok = await this.confirm({ action: toolName, args, site: site.base });
        if (!ok) {
          this.trace({ type: "action_cancelled", action: toolName });
          return { status: "cancelled", text: "The visitor declined. Nothing happened." };
        }
      }
      try {
        const result = await def.execute(args, { slyData: ctx.slyData, site, runtime: this });
        this.trace({ type: "action_result", action: toolName, result });
        return { status: "succeeded", result, text: JSON.stringify(result) };
      } catch (err) {
        this.trace({ type: "action_error", action: toolName, error: String(err?.message ?? err) });
        return { status: "error", text: `Error from tool: ${err?.message ?? err}` };
      }
    }

    // 3) Peer network (URL or symbolic link).
    const peerUrl = toolName.startsWith("http")
      ? toolName
      : await this.resolveLink(site, networkName, toolName);
    if (peerUrl) {
      return this.callPeer(peerUrl, args, ctx);
    }

    // 4) MCP or unknown — fail closed, report clearly (spec §2.1, §5).
    this.trace({ type: "tool_unavailable", tool: toolName });
    return { status: "error", text: `Error from tool: capability "${toolName}" is unavailable in this runtime.` };
  }

  /** Load and run a peer network locally after consent (spec §3.2). */
  async callPeer(peerUrl, args, ctx) {
    const { siteBase, networkName } = splitPeerUrl(peerUrl);
    const origin = new URL(siteBase).origin;
    const request = typeof args === "string" ? args : args.request ?? "";

    if (!this.consentedOrigins.has(origin)) {
      const approved = await this.consent({
        origin,
        purpose: `Load and run the "${networkName}" agent network from ${origin} in your browser`,
        requestPreview: String(request).slice(0, 140),
      });
      this.trace({ type: "consent", origin, approved });
      if (!approved) return { status: "cancelled", text: "The user declined contacting the peer site." };
      this.consentedOrigins.add(origin);
    }

    // Private context does NOT cross the boundary (deny-by-default, §5).
    this.trace({ type: "peer_call", peer: peerUrl, request: String(request).slice(0, 140), slyDataForwarded: false });
    const peerSite = await this.loadSite(siteBase, networkName, {
      actionModuleLoader: ctx.actionModuleLoader,
    });
    const { entry } = peerSite.networks.get(networkName);
    const result = await this.runAgent(peerSite, networkName, entry.front_man, request, {
      ...ctx,
      depth: ctx.depth + 1,
      slyData: {}, // peer receives no private context
    });
    this.trace({ type: "peer_result", peer: peerUrl, text: String(result.text).slice(0, 200) });
    return { status: "succeeded", result: result.data, text: result.text };
  }
}
