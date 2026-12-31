import { afterAll, beforeAll, describe, expect } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Effect, Layer } from "effect"
import { Skill } from "../../src/skill"
import { RuntimeFlags } from "../../src/effect/runtime-flags"
import { provideTmpdirInstance, testInstanceStoreLayer } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import path from "path"

const it = testEffect(
  Layer.mergeAll(
    LayerNode.compile(Skill.node, [[RuntimeFlags.node, RuntimeFlags.layer({ disableExternalSkills: true })]]),
    LayerNode.compile(CrossSpawnSpawner.node),
    testInstanceStoreLayer,
  ),
)

let server: ReturnType<typeof Bun.serve>

const frontmatter = (name: string, description: string) => `---
name: ${name}
description: ${description}
---

# ${name}
`

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url)
      if (url.pathname === "/named/index.json")
        return Response.json({ skills: [{ name: "named", version: "1", files: ["named.md"] }] })
      if (url.pathname === "/named/named/named.md")
        return new Response(frontmatter("named", "Pulled skill whose entry file is named after it."))

      if (url.pathname === "/both/index.json")
        return Response.json({ skills: [{ name: "both", version: "1", files: ["SKILL.md", "both.md"] }] })
      if (url.pathname === "/both/both/SKILL.md")
        return new Response(frontmatter("both-skill", "Registered from SKILL.md."))
      if (url.pathname === "/both/both/both.md")
        return new Response(frontmatter("both-md", "Must not be registered alongside SKILL.md."))

      if (url.pathname === "/bad/index.json")
        return Response.json({ skills: [{ name: "bad", version: "1", files: ["bad.md"] }] })
      if (url.pathname === "/bad/bad/bad.md") return new Response("# No frontmatter\n")

      return new Response("Not Found", { status: 404 })
    },
  })
})

afterAll(() => {
  void server?.stop()
})

describe("pulled <name>.md skills", () => {
  it.live("registers a pulled skill whose entry file is named after the skill", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const skill = yield* Skill.Service
          const found = (yield* skill.all()).find((s) => s.name === "named")
          expect(found).toBeDefined()
          expect(found!.location.endsWith(path.join("named", "named.md"))).toBe(true)
        }),
      { git: true, config: { skills: { urls: [`http://localhost:${server.port}/named/`] } } },
    ),
  )

  it.live("registers only SKILL.md when a pulled directory has both files", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const skill = yield* Skill.Service
          const list = (yield* skill.all()).filter((s) => s.location.includes(path.join("both", "")))
          const names = list.map((s) => s.name)
          expect(names).toContain("both-skill")
          expect(names).not.toContain("both-md")
        }),
      { git: true, config: { skills: { urls: [`http://localhost:${server.port}/both/`] } } },
    ),
  )

  it.live("skips a pulled <name>.md without valid frontmatter", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const skill = yield* Skill.Service
          expect((yield* skill.all()).find((s) => s.name === "bad")).toBeUndefined()
        }),
      { git: true, config: { skills: { urls: [`http://localhost:${server.port}/bad/`] } } },
    ),
  )

  it.live("does not register a stray README.md from a local skill root", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Bun.write(
              path.join(dir, ".opencode", "skill", "local-stray", "README.md"),
              frontmatter("readme-skill", "A README is not a local skill entry."),
            ),
          )
          const skill = yield* Skill.Service
          expect((yield* skill.all()).find((s) => s.name === "readme-skill")).toBeUndefined()
        }),
      { git: true },
    ),
  )
})
