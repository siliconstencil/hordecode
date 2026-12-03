import { describe, expect, test } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Effect, Layer } from "effect"
import type { Agent } from "../../src/agent/agent"
import { NamedError } from "@opencode-ai/core/util/error"
import { Skill } from "../../src/skill"
import { Permission } from "../../src/permission"
import type { Provider } from "../../src/provider/provider"
import { SystemPrompt } from "../../src/session/system"
import { MCP } from "../../src/mcp"
import { Config } from "../../src/config/config"
import { InstanceState } from "../../src/effect/instance-state"
import { memoryPath, projectMemoryKey } from "@opencode-ai/core/session/checkpoint-paths"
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

const mcpLayer = Layer.mock(MCP.Service, {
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
})

const skillLayer = Layer.succeed(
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
  }),
)

const systemTest = (configLayer: Layer.Layer<Config.Service>) =>
  testEffect(
    LayerNode.compile(SystemPrompt.node, [
      [MCP.node, mcpLayer],
      [Skill.node, skillLayer],
      [Config.node, configLayer],
    ]),
  )

const it = systemTest(TestConfig.layer({ get: () => Effect.succeed({}) }))
const cappedIt = systemTest(TestConfig.layer({ get: () => Effect.succeed({ skill: { list_description_max: 8 } }) }))
const readOnlyIt = systemTest(TestConfig.layer({ get: () => Effect.succeed({ memory: { disable_write: true } }) }))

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

  test("the Hordecode tools block is present, short, and names every product tool", () => {
    expect(SystemPrompt.HORDECODE_TOOLS.split("\n").length).toBeLessThanOrEqual(25)
    for (const name of [
      "memory",
      "memory_add",
      "history",
      "checkpoint",
      "supervisor",
      "task",
      "todo",
      "workflow",
      "cron",
      "skill",
      "session send",
    ])
      expect(SystemPrompt.HORDECODE_TOOLS).toContain(name)
  })

  it.effect("environment output carries the Hordecode tools block", () =>
    Effect.gen(function* () {
      const prompt = yield* SystemPrompt.Service
      const env = yield* prompt.environment({ api: { id: "deepseek-v4.1-flash" } } as Provider.Model, build)
      expect(env.join("\n")).toContain("Hordecode tools and when to use them")
    }),
  )

  it.instance(
    "main agent carries the project memory block with the real path",
    () =>
      Effect.gen(function* () {
        const prompt = yield* SystemPrompt.Service
        const ctx = yield* InstanceState.context
        const env = yield* prompt.environment({ api: { id: "deepseek-v4.1-flash" } } as Provider.Model, build)
        const joined = env.join("\n")
        const expected = memoryPath(projectMemoryKey({ projectID: ctx.project.id, directory: ctx.directory }))
        expect(joined).toContain("# Project memory")
        expect(joined).toContain(expected)
        expect(joined).toContain("edit the matching section of that MEMORY.md")
      }),
    { git: true },
  )

  it.instance(
    "hidden agents carry no project memory block",
    () =>
      Effect.gen(function* () {
        const prompt = yield* SystemPrompt.Service
        for (const name of ["checkpoint-writer", "compaction", "dream", "distill", "summary", "title"]) {
          const agent: Agent.Info = {
            name,
            mode: "subagent",
            hidden: true,
            permission: Permission.fromConfig({ "*": "deny" }),
            options: {},
          }
          const env = yield* prompt.environment({ api: { id: "deepseek-v4.1-flash" } } as Provider.Model, agent)
          expect(env.join("\n")).not.toContain("# Project memory")
        }
      }),
    { git: true },
  )

  readOnlyIt.instance(
    "memory.disable_write makes the project memory block read-only",
    () =>
      Effect.gen(function* () {
        const prompt = yield* SystemPrompt.Service
        const env = yield* prompt.environment({ api: { id: "deepseek-v4.1-flash" } } as Provider.Model, build)
        const joined = env.join("\n")
        expect(joined).toContain("Memory writing is disabled in this project")
        expect(joined).not.toContain("edit the matching section of that MEMORY.md")
        expect(joined).not.toContain("go into the matching section of the project")
      }),
    { git: true },
  )

  it.instance(
    "the project memory block is byte-identical across calls",
    () =>
      Effect.gen(function* () {
        const prompt = yield* SystemPrompt.Service
        const model = { api: { id: "deepseek-v4.1-flash" } } as Provider.Model
        const first = yield* prompt.environment(model, build)
        const second = yield* prompt.environment(model, build)
        const block = (env: string[]) => env.find((part) => part.startsWith("# Project memory"))
        expect(block(first)).toBeDefined()
        expect(block(second)).toBe(block(first))
      }),
    { git: true },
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
