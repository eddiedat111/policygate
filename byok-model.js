// BYOK model adapter — runs the same agent network on a visitor-supplied
// LLM through any OpenAI-compatible router (Otari, OpenRouter, OpenAI, a
// local Ollama, ...). Per spec §4, the key stays in the caller's browser and
// is attached only to requests sent to the selected router — never to peer
// sites, manifests, prompts of other networks, or traces.
//
// The adapter speaks the runtime's model interface: it receives the agent,
// its (expanded) instructions, the request and the tool catalog, and returns
// the agent's final text. Tool calls are dispatched through callTool, so the
// same site actions enforce policy regardless of which model proposes them.

export function createByokModel({ baseUrl, model, apiKey, fetchImpl = (...a) => fetch(...a), maxRounds = 8 }) {
  if (!baseUrl || !model) throw new Error("BYOK needs a router base URL and a model name.");
  const endpoint = baseUrl.replace(/\/$/, "") + "/chat/completions";

  return async function byokModel({ agent, instructions, request, tools, callTool }) {
    const fnTools = tools.map((t) => ({
      type: "function",
      function: {
        name: t.name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64),
        description: t.description ?? "",
        parameters: t.parameters ?? { type: "object", properties: { request: { type: "string" } }, required: ["request"] },
      },
    }));
    const nameMap = new Map(tools.map((t) => [t.name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64), t.name]));

    const messages = [
      { role: "system", content: instructions || `You are the agent "${agent.name}".` },
      { role: "user", content: String(request) },
    ];

    for (let round = 0; round < maxRounds; round++) {
      const res = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({ model, messages, tools: fnTools.length ? fnTools : undefined, tool_choice: "auto" }),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new Error(`Router error ${res.status}: ${body.slice(0, 200)}`);
      }
      const data = await res.json();
      const msg = data.choices?.[0]?.message;
      if (!msg) throw new Error("Router returned no message.");
      messages.push(msg);

      const calls = msg.tool_calls ?? [];
      if (calls.length === 0) {
        return { text: msg.content ?? "" };
      }
      for (const call of calls) {
        const realName = nameMap.get(call.function.name) ?? call.function.name;
        let args = {};
        try {
          args = JSON.parse(call.function.arguments || "{}");
        } catch {
          args = { request: call.function.arguments ?? "" };
        }
        const result = await callTool(realName, args);
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: typeof result === "string" ? result : result.text ?? JSON.stringify(result),
        });
      }
    }
    return { text: "Stopped: model/tool round limit reached for this agent." };
  };
}
