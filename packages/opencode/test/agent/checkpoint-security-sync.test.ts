/**
 * Checkpoint security regression tests.
 *
 * These tests prevent a class of bug: a member of
 * SYSTEM_SPAWNED_AGENT_TYPES missing from the agent registry
 * (packages/opencode/src/agent/agent.ts), silently breaking checkpoint rebuild (live error:
 * `Agent not found: "checkpoint-writer"`).
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { SYSTEM_SPAWNED_AGENT_TYPES as agentConfigSet, decideAskRouting } from "@opencode-ai/agent/config"

// The registry is a local const in agent.ts, so membership is read from the source: the key is
// `"member": {`, which is distinct from a `name: "member"` field.
const opencodeAgentSrc = join(import.meta.dir, "../../src/agent/agent.ts")

function registryHasMember(srcPath: string, member: string): boolean {
  const text = readFileSync(srcPath, "utf8")
  // Registry keys are inconsistently shaped
  // (`dream: buildDreamPersona(...)` unquoted vs `"checkpoint-writer": {`
  // quoted object literal), so match the key only. `name: "member"` fields do
  // NOT match because the `"member"` value is not followed by a `:`.
  return new RegExp(`(?:\\b${member}|"${member}"):`).test(text)
}

describe("SYSTEM_SPAWNED_AGENT_TYPES members", () => {
  test("checkpoint-writer is in the set ( regression)", () => {
    expect(agentConfigSet.has("checkpoint-writer")).toBe(true)
  })

  test("dream and distill are in the set", () => {
    expect(agentConfigSet.has("dream")).toBe(true)
    expect(agentConfigSet.has("distill")).toBe(true)
  })

  test("set has exactly 3 members (no accidental additions)", () => {
    expect(agentConfigSet.size).toBe(3)
  })
})

describe("decideAskRouting for system agents", () => {
  test("checkpoint-writer ask is non-interactive (system agent)", () => {
    const result = decideAskRouting({
      agentName: "checkpoint-writer",
    })
    expect(result.interactive).toBe(false)
    expect(result.forward).toBeUndefined()
  })

  test("dream ask is non-interactive (system agent)", () => {
    const result = decideAskRouting({
      agentName: "dream",
    })
    expect(result.interactive).toBe(false)
  })

  test("distill ask is non-interactive (system agent)", () => {
    const result = decideAskRouting({
      agentName: "distill",
    })
    expect(result.interactive).toBe(false)
  })

  test("checkpoint-writer is non-interactive even when running as askSupervisor", () => {
    const result = decideAskRouting({
      agentName: "build",
      askSupervisor: {
        agent: "checkpoint-writer",
        background: true,
        mode: "subagent",
      },
    })
    expect(result.interactive).toBe(false)
  })

  test("non-system foreground agent is interactive", () => {
    const result = decideAskRouting({
      agentName: "build",
    })
    expect(result.interactive).toBe(true)
  })

  test("non-system background agent without parent is non-interactive", () => {
    const result = decideAskRouting({
      agentName: "build",
      askSupervisor: {
        agent: "general",
        background: true,
        mode: "subagent",
      },
    })
    expect(result.interactive).toBe(false)
  })

  test("non-system background agent with parent inherits parent session", () => {
    const result = decideAskRouting({
      agentName: "build",
      askSupervisor: {
        agent: "general",
        background: true,
        mode: "subagent",
      },
      sessionParentID: "sess_abc123",
    })
    expect(result.interactive).toBe(false)
    expect(result.inherit).toEqual({ parentSessionID: "sess_abc123" })
  })

  test("orchestrator peer with parent is forwarded interactively", () => {
    const result = decideAskRouting({
      agentName: "build",
      askSupervisor: {
        agent: "orchestrator",
        background: true,
        mode: "peer",
        parentSupervisorID: "parent_123",
      },
      sessionParentID: "sess_parent",
    })
    expect(result.interactive).toBe(true)
    expect(result.forward).toEqual({ parentSessionID: "sess_parent" })
  })
})

describe("the agent registry contains every SYSTEM_SPAWNED_AGENT_TYPES member", () => {
  // A system agent in the set but not in the registry breaks checkpoint saving with `Agent not found`.
  for (const member of agentConfigSet) {
    test(`opencode/src/agent/agent.ts registers "${member}"`, () => {
      expect(registryHasMember(opencodeAgentSrc, member)).toBe(true)
    })
  }
})
