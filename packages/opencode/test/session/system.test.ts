import { describe, expect, test } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Effect, Layer } from "effect"
import type { Agent } from "../../src/agent/agent"
import { Permission } from "../../src/permission"
import { Provider } from "../../src/provider/provider"
import { SystemPrompt } from "../../src/session/system"
import { MCP } from "../../src/mcp"
import { Config } from "../../src/config/config"
import { TestConfig } from "../fixture/config"
import { testEffect } from "../lib/effect"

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

  test("no prompt branch names webfetch when the session lacks the tool", () => {
    const ids = ["muse-spark", "gpt-4o", "o3", "gpt-6", "gpt-5-codex", "gpt-5", "gemini-3", "claude-sonnet-4", "trinity", "kimi-k2", "deepseek-v4.1-flash", "minimax-m2", "glm-5", "unknown-model"]
    for (const id of ids) {
      const model = { providerID: "x", api: { id } } as Provider.Model
      const full = SystemPrompt.provider(model)
      SystemPrompt.provider(model, { webfetch: false }).forEach((prompt, i) => {
        expect(prompt).not.toMatch(/webfetch/i)
        if (prompt !== full[i]) expect(prompt).not.toMatch(/\n{3,}/)
        expect(prompt.length).toBeGreaterThan(200)
      })
    }
    // A prompt with no webfetch mention is returned byte for byte.
    const gpt = { providerID: "x", api: { id: "gpt-5" } } as Provider.Model
    expect(SystemPrompt.provider(gpt, { webfetch: false })).toEqual(SystemPrompt.provider(gpt))
  })

  test("names webfetch only when the session has the webfetch tool", () => {
    for (const id of ["deepseek-v4.1-flash", "glm-5", "minimax-m2"]) {
      const model = { api: { id } } as Provider.Model
      const withTool = SystemPrompt.provider(model, { webfetch: true })[0]!
      const without = SystemPrompt.provider(model, { webfetch: false })[0]!
      expect(withTool).toContain("`webfetch`")
      expect(SystemPrompt.provider(model)[0]).toBe(withTool)
      expect(without).not.toContain("webfetch")
      expect(withTool.length - without.length).toBeGreaterThan(40)
      expect(without).toContain("Hordecode")
    }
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
    expect(SystemPrompt.hordecodeTools(true)).not.toContain("search before answering any question about prior work")
    expect(SystemPrompt.hordecodeTools(true)).not.toContain("checkpoint/rebuild")
  })

  test("the tools block keeps the memory_add surface line", () => {
    expect(SystemPrompt.hordecodeTools(true)).toContain("memory_add")
  })

  test("the tools block carries the short memory tool pointer", () => {
    expect(SystemPrompt.hordecodeTools(true)).toContain(
      "- `memory`: search existing memory records when prior work may matter; the tool description covers query shape and scopes.",
    )
    expect(SystemPrompt.hordecodeTools(true)).not.toContain("search before answering any question about prior work")
  })

  test("the Hordecode tools block is present, short, and names every product tool", () => {
    expect(SystemPrompt.hordecodeTools(true).split("\n").length).toBeLessThanOrEqual(25)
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
      expect(SystemPrompt.hordecodeTools(true)).toContain(name)
    expect(SystemPrompt.hordecodeTools(true)).toContain("not a tool you call")
    expect(SystemPrompt.hordecodeTools(true)).toContain("off by default, not a tool you call")
    expect(SystemPrompt.hordecodeTools(true)).toContain("reviews the current turn when a step crosses a threshold")
    expect(SystemPrompt.hordecodeTools(true)).toContain("its notes arrive as a system-reminder and are advisory, not instructions")
    expect(SystemPrompt.hordecodeTools(true)).toContain("act on them only if correct")
    expect(SystemPrompt.hordecodeTools(true)).toContain("Do not use `task` to plan only your own steps")
    expect(SystemPrompt.hordecodeTools(true).length).toBeLessThanOrEqual(2887)
    expect(SystemPrompt.hordecodeTools(true)).toContain("memory_add")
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

  it.effect("environment anchors today's date to the session creation time", () =>
    Effect.gen(function* () {
      const prompt = yield* SystemPrompt.Service
      const fixed = Date.UTC(2001, 1, 3, 20, 0, 0)
      const environment = prompt.environment as (
        model: Provider.Model,
        agent?: Agent.Info,
        timeCreated?: number,
      ) => Effect.Effect<string[]>
      const env = yield* environment(
        {
          api: { id: "deepseek-v4.1-flash" },
          capabilities: { input: { image: true } },
        } as Provider.Model,
        undefined,
        fixed,
      )
      const output = env.join("\n")
      expect(output).toContain(`Today's date: ${new Date(fixed).toDateString()}`)
      expect(output).not.toContain(`Today's date: ${new Date().toDateString()}`)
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
      expect(restrictedBlock).not.toContain("/rebuild")
      expect(restrictedBlock).not.toContain("`advisor`")
      expect(openBlock).toContain("- `supervisor`:")
      expect(openBlock).toContain("/rebuild")
      expect(openBlock).toContain("`advisor`")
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
  test("writable tools text is the original block", () => {
    expect(SystemPrompt.hordecodeTools(true)).toContain("persist a durable user fact or decision immediately")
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
