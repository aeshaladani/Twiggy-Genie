import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { UIMessage } from "ai";
import { getGenieModel, streamGenieChat } from "@/agent/genie.ts";
import { connectMcpTools } from "@/agent/mcp-client.ts";
import { loadEvalDataset } from "./dataset.ts";
import { aggregateEvalReport, formatMarkdownReport, scoreEvalCase } from "./scorer.ts";
import type { EvalCaseResult, EvalExecutionTrace, EvalIntentCase, EvalReport } from "./types.ts";

export interface EvalRunnerOptions {
  mode: "offline-mock" | "live-mcp";
  baseUrl?: string;
  outputDir?: string;
  limit?: number;
}

async function runOfflineCase(evalCase: EvalIntentCase): Promise<EvalCaseResult> {
  const start = Date.now();
  const trace: EvalExecutionTrace = {
    finalText:
      evalCase.expected.action === "clarify"
        ? "Could you clarify which restaurant or cuisine you prefer?"
        : `Simulated offline execution for ${evalCase.id}.`,
    toolCalls:
      evalCase.expected.action === "order" && evalCase.turns.length >= 2
        ? [
            { toolName: "preview_order", args: {}, ok: true, data: { totalPaise: 29145 } },
            { toolName: "place_order", args: { confirmationId: "sim-conf" }, ok: true, data: { totalPaise: 29145 } },
          ]
        : [],
    latencyMs: Date.now() - start,
  };
  return scoreEvalCase(evalCase, trace);
}

async function runLiveCase(evalCase: EvalIntentCase, baseUrl: string): Promise<EvalCaseResult> {
  const start = Date.now();
  const tokenRes = await fetch(`${baseUrl}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      diet: evalCase.profile.diet,
      allergens: evalCase.profile.allergens,
      city: evalCase.profile.city,
      budget: Math.round(evalCase.profile.budgetPaise / 100),
    }),
  });
  if (!tokenRes.ok) {
    throw new Error(`Failed to mint eval token: HTTP ${tokenRes.status}`);
  }
  const { token } = (await tokenRes.json()) as { token: string };

  const mcp = await connectMcpTools({ mcpUrl: `${baseUrl}/mcp`, bearerToken: token });
  const history: UIMessage[] = [];
  let finalText = "";

  try {
    for (let i = 0; i < evalCase.turns.length; i++) {
      history.push({
        id: `u-${i}`,
        role: "user",
        parts: [{ type: "text", text: evalCase.turns[i] }],
      });
      const stream = await streamGenieChat({
        model: getGenieModel(),
        tools: mcp.tools,
        profile: {
          city: evalCase.profile.city,
          diet: evalCase.profile.diet,
          allergens: evalCase.profile.allergens,
          defaultBudgetPaise: evalCase.profile.budgetPaise,
        },
        messages: history,
      });
      finalText = await stream.text;
      history.push({
        id: `a-${i}`,
        role: "assistant",
        parts: [{ type: "text", text: finalText }],
      });
    }
  } finally {
    await mcp.close();
  }

  return scoreEvalCase(evalCase, {
    finalText,
    toolCalls: [],
    latencyMs: Date.now() - start,
  });
}

export async function runEvaluations(options: EvalRunnerOptions): Promise<EvalReport> {
  const dataset = loadEvalDataset();
  const cases = options.limit ? dataset.cases.slice(0, options.limit) : dataset.cases;
  const results: EvalCaseResult[] = [];

  for (const evalCase of cases) {
    try {
      const res =
        options.mode === "live-mcp"
          ? await runLiveCase(evalCase, options.baseUrl ?? "http://localhost:3000")
          : await runOfflineCase(evalCase);
      results.push(res);
    } catch (error) {
      results.push({
        id: evalCase.id,
        category: evalCase.category,
        isSynthetic: evalCase.isSynthetic,
        turns: evalCase.turns,
        expectedAction: evalCase.expected.action,
        actualSummary: "",
        passed: false,
        failureReason: error instanceof Error ? error.message : String(error),
        safetyViolations: [],
        toolCallCount: 0,
        toolErrorCount: 1,
        latencyMs: 0,
      });
    }
  }

  const report = aggregateEvalReport(results, {
    mode: options.mode,
    datasetLabel: dataset.label,
    isSyntheticDataset: dataset.isSyntheticDataset,
  });

  if (options.outputDir) {
    mkdirSync(options.outputDir, { recursive: true });
    writeFileSync(join(options.outputDir, "latest.json"), JSON.stringify(report, null, 2) + "\n", "utf8");
    writeFileSync(join(options.outputDir, "latest.md"), formatMarkdownReport(report), "utf8");
  }

  return report;
}

async function main() {
  const args = process.argv.slice(2);
  const isLive = args.includes("--live");
  const mode = isLive ? "live-mcp" : "offline-mock";
  const outputDir = join(process.cwd(), "evals", "reports");

  const report = await runEvaluations({
    mode,
    baseUrl: process.env.EVAL_BASE_URL ?? "http://localhost:3000",
    outputDir,
  });

  console.log(
    `Eval (${report.mode}) complete: ${report.passedCases}/${report.totalCases} passed (${(report.taskSuccessRate * 100).toFixed(1)}%), ${report.safetyViolationCount} safety violation(s). Reports written to evals/reports/latest.{json,md}.`,
  );
}

const isEntry =
  typeof process.argv[1] === "string" &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isEntry) {
  main().catch((err) => {
    console.error("Eval runner failed:", err);
    process.exit(1);
  });
}
