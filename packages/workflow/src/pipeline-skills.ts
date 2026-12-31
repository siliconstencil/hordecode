import type { Ruleset } from "@opencode-ai/core/permission/index"

// Built-in pipelines and the skill namespace each one loads. Their steps run as the `general`
// agent, whose rules deny both namespaces; the runtime re-allows the pipeline's own namespace on
// the child session. Provenance: agent.ts defaults deny `harness:*`/`research:*` for everything
// but the harness/research agents (MiMo 0.1.12 agent/agent.ts:112-115, `compose:*` deny), and
// MiMo compose.js (0.1.12) runs its steps as `general` without re-allowing them.
const NAMESPACE: Record<string, string> = {
  harness: "harness",
  "deep-research": "research",
  "fact-check": "research",
  "research-experiment": "research",
}

export function pipelineSkillRules(workflowName: string | undefined): Ruleset | undefined {
  const ns = workflowName ? NAMESPACE[workflowName] : undefined
  if (!ns) return undefined
  return [{ permission: "skill", pattern: `${ns}:*`, action: "allow" }]
}
