import { describe, expect } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Effect, Layer } from "effect"
import path from "path"
import { Skill } from "../../src/skill"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { provideTmpdirInstance, testInstanceStoreLayer } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const node = LayerNode.compile(CrossSpawnSpawner.node)
const it = testEffect(Layer.mergeAll(LayerNode.compile(Skill.node), node, testInstanceStoreLayer))

const body = (name: string) => `---
name: ${name}
description: ${name} test skill.
---

# ${name}
`

describe("skill refresh", () => {
  it.live("sees a skill added mid-session only after refresh", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Bun.write(path.join(dir, ".opencode", "skill", "first", "SKILL.md"), body("first-skill")),
          )
          const skill = yield* Skill.Service
          expect((yield* skill.all()).some((s) => s.name === "first-skill")).toBe(true)

          yield* Effect.promise(() =>
            Bun.write(path.join(dir, ".opencode", "skill", "second", "SKILL.md"), body("second-skill")),
          )
          expect((yield* skill.all()).some((s) => s.name === "second-skill")).toBe(false)

          yield* skill.refresh()
          expect((yield* skill.all()).some((s) => s.name === "second-skill")).toBe(true)
        }),
      { git: true },
    ),
  )

  it.live("sees a skill in a .hordecode folder created after startup, after refresh", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const skill = yield* Skill.Service
          // Load once with no .hordecode/ folder, so the cached config directory list lacks it.
          expect((yield* skill.all()).some((s) => s.name === "late-skill")).toBe(false)

          yield* Effect.promise(() =>
            Bun.write(path.join(dir, ".hordecode", "skills", "late-skill", "SKILL.md"), body("late-skill")),
          )
          yield* skill.refresh()
          expect((yield* skill.all()).some((s) => s.name === "late-skill")).toBe(true)
        }),
      { git: true },
    ),
  )
})
