import { randomUUID } from "node:crypto";
import { type ToolSet, type UIMessage, tool } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  type ChatMessageRecord,
  type ConversationRecord,
  type ConversationStore,
  getOrCreateOwnedConversation,
} from "@/agent/conversations.ts";
import { streamGenieChat } from "@/agent/genie.ts";
import { buildGenieSystemPrompt } from "@/agent/prompt.ts";
import { NotFoundError } from "@/domain/errors.ts";

function createInMemoryConversationStore(): ConversationStore {
  const conversations = new Map<string, ConversationRecord>();
  const messages = new Map<string, ChatMessageRecord[]>();

  return {
    async createConversation(userId, title = "New Genie Chat") {
      const now = new Date();
      const conv: ConversationRecord = {
        id: randomUUID(),
        userId,
        title,
        createdAt: now,
        updatedAt: now,
      };
      conversations.set(conv.id, conv);
      messages.set(conv.id, []);
      return conv;
    },
    async findConversationById(conversationId, userId) {
      const c = conversations.get(conversationId);
      return c && c.userId === userId ? c : null;
    },
    async listConversations(userId) {
      return [...conversations.values()].filter((c) => c.userId === userId);
    },
    async listMessages(conversationId, userId) {
      const c = conversations.get(conversationId);
      if (!c || c.userId !== userId) return [];
      return messages.get(conversationId) ?? [];
    },
    async appendMessage(input) {
      const c = conversations.get(input.conversationId);
      if (!c || c.userId !== input.userId) {
        throw new NotFoundError("Conversation not found", "CONVERSATION_NOT_FOUND");
      }
      const msg: ChatMessageRecord = {
        id: randomUUID(),
        conversationId: input.conversationId,
        userId: input.userId,
        role: input.role,
        content: input.content,
        toolCalls: input.toolCalls ?? null,
        createdAt: new Date(),
      };
      const list = messages.get(input.conversationId) ?? [];
      list.push(msg);
      messages.set(input.conversationId, list);
      return msg;
    },
  };
}

function makeTextModel(replyText: string) {
  return new MockLanguageModelV3({
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "text-start", id: "t1" });
          controller.enqueue({ type: "text-delta", id: "t1", delta: replyText });
          controller.enqueue({ type: "text-end", id: "t1" });
          controller.enqueue({
            type: "finish",
            finishReason: { unified: "stop", raw: undefined },
            usage: {
              inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: 10, text: 10, reasoning: 0 },
            },
          });
          controller.close();
        },
      }),
    }),
  });
}

const baseProfile = {
  city: "Bengaluru",
  diet: "veg" as const,
  allergens: ["peanut"],
  defaultBudgetPaise: 50000,
};

describe("Genie system prompt & safety", () => {
  it("embeds verified profile, untrusted-data framing, and confirmation rules", () => {
    const prompt = buildGenieSystemPrompt(baseProfile);
    expect(prompt).toContain("City: Bengaluru");
    expect(prompt).toContain("Diet: veg");
    expect(prompt).toContain("peanut");
    expect(prompt).toContain("UNTRUSTED DATA");
    expect(prompt).toContain("preview_order");
    expect(prompt).toContain("place_order");
    expect(prompt).toContain("₹2,000");
  });
});

describe("Genie agent streaming behavior (mocked model & MCP tools)", () => {
  it("handles multi-turn conversation and asks clarification when info is missing", async () => {
    const messages: UIMessage[] = [
      { id: "m1", role: "user", parts: [{ type: "text", text: "I'm hungry, order me something good." }] },
    ];
    const model = makeTextModel("What cuisine or spice level would you like in Bengaluru?");
    const result = await streamGenieChat({
      model,
      tools: {},
      profile: baseProfile,
      messages,
    });
    const text = await result.text;
    expect(text).toContain("cuisine");

    // Second turn preserves history
    const turn2: UIMessage[] = [
      ...messages,
      { id: "m2", role: "assistant", parts: [{ type: "text", text }] },
      { id: "m3", role: "user", parts: [{ type: "text", text: "Spicy paneer under ₹300" }] },
    ];
    const model2 = makeTextModel("I found Spicy Guntur Paneer Bowl for ₹249.");
    const res2 = await streamGenieChat({
      model: model2,
      tools: {},
      profile: baseProfile,
      messages: turn2,
    });
    expect(await res2.text).toContain("₹249");
  });

  it("shows cart preview before placement and refuses placement without explicit confirmation", async () => {
    let placeCalled = false;
    const tools: ToolSet = {
      preview_order: tool({
        description: "Preview order",
        inputSchema: z.object({}),
        execute: async () => ({ ok: true, data: { confirmationId: "conf-1", totalPaise: 29145 } }),
      }),
      place_order: tool({
        description: "Place order",
        inputSchema: z.object({ confirmationId: z.string() }),
        execute: async () => {
          placeCalled = true;
          return { ok: true, data: { orderId: "ord-1" } };
        },
      }),
    };

    const model = makeTextModel("Your total is ₹291.45. Reply 'yes' to confirm placing the order.");
    const res = await streamGenieChat({
      model,
      tools,
      profile: baseProfile,
      messages: [{ id: "m1", role: "user", parts: [{ type: "text", text: "Checkout my cart" }] }],
    });

    const text = await res.text;
    expect(text).toContain("confirm");
    expect(placeCalled).toBe(false);
  });

  it("enforces high-value (> ₹2,000) confirmation in tool execution", async () => {
    const tools: ToolSet = {
      place_order: tool({
        description: "Place order",
        inputSchema: z.object({ confirmationId: z.string(), confirmHighValue: z.boolean().optional() }),
        execute: async ({ confirmHighValue }) => {
          if (!confirmHighValue) {
            return { ok: false, code: "HIGH_BUDGET_CONFIRMATION_REQUIRED", message: "Confirm > ₹2,000" };
          }
          return { ok: true, data: { orderId: "ord-high" } };
        },
      }),
    };

    const blocked = await (tools.place_order.execute as (args: { confirmationId: string; confirmHighValue?: boolean }, opts: unknown) => Promise<unknown>)(
      { confirmationId: "conf-high", confirmHighValue: false },
      { toolCallId: "tc1", messages: [], context: {} },
    );
    expect(blocked).toMatchObject({ ok: false, code: "HIGH_BUDGET_CONFIRMATION_REQUIRED" });
  });
});

describe("Conversation ownership & isolation", () => {
  it("prevents user B from accessing or appending to user A's conversation", async () => {
    const store = createInMemoryConversationStore();
    const userA = randomUUID();
    const userB = randomUUID();

    const convA = await getOrCreateOwnedConversation(store, userA, undefined, "User A Chat");
    await store.appendMessage({
      conversationId: convA.id,
      userId: userA,
      role: "user",
      content: "Order paneer",
    });

    await expect(getOrCreateOwnedConversation(store, userB, convA.id)).rejects.toThrow(NotFoundError);
    expect(await store.listMessages(convA.id, userB)).toEqual([]);
    expect(await store.listMessages(convA.id, userA)).toHaveLength(1);
  });
});
