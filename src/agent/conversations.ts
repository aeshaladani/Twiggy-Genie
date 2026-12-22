import { and, asc, desc, eq } from "drizzle-orm";
import { type Db, conversations, messages } from "@/db/index.ts";
import { NotFoundError } from "@/domain/errors.ts";

export interface ConversationRecord {
  id: string;
  userId: string;
  title: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ChatMessageRecord {
  id: string;
  conversationId: string;
  userId: string;
  role: "user" | "assistant" | "tool" | "system";
  content: string;
  toolCalls: unknown;
  createdAt: Date;
}

export interface ConversationStore {
  createConversation(userId: string, title?: string): Promise<ConversationRecord>;
  findConversationById(conversationId: string, userId: string): Promise<ConversationRecord | null>;
  listConversations(userId: string): Promise<ConversationRecord[]>;
  listMessages(conversationId: string, userId: string): Promise<ChatMessageRecord[]>;
  appendMessage(input: {
    conversationId: string;
    userId: string;
    role: "user" | "assistant" | "tool" | "system";
    content: string;
    toolCalls?: unknown;
  }): Promise<ChatMessageRecord>;
}

export function createDrizzleConversationStore(db: Db): ConversationStore {
  return {
    async createConversation(userId, title = "New Genie Chat") {
      const [row] = await db
        .insert(conversations)
        .values({ userId, title })
        .returning();
      return row;
    },
    async findConversationById(conversationId, userId) {
      const [row] = await db
        .select()
        .from(conversations)
        .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)))
        .limit(1);
      return row ?? null;
    },
    async listConversations(userId) {
      return db
        .select()
        .from(conversations)
        .where(eq(conversations.userId, userId))
        .orderBy(desc(conversations.updatedAt));
    },
    async listMessages(conversationId, userId) {
      return db
        .select()
        .from(messages)
        .where(and(eq(messages.conversationId, conversationId), eq(messages.userId, userId)))
        .orderBy(asc(messages.createdAt));
    },
    async appendMessage(input) {
      const [row] = await db
        .insert(messages)
        .values({
          conversationId: input.conversationId,
          userId: input.userId,
          role: input.role,
          content: input.content,
          toolCalls: input.toolCalls ?? null,
        })
        .returning();

      await db
        .update(conversations)
        .set({ updatedAt: new Date() })
        .where(and(eq(conversations.id, input.conversationId), eq(conversations.userId, input.userId)));

      return row;
    },
  };
}

export async function getOrCreateOwnedConversation(
  store: ConversationStore,
  userId: string,
  conversationId?: string,
  title?: string,
): Promise<ConversationRecord> {
  if (conversationId) {
    const existing = await store.findConversationById(conversationId, userId);
    if (!existing) {
      throw new NotFoundError("Conversation not found", "CONVERSATION_NOT_FOUND");
    }
    return existing;
  }
  return store.createConversation(userId, title);
}
