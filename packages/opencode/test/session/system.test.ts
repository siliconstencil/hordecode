import { describe, expect, test } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Effect, Layer } from "effect"
import type { Agent } from "../../src/agent/agent"
import { NamedError } from "@opencode-ai/core/util/error"
import { Skill } from "../../src/skill"
import { Permission } from "../../src/permission"
import { Provider } from "../../src/provider/provider"
import { SystemPrompt } from "../../src/session/system"
import { MCP } from "../../src/mcp"
import { Config } from "../../src/config/config"
import { TestConfig } from "../fixture/config"
import { testEffect } from "../lib/effect"

const skills: Skill.Info[] = [
  {
    name: "zeta-skill",
    description: "Zeta skill.",
    location: "/tmp/zeta-skill/SKILL.md",
    content: "# zeta-skill",
  },
  {
    name: "alpha-skill",
    description: "Alpha skill.",
    location: "/tmp/alpha-skill/SKILL.md",
    content: "# alpha-skill",
  },
  {
    name: "middle-skill",
    description: "Middle skill.",
    location: "/tmp/middle-skill/SKILL.md",
    content: "# middle-skill",
  },
  {
    name: "manual-skill",
    location: "/tmp/manual-skill/SKILL.md",
    content: "# manual-skill",
  },
  {
    name: "flagged-skill",
    description: "Flagged for the model only.",
    disable_model_invocation: true,
    location: "/tmp/flagged-skill/SKILL.md",
    content: "# flagged-skill",
  },
]

const build: Agent.Info = {
  name: "build",
  mode: "primary",
  permission: Permission.fromConfig({ "*": "allow" }),
  options: {},
}

const it = testEffect(
  LayerNode.compile(SystemPrompt.node, [
    [
      MCP.node,
      Layer.mock(MCP.Service, {
        instructions: () =>
          Effect.succeed([
            {
              name: "guide-server",
              instructions: "Use lookup before mutate.",
              tools: [],
            },
            {
              name: "tool-server",
              instructions: "Prefer search before update.",
              tools: ["tool-server_search", "tool-server_update"],
            },
          ]),
      }),
    ],
    [
      Skill.node,
      Layer.succeed(
        Skill.Service,
        Skill.Service.of({
          get: (name) => Effect.succeed(skills.find((skill) => skill.name === name)),
          require: (name) => {
            const info = skills.find((skill) => skill.name === name)
            if (info) return Effect.succeed(info)
            return Effect.fail(new Skill.NotFoundError({ name, available: skills.map((skill) => skill.name) }))
          },
          all: () => Effect.succeed(skills),
          dirs: () => Effect.succeed([]),
          available: () => Effect.succeed(skills),
          modelInvocable: () => Effect.succeed(skills.filter((skill) => !skill.disable_model_invocation)),
          reload: () => Effect.void,
          refresh: () => Effect.void,
        }),
      ),
    ],
    [Config.node, TestConfig.layer({ get: () => Effect.succeed({}) })],
    [
      Provider.node,
      Layer.mock(Provider.Service, {
        getVisionModel: () => Effect.succeed(undefined),
        list: () => Effect.succeed({}),
      }),
    ],
  ]),
)

const visionIt = testEffect(
  LayerNode.compile(SystemPrompt.node, [
    [
      MCP.node,
      Layer.mock(MCP.Service, {
        instructions: () => Effect.succeed([]),
      }),
    ],
    [
      Skill.node,
      Layer.succeed(
        Skill.Service,
        Skill.Service.of({
          get: (name) => Effect.succeed(skills.find((skill) => skill.name === name)),
          require: (name) => {
            const info = skills.find((skill) => skill.name === name)
            if (info) return Effect.succeed(info)
            return Effect.fail(new Skill.NotFoundError({ name, available: skills.map((skill) => skill.name) }))
          },
          all: () => Effect.succeed(skills),
          dirs: () => Effect.succeed([]),
          available: () => Effect.succeed(skills),
          modelInvocable: () => Effect.succeed(skills.filter((skill) => !skill.disable_model_invocation)),
          reload: () => Effect.void,
          refresh: () => Effect.void,
        }),
      ),
    ],
    [Config.node, TestConfig.layer({ get: () => Effect.succeed({}) })],
    [
      Provider.node,
      Layer.mock(Provider.Service, {
        getVisionModel: () => Effect.succeed(undefined),
        list: () =>
          Effect.succeed({
            openai: {
              id: "openai",
              name: "OpenAI",
              source: "env",
              env: [],
              options: {},
              models: {
                "gpt-5-vision": {
                  id: "gpt-5-vision",
                  providerID: "openai",
                  name: "GPT-5 Vision",
                  capabilities: { input: { image: true } },
                  cost: { input: 1 },
                },
              },
            },
          } as unknown as Record<string, Provider.Info>),
      }),
    ],
  ]),
)

const cappedIt = testEffect(
  LayerNode.compile(SystemPrompt.node, [
    [
      MCP.node,
      Layer.mock(MCP.Service, {
        instructions: () =>
          Effect.succeed([
            {
              name: "guide-server",
              instructions: "Use lookup before mutate.",
              tools: [],
            },
            {
              name: "tool-server",
              instructions: "Prefer search before update.",
              tools: ["tool-server_search", "tool-server_update"],
            },
          ]),
      }),
    ],
    [
      Skill.node,
      Layer.succeed(
        Skill.Service,
        Skill.Service.of({
          get: (name) => Effect.succeed(skills.find((skill) => skill.name === name)),
          require: (name) => {
            const info = skills.find((skill) => skill.name === name)
            if (info) return Effect.succeed(info)
            return Effect.fail(new Skill.NotFoundError({ name, available: skills.map((skill) => skill.name) }))
          },
          all: () => Effect.succeed(skills),
          dirs: () => Effect.succeed([]),
          available: () => Effect.succeed(skills),
          modelInvocable: () => Effect.succeed(skills.filter((skill) => !skill.disable_model_invocation)),
          reload: () => Effect.void,
          refresh: () => Effect.void,
        }),
      ),
    ],
    [Config.node, TestConfig.layer({ get: () => Effect.succeed({ skill: { list_description_max: 8 } }) })],
    [
      Provider.node,
      Layer.mock(Provider.Service, {
        getVisionModel: () => Effect.succeed(undefined),
        list: () => Effect.succeed({}),
      }),
    ],
  ]),
)

describe("session.system", () => {
  test("the tool preference note is one sentence that names the file tools", () => {
    expect(SystemPrompt.TOOL_PREFERENCE.match(/\./g)?.length).toBe(1)
    for (const name of ["Read", "Glob", "Grep", "Edit", "Write", "heredocs"]) expect(SystemPrompt.TOOL_PREFERENCE).toContain(name)
  })

  test("selects the Meta prompt for Muse Spark model IDs", () => {
    for (const id of ["meta/muse-spark-preview", "muse-spark-1.1", "muse-spark-1.2"]) {
      const prompt = SystemPrompt.provider({ api: { id } } as Provider.Model)[0]
      expect(prompt).toContain("powered by Muse Spark,")
      expect(prompt).toContain("using Meta Muse Spark.")
      expect(prompt).not.toContain("{{MODEL_NAME}}")
    }
  })

  test("selects the Meta prompt for Muse Glimmer model IDs", () => {
    for (const id of ["meta/muse-glimmer", "meta/muse-glimmer-30b", "muse-glimmer-30b"]) {
      const prompt = SystemPrompt.provider({ api: { id } } as Provider.Model)[0]
      expect(prompt).toContain("powered by Muse Glimmer,")
      expect(prompt).toContain("using Meta Muse Glimmer.")
      expect(prompt).not.toContain("{{MODEL_NAME}}")
    }
  })

  test("selects the Kimi prompt for official provider model IDs", () => {
    for (const providerID of ["kimi-for-coding", "moonshotai", "moonshotai-cn"]) {
      const prompt = SystemPrompt.provider({ providerID, api: { id: "k3" } } as Provider.Model)[0]
      expect(prompt).toContain("# Prompt and Tool Use")
    }
  })

  test("selects the deepseek prompt, which names memory and history", () => {
    const prompt = SystemPrompt.provider({ api: { id: "deepseek-v4.1-flash" } } as Provider.Model)[0]
    expect(prompt).toContain("Hordecode")
    expect(prompt).toContain("memory")
    expect(prompt).toContain("history")
    expect(prompt).not.toContain("You are opencode")
  })

  test("selects the minimax prompt, which names memory and history", () => {
    const prompt = SystemPrompt.provider({ api: { id: "minimax-m2" } } as Provider.Model)[0]
    expect(prompt).toContain("Hordecode")
    expect(prompt).toContain("memory")
    expect(prompt).toContain("history")
    expect(prompt).not.toContain("You are opencode")
  })

  test("every selected model prompt carries the Hordecode identity", () => {
    const ids = [
      "unknown-model",
      "claude-sonnet-4",
      "gemini-2.5-pro",
      "gpt-5",
      "gpt-5-codex",
      "gpt-4o",
      "trinity-mini",
      "kimi-k3",
      "meta/muse-spark-1.2",
      "deepseek-v4.1-flash",
      "minimax-m2",
    ]
    for (const id of ids) {
      const prompt = SystemPrompt.provider({ api: { id } } as Provider.Model)[0]
      expect(prompt).toContain("Hordecode")
      expect(prompt).not.toMatch(/You are (opencode|OpenCode)/)
      expect(prompt).not.toContain("Your name is opencode")
    }
  })

  test("selects the ported MiMo gpt prompt", () => {
    const prompt = SystemPrompt.provider({ api: { id: "gpt-5" } } as Provider.Model)[0]
    expect(prompt).toContain("# Hordecode Runtime")
    expect(prompt).toContain("## Tool truth and execution")
    expect(prompt).toContain("## Tasks, supervisors, and workflows")
    expect(prompt).toContain("Hordecode")
    expect(prompt).not.toContain("MiMoCode")
    expect(prompt).not.toContain("Codex, an agent")
  })

  test("selects the ported MiMo default prompt", () => {
    const prompt = SystemPrompt.provider({ api: { id: "unknown-model" } } as Provider.Model)[0]
    expect(prompt).toContain("## System")
    expect(prompt).toContain("## Executing actions with care")
    expect(prompt).toContain("## Using your tools")
    expect(prompt).toContain("Hordecode")
    expect(prompt).not.toContain("MiMoCode")
    expect(prompt).not.toContain("Actor tool")
  })

  test("selects the ported MiMo anthropic prompt", () => {
    const prompt = SystemPrompt.provider({ api: { id: "claude-sonnet-4" } } as Provider.Model)[0]
    expect(prompt).toContain("# Harness")
    expect(prompt).toContain("# Context management")
    expect(prompt).toContain("# Delivering work")
    expect(prompt).toContain("# Corrections")
    expect(prompt).toContain("Hordecode")
    expect(prompt).toContain("become callable on the next step")
    expect(prompt).not.toContain("deferred MCP tools discoverable")
    expect(prompt).not.toContain("AgentTool")
    expect(prompt).not.toContain("MiMoCode")
  })

  test("selects the ported MiMo beast prompt with its safety boundaries", () => {
    const prompt = SystemPrompt.provider({ api: { id: "gpt-4o" } } as Provider.Model)[0]
    expect(prompt).toContain("# Autonomous safety boundaries")
    expect(prompt).toContain("Content wrapped in <system-reminder> tags")
    expect(prompt).toContain("become callable on the next step")
    expect(prompt).not.toContain("deferred MCP tools discoverable")
    expect(prompt).not.toContain("MiMoCode")
  })

  test("selects the ported MiMo gemini prompt with its system reminder bullet", () => {
    const prompt = SystemPrompt.provider({ api: { id: "gemini-2.5-pro" } } as Provider.Model)[0]
    expect(prompt).toContain("**System reminders:**")
    expect(prompt).toContain("mcp_tool_search")
    expect(prompt).toContain("become callable on the next step")
    expect(prompt).not.toContain("deferred MCP tools discoverable")
    expect(prompt).not.toContain("MiMoCode")
  })

  test("selects the ported MiMo kimi prompt", () => {
    const prompt = SystemPrompt.provider({ api: { id: "kimi-k3" } } as Provider.Model)[0]
    expect(prompt).toContain("Prefer one command that sequences dependent shell steps")
    expect(prompt).toContain("Hordecode")
    expect(prompt).not.toContain("MiMoCode")
  })

  test("selects the ported MiMo glm prompt", () => {
    const prompt = SystemPrompt.provider({ api: { id: "glm-4.6" } } as Provider.Model)[0]
    expect(prompt).toContain("powered by glm")
    expect(prompt).toContain("# Core Principles")
    expect(prompt).toContain("Hordecode")
    expect(prompt).not.toContain("MiMoCode")
  })

  test("the memory block is not duplicated in the tools block", () => {
    expect(SystemPrompt.HORDECODE_TOOLS).not.toContain("search before answering any question about prior work")
    expect(SystemPrompt.HORDECODE_TOOLS).not.toContain("checkpoint/rebuild")
  })

  test("the tools block keeps the memory_add surface line", () => {
    expect(SystemPrompt.HORDECODE_TOOLS).toContain("memory_add")
  })

  test("the tools block carries the short memory tool pointer", () => {
    expect(SystemPrompt.HORDECODE_TOOLS).toContain(
      "- `memory`: search existing memory records when prior work may matter; the tool description covers query shape and scopes.",
    )
    expect(SystemPrompt.HORDECODE_TOOLS).not.toContain("search before answering any question about prior work")
  })

  test("the Hordecode tools block is present, short, and names every product tool", () => {
    expect(SystemPrompt.HORDECODE_TOOLS.split("\n").length).toBeLessThanOrEqual(25)
    for (const name of [
      "memory",
      "memory_add",
      "memory_forget",
      "history",
      "supervisor",
      "task",
      "todo",
      "workflow",
      "cron",
      "skill",
      "skill_search",
      "session send",
      "/rebuild",
      "advisor",
    ])
      expect(SystemPrompt.HORDECODE_TOOLS).toContain(name)
    expect(SystemPrompt.HORDECODE_TOOLS).toContain("not a tool you call")
    expect(SystemPrompt.HORDECODE_TOOLS).toContain("Do not use `task` to plan only your own steps")
    expect(SystemPrompt.HORDECODE_TOOLS.length).toBeLessThanOrEqual(2887)
    expect(SystemPrompt.HORDECODE_TOOLS).toContain("memory_add")
  })

  it.effect("environment output carries the Hordecode tools block", () =>
    Effect.gen(function* () {
      const prompt = yield* SystemPrompt.Service
      const env = yield* prompt.environment({
        api: { id: "deepseek-v4.1-flash" },
        capabilities: { input: { image: true } },
      } as Provider.Model)
      expect(env.join("\n")).toContain("Hordecode tools and when to use them")
    }),
  )

  it.effect("environment filters the Hordecode tools block by the agent's visible tools", () =>
    Effect.gen(function* () {
      const prompt = yield* SystemPrompt.Service
      const model = {
        api: { id: "deepseek-v4.1-flash" },
        capabilities: { input: { image: true } },
      } as Provider.Model
      const restricted = {
        name: "explore",
        mode: "subagent",
        permission: Permission.fromConfig({ "*": "deny" }),
      } as Agent.Info
      const open = { name: "build", mode: "primary", permission: [] } as unknown as Agent.Info

      const restrictedEnv = yield* prompt.environment(model, restricted)
      const openEnv = yield* prompt.environment(model, open)
      const restrictedBlock = restrictedEnv.find((part) => part.includes("Hordecode tools"))!
      const openBlock = openEnv.find((part) => part.includes("Hordecode tools"))!

      expect(restrictedBlock).not.toContain("- `supervisor`:")
      expect(restrictedBlock).not.toContain("- `memory`:")
      expect(restrictedBlock).not.toContain("- `session send`:")
      expect(restrictedBlock).toContain("/rebuild")
      expect(openBlock).toContain("- `supervisor`:")
      expect(openBlock.length).toBeGreaterThan(restrictedBlock.length)
    }),
  )

  it.effect("environment output carries the language directive and the vision block", () =>
    Effect.gen(function* () {
      const prompt = yield* SystemPrompt.Service
      const env = yield* prompt.environment({
        api: { id: "deepseek-v4.1-flash" },
        capabilities: { input: { image: false } },
      } as Provider.Model)
      const output = env.join("\n")
      expect(output).toContain(
        "IMPORTANT: Your response must ALWAYS strictly follow the same major language as the user.",
      )
      expect(output).toContain("<vision-capability>")
      expect(output).toContain("dispatch a vision-capable subagent via the supervisor tool")
      expect(output).toContain("No vision-capable model is currently configured")
    }),
  )

  visionIt.effect("the vision block uses the supervisor tool operation shape, not a CLI", () =>
    Effect.gen(function* () {
      const prompt = yield* SystemPrompt.Service
      const env = yield* prompt.environment({
        api: { id: "deepseek-v4.1-flash" },
        capabilities: { input: { image: false } },
      } as Provider.Model)
      const output = env.join("\n")
      expect(output).toContain("<vision-capability>")
      expect(output).not.toContain("--model")
      expect(output).not.toContain("supervisor models --vision")
      expect(output).not.toContain("supervisor run <type>")
      expect(output).toContain(
        `Vision-capable models you can pass in the supervisor tool's "model" field: openai/gpt-5-vision.`,
      )
      expect(output).toContain(`{"operation":{"action":"models","vision":true}}`)
      expect(output).toContain(`"model":"openai/gpt-5-vision"`)
    }),
  )

  it.effect("the skills listing hides model-disabled skills", () =>
    Effect.gen(function* () {
      const prompt = yield* SystemPrompt.Service
      const output = yield* prompt.skills(build)
      expect(output).not.toContain("flagged-skill")
      expect(output).toContain("alpha-skill")
    }),
  )

  cappedIt.effect("the skills listing honours skill.list_description_max", () =>
    Effect.gen(function* () {
      const prompt = yield* SystemPrompt.Service
      const output = yield* prompt.skills(build)
      expect(output).toContain("<description>Zeta...</description>")
      expect(output).not.toContain("<description>Zeta skill.</description>")
    }),
  )

  it.effect("skills output is sorted by name and stable across calls", () =>
    Effect.gen(function* () {
      const prompt = yield* SystemPrompt.Service
      const first = yield* prompt.skills(build)
      const second = yield* prompt.skills(build)
      const output = first ?? (yield* Effect.fail(new NamedError.Unknown({ message: "missing skills output" })))

      expect(first).toBe(second)

      const alpha = output.indexOf("<name>alpha-skill</name>")
      const middle = output.indexOf("<name>middle-skill</name>")
      const zeta = output.indexOf("<name>zeta-skill</name>")

      expect(alpha).toBeGreaterThan(-1)
      expect(middle).toBeGreaterThan(alpha)
      expect(zeta).toBeGreaterThan(middle)
      expect(output).not.toContain("manual-skill")
    }),
  )

  it.effect("MCP output includes connected server instructions", () =>
    Effect.gen(function* () {
      const prompt = yield* SystemPrompt.Service
      const output = yield* prompt.mcp(build)

      expect(output).toBe(
        [
          "<mcp_instructions>",
          '  <server name="guide-server">',
          "    Use lookup before mutate.",
          "  </server>",
          '  <server name="tool-server">',
          "    Prefer search before update.",
          "  </server>",
          "</mcp_instructions>",
        ].join("\n"),
      )
    }),
  )

  it.effect("MCP output omits servers when all advertised tools are denied", () =>
    Effect.gen(function* () {
      const prompt = yield* SystemPrompt.Service
      const output = yield* prompt.mcp(build, Permission.fromConfig({ "tool-server_*": "deny" }))

      expect(output).toBe(
        [
          "<mcp_instructions>",
          '  <server name="guide-server">',
          "    Use lookup before mutate.",
          "  </server>",
          "</mcp_instructions>",
        ].join("\n"),
      )
    }),
  )
})

describe("session.system hordecode tools memory mode", () => {
  test("writable tools text is the pre-MEM5 block", () => {
    expect(SystemPrompt.hordecodeTools(true)).toBe(SystemPrompt.HORDECODE_TOOLS)
    expect(SystemPrompt.HORDECODE_TOOLS).toContain("persist a durable user fact or decision immediately")
  })

  test("read-only tools text carries no memory write duty", () => {
    const text = SystemPrompt.hordecodeTools(false)
    expect(text).toContain("memory writing is disabled in this project, so do not call it")
    expect(text).not.toContain("persist a durable")
    expect(text).not.toContain("Keep durable facts in `memory_add`")
    expect(text).toContain("`/rebuild`")
    expect(text).toContain("`advisor`")
  })
})
