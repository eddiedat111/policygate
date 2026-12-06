// PolicyGate Store site actions — catalog reads and demo orders.
// The catalog itself is public data (catalog.json, declared in the manifest's
// "data" section); these actions are the grounded capabilities visiting
// agents call. When this network runs inside a caller's browser (spec §3.2),
// the caller runtime loads this module from the store origin after consent.

export function registerActions(actions, { data } = {}) {
  const catalog = data?.catalog ?? { items: [] };
  const byId = new Map(catalog.items.map((i) => [i.id, i]));
  let orderSeq = 0;

  actions.register({
    name: "list_items",
    description: "List every item for sale with id, name, price in USD, merchant and stock.",
    effect: "read",
    inputSchema: { type: "object", properties: {} },
    execute: async () => ({ items: catalog.items }),
  });

  actions.register({
    name: "get_quote",
    description: "Quote one item by id: name, price in USD, merchant and stock.",
    effect: "read",
    inputSchema: {
      type: "object",
      properties: { itemId: { type: "string" } },
      required: ["itemId"],
    },
    execute: async ({ itemId }) => {
      const item = byId.get(itemId);
      if (!item) return { item: null, reason: `Unknown item id: ${itemId}` };
      return { item };
    },
  });

  actions.register({
    name: "place_order",
    description: "Place a demo order for one item. No real payment is taken.",
    effect: "write",
    inputSchema: {
      type: "object",
      properties: { itemId: { type: "string" } },
      required: ["itemId"],
    },
    execute: async ({ itemId }) => {
      const item = byId.get(itemId);
      if (!item) return { ok: false, reason: `Unknown item id: ${itemId}` };
      if (item.stock <= 0) return { ok: false, reason: `${item.name} is out of stock.` };
      item.stock -= 1;
      orderSeq += 1;
      return { ok: true, orderId: `STORE-${String(orderSeq).padStart(4, "0")}`, item: item.name, price: item.price };
    },
  });
}
