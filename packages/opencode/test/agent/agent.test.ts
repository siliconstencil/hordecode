import { afterEach, expect } from "bun:test"
import { rm } from "fs/promises"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Cause, Effect, Exit } from "effect"
import path from "path"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { Agent } from "../../src/agent/agent"
import { DREAM_DISTILL_TOOLS } from "../../src/agent/dream-distill-tools"
import { Auth } from "../../src/auth"
import { Config } from "../../src/config/config"
import { RuntimeFlags } from "../../src/effect/runtime-flags"
import { Global } from "@opencode-ai/core/global"
import { Permission } from "../../src/permission"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { Plugin } from "../../src/plugin"
import { Provider } from "../../src/provider/provider"
import { Skill } from "../../src/skill"
import { Truncate } from "../../src/tool/truncate"

const agentLayer = (flags: Partial<RuntimeFlags.Info> = {}) =>
  AppNodeBuilder.build(
    LayerNode.group([Agent.node, Plugin.node, Provider.node, Auth.node, Config.node, Skill.node, RuntimeFlags.node]),
    [[RuntimeFlags.node, RuntimeFlags.layer(flags)]],
  )

const it = testEffect(agentLayer())

// Helper to evaluate permission for a tool with wildcard pattern
function evalPerm(agent: Agent.Info | undefined, permission: string): PermissionV1.Action | undefined {
  if (!agent) return undefined
  return Permission.evaluate(permission, "*", agent.permission).action
}

function load<A>(fn: (svc: Agent.Interface) => Effect.Effect<A>) {
  return Agent.Service.use(fn)
}

const expectDefaultAgentError = Effect.fn("AgentTest.expectDefaultAgentError")(function* (message: string) {
  const exit = yield* load((svc) => svc.defaultAgent()).pipe(Effect.exit)
  expect(Exit.isFailure(exit)).toBe(true)
  if (Exit.isFailure(exit)) expect(Cause.pretty(exit.cause)).toContain(message)
})

// Fixtures written under the isolated test home; cleared after every test
// so they never leak into the other skill-discovery suites.
const dst1GlobalFixtures = [
  path.join(Global.Path.home, ".agents", "skills", "dst1-inventory-fixture"),
  path.join(Global.Path.home, ".claude", "skills", "dst1-inventory-fixture"),
  path.join(Global.Path.config, "skills", "dst1-inventory-fixture"),
  path.join(Global.Path.home, ".claude", "commands", "dst1-inventory-fixture.md"),
]

afterEach(async () => {
  await disposeAllInstances()
  await Promise.all(dst1GlobalFixtures.map((target) => rm(target, { recursive: true, force: true })))
})

it.instance("returns default native agents when no config", () =>
  Effect.gen(function* () {
    const agents = yield* load((svc) => svc.list())
    const names = agents.map((a) => a.name)
    expect(names).toContain("build")
    expect(names).toContain("plan")
    expect(names).toContain("general")
    expect(names).toContain("explore")
    expect(names).toContain("compaction")
    expect(names).toContain("title")
    expect(names).toContain("summary")
  }),
)

it.instance("hides the max agent when experimental.maxMode is not configured", () =>
  Effect.gen(function* () {
    const agents = yield* load((svc) => svc.list())
    expect(agents.map((a) => a.name)).not.toContain("max")
  }),
  { timeout: 30000 },
)

it.instance(
  "lists the max agent when experimental.maxMode is configured",
  () =>
    Effect.gen(function* () {
      const agents = yield* load((svc) => svc.list())
      expect(agents.map((a) => a.name)).toContain("max")
    }),
  { config: { experimental: { maxMode: {} } } },
)

// MiMo 0.1.12 agent/agent.ts:310,326,342,400-411,439-450.
const MIMO_DREAM_DISTILL_ALLOWLIST = [
  "read",
  "write",
  "edit",
  "apply_patch",
  "view_image",
  "glob",
  "grep",
  "memory",
  "bash",
  "exec",
]

it.instance("hidden agents carry the MiMo toolAllowlist ceilings", () =>
  Effect.gen(function* () {
    const agents = yield* load((svc) => svc.list())
    const byName = (name: string) => agents.find((agent) => agent.name === name)
    expect(byName("title")?.toolAllowlist).toEqual([])
    expect(byName("summary")?.toolAllowlist).toEqual([])
    expect(byName("compaction")?.toolAllowlist).toEqual([])
    expect(byName("dream")?.toolAllowlist).toEqual(MIMO_DREAM_DISTILL_ALLOWLIST)
    expect(byName("distill")?.toolAllowlist).toEqual(MIMO_DREAM_DISTILL_ALLOWLIST)
    expect(byName("checkpoint-writer")?.toolAllowlist).toBeUndefined()
  }),
)

it.instance(
  "user permission cannot widen hidden agent toolAllowlist ceilings",
  () =>
    Effect.gen(function* () {
      const agents = yield* load((svc) => svc.list())
      const byName = (name: string) => agents.find((agent) => agent.name === name)
      expect(byName("title")?.toolAllowlist).toEqual([])
      expect(byName("summary")?.toolAllowlist).toEqual([])
      expect(byName("compaction")?.toolAllowlist).toEqual([])
      expect(byName("dream")?.toolAllowlist).toEqual(MIMO_DREAM_DISTILL_ALLOWLIST)
      expect(byName("distill")?.toolAllowlist).toEqual(MIMO_DREAM_DISTILL_ALLOWLIST)
    }),
  {
    config: {
      permission: { "*": "allow" },
      agent: {
        title: { permission: { "*": "allow" } },
        summary: { permission: { "*": "allow" } },
        compaction: { permission: { "*": "allow" } },
        dream: { permission: { "*": "allow" } },
        distill: { permission: { "*": "allow" } },
      },
    },
  },
)

// MiMo 0.1.12 agent/agent.ts:153-172 registers max only with experimental.maxMode and
// orchestrator only behind the experimental flag; opencode 1.19.6 has neither agent.
it.instance("keeps max and orchestrator unregistered by default", () =>
  Effect.gen(function* () {
    const agents = yield* load((svc) => svc.list())
    const names = agents.map((agent) => agent.name)
    expect(names).not.toContain("max")
    expect(names).not.toContain("orchestrator")
  }),
)

it.instance("general agent loads the ported MiMo prompt", () =>
  Effect.gen(function* () {
    const general = yield* load((svc) => svc.get("general"))
    expect(general?.prompt).toContain("full-capability general-purpose subagent for Hordecode")
    expect(general?.prompt).toContain("You inherit the tool surface available from the parent runtime.")
    expect(general?.prompt).toContain(
      "You may delegate genuinely independent, bounded subtasks when that improves throughput",
    )
    expect(general?.prompt).not.toContain("MiMoCode")
  }),
)

it.instance("explore agent loads the ported MiMo prompt", () =>
  Effect.gen(function* () {
    const explore = yield* load((svc) => svc.get("explore"))
    expect(explore?.prompt).toContain("file search specialist working for a parent agent")
    expect(explore?.prompt).toContain("Your strengths:")
    expect(explore?.prompt).toContain("Guidelines:")
    expect(explore?.prompt).toContain("Complete the delegated search request efficiently")
  }),
)

it.instance("compaction agent loads the anchored MiMo prompt", () =>
  Effect.gen(function* () {
    const compaction = yield* load((svc) => svc.get("compaction"))
    expect(compaction?.prompt).toContain("You are an anchored context summarization assistant for coding sessions.")
    expect(compaction?.prompt).toContain("If the prompt includes a <prior-summary> block")
    expect(compaction?.prompt).toContain("Do not answer the conversation itself.")
  }),
)

it.instance("build agent has correct default properties", () =>
  Effect.gen(function* () {
    const build = yield* load((svc) => svc.get("build"))
    expect(build).toBeDefined()
    expect(build?.mode).toBe("primary")
    expect(build?.native).toBe(true)
    expect(evalPerm(build, "edit")).toBe("allow")
    expect(evalPerm(build, "bash")).toBe("allow")
  }),
)

it.instance("pipeline skills are only available to their own agent", () =>
  Effect.gen(function* () {
    const skill = (agent: Agent.Info | undefined, name: string) =>
      Permission.evaluate("skill", name, agent!.permission).action
    const build = yield* load((svc) => svc.get("build"))
    const general = yield* load((svc) => svc.get("general"))
    const harness = yield* load((svc) => svc.get("harness"))
    const research = yield* load((svc) => svc.get("research"))
    for (const agent of [build, general]) {
      expect(skill(agent, "harness:plan")).toBe("deny")
      expect(skill(agent, "research:scope")).toBe("deny")
      expect(skill(agent, "deep-research")).toBe("allow")
    }
    expect(skill(harness, "harness:plan")).toBe("allow")
    expect(skill(harness, "research:scope")).toBe("deny")
    expect(skill(research, "research:scope")).toBe("allow")
    expect(skill(research, "harness:plan")).toBe("deny")
  }),
)

it.instance("native pipeline agents take their colour from the theme, not a fixed hex", () =>
  Effect.gen(function* () {
    // The working spinner uses the agent colour; theme keys keep it in the
    // active theme's tones (hordecode theme: brand reds) instead of MiMo's lavender/blue hex.
    const harness = yield* load((svc) => svc.get("harness"))
    const research = yield* load((svc) => svc.get("research"))
    expect(harness?.color).toBe("primary")
    expect(research?.color).toBe("agentResearch")
    // Role colours use optional theme keys defined only by the hordecode theme.
    expect((yield* load((svc) => svc.get("build")))?.color).toBe("agentBuild")
    expect((yield* load((svc) => svc.get("plan")))?.color).toBe("agentPlan")
  }),
)

it.instance("plan agent denies edits except .opencode/plans/*", () =>
  Effect.gen(function* () {
    const plan = yield* load((svc) => svc.get("plan"))
    expect(plan).toBeDefined()
    // Wildcard is denied -- evaluated via runtimePermission so the edit block,
    // which lives in planAgent.hardPermission, is included
    expect(Permission.evaluate("edit", "*", Agent.runtimePermission(plan!)).action).toBe("deny")
    // But specific path is allowed
    expect(Permission.evaluate("edit", ".opencode/plans/foo.md", Agent.runtimePermission(plan!)).action).toBe("allow")
  }),
)

it.instance("plan agent denies the general subagent by default", () =>
  Effect.gen(function* () {
    const plan = yield* load((svc) => svc.get("plan"))
    expect(plan).toBeDefined()
    expect(Permission.evaluate("task", "general", plan!.permission).action).toBe("deny")
    expect(Permission.evaluate("task", "explore", plan!.permission).action).toBe("allow")
    expect(Permission.evaluate("task", "custom", plan!.permission).action).toBe("allow")
  }),
)

it.instance(
  "user permission can allow the general subagent from plan mode",
  () =>
    Effect.gen(function* () {
      const plan = yield* load((svc) => svc.get("plan"))
      expect(plan).toBeDefined()
      expect(Permission.evaluate("task", "general", plan!.permission).action).toBe("allow")
    }),
  {
    config: {
      permission: {
        task: {
          general: "allow",
        },
      },
    },
  },
)

it.instance("explore agent denies edit and write", () =>
  Effect.gen(function* () {
    const explore = yield* load((svc) => svc.get("explore"))
    expect(explore).toBeDefined()
    expect(explore?.mode).toBe("subagent")
    expect(evalPerm(explore, "edit")).toBe("deny")
    expect(evalPerm(explore, "write")).toBe("deny")
    expect(evalPerm(explore, "todowrite")).toBe("deny")
    expect(evalPerm(explore, "memory")).toBe("allow")
  }),
)

it.instance("explore agent asks for external directories and allows whitelisted external paths", () =>
  Effect.gen(function* () {
    const explore = yield* load((svc) => svc.get("explore"))
    expect(explore).toBeDefined()
    expect(Permission.evaluate("external_directory", "/some/other/path", explore!.permission).action).toBe("ask")
    expect(Permission.evaluate("external_directory", Truncate.GLOB, explore!.permission).action).toBe("allow")
    expect(
      Permission.evaluate("external_directory", path.join(Global.Path.tmp, "agent-work"), explore!.permission).action,
    ).toBe("allow")
  }),
)

it.instance(
  "reference config does not create subagents",
  () =>
    Effect.gen(function* () {
      const agents = yield* load((svc) => svc.list())
      const names = agents.map((agent) => agent.name)
      expect(names).not.toContain("effect")
      expect(names).not.toContain("effectFull")
      expect(names).not.toContain("localdocs")
      expect(names).not.toContain("localdocsFull")
    }),
  {
    config: {
      references: {
        effect: "github.com/effect/effect-smol",
        effectFull: {
          repository: "Effect-TS/effect",
          branch: "main",
        },
        localdocs: "../docs",
        localdocsFull: {
          path: "../local-docs",
        },
      },
    },
  },
)

it.instance("general agent allows todo tools", () =>
  Effect.gen(function* () {
    const general = yield* load((svc) => svc.get("general"))
    expect(general).toBeDefined()
    expect(general?.mode).toBe("subagent")
    expect(general?.hidden).toBeUndefined()
    expect(evalPerm(general, "todowrite")).toBe("allow")
  }),
)

it.instance("dream and distill use the code-owned tool set", () =>
  Effect.gen(function* () {
    for (const name of ["dream", "distill"] as const) {
      const agent = yield* load((svc) => svc.get(name))
      expect(agent).toBeDefined()
      for (const tool of DREAM_DISTILL_TOOLS) {
        expect(evalPerm(agent, tool)).toBe("allow")
      }
      // MiMo 0.1.12 agent/agent.ts:384-392 allows bash for the SQLite trajectory.
      expect(DREAM_DISTILL_TOOLS).toContain("bash")
      expect(evalPerm(agent, "bash")).toBe("allow")
      expect(agent!.prompt).toMatch(/sqlite/i)
      expect(evalPerm(agent, "task")).toBe("deny")
      expect(evalPerm(agent, "webfetch")).toBe("deny")
      expect(evalPerm(agent, "todowrite")).toBe("deny")
      const memory = path.join(Global.Path.data, "memory")
      expect(Permission.evaluate("external_directory", memory, agent!.permission).action).toBe("allow")
      expect(Permission.evaluate("external_directory", path.join(memory, "projects", "x"), agent!.permission).action).toBe(
        "allow",
      )
      expect(Permission.evaluate("external_directory", "/some/other/path", agent!.permission).action).toBe("deny")
    }
  }),
)

it.instance("distill inventories the global asset load dirs with grep/glob and dream does not", () =>
  Effect.gen(function* () {
    const home = Global.Path.home
    const agentSkill = path.join(home, ".agents", "skills", "dst1-inventory-fixture", "SKILL.md")
    const claudeSkill = path.join(home, ".claude", "skills", "dst1-inventory-fixture", "SKILL.md")
    const configSkill = path.join(Global.Path.config, "skills", "dst1-inventory-fixture", "SKILL.md")
    const claudeCommand = path.join(home, ".claude", "commands", "dst1-inventory-fixture.md")
    yield* Effect.promise(() =>
      Promise.all([
        Bun.write(agentSkill, "---\nname: dst1-fixture\ndescription: DST1 fixture.\n---\n\n# Fixture\nbody\n"),
        Bun.write(claudeSkill, "---\nname: dst1-fixture\ndescription: DST1 fixture.\n---\n\n# Fixture\nbody\n"),
        Bun.write(configSkill, "---\nname: dst1-fixture\ndescription: DST1 fixture.\n---\n\n# Fixture\nbody\n"),
        Bun.write(claudeCommand, "---\ndescription: DST1 fixture command.\n---\nbody\n"),
      ]),
    )

    const distill = yield* load((svc) => svc.get("distill"))
    expect(distill).toBeDefined()
    const targets = [
      agentSkill,
      path.dirname(agentSkill),
      claudeSkill,
      path.dirname(claudeSkill),
      configSkill,
      path.dirname(configSkill),
      claudeCommand,
    ]
    for (const target of targets) {
      expect(Permission.evaluate("external_directory", target, distill!.permission).action).toBe("allow")
    }
    // Frontmatter-only inventory is executable with the file tools.
    expect(evalPerm(distill, "grep")).toBe("allow")
    expect(evalPerm(distill, "glob")).toBe("allow")
    expect(evalPerm(distill, "read")).toBe("allow")
    expect(distill!.prompt).toMatch(/frontmatter/i)
    expect(distill!.prompt).toMatch(/never read a whole/i)
    // Unrelated external dirs stay closed for the file tools; bash is allowed (MiMo 0.1.12).
    expect(Permission.evaluate("external_directory", "/some/other/path", distill!.permission).action).toBe("deny")
    expect(evalPerm(distill, "bash")).toBe("allow")

    const dream = yield* load((svc) => svc.get("dream"))
    expect(Permission.evaluate("external_directory", agentSkill, dream!.permission).action).toBe("deny")
    expect(Permission.evaluate("external_directory", claudeCommand, dream!.permission).action).toBe("deny")
    expect(evalPerm(dream, "bash")).toBe("allow")
  }),
)

it.instance("compaction agent denies all permissions", () =>
  Effect.gen(function* () {
    const compaction = yield* load((svc) => svc.get("compaction"))
    expect(compaction).toBeDefined()
    expect(compaction?.hidden).toBe(true)
    expect(evalPerm(compaction, "bash")).toBe("deny")
    expect(evalPerm(compaction, "edit")).toBe("deny")
    expect(evalPerm(compaction, "read")).toBe("deny")
  }),
)

it.instance(
  "custom agent from config creates new agent",
  () =>
    Effect.gen(function* () {
      const custom = yield* load((svc) => svc.get("my_custom_agent"))
      expect(custom).toBeDefined()
      expect(String(custom?.model?.providerID)).toBe("openai")
      expect(String(custom?.model?.modelID)).toBe("gpt-4")
      expect(custom?.description).toBe("My custom agent")
      expect(custom?.temperature).toBe(0.5)
      expect(custom?.topP).toBe(0.9)
      expect(custom?.native).toBe(false)
      expect(custom?.mode).toBe("all")
    }),
  {
    config: {
      agent: {
        my_custom_agent: {
          model: "openai/gpt-4",
          description: "My custom agent",
          temperature: 0.5,
          top_p: 0.9,
        },
      },
    },
  },
)

it.instance(
  "custom agent config overrides native agent properties",
  () =>
    Effect.gen(function* () {
      const build = yield* load((svc) => svc.get("build"))
      expect(build).toBeDefined()
      expect(String(build?.model?.providerID)).toBe("anthropic")
      expect(String(build?.model?.modelID)).toBe("claude-3")
      expect(build?.description).toBe("Custom build agent")
      expect(build?.temperature).toBe(0.7)
      expect(build?.color).toBe("#FF0000")
      expect(build?.native).toBe(true)
    }),
  {
    config: {
      agent: {
        build: {
          model: "anthropic/claude-3",
          description: "Custom build agent",
          temperature: 0.7,
          color: "#FF0000",
        },
      },
    },
  },
)

it.instance(
  "agent model group name resolves to group default and keeps modelRef",
  () =>
    Effect.gen(function* () {
      const custom = yield* load((svc) => svc.get("grouped"))
      expect(custom?.modelRef).toBe("standard")
      expect(String(custom?.model?.providerID)).toBe("anthropic")
      expect(String(custom?.model?.modelID)).toBe("claude-x")
    }),
  {
    config: {
      model_groups: { standard: "anthropic/claude-x" },
      agent: { grouped: { model: "standard", description: "Grouped agent" } },
    },
  },
)

it.instance(
  "agent model group object form resolves to its default member",
  () =>
    Effect.gen(function* () {
      const custom = yield* load((svc) => svc.get("grouped"))
      expect(custom?.modelRef).toBe("fast")
      expect(String(custom?.model?.providerID)).toBe("openai")
      expect(String(custom?.model?.modelID)).toBe("gpt-y")
    }),
  {
    config: {
      model_groups: { fast: { default: "openai/gpt-y", models: ["openai/gpt-y"] } },
      agent: { grouped: { model: "fast", description: "Grouped agent" } },
    },
  },
)

it.instance(
  "agent literal provider/model sets model and no modelRef",
  () =>
    Effect.gen(function* () {
      const custom = yield* load((svc) => svc.get("literal"))
      expect(custom?.modelRef).toBeUndefined()
      expect(String(custom?.model?.providerID)).toBe("anthropic")
      expect(String(custom?.model?.modelID)).toBe("claude-x")
    }),
  {
    config: {
      agent: { literal: { model: "anthropic/claude-x", description: "Literal agent" } },
    },
  },
)

it.instance(
  "agent unknown model group keeps modelRef and leaves model unset",
  () =>
    Effect.gen(function* () {
      const custom = yield* load((svc) => svc.get("missing"))
      expect(custom?.modelRef).toBe("nope")
      expect(custom?.model).toBeUndefined()
    }),
  {
    config: {
      agent: { missing: { model: "nope", description: "Missing group agent" } },
    },
  },
)

it.instance(
  "agent disable removes agent from list",
  () =>
    Effect.gen(function* () {
      const explore = yield* load((svc) => svc.get("explore"))
      expect(explore).toBeUndefined()
      const agents = yield* load((svc) => svc.list())
      const names = agents.map((a) => a.name)
      expect(names).not.toContain("explore")
    }),
  {
    config: {
      agent: {
        explore: { disable: true },
      },
    },
  },
)

it.instance(
  "agent permission config merges with defaults",
  () =>
    Effect.gen(function* () {
      const build = yield* load((svc) => svc.get("build"))
      expect(build).toBeDefined()
      // Specific pattern is denied
      expect(Permission.evaluate("bash", "rm -rf *", build!.permission).action).toBe("deny")
      // Edit still allowed
      expect(evalPerm(build, "edit")).toBe("allow")
    }),
  {
    config: {
      agent: {
        build: {
          permission: {
            bash: {
              "rm -rf *": "deny",
            },
          },
        },
      },
    },
  },
)

it.instance(
  "global permission config applies to all agents",
  () =>
    Effect.gen(function* () {
      const build = yield* load((svc) => svc.get("build"))
      expect(build).toBeDefined()
      expect(evalPerm(build, "bash")).toBe("deny")
    }),
  {
    config: {
      permission: {
        bash: "deny",
      },
    },
  },
)

it.instance(
  "agent steps/maxSteps config sets steps property",
  () =>
    Effect.gen(function* () {
      const build = yield* load((svc) => svc.get("build"))
      const plan = yield* load((svc) => svc.get("plan"))
      expect(build?.steps).toBe(50)
      expect(plan?.steps).toBe(100)
    }),
  {
    config: {
      agent: {
        build: { steps: 50 },
        plan: { maxSteps: 100 },
      },
    },
  },
)

it.instance(
  "agent mode can be overridden",
  () =>
    Effect.gen(function* () {
      const explore = yield* load((svc) => svc.get("explore"))
      expect(explore?.mode).toBe("primary")
    }),
  {
    config: {
      agent: {
        explore: { mode: "primary" },
      },
    },
  },
)

it.instance(
  "agent name can be overridden",
  () =>
    Effect.gen(function* () {
      const build = yield* load((svc) => svc.get("build"))
      expect(build?.name).toBe("Builder")
    }),
  {
    config: {
      agent: {
        build: { name: "Builder" },
      },
    },
  },
)

it.instance(
  "agent prompt can be set from config",
  () =>
    Effect.gen(function* () {
      const build = yield* load((svc) => svc.get("build"))
      expect(build?.prompt).toBe("Custom system prompt")
    }),
  {
    config: {
      agent: {
        build: { prompt: "Custom system prompt" },
      },
    },
  },
)

it.instance(
  "unknown agent properties are placed into options",
  () =>
    Effect.gen(function* () {
      const build = yield* load((svc) => svc.get("build"))
      expect(build?.options.random_property).toBe("hello")
      expect(build?.options.another_random).toBe(123)
    }),
  {
    config: {
      agent: {
        build: {
          random_property: "hello",
          another_random: 123,
        },
      },
    },
  },
)

it.instance(
  "agent options merge correctly",
  () =>
    Effect.gen(function* () {
      const build = yield* load((svc) => svc.get("build"))
      expect(build?.options.custom_option).toBe(true)
      expect(build?.options.another_option).toBe("value")
    }),
  {
    config: {
      agent: {
        build: {
          options: {
            custom_option: true,
            another_option: "value",
          },
        },
      },
    },
  },
)

it.instance(
  "multiple custom agents can be defined",
  () =>
    Effect.gen(function* () {
      const agentA = yield* load((svc) => svc.get("agent_a"))
      const agentB = yield* load((svc) => svc.get("agent_b"))
      expect(agentA?.description).toBe("Agent A")
      expect(agentA?.mode).toBe("subagent")
      expect(agentB?.description).toBe("Agent B")
      expect(agentB?.mode).toBe("primary")
    }),
  {
    config: {
      agent: {
        agent_a: {
          description: "Agent A",
          mode: "subagent",
        },
        agent_b: {
          description: "Agent B",
          mode: "primary",
        },
      },
    },
  },
)

it.instance(
  "Agent.list keeps the default agent first and sorts the rest by name",
  () =>
    Effect.gen(function* () {
      const names = (yield* load((svc) => svc.list())).map((a) => a.name)
      expect(names[0]).toBe("plan")
      expect(names.slice(1)).toEqual(names.slice(1).toSorted((a, b) => a.localeCompare(b)))
    }),
  {
    config: {
      default_agent: "plan",
      agent: {
        zebra: {
          description: "Zebra",
          mode: "subagent",
        },
        alpha: {
          description: "Alpha",
          mode: "subagent",
        },
      },
    },
  },
)

it.instance("Agent.get returns undefined for non-existent agent", () =>
  Effect.gen(function* () {
    const nonExistent = yield* load((svc) => svc.get("does_not_exist"))
    expect(nonExistent).toBeUndefined()
  }),
)

it.instance("default permission includes doom_loop and external_directory as ask", () =>
  Effect.gen(function* () {
    const build = yield* load((svc) => svc.get("build"))
    expect(evalPerm(build, "doom_loop")).toBe("ask")
    expect(evalPerm(build, "external_directory")).toBe("ask")
  }),
)

it.instance("webfetch is allowed by default", () =>
  Effect.gen(function* () {
    const build = yield* load((svc) => svc.get("build"))
    expect(evalPerm(build, "webfetch")).toBe("allow")
  }),
)

it.instance(
  "legacy tools config converts to permissions",
  () =>
    Effect.gen(function* () {
      const build = yield* load((svc) => svc.get("build"))
      expect(evalPerm(build, "bash")).toBe("deny")
      expect(evalPerm(build, "read")).toBe("deny")
    }),
  {
    config: {
      agent: {
        build: {
          tools: {
            bash: false,
            read: false,
          },
        },
      },
    },
  },
)

it.instance(
  "legacy tools config maps write/edit/patch to edit permission",
  () =>
    Effect.gen(function* () {
      const build = yield* load((svc) => svc.get("build"))
      expect(evalPerm(build, "edit")).toBe("deny")
    }),
  {
    config: {
      agent: {
        build: {
          tools: {
            write: false,
          },
        },
      },
    },
  },
)

it.instance(
  "Truncate.GLOB is allowed even when user denies external_directory globally",
  () =>
    Effect.gen(function* () {
      const build = yield* load((svc) => svc.get("build"))
      expect(Permission.evaluate("external_directory", Truncate.GLOB, build!.permission).action).toBe("allow")
      expect(Permission.evaluate("external_directory", Truncate.DIR, build!.permission).action).toBe("deny")
      expect(Permission.evaluate("external_directory", "/some/other/path", build!.permission).action).toBe("deny")
    }),
  {
    config: {
      permission: {
        external_directory: "deny",
      },
    },
  },
)

it.instance("global tmp directory children are allowed for external_directory", () =>
  Effect.gen(function* () {
    const build = yield* load((svc) => svc.get("build"))
    expect(
      Permission.evaluate("external_directory", path.join(Global.Path.tmp, "scratch"), build!.permission).action,
    ).toBe("allow")
    expect(Permission.evaluate("external_directory", "/some/other/path", build!.permission).action).toBe("ask")
  }),
)

it.instance(
  "Truncate.GLOB is allowed even when user denies external_directory per-agent",
  () =>
    Effect.gen(function* () {
      const build = yield* load((svc) => svc.get("build"))
      expect(Permission.evaluate("external_directory", Truncate.GLOB, build!.permission).action).toBe("allow")
      expect(Permission.evaluate("external_directory", Truncate.DIR, build!.permission).action).toBe("deny")
      expect(Permission.evaluate("external_directory", "/some/other/path", build!.permission).action).toBe("deny")
    }),
  {
    config: {
      agent: {
        build: {
          permission: {
            external_directory: "deny",
          },
        },
      },
    },
  },
)

it.instance(
  "explicit Truncate.GLOB deny is respected",
  () =>
    Effect.gen(function* () {
      const build = yield* load((svc) => svc.get("build"))
      expect(Permission.evaluate("external_directory", Truncate.GLOB, build!.permission).action).toBe("deny")
      expect(Permission.evaluate("external_directory", Truncate.DIR, build!.permission).action).toBe("deny")
    }),
  {
    config: {
      permission: {
        external_directory: {
          "*": "deny",
          [Truncate.GLOB]: "deny",
        },
      },
    },
  },
)

it.instance(
  "skill directories are allowed for external_directory",
  () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const skillDir = path.join(test.directory, ".opencode", "skill", "perm-skill")
      yield* Effect.promise(() =>
        Bun.write(
          path.join(skillDir, "SKILL.md"),
          `---
name: perm-skill
description: Permission skill.
---

# Permission Skill
`,
        ),
      )

      const build = yield* load((svc) => svc.get("build"))
      const target = path.join(skillDir, "reference", "notes.md")
      expect(Permission.evaluate("external_directory", target, build!.permission).action).toBe("allow")
    }),
  { git: true },
)

it.instance(
  "project reference directories are allowed for external_directory",
  () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const build = yield* load((svc) => svc.get("build"))
      const target = path.resolve(test.directory, "../docs/reference/notes.md")
      expect(Permission.evaluate("external_directory", target, build!.permission).action).toBe("allow")
    }),
  {
    git: true,
    config: {
      references: {
        docs: "../docs",
      },
    },
  },
  30_000,
)

it.instance("defaultAgent returns build when no default_agent config", () =>
  Effect.gen(function* () {
    const agent = yield* load((svc) => svc.defaultAgent())
    expect(agent).toBe("build")
  }),
)

it.instance("defaultInfo returns resolved build agent when no default_agent config", () =>
  Effect.gen(function* () {
    const agent = yield* load((svc) => svc.defaultInfo())
    expect(agent.name).toBe("build")
    expect(agent.mode).toBe("primary")
  }),
)

it.instance(
  "defaultAgent respects default_agent config set to plan",
  () =>
    Effect.gen(function* () {
      const agent = yield* load((svc) => svc.defaultAgent())
      expect(agent).toBe("plan")
    }),
  {
    config: {
      default_agent: "plan",
    },
  },
)

it.instance(
  "defaultAgent respects default_agent config set to custom agent with mode all",
  () =>
    Effect.gen(function* () {
      const agent = yield* load((svc) => svc.defaultAgent())
      expect(agent).toBe("my_custom")
    }),
  {
    config: {
      default_agent: "my_custom",
      agent: {
        my_custom: {
          description: "My custom agent",
        },
      },
    },
  },
)

it.instance(
  "defaultAgent throws when default_agent points to subagent",
  () => expectDefaultAgentError('default agent "explore" is a subagent'),
  {
    config: {
      default_agent: "explore",
    },
  },
)

it.instance(
  "defaultAgent throws when default_agent points to a hidden subagent",
  () => expectDefaultAgentError('default agent "compaction" is a subagent'),
  {
    config: {
      default_agent: "compaction",
    },
  },
)

it.instance(
  "defaultAgent throws when default_agent points to non-existent agent",
  () => expectDefaultAgentError('default agent "does_not_exist" not found'),
  {
    config: {
      default_agent: "does_not_exist",
    },
  },
)

it.instance(
  "defaultAgent returns plan when build is disabled and default_agent not set",
  () =>
    Effect.gen(function* () {
      const agent = yield* load((svc) => svc.defaultAgent())
      // build is disabled, so it should return plan (next primary agent)
      expect(agent).toBe("plan")
    }),
  {
    config: {
      agent: {
        build: { disable: true },
      },
    },
  },
)

it.instance(
  "defaultAgent falls back to another visible primary when the classic primaries are disabled",
  () =>
    Effect.gen(function* () {
      const agent = yield* load((svc) => svc.defaultAgent())
      // build/plan are gone, but harness/max/research are still
      // primary + visible, so defaultAgent() must return one of them.
      expect(["harness", "max", "research"]).toContain(agent)
    }),
  {
    config: {
      agent: {
        build: { disable: true },
        plan: { disable: true },
      },
    },
  },
)

it.instance(
  "defaultAgent throws when every primary agent is disabled",
  () => expectDefaultAgentError("no primary visible agent found"),
  {
    config: {
      agent: {
        build: { disable: true },
        plan: { disable: true },
        harness: { disable: true },
        max: { disable: true },
        research: { disable: true },
      },
    },
  },
)

// MiMo 0.1.12 agent/agent.ts:482 and config/agent.ts:59-85. The key must not fall
// into `options` (and from there into provider request options), and the allowlist must exist.
it.instance(
  "agent tool_allowlist config sets toolAllowlist and stays out of options",
  () =>
    Effect.gen(function* () {
      const build = yield* load((svc) => svc.get("build"))
      expect(build?.toolAllowlist).toEqual(["read", "grep"])
      expect(build?.options.tool_allowlist).toBeUndefined()
    }),
  { config: { agent: { build: { tool_allowlist: ["read", "grep"] } } } },
)
