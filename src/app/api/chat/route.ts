import type { UIMessage } from "ai";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  createDrizzleConversationStore,
  getOrCreateOwnedConversation,
} from "@/agent/conversations.ts";
import { getGenieModel, streamGenieChat } from "@/agent/genie.ts";
import { connectMcpTools } from "@/agent/mcp-client.ts";
import { getDb } from "@/db/index.ts";
import { createDrizzleAuthStore, getProfile } from "@/domain/auth.ts";
import { DomainError } from "@/domain/errors.ts";
import { extractToken, handleApiError, requireAuth } from "../_lib/auth.ts";

export const dynamic = "force-dynamic";

const chatRequestSchema = z.object({
  conversationId: z.string().uuid().optional(),
  messages: z.array(z.custom<UIMessage>()).min(1),
});

function extractTextFromUIMessage(msg: UIMessage): string {
  if (!Array.isArray(msg.parts)) return "";
  return msg.parts
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .map((p) => p.text)
    .join("");
}

export async function GET(request: Request) {
  try {
    const db = getDb();
    const auth = await requireAuth(request, createDrizzleAuthStore(db));
    const convStore = createDrizzleConversationStore(db);
    const { searchParams } = new URL(request.url);
    const conversationId = searchParams.get("conversationId");

    if (conversationId) {
      const conv = await convStore.findConversationById(conversationId, auth.userId);
      if (!conv) {
        return NextResponse.json(
          { error: "Conversation not found", code: "CONVERSATION_NOT_FOUND" },
          { status: 404 },
        );
      }
      const history = await convStore.listMessages(conv.id, auth.userId);
      return NextResponse.json({ conversation: conv, messages: history }, { status: 200 });
    }

    const list = await convStore.listConversations(auth.userId);
    return NextResponse.json({ conversations: list }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  let mcpClose: (() => Promise<void>) | undefined;
  try {
    if (!process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim()) {
      throw new DomainError(
        "LLM_NOT_CONFIGURED",
        "GOOGLE_GENERATIVE_AI_API_KEY is not configured on the server",
        503,
      );
    }

    const db = getDb();
    const authStore = createDrizzleAuthStore(db);
    const auth = await requireAuth(request, authStore);
    const token = extractToken(request);
    if (!token) {
      throw new DomainError("UNAUTHORIZED", "Missing authentication token", 401);
    }

    const body = chatRequestSchema.parse(await request.json());
    const profile = await getProfile(authStore, auth.userId);
    const convStore = createDrizzleConversationStore(db);

    const lastUserMsg = [...body.messages].reverse().find((m) => m.role === "user");
    const lastUserText = lastUserMsg ? extractTextFromUIMessage(lastUserMsg) : "";
    const conversation = await getOrCreateOwnedConversation(
      convStore,
      auth.userId,
      body.conversationId,
      lastUserText.slice(0, 60) || "New Genie Chat",
    );

    if (lastUserText) {
      await convStore.appendMessage({
        conversationId: conversation.id,
        userId: auth.userId,
        role: "user",
        content: lastUserText,
      });
    }

    const origin = new URL(request.url).origin;
    const mcpUrl = `${origin}/mcp`;
    const mcp = await connectMcpTools({ mcpUrl, bearerToken: token });
    mcpClose = mcp.close;

    const result = await streamGenieChat({
      model: getGenieModel(),
      tools: mcp.tools,
      profile,
      messages: body.messages,
      onFinish: async ({ text }) => {
        if (text.trim()) {
          await convStore.appendMessage({
            conversationId: conversation.id,
            userId: auth.userId,
            role: "assistant",
            content: text,
          });
        }
        await mcp.close();
      },
    });

    return result.toUIMessageStreamResponse({
      headers: {
        "X-Conversation-Id": conversation.id,
      },
    });
  } catch (error) {
    if (mcpClose) {
      await mcpClose().catch(() => undefined);
    }
    return handleApiError(error);
  }
}
