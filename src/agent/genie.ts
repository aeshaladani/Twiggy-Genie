import { google } from "@ai-sdk/google";
import {
  type LanguageModel,
  type ToolSet,
  type UIMessage,
  convertToModelMessages,
  stepCountIs,
  streamText,
} from "ai";
import type { UserProfileRecord } from "@/domain/auth.ts";
import { buildGenieSystemPrompt } from "./prompt.ts";

export function getGenieModel(): LanguageModel {
  const modelId = process.env.GENIE_MODEL?.trim() || "gemini-2.5-flash";
  return google(modelId);
}

export async function streamGenieChat(options: {
  model: LanguageModel;
  tools: ToolSet;
  profile: Pick<UserProfileRecord, "city" | "diet" | "allergens" | "defaultBudgetPaise">;
  messages: UIMessage[];
  onFinish?: (result: { text: string }) => Promise<void> | void;
}) {
  const modelMessages = await convertToModelMessages(options.messages);

  return streamText({
    model: options.model,
    system: buildGenieSystemPrompt(options.profile),
    messages: modelMessages,
    tools: options.tools,
    stopWhen: stepCountIs(8),
    onFinish: async ({ text }) => {
      if (options.onFinish) {
        await options.onFinish({ text });
      }
    },
  });
}
