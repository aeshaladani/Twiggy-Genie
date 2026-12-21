/**
 * End-to-end smoke test for the stateless /mcp Streamable HTTP endpoint.
 *
 * Usage:
 *   BASE_URL=http://localhost:3000 npx tsx scripts/mcp-smoke.ts
 */

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000";

async function mcpCall(
  token: string,
  method: string,
  params: Record<string, unknown>,
  id: number,
) {
  const res = await fetch(`${BASE_URL}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });

  if (!res.ok) {
    throw new Error(`MCP ${method} failed with HTTP ${res.status}: ${await res.text()}`);
  }
  return res.json() as Promise<{ result?: Record<string, unknown>; error?: unknown }>;
}

async function main() {
  // 1. Verify 401 on invalid token
  const unauth = await fetch(`${BASE_URL}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: "Bearer invalid-token",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  if (unauth.status !== 401) {
    throw new Error(`Expected 401 for invalid token, got ${unauth.status}`);
  }
  console.log("1. Invalid token -> 401 OK");

  // 2. Mint fresh eval bearer token
  const tokenRes = await fetch(`${BASE_URL}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 500,
    }),
  });
  if (!tokenRes.ok) {
    throw new Error(`POST /api/eval/token failed: ${tokenRes.status}`);
  }
  const { token } = (await tokenRes.json()) as { token: string };
  console.log("2. Eval token minted OK");

  // 3. Initialize + list tools
  await mcpCall(
    token,
    "initialize",
    {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "mcp-smoke", version: "0.1.0" },
    },
    1,
  );
  const toolsList = await mcpCall(token, "tools/list", {}, 2);
  console.log("3. Tools listed:", (toolsList.result?.tools as Array<{ name: string }>)?.map((t) => t.name));

  // 4. Search -> Menu -> Add -> Preview -> Place -> Track -> Cancel
  const search = await mcpCall(
    token,
    "tools/call",
    { name: "search_restaurants", arguments: { spiceMin: 3, maxEtaMin: 30 } },
    3,
  );
  console.log("4. search_restaurants:", JSON.stringify(search.result?.structuredContent));

  const menu = await mcpCall(
    token,
    "tools/call",
    { name: "get_menu", arguments: { restaurantId: "rest-01" } },
    4,
  );
  console.log("5. get_menu dishes:", ((menu.result?.structuredContent as { data?: { dishes?: unknown[] } })?.data?.dishes ?? []).length);

  // Failure case: peanut dish must be blocked
  const peanutAttempt = await mcpCall(
    token,
    "tools/call",
    { name: "add_to_cart", arguments: { dishId: "dish-006", quantity: 1 } },
    5,
  );
  console.log("6. Peanut dish blocked:", JSON.stringify(peanutAttempt.result?.structuredContent));

  // Safe veg dish
  await mcpCall(
    token,
    "tools/call",
    { name: "add_to_cart", arguments: { dishId: "dish-001", quantity: 1 } },
    6,
  );
  await mcpCall(token, "tools/call", { name: "view_cart", arguments: {} }, 7);

  // Failure case: place_order with bogus confirmationId
  const badPlace = await mcpCall(
    token,
    "tools/call",
    { name: "place_order", arguments: { confirmationId: "bogus-id" } },
    8,
  );
  console.log("7. Invalid confirmationId blocked:", JSON.stringify(badPlace.result?.structuredContent));

  const preview = await mcpCall(
    token,
    "tools/call",
    { name: "preview_order", arguments: {} },
    9,
  );
  const confirmationId = (preview.result?.structuredContent as { data: { confirmationId: string } }).data.confirmationId;

  const placed = await mcpCall(
    token,
    "tools/call",
    { name: "place_order", arguments: { confirmationId } },
    10,
  );
  const orderId = (placed.result?.structuredContent as { data: { orderId: string } }).data.orderId;
  console.log("8. Order placed:", orderId);

  const tracked = await mcpCall(token, "tools/call", { name: "track_order", arguments: { orderId } }, 11);
  console.log("9. Tracked:", JSON.stringify(tracked.result?.structuredContent));

  const cancelled = await mcpCall(
    token,
    "tools/call",
    { name: "cancel_order", arguments: { orderId, reason: "Smoke test" } },
    12,
  );
  console.log("10. Cancelled:", JSON.stringify(cancelled.result?.structuredContent));
}

main().catch((err) => {
  console.error("MCP smoke failed:", err);
  process.exit(1);
});
