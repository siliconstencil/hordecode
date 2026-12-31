import { expect } from "bun:test"
import { Effect } from "effect"
import { it, measure } from "../lib/tool-cost-harness"

const customAgents = {
  alpha: { description: "Alpha helper for catalog checks", mode: "subagent" as const },
  beta: { description: "Beta helper for catalog checks", mode: "subagent" as const },
  delta: { description: "Delta helper for catalog checks", mode: "subagent" as const },
  epsilon: { description: "Epsilon helper for catalog checks", mode: "subagent" as const },
  gamma: { description: "Gamma helper for catalog checks", mode: "subagent" as const },
}

it.instance("supervisor description lists custom subagents sorted", () =>
  Effect.gen(function* () {
    const cost = yield* measure("agentcat-custom", "build", undefined, { agent: customAgents })
    const supervisor = cost.tools.find((tool) => tool.name === "supervisor")
    expect(supervisor).toBeDefined()
    expect(supervisor!.description).toContain("Available agent types and the tools they have access to:")
    for (const [name, config] of Object.entries(customAgents)) {
      expect(supervisor!.description).toContain(`- ${name}: ${config.description}`)
    }
    const names = ["alpha", "beta", "delta", "epsilon", "explore", "gamma", "general"]
    const positions = names.map((name) => supervisor!.description.indexOf(`- ${name}:`))
    expect(positions.every((position) => position >= 0)).toBe(true)
    expect(positions).toEqual([...positions].sort((a, b) => a - b))
  }),
)

it.instance("supervisor description omits hidden system agents", () =>
  Effect.gen(function* () {
    const cost = yield* measure("agentcat-default", "build")
    const supervisor = cost.tools.find((tool) => tool.name === "supervisor")
    expect(supervisor).toBeDefined()
    expect(supervisor!.description).toContain("- explore:")
    expect(supervisor!.description).toContain("- general:")
    for (const name of ["compaction", "title", "summary", "dream", "distill", "checkpoint-writer"]) {
      expect(supervisor!.description).not.toContain(`- ${name}:`)
    }
  }),
)

it.instance("supervisor description omits agents the caller cannot spawn", () =>
  Effect.gen(function* () {
    const cost = yield* measure("agentcat-denied", "build", undefined, {
      agent: {
        allowed: { description: "Allowed helper", mode: "subagent" },
        blocked: { description: "Blocked helper", mode: "subagent" },
        build: { permission: { supervisor: { blocked: "deny" } } },
      },
    })
    const supervisor = cost.tools.find((tool) => tool.name === "supervisor")
    expect(supervisor).toBeDefined()
    expect(supervisor!.description).toContain("- allowed: Allowed helper")
    expect(supervisor!.description).not.toContain("- blocked:")
  }),
)
