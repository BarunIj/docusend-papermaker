import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { resolveSigningSecret } from "@/lib/api/v2/docusend-env";
import type { PlanStep } from "./types";

const NL_EXEC_SECRET_ENV_KEYS = [
  "NL_AI_EXECUTION_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
] as const;

export function resolveNlExecSecret(explicitSecret?: string): string {
  if (explicitSecret && explicitSecret.trim().length >= 16) {
    return explicitSecret.trim();
  }
  return resolveSigningSecret(NL_EXEC_SECRET_ENV_KEYS);
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function signExecutionPlan(params: {
  teamId: string;
  planId: string;
  status: string;
  stepIds: string[];
  version: number;
  explicitSecret?: string;
}): string {
  const secret = resolveNlExecSecret(params.explicitSecret);
  const canonical = [
    params.teamId,
    params.planId,
    params.status,
    params.stepIds.join(","),
    `v${params.version}`,
  ].join("|");
  return createHmac("sha256", secret).update(canonical).digest("hex");
}

export function verifyExecutionPlanSignature(params: {
  teamId: string;
  planId: string;
  status: string;
  stepIds: string[];
  version: number;
  signatureHex: string;
  explicitSecret?: string;
}): boolean {
  const expected = signExecutionPlan(params);
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(params.signatureHex, "hex");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Validates that the execution step dependency graph is an acyclic DAG (DFS 3-color).
 * Returns topological execution order or throws if a cycle or unknown dependency exists.
 */
export function validateStepsDag(steps: PlanStep[]): string[] {
  const byId = new Map<string, PlanStep>();
  for (const s of steps) {
    if (byId.has(s.id)) {
      throw new Error(`DUPLICATE_STEP_ID:${s.id}`);
    }
    byId.set(s.id, s);
  }
  for (const s of steps) {
    for (const dep of s.dependsOn) {
      if (!byId.has(dep)) {
        throw new Error(`UNKNOWN_DEPENDENCY:${dep}`);
      }
    }
  }

  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=visited
  const order: string[] = [];

  const dfs = (id: string) => {
    const st = state.get(id) ?? 0;
    if (st === 1) throw new Error(`DAG_CYCLE_DETECTED:${id}`);
    if (st === 2) return;
    state.set(id, 1);
    const node = byId.get(id)!;
    for (const dep of node.dependsOn) {
      dfs(dep);
    }
    state.set(id, 2);
    order.push(id);
  };

  for (const s of steps) {
    dfs(s.id);
  }
  return order;
}
