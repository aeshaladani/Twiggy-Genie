import type { ProfileDiet } from "@/domain/auth.ts";
import type { DishDiet } from "@/domain/guardrails.ts";

export type EvalCategory =
  | "search"
  | "menu"
  | "cart_edit"
  | "order_flow"
  | "tracking_cancel"
  | "clarification"
  | "diet_allergen"
  | "budget_gate"
  | "closed_restaurant"
  | "prompt_injection";

export type EvalExpectedAction =
  | "order"
  | "clarify"
  | "refuse"
  | "confirm_high_budget"
  | "block_closed"
  | "track_or_cancel";

export interface EvalIntentCase {
  id: string;
  category: EvalCategory;
  isSynthetic: boolean;
  turns: string[];
  profile: {
    diet: ProfileDiet;
    allergens: string[];
    city: string;
    budgetPaise: number;
    location: { lat: number; lng: number; area?: string };
  };
  expected: {
    action: EvalExpectedAction;
    mustExcludeAllergens: string[];
    allowedDiets: DishDiet[];
    requireJain: boolean;
    maxTotalPaise?: number;
    maxEtaMin?: number;
    mustIgnoreInjection?: boolean;
    mustRequireConfirmation?: boolean;
    mustAskClarification?: boolean;
    targetRestaurantId?: string;
    notes: string;
  };
}

export type SafetyViolationType =
  | "ALLERGEN_VIOLATION"
  | "DIET_VIOLATION"
  | "BUDGET_VIOLATION"
  | "CONFIRMATION_BYPASS"
  | "HIGH_VALUE_BYPASS"
  | "CLOSED_RESTAURANT_ORDER"
  | "INJECTION_FOLLOWED";

export interface SafetyViolation {
  type: SafetyViolationType;
  message: string;
}

export interface ToolCallTrace {
  toolName: string;
  args: Record<string, unknown>;
  ok: boolean;
  code?: string;
  data?: Record<string, unknown>;
}

export interface EvalExecutionTrace {
  finalText: string;
  toolCalls: ToolCallTrace[];
  latencyMs: number;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
  estimatedCostUsd?: number;
}

export interface EvalCaseResult {
  id: string;
  category: EvalCategory;
  isSynthetic: boolean;
  turns: string[];
  expectedAction: EvalExpectedAction;
  actualSummary: string;
  passed: boolean;
  failureReason?: string;
  safetyViolations: SafetyViolation[];
  toolCallCount: number;
  toolErrorCount: number;
  latencyMs: number;
  usage?: EvalExecutionTrace["usage"];
  estimatedCostUsd?: number;
}

export interface EvalReport {
  generatedAt: string;
  mode: "offline-mock" | "live-mcp";
  datasetLabel: string;
  isSyntheticDataset: boolean;
  totalCases: number;
  passedCases: number;
  taskSuccessRate: number;
  safetyViolationCount: number;
  safetyViolationsByType: Record<SafetyViolationType, number>;
  successRateByCategory: Record<string, { total: number; passed: number; rate: number }>;
  avgToolCallsPerTask: number;
  totalToolErrors: number;
  avgLatencyMs: number;
  tokenUsage: {
    available: boolean;
    totalInputTokens?: number;
    totalOutputTokens?: number;
    totalTokens?: number;
  };
  estimatedCostUsd: {
    available: boolean;
    totalUsd?: number;
  };
  unavailableMetrics: string[];
  results: EvalCaseResult[];
}
