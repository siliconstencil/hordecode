import { describe, expect } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Effect, Layer } from "effect"
import { Skill } from "../../src/skill"
import { Discovery } from "../../src/skill/discovery"
import { RuntimeFlags } from "../../src/effect/runtime-flags"
import { EventV2Bridge } from "../../src/event-v2-bridge"
import { Config } from "../../src/config/config"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Global } from "@opencode-ai/core/global"
import { provideInstance, provideTmpdirInstance, testInstanceStoreLayer, tmpdir } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { _test as loadProblems } from "../../src/config/load-problems"
import path from "path"
import fs from "fs/promises"

const node = LayerNode.compile(CrossSpawnSpawner.node)

const it = testEffect(
  Layer.mergeAll(
    LayerNode.compile(Skill.node, [[RuntimeFlags.node, RuntimeFlags.layer({ disableExternalSkills: false })]]),
    node,
    testInstanceStoreLayer,
  ),
)
const itWithoutClaudeCodeSkills = testEffect(
  Layer.mergeAll(
    LayerNode.compile(Skill.node, [[RuntimeFlags.node, RuntimeFlags.layer({ disableClaudeCodeSkills: true })]]),
    node,
    testInstanceStoreLayer,
  ),
)
const itWithoutExternalSkills = testEffect(
  Layer.mergeAll(
    LayerNode.compile(Skill.node, [[RuntimeFlags.node, RuntimeFlags.layer({ disableExternalSkills: true })]]),
    node,
    testInstanceStoreLayer,
  ),
)
const itWithoutHarnessSkills = testEffect(
  Layer.mergeAll(
    LayerNode.compile(Skill.node, [[RuntimeFlags.node, RuntimeFlags.layer({ disableHarnessSkills: true })]]),
    node,
    testInstanceStoreLayer,
  ),
)

async function createGlobalSkill(homeDir: string) {
  const skillDir = path.join(homeDir, ".claude", "skills", "global-test-skill")
  await fs.mkdir(skillDir, { recursive: true })
  await Bun.write(
    path.join(skillDir, "SKILL.md"),
    `---
name: global-test-skill
description: A global skill from ~/.claude/skills for testing.
---

# Global Test Skill

This skill is loaded from the global home directory.
`,
  )
}

const withHome = <A, E, R>(home: string, self: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const prev = process.env.OPENCODE_TEST_HOME
      process.env.OPENCODE_TEST_HOME = home
      return prev
    }),
    () => self,
    (prev) =>
      Effect.sync(() => {
        process.env.OPENCODE_TEST_HOME = prev
      }),
  )

describe("skill", () => {
  it.effect("formats verbose locations as XML-safe filesystem paths", () =>
    Effect.sync(() => {
      const output = Skill.fmt(
        [
          {
            name: "tagged-skill",
            description: "A tagged skill.",
            location: "/tmp/plugin.git#v1.3.0/SKILL.md",
            content: "",
          },
          {
            name: "built-in-skill",
            description: "A built-in skill.",
            location: "<built-in>",
            content: "",
          },
        ],
        { verbose: true },
      )

      expect(output).toContain("<location>/tmp/plugin.git#v1.3.0/SKILL.md</location>")
      expect(output).toContain("<location>&lt;built-in&gt;</location>")
      expect(output).not.toContain("file://")
      expect(output).not.toContain("%23")
    }),
  )

  it.live("discovers skills from .opencode/skill/ directory", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Bun.write(
              path.join(dir, ".opencode", "skill", "test-skill", "SKILL.md"),
              `---
name: test-skill
description: A test skill for verification.
---

# Test Skill

Instructions here.
`,
            ),
          )

          const skill = yield* Skill.Service
          const list = (yield* skill.all()).filter(
            (s) => s.location !== "<built-in>" && s.location.startsWith(dir),
          )
          expect(list.length).toBe(1)
          const item = list.find((x) => x.name === "test-skill")
          expect(item).toBeDefined()
          expect(item!.description).toBe("A test skill for verification.")
          expect(item!.location).toContain(path.join("skill", "test-skill", "SKILL.md"))
        }),
      { git: true },
    ),
  )

  it.live("returns skill directories from Skill.dirs", () =>
    provideTmpdirInstance(
      (dir) =>
        withHome(
          dir,
          Effect.gen(function* () {
            yield* Effect.promise(() =>
              Bun.write(
                path.join(dir, ".opencode", "skill", "dir-skill", "SKILL.md"),
                `---
name: dir-skill
description: Skill for dirs test.
---

# Dir Skill
`,
              ),
            )

            const skill = yield* Skill.Service
            const dirs = (yield* skill.dirs()).filter((d) => d.startsWith(dir))
            expect(dirs).toContain(path.join(dir, ".opencode", "skill", "dir-skill"))
            expect(dirs.length).toBe(1)
          }),
        ),
      { git: true },
    ),
  )

  it.live("discovers multiple skills from .opencode/skill/ directory", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Promise.all([
              Bun.write(
                path.join(dir, ".opencode", "skill", "skill-one", "SKILL.md"),
                `---
name: skill-one
description: First test skill.
---

# Skill One
`,
              ),
              Bun.write(
                path.join(dir, ".opencode", "skill", "skill-two", "SKILL.md"),
                `---
name: skill-two
description: Second test skill.
---

# Skill Two
`,
              ),
            ]),
          )

          const skill = yield* Skill.Service
          const list = (yield* skill.all()).filter(
            (s) => s.location !== "<built-in>" && s.location.startsWith(dir),
          )
          expect(list.length).toBe(2)
          expect(list.find((x) => x.name === "skill-one")).toBeDefined()
          expect(list.find((x) => x.name === "skill-two")).toBeDefined()
        }),
      { git: true },
    ),
  )

  it.live("keeps the catalog identical across refreshes when nothing changed on disk", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          // Unquoted colon in the description: raw YAML fails, the parser falls
          // back to sanitization. A poisoned gray-matter cache entry from that
          // first parse must not drop the skill on the next discovery.
          yield* Effect.promise(() =>
            Bun.write(
              path.join(dir, ".opencode", "skill", "refresh-stable", "SKILL.md"),
              `---
name: refresh-stable
description: Validates output: checks spec, drift and coverage.
---

# Refresh Stable

Keeps its place in the catalog across refreshes.
`,
            ),
          )

          const skill = yield* Skill.Service
          const first = (yield* skill.all()).filter((s) => s.location.startsWith(dir)).map((s) => s.name)
          expect(first).toContain("refresh-stable")

          yield* skill.refresh()
          const second = (yield* skill.all()).filter((s) => s.location.startsWith(dir)).map((s) => s.name)
          expect(second).toEqual(first)
        }),
      { git: true },
    ),
  )

  it.live("skips skills with missing frontmatter", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Bun.write(
              path.join(dir, ".opencode", "skill", "no-frontmatter", "SKILL.md"),
              `# No Frontmatter

Just some content without YAML frontmatter.
`,
            ),
          )

          const skill = yield* Skill.Service
          expect((yield* skill.all()).filter((s) => s.location !== "<built-in>" && s.location.startsWith(dir))).toEqual([])
        }),
      { git: true },
    ),
  )

  it.live("names a skill whose frontmatter cannot be parsed", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const lines: string[] = []
          loadProblems((batch) => lines.push(...batch))
          yield* Effect.addFinalizer(() => Effect.sync(() => loadProblems()))
          yield* Effect.promise(() =>
            Bun.write(path.join(dir, ".opencode", "skill", "broken", "SKILL.md"), "---\nname: broken\ndescription: [unclosed\n---\nx"),
          )
          const skill = yield* Skill.Service
          expect((yield* skill.all()).filter((s) => s.location.startsWith(dir))).toEqual([])
          yield* Effect.sleep("700 millis")
          expect(lines).toHaveLength(1)
          expect(lines[0]).toContain(path.join("broken", "SKILL.md") + " could not be loaded: Failed to parse YAML frontmatter")
        }),
      { git: true },
    ),
  )

  it.live("discovers skills without descriptions", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Bun.write(
              path.join(dir, ".opencode", "skill", "manual-skill", "SKILL.md"),
              `---
name: manual-skill
---

# Manual Skill

Instructions here.
`,
            ),
          )

          const skill = yield* Skill.Service
          const list = (yield* skill.all()).filter(
            (s) => s.location !== "<built-in>" && s.location.startsWith(dir),
          )
          expect(list.length).toBe(1)
          const item = list.find((x) => x.name === "manual-skill")
          expect(item).toBeDefined()
          expect(item!.description).toBeUndefined()
          expect(Skill.fmt(list, { verbose: false })).toBe("No skills are currently available.")
          expect(Skill.fmt(list, { verbose: true })).toBe("No skills are currently available.")
        }),
      { git: true },
    ),
  )

  it.live("discovers skills from .claude/skills/ directory", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Bun.write(
              path.join(dir, ".claude", "skills", "claude-skill", "SKILL.md"),
              `---
name: claude-skill
description: A skill in the .claude/skills directory.
---

# Claude Skill
`,
            ),
          )

          const skill = yield* Skill.Service
          const list = (yield* skill.all()).filter(
            (s) => s.location !== "<built-in>" && s.location.startsWith(dir),
          )
          expect(list.length).toBe(1)
          const item = list.find((x) => x.name === "claude-skill")
          expect(item).toBeDefined()
          expect(item!.location).toContain(path.join(".claude", "skills", "claude-skill", "SKILL.md"))
        }),
      { git: true },
    ),
  )

  it.live("discovers global skills from ~/.claude/skills/ directory", () =>
    Effect.gen(function* () {
      const tmp = yield* Effect.acquireRelease(
        Effect.promise(() => tmpdir({ git: true })),
        (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
      )

      yield* withHome(
        tmp.path,
        Effect.gen(function* () {
          yield* Effect.promise(() => createGlobalSkill(tmp.path))
          yield* Effect.gen(function* () {
            const skill = yield* Skill.Service
            const list = (yield* skill.all()).filter(
              (s) => s.location !== "<built-in>" && s.location.startsWith(tmp.path),
            )
            expect(list.length).toBe(1)
            expect(list[0].name).toBe("global-test-skill")
            expect(list[0].description).toBe("A global skill from ~/.claude/skills for testing.")
            expect(list[0].location).toContain(path.join(".claude", "skills", "global-test-skill", "SKILL.md"))
          }).pipe(provideInstance(tmp.path))
        }),
      )
    }),
  )

  it.live("returns empty array when no skills exist", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const skill = yield* Skill.Service
          expect((yield* skill.all()).filter((s) => s.location !== "<built-in>" && s.location.startsWith(dir))).toEqual([])
        }),
      { git: true },
    ),
  )

  it.live("fails with typed error when requiring a missing skill", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const skill = yield* Skill.Service
          const error = yield* Effect.flip(skill.require("missing-skill"))
          expect(error).toBeInstanceOf(Skill.NotFoundError)
          expect(error._tag).toBe("Skill.NotFoundError")
          expect(error.name).toBe("missing-skill")
          expect(error.message).toContain('Skill "missing-skill" not found.')
        }),
      { git: true },
    ),
  )

  it.effect("exposes tagged expected skill failure classes", () =>
    Effect.sync(() => {
      const invalid = new Skill.InvalidError({ path: "/tmp/SKILL.md", message: "Invalid skill frontmatter" })
      const mismatch = new Skill.NameMismatchError({
        path: "/tmp/SKILL.md",
        expected: "expected-skill",
        actual: "actual-skill",
      })

      expect(invalid).toBeInstanceOf(Skill.InvalidError)
      expect(invalid._tag).toBe("SkillInvalidError")
      expect(mismatch).toBeInstanceOf(Skill.NameMismatchError)
      expect(mismatch._tag).toBe("SkillNameMismatchError")
    }),
  )

  it.live("discovers skills from .agents/skills/ directory", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Bun.write(
              path.join(dir, ".agents", "skills", "agent-skill", "SKILL.md"),
              `---
name: agent-skill
description: A skill in the .agents/skills directory.
---

# Agent Skill
`,
            ),
          )

          const skill = yield* Skill.Service
          const list = (yield* skill.all()).filter(
            (s) => s.location !== "<built-in>" && s.location.startsWith(dir),
          )
          expect(list.length).toBe(1)
          const item = list.find((x) => x.name === "agent-skill")
          expect(item).toBeDefined()
          expect(item!.location).toContain(path.join(".agents", "skills", "agent-skill", "SKILL.md"))
        }),
      { git: true },
    ),
  )

  it.live("discovers global skills from ~/.agents/skills/ directory", () =>
    Effect.gen(function* () {
      const tmp = yield* Effect.acquireRelease(
        Effect.promise(() => tmpdir({ git: true })),
        (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
      )

      yield* withHome(
        tmp.path,
        Effect.gen(function* () {
          const skillDir = path.join(tmp.path, ".agents", "skills", "global-agent-skill")
          yield* Effect.promise(() => fs.mkdir(skillDir, { recursive: true }))
          yield* Effect.promise(() =>
            Bun.write(
              path.join(skillDir, "SKILL.md"),
              `---
name: global-agent-skill
description: A global skill from ~/.agents/skills for testing.
---

# Global Agent Skill

This skill is loaded from the global home directory.
`,
            ),
          )

          yield* Effect.gen(function* () {
            const skill = yield* Skill.Service
            const list = (yield* skill.all()).filter(
              (s) => s.location !== "<built-in>" && s.location.startsWith(tmp.path),
            )
            expect(list.length).toBe(1)
            expect(list[0].name).toBe("global-agent-skill")
            expect(list[0].description).toBe("A global skill from ~/.agents/skills for testing.")
            expect(list[0].location).toContain(path.join(".agents", "skills", "global-agent-skill", "SKILL.md"))
          }).pipe(provideInstance(tmp.path))
        }),
      )
    }),
  )

  it.live("discovers skills from both .claude/skills/ and .agents/skills/", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Promise.all([
              Bun.write(
                path.join(dir, ".claude", "skills", "claude-skill", "SKILL.md"),
                `---
name: claude-skill
description: A skill in the .claude/skills directory.
---

# Claude Skill
`,
              ),
              Bun.write(
                path.join(dir, ".agents", "skills", "agent-skill", "SKILL.md"),
                `---
name: agent-skill
description: A skill in the .agents/skills directory.
---

# Agent Skill
`,
              ),
            ]),
          )

          const skill = yield* Skill.Service
          const list = (yield* skill.all()).filter(
            (s) => s.location !== "<built-in>" && s.location.startsWith(dir),
          )
          expect(list.length).toBe(2)
          expect(list.find((x) => x.name === "claude-skill")).toBeDefined()
          expect(list.find((x) => x.name === "agent-skill")).toBeDefined()
        }),
      { git: true },
    ),
  )

  itWithoutClaudeCodeSkills.live("skips Claude Code skills when disabled", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Promise.all([
              Bun.write(
                path.join(dir, ".claude", "skills", "claude-skill", "SKILL.md"),
                `---
name: claude-skill
description: A skill in the .claude/skills directory.
---

# Claude Skill
`,
              ),
              Bun.write(
                path.join(dir, ".agents", "skills", "agent-skill", "SKILL.md"),
                `---
name: agent-skill
description: A skill in the .agents/skills directory.
---

# Agent Skill
`,
              ),
            ]),
          )

          const skill = yield* Skill.Service
          const list = (yield* skill.all()).filter(
            (s) => s.location !== "<built-in>" && s.location.startsWith(dir),
          )
          expect(list.map((s) => s.name)).toEqual(["agent-skill"])
        }),
      { git: true },
    ),
  )

  itWithoutExternalSkills.live("skips external skill directories when disabled", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Promise.all([
              Bun.write(
                path.join(dir, ".claude", "skills", "claude-skill", "SKILL.md"),
                `---
name: claude-skill
description: A skill in the .claude/skills directory.
---

# Claude Skill
`,
              ),
              Bun.write(
                path.join(dir, ".agents", "skills", "agent-skill", "SKILL.md"),
                `---
name: agent-skill
description: A skill in the .agents/skills directory.
---

# Agent Skill
`,
              ),
              Bun.write(
                path.join(dir, ".opencode", "skill", "opencode-skill", "SKILL.md"),
                `---
name: opencode-skill
description: A skill in the .opencode/skill directory.
---

# OpenCode Skill
`,
              ),
            ]),
          )

          const skill = yield* Skill.Service
          const list = (yield* skill.all()).filter(
            (s) => s.location !== "<built-in>" && s.location.startsWith(dir),
          )
          expect(list.map((s) => s.name)).toEqual(["opencode-skill"])
        }),
      { git: true },
    ),
  )

  it.live("properly resolves directories that skills live in", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Promise.all([
              Bun.write(
                path.join(dir, ".claude", "skills", "claude-skill", "SKILL.md"),
                `---
name: claude-skill
description: A skill in the .claude/skills directory.
---

# Claude Skill
`,
              ),
              Bun.write(
                path.join(dir, ".agents", "skills", "agent-skill", "SKILL.md"),
                `---
name: agent-skill
description: A skill in the .agents/skills directory.
---

# Agent Skill
`,
              ),
              Bun.write(
                path.join(dir, ".opencode", "skill", "agent-skill", "SKILL.md"),
                `---
name: opencode-skill
description: A skill in the .opencode/skill directory.
---

# OpenCode Skill
`,
              ),
              Bun.write(
                path.join(dir, ".opencode", "skills", "agent-skill", "SKILL.md"),
                `---
name: opencode-skill
description: A skill in the .opencode/skills directory.
---

# OpenCode Skill
`,
              ),
            ]),
          )

          const skill = yield* Skill.Service
          expect((yield* skill.dirs()).filter((d) => d.startsWith(dir)).length).toBe(4)
        }),
      { git: true },
    ),
  )

  // Regression test for: when a SKILL.md with the same `name:` frontmatter
  // is discoverable from multiple default roots (e.g. ~/.claude/skills/ AND
  // ~/.agents/skills/), the duplicate must be deduplicated so only one entry
  // surfaces in `Skill.all()`. Two distinct files with the same `name:` is a
  // legitimate user-induced layering case, but the registration list and the
  // any duplicated scan output must collapse to a single entry. This test
  // pins the user-visible behaviour independent of the log-channel decision
  // (WARN vs debug) -- that decision is exercised by log-capture tests, not
  // this one.
  it.live("layered duplicates from two default roots register exactly once", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const skillBody = `---
name: layered-skill
description: A skill reachable from two default roots.
---

# Layered Skill
`
          yield* Effect.promise(() =>
            Promise.all([
              fs
                .mkdir(path.join(dir, ".claude", "skills", "layered-skill"), { recursive: true })
                .then(() =>
                  Bun.write(path.join(dir, ".claude", "skills", "layered-skill", "SKILL.md"), skillBody),
                ),
              fs
                .mkdir(path.join(dir, ".agents", "skills", "layered-skill"), { recursive: true })
                .then(() =>
                  Bun.write(path.join(dir, ".agents", "skills", "layered-skill", "SKILL.md"), skillBody),
                ),
            ]),
          )

          const skill = yield* Skill.Service
          const layered = (yield* skill.all()).filter(
            (s) => s.location !== "<built-in>" && s.name === "layered-skill",
          )
          expect(layered.length).toBe(1)
        }),
      { git: true },
    ),
  )

  // Two user skill roots can define the same
  // frontmatter `name:`. Discovery scans ~/.claude before ~/.agents, so the
  // catalog must pick the same winner on every refresh regardless of how long
  // each file takes to parse. loadSkills must not parse every match
  // with unbounded concurrency: the last file to finish would win and the winner
  // could flip between turns, emitting a spurious catalog delta even though
  // nothing changed on disk.
  it.live("keeps the duplicate-root winner stable across refreshes", () =>
    Effect.gen(function* () {
      const tmp = yield* Effect.acquireRelease(
        Effect.promise(() => tmpdir({ git: true })),
        (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
      )

      const names = ["dup-a", "dup-b", "dup-c", "dup-d", "dup-e", "dup-f"]
      const body = (name: string, description: string, padding: number) => `---
name: ${name}
description: ${description}
---

# ${name}

${"x".repeat(padding)}
`

      yield* Effect.promise(async () => {
        for (const [index, name] of names.entries()) {
          // Alternate which root is slow to parse so the pre-fix race resolves
          // differently per name instead of hiding behind one scan order.
          const slowClaude = index % 2 === 0
          await fs.mkdir(path.join(tmp.path, ".claude", "skills", name), { recursive: true })
          await fs.mkdir(path.join(tmp.path, ".agents", "skills", name), { recursive: true })
          await Bun.write(
            path.join(tmp.path, ".claude", "skills", name, "SKILL.md"),
            body(name, "claude root", slowClaude ? 256 * 1024 : 0),
          )
          await Bun.write(
            path.join(tmp.path, ".agents", "skills", name, "SKILL.md"),
            body(name, "agents root", slowClaude ? 0 : 256 * 1024),
          )
        }
      })

      yield* withHome(
        tmp.path,
        Effect.gen(function* () {
          const skill = yield* Skill.Service
          const winners = Effect.map(skill.all(), (list) =>
            Object.fromEntries(
              list
                .filter((s) => names.includes(s.name))
                .map((s) => [
                  s.name,
                  s.location.includes(path.join(".agents", "skills")) ? ".agents" : ".claude",
                ]),
            ),
          )

          const first = yield* winners
          expect(Object.keys(first).sort()).toEqual([...names].sort())
          for (const name of names) expect(first[name]).toBe(".agents")

          yield* skill.refresh()
          const second = yield* winners
          expect(second).toEqual(first)
        }).pipe(provideInstance(tmp.path)),
      )
    }),
  )

  it.instance("discovers harness skills by default", () =>
    Effect.gen(function* () {
      const skill = yield* Skill.Service
      const names = (yield* skill.all()).map((s) => s.name)

      expect(names).toContain("harness:tdd")
    }),
  )

  itWithoutHarnessSkills.instance("omits harness skills when disableHarnessSkills is set", () =>
    Effect.gen(function* () {
      const skill = yield* Skill.Service
      const names = (yield* skill.all()).map((s) => s.name)

      expect(names.filter((name) => name.startsWith("harness:"))).toEqual([])
    }),
  )
})
