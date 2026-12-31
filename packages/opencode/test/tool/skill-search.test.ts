import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { Effect, Layer } from "effect"
import { afterEach, describe, expect } from "bun:test"
import path from "path"
import { Agent } from "@/agent/agent"
import { InstanceBootstrap } from "@/project/bootstrap"
import { InstanceStore } from "@/project/instance-store"
import { Session } from "@/session/session"
import type { Tool } from "@/tool/tool"
import { ToolRegistry } from "@/tool/registry"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { MessageID } from "../../src/session/schema"
import { testEffect } from "../lib/effect"

const noopBootstrapLayer = Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void }))

afterEach(async () => {
  await disposeAllInstances()
})

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([ToolRegistry.node, Agent.node, Session.node, SessionProjector.node, CrossSpawnSpawner.node, Ripgrep.node]),
    [[InstanceStore.bootstrapNode, noopBootstrapLayer]],
  ),
)

// Runs the real skill_search tool for a session carrying the given rules.
const search = Effect.fn("test.skillSearch")(function* (
  query: string,
  permission: PermissionV1.Ruleset,
  agentName = "general",
  frontmatter = "",
) {
  const dir = (yield* TestInstance).directory
  yield* Effect.promise(() =>
    Bun.write(
      path.join(dir, ".hordecode", "skill", "lanecheck", "SKILL.md"),
      `---\nname: harness:lanecheck\ndescription: pipeline namespace probe\n${frontmatter}---\n\nlanecheck body\n`,
    ),
  )
  const sessions = yield* Session.Service
  const session = yield* sessions.create({ title: "Search scope", permission: [...permission] })
  const agent = yield* (yield* Agent.Service).get(agentName)
  const tool = (yield* (yield* ToolRegistry.Service).tools({
    providerID: "opencode" as any,
    modelID: "test-model" as any,
    agent,
  })).find((item) => item.id === "skill_search")
  if (!tool) throw new Error("skill_search tool not found")
  const ctx: Tool.Context = {
    sessionID: session.id,
    messageID: MessageID.make("msg_test"),
    callID: "",
    agent: agentName,
    abort: AbortSignal.any([]),
    messages: [],
    metadata: () => Effect.void,
    ask: () => Effect.void,
  }
  return yield* tool.execute({ query }, ctx)
})

const allow: PermissionV1.Rule = { permission: "skill", pattern: "harness:*", action: "allow" }

describe("tool.skill_search permission scope", () => {
  it.instance("finds and loads a skill in a namespace the session re-allows", () =>
    Effect.gen(function* () {
      const result = yield* search("harness:lanecheck", [allow])
      expect(result.metadata.loadedSkillID).toBe("harness:lanecheck")
      expect(result.output).toContain("lanecheck body")
    }),
  )

  it.instance("keeps a denied namespace hidden without a session rule", () =>
    Effect.gen(function* () {
      const result = yield* search("harness:lanecheck", [])
      expect(result.output).not.toContain("harness:lanecheck")
    }),
  )

  it.instance("drops a skill the session denies", () =>
    Effect.gen(function* () {
      const result = yield* search("harness:lanecheck", [
        allow,
        { permission: "skill", pattern: "harness:lanecheck", action: "deny" },
      ])
      expect(result.output).not.toContain("harness:lanecheck")
    }),
  )

  it.instance("keeps a disable-model-invocation skill hidden", () =>
    Effect.gen(function* () {
      const result = yield* search("harness:lanecheck", [allow], "general", "disable-model-invocation: true\n")
      expect(result.output).not.toContain("harness:lanecheck")
    }),
  )
})
