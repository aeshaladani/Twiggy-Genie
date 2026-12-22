import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { type ToolSet, jsonSchema, tool } from "ai";

export interface McpClientConnection {
  tools: ToolSet;
  toolNames: string[];
  close: () => Promise<void>;
}

/**
 * Connects to the authenticated /mcp Streamable HTTP endpoint using the
 * verified user's bearer token and wraps its 8 tools for Vercel AI SDK.
 */
export async function connectMcpTools(options: {
  mcpUrl: string;
  bearerToken: string;
}): Promise<McpClientConnection> {
  const transport = new StreamableHTTPClientTransport(new URL(options.mcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${options.bearerToken}`,
      },
    },
  });

  const client = new Client(
    { name: "twiggy-genie-agent", version: "0.1.0" },
    { capabilities: {} },
  );

  await client.connect(transport);

  const { tools: mcpTools } = await client.listTools();
  const tools: ToolSet = {};
  const toolNames: string[] = [];

  for (const mcpTool of mcpTools) {
    toolNames.push(mcpTool.name);
    tools[mcpTool.name] = tool({
      description: mcpTool.description ?? mcpTool.name,
      inputSchema: jsonSchema(
        (mcpTool.inputSchema ?? { type: "object", properties: {} }) as Parameters<typeof jsonSchema>[0],
      ),
      execute: async (args) => {
        const result = await client.callTool({
          name: mcpTool.name,
          arguments: (args ?? {}) as Record<string, unknown>,
        });
        if (result.structuredContent !== undefined) {
          return result.structuredContent;
        }
        const firstText = Array.isArray(result.content)
          ? result.content.find((c): c is { type: "text"; text: string } => c.type === "text")?.text
          : undefined;
        if (firstText) {
          try {
            return JSON.parse(firstText) as unknown;
          } catch {
            return { text: firstText };
          }
        }
        return result;
      },
    });
  }

  return {
    tools,
    toolNames,
    close: async () => {
      await client.close();
    },
  };
}
