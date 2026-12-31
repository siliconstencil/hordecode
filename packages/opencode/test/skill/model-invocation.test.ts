import { describe, expect, test } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Effect, Layer } from "effect"
import path from "path"
import { Skill } from "../../src/skill"
import { RuntimeFlags } from "../../src/effect/runtime-flags"
import type { Agent } from "../../src/agent/agent"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { provideTmpdirInstance, testInstanceStoreLayer } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(
  Layer.mergeAll(
    LayerNode.compile(Skill.node, [[RuntimeFlags.node, RuntimeFlags.layer({ disableExternalSkills: false })]]),
    LayerNode.compile(CrossSpawnSpawner.node),
    testInstanceStoreLayer,
  ),
)

const writeSkill = (dir: string, name: string, frontmatter: string, body = `# ${name}`) =>
  Effect.promise(async () => {
    const skillDir = path.join(dir, ".claude", "skills", name)
    await Bun.write(path.join(skillDir, "SKILL.md"), `---\n${frontmatter}\n---\n\n${body}\n`)
  })

describe("skill model invocation", () => {
  it.live("a skill with disable-model-invocation stays user-available and leaves the model path", () =>
    provideTmpdirInstance((dir) =>
      Effect.gen(function* () {
        yield* writeSkill(dir, "manual-only", "name: manual-only\ndescription: Manual only.\ndisable-model-invocation: true")
        yield* writeSkill(dir, "free-skill", "name: free-skill\ndescription: Free skill.")
        const skill = yield* Skill.Service
        yield* skill.reload()

        const all = yield* skill.all()
        expect(all.map((item) => item.name)).toContain("manual-only")
        expect(all.map((item) => item.name)).toContain("free-skill")
        const available = yield* skill.available()
        expect(available.map((item) => item.name)).toContain("manual-only")
        const model = yield* skill.modelInvocable()
        expect(model.map((item) => item.name)).toContain("free-skill")
        expect(model.map((item) => item.name)).not.toContain("manual-only")

        const refused = yield* skill.require("manual-only").pipe(Effect.exit)
        expect(refused._tag).toBe("Failure")
        const ok = yield* skill.require("free-skill")
        expect(ok.name).toBe("free-skill")
      }),
    ),
  )

  it.live("system-spawned agents get no model-visible skill catalog", () =>
    provideTmpdirInstance((dir) =>
      Effect.gen(function* () {
        yield* writeSkill(dir, "free-skill", "name: free-skill\ndescription: Free skill.")
        const skill = yield* Skill.Service
        yield* skill.reload()

        const writer = yield* skill.modelInvocable({
          name: "checkpoint-writer",
          mode: "subagent",
          permission: [],
        } as unknown as Agent.Info)
        const build = yield* skill.modelInvocable({
          name: "build",
          mode: "primary",
          permission: [],
        } as unknown as Agent.Info)

        const dream = yield* skill.modelInvocable({
          name: "dream",
          mode: "subagent",
          permission: [],
        } as unknown as Agent.Info)
        const distill = yield* skill.modelInvocable({
          name: "distill",
          mode: "subagent",
          permission: [],
        } as unknown as Agent.Info)

        expect(writer.map((item) => item.name)).not.toContain("free-skill")
        expect(dream.map((item) => item.name)).not.toContain("free-skill")
        expect(distill.map((item) => item.name)).toContain("free-skill")
        expect(build.map((item) => item.name)).toContain("free-skill")
      }),
    ),
  )

  it.live("the model listing drops a disabled skill and keeps the user list", () =>
    provideTmpdirInstance((dir) =>
      Effect.gen(function* () {
        yield* writeSkill(dir, "manual-only", "name: manual-only\ndescription: Manual only.\ndisable-model-invocation: true")
        yield* writeSkill(dir, "free-skill", "name: free-skill\ndescription: Free skill.")
        const skill = yield* Skill.Service
        yield* skill.reload()

        const available = yield* skill.available()
        const model = yield* skill.modelInvocable()
        const userList = Skill.fmt(available, { verbose: true })
        const modelList = Skill.fmt(model, { verbose: true })

        expect(userList).toContain("manual-only")
        expect(modelList).toContain("free-skill")
        expect(modelList).not.toContain("manual-only")
      }),
    ),
  )
})

describe("skill listing description cap", () => {
  const long = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ")
  const list = (description: string): Skill.Info[] => [
    { name: "sample", description, location: "/x/SKILL.md", content: "" },
  ]

  test("caps at a word boundary and marks the cut", () => {
    const output = Skill.fmt(list(long), { verbose: true, maxDescription: 60 })
    const description = output.match(/<description>(.*)<\/description>/)?.[1] ?? ""
    expect(description.endsWith("...")).toBe(true)
    const cut = description.slice(0, -3)
    expect(cut.length).toBeLessThanOrEqual(60)
    expect(long.startsWith(cut)).toBe(true)
    expect(long[cut.length]).toBe(" ")
  })

  test("caps strictly at the limit including the ellipsis", () => {
    const output = Skill.fmt(list(long), { verbose: true, maxDescription: 60 })
    const description = output.match(/<description>(.*)<\/description>/)?.[1] ?? ""
    expect(description.length).toBeLessThanOrEqual(60)
    expect(description.endsWith("...")).toBe(true)
    expect(long.startsWith(description.slice(0, -3))).toBe(true)
  })

  test("a limit below the ellipsis width keeps the limit and drops the marker", () => {
    const three = Skill.fmt(list(long), { verbose: true, maxDescription: 3 })
    const threeText = three.match(/<description>(.*)<\/description>/)?.[1] ?? ""
    expect(threeText.length).toBeLessThanOrEqual(3)
    expect(threeText).toBe(long.slice(0, 3))

    const one = Skill.fmt(list(long), { verbose: true, maxDescription: 1 })
    const oneText = one.match(/<description>(.*)<\/description>/)?.[1] ?? ""
    expect(oneText).toBe(long.slice(0, 1))
  })

  test("leaves a short description unchanged under a cap", () => {
    const output = Skill.fmt(list("Short text."), { verbose: true, maxDescription: 60 })
    expect(output).toContain("<description>Short text.</description>")
  })

  test("an unset cap keeps the listing byte-identical", () => {
    const skills: Skill.Info[] = [
      { name: "b-skill", description: long, location: "/x/b/SKILL.md", content: "" },
      { name: "a-skill", description: "Alpha.", location: "/x/a/SKILL.md", content: "" },
    ]
    expect(Skill.fmt(skills, { verbose: true })).toBe(
      [
        "<available_skills>",
        "  <skill>",
        "    <name>a-skill</name>",
        "    <description>Alpha.</description>",
        "    <location>/x/a/SKILL.md</location>",
        "  </skill>",
        "  <skill>",
        "    <name>b-skill</name>",
        `    <description>${long}</description>`,
        "    <location>/x/b/SKILL.md</location>",
        "  </skill>",
        "</available_skills>",
      ].join("\n"),
    )
  })
})
