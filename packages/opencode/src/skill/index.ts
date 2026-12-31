import { reason, reportLoadProblem } from "@/config/load-problems"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import path from "path"
import { Effect, Layer, Context, Schema } from "effect"
import { NamedError } from "@opencode-ai/core/util/error"
import type { Agent } from "@/agent/agent"
import { SYSTEM_SPAWNED_AGENT_TYPES } from "@/agent/config"
import { EventV2Bridge } from "@/event-v2-bridge"
import { InstanceState } from "@/effect/instance-state"
import { Global } from "@opencode-ai/core/global"
import { SkillPlugin } from "@opencode-ai/core/plugin/skill"
import { Permission } from "@/permission"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Config } from "@/config/config"
import { ConfigPaths } from "@/config/paths"
import { FrontmatterError } from "@opencode-ai/core/v1/config/error"
import { ConfigMarkdown } from "@/config/markdown"
import { Flag } from "@opencode-ai/core/flag/flag"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Glob } from "@opencode-ai/core/util/glob"
import { Discovery } from "./discovery"
import { isRecord } from "@/util/record"
import { escapeHtml } from "@/util/html"
import { extractBuiltinBundle } from "@opencode-ai/skill/builtin/extract"
import { extractHarnessBundle } from "@opencode-ai/skill/harness/extract"
import { extractResearchBundle } from "@opencode-ai/skill/research/extract"

const CLAUDE_EXTERNAL_DIR = ".claude"
const AGENTS_EXTERNAL_DIR = ".agents"
const EXTERNAL_SKILL_PATTERN = "skills/**/SKILL.md"
const OPENCODE_SKILL_PATTERN = "{skill,skills}/**/SKILL.md"
const SKILL_PATTERN = "**/SKILL.md"

// Built-in skill that ships with opencode. The model's intuition for what an
// opencode.json should look like is often wrong, and opencode hard-fails on
// invalid config, so users hit cryptic startup errors. Loading this skill
// when the model is asked to touch opencode's own config files gives it the
// actual schemas instead of guesses.
const CUSTOMIZE_OPENCODE_SKILL_NAME = "customize-hordecode"
const CUSTOMIZE_OPENCODE_SKILL_DESCRIPTION =
  "Use ONLY when the user is editing or creating hordecode's own configuration: hordecode.json, hordecode.jsonc (or the compatible opencode.json, opencode.jsonc), files under .hordecode/ or .opencode/, or files under ~/.config/hordecode/. Also use when creating or fixing opencode agents, subagents, skills, plugins, MCP servers, or permission rules. Do not use for the user's own application code, or for any project that is not configuring opencode itself."
const CUSTOMIZE_OPENCODE_SKILL_BODY = SkillPlugin.CustomizeOpencodeContent

export const Info = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String),
  aliases: Schema.optional(Schema.Array(Schema.String)),
  // Fork delta: upstream 1.19.6 skill/index.ts has no model-invocation switch;
  // ported from MiMo 0.1.16 packages/cli/src/skill/index.ts:53 (field) and :346-349
  // (modelInvocable filter). The user path keeps using `available`.
  disable_model_invocation: Schema.optional(Schema.Boolean),
  bundled: Schema.optional(Schema.Boolean),
  location: Schema.String,
  content: Schema.String,
})
export type Info = Schema.Schema.Type<typeof Info>

const Issue = Schema.StructWithRest(
  Schema.Struct({
    message: Schema.String,
    path: Schema.Array(Schema.String),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
)

function isSkillFrontmatter(data: unknown): data is {
  name: string
  description?: string
  aliases?: string[]
  "disable-model-invocation"?: boolean
} {
  return (
    isRecord(data) &&
    typeof data.name === "string" &&
    (data.description === undefined || typeof data.description === "string") &&
    (data.aliases === undefined ||
      (Array.isArray(data.aliases) && data.aliases.every((alias) => typeof alias === "string"))) &&
    (data["disable-model-invocation"] === undefined || typeof data["disable-model-invocation"] === "boolean")
  )
}

export class InvalidError extends Schema.TaggedErrorClass<InvalidError>()("SkillInvalidError", {
  path: Schema.String,
  message: Schema.optional(Schema.String),
  issues: Schema.optional(Schema.Array(Issue)),
}) {}

export class NameMismatchError extends Schema.TaggedErrorClass<NameMismatchError>()("SkillNameMismatchError", {
  path: Schema.String,
  expected: Schema.String,
  actual: Schema.String,
}) {}

export class NotFoundError extends Schema.TaggedErrorClass<NotFoundError>()("Skill.NotFoundError", {
  name: Schema.String,
  available: Schema.Array(Schema.String),
}) {
  override get message() {
    return `Skill "${this.name}" not found. Available skills: ${this.available.join(", ") || "none"}`
  }
}

type State = {
  skills: Record<string, Info>
  dirs: Set<string>
}

type DiscoveryState = {
  matches: string[]
  dirs: string[]
  bundledRoots: string[]
}

type ScanState = {
  matches: Set<string>
  dirs: Set<string>
}

export interface Interface {
  readonly get: (name: string) => Effect.Effect<Info | undefined>
  readonly require: (name: string) => Effect.Effect<Info, NotFoundError>
  readonly all: () => Effect.Effect<Info[]>
  readonly dirs: () => Effect.Effect<string[]>
  readonly available: (agent?: Agent.Info) => Effect.Effect<Info[]>
  readonly modelInvocable: (agent?: Agent.Info) => Effect.Effect<Info[]>
  readonly reload: () => Effect.Effect<void>
  // Fork delta: MiMo 0.1.16 only reloads on demand (skill/index.ts:351-354);
  // 0.1.18 PR #2840 refreshes per trigger. This is the per-user-turn rescan.
  readonly refresh: () => Effect.Effect<void>
}

// Fork delta: upstream 1.19.6 and MiMo <=0.1.16 parse and register in one
// unbounded-concurrency pass, so a duplicate name from two roots is won by
// whichever file finishes last and can flip between turns. Split parse from
// registration so parses stay concurrent while registration replays discovery
// order (MiMo 0.1.18 skill/index.ts:283-330).
const parse = Effect.fnUntraced(function* (match: string, events: EventV2Bridge.Service["Service"]) {
  return yield* Effect.tryPromise({
    try: () => ConfigMarkdown.parse(match),
    catch: (err) => err,
  }).pipe(
    Effect.catch(
      Effect.fnUntraced(function* (err) {
        const message = FrontmatterError.isInstance(err) ? err.data.message : `Failed to parse skill ${match}`
        const { Session } = yield* Effect.promise(() => import("@/session/session"))
        yield* events.publish(Session.Event.Error, { error: new NamedError.Unknown({ message }).toObject() })
        // The event is lost when no client listens yet, and `horde run` shows none of them.
        reportLoadProblem(`Skill ${match} could not be loaded: ${reason(err)}`)
        yield* Effect.logError("failed to load skill", { skill: match, error: err })
        return undefined
      }),
    ),
  )
})

const register = Effect.fnUntraced(function* (
  state: State,
  match: string,
  md: Awaited<ReturnType<typeof ConfigMarkdown.parse>> | undefined,
  bundledRoots: string[],
) {
  if (!md) return

  const isBundled = bundledRoots.some((root) => match.startsWith(root))
  if (!isSkillFrontmatter(md.data)) {
    if (!isBundled) reportLoadProblem(`Skill ${match} is ignored: its frontmatter needs a "name" (text) and, if present, a "description" as text`)
    return
  }

  const existing = state.skills[md.data.name]

  if (existing) {
    if (isBundled && !existing.bundled) return
    if (!isBundled && existing.bundled) {
      yield* Effect.logInfo("user skill overrides bundled", { name: md.data.name, location: match })
    } else {
      // User-visible layering: the same frontmatter-named skill is reachable
      // from more than one default root (multi-root). The user copied the same
      // skill into multiple tool-specific directories on purpose; the last
      // match in deterministic discovery order wins, so warn-on-every-discovery
      // is just noise on every boot. Downgraded to debug; promote back if this
      // ever hides a real conflict.
      if (existing.content !== md.content)
        reportLoadProblem(`Two different skills are named "${md.data.name}": ${match} is used, ${existing.location} is not`)
      yield* Effect.logDebug("duplicate skill name", {
        name: md.data.name,
        existing: existing.location,
        duplicate: match,
      })
    }
  }

  state.dirs.add(path.dirname(match))
  state.skills[md.data.name] = {
    name: md.data.name,
    description: md.data.description,
    aliases: md.data.aliases,
    disable_model_invocation: md.data["disable-model-invocation"],
    bundled: isBundled || undefined,
    location: match,
    content: md.content,
  }
})

const scan = Effect.fnUntraced(function* (
  state: ScanState,
  root: string,
  pattern: string,
  opts?: { dot?: boolean; scope?: string },
) {
  const matches = yield* Effect.tryPromise({
    try: () =>
      Glob.scan(pattern, {
        cwd: root,
        absolute: true,
        include: "file",
        symlink: true,
        dot: opts?.dot,
      }),
    catch: (error) => error,
  }).pipe(
    Effect.catch((error) => {
      if (!opts?.scope) return Effect.die(error)
      return Effect.logError(`failed to scan ${opts.scope} skills`, { dir: root, error: error }).pipe(
        Effect.as([] as string[]),
      )
    }),
  )

  for (const match of matches) {
    state.matches.add(match)
    state.dirs.add(path.dirname(match))
  }
})

const discoverSkills = Effect.fnUntraced(function* (
  config: Config.Interface,
  discovery: Discovery.Interface,
  fsys: FSUtil.Interface,
  global: Global.Interface,
  disableExternalSkills: boolean,
  disableClaudeCodeSkills: boolean,
  disableHarnessSkills: boolean,
  directory: string,
  worktree: string,
) {
  const state: ScanState = { matches: new Set(), dirs: new Set() }
  const bundledRoots: string[] = []

  const externalDirs: string[] = []
  if (!disableExternalSkills) {
    if (!disableClaudeCodeSkills) externalDirs.push(CLAUDE_EXTERNAL_DIR)
    externalDirs.push(AGENTS_EXTERNAL_DIR)

    for (const dir of externalDirs) {
      const root = path.join(global.home, dir)
      if (!(yield* fsys.isDir(root))) continue
      yield* scan(state, root, EXTERNAL_SKILL_PATTERN, { dot: true, scope: "global" })
    }

    const upDirs = yield* fsys
      .up({ targets: externalDirs, start: directory, stop: worktree })
      .pipe(Effect.catch(() => Effect.succeed([] as string[])))

    for (const root of upDirs) {
      yield* scan(state, root, EXTERNAL_SKILL_PATTERN, { dot: true, scope: "project" })
    }
  }

  // Hordecode-own (departs from opencode 1.19.6 skill/index.ts, which reads only the cached
  // config.directories()): that list is fixed when the instance starts, so a .hordecode/ or
  // .opencode/ folder created later (skill-creator writing .hordecode/skills/<name>/) was never
  // scanned until restart. Re-walk the config folders on each discovery (per user turn): a few
  // stat calls up to the worktree root.
  // Same order as config loading; the cached list is the fallback when the walk fails.
  const fresh = yield* ConfigPaths.directories(directory, worktree).pipe(
    Effect.provideService(FSUtil.Service, fsys),
    Effect.catch(() => Effect.succeed(undefined)),
  )
  const configDirs = fresh ?? (yield* config.directories())
  for (const dir of configDirs) {
    yield* scan(state, dir, OPENCODE_SKILL_PATTERN)
  }

  const cfg = yield* config.get()
  for (const item of cfg.skills?.paths ?? []) {
    const expanded = item.startsWith("~/") ? path.join(global.home, item.slice(2)) : item
    const dir = path.isAbsolute(expanded) ? expanded : path.join(directory, expanded)
    if (!(yield* fsys.isDir(dir))) {
      yield* Effect.logWarning("skill path not found", { path: dir })
      continue
    }

    yield* scan(state, dir, SKILL_PATTERN)
  }

  for (const url of cfg.skills?.urls ?? []) {
    const pulledDirs = yield* discovery.pull(url)
    for (const dir of pulledDirs) {
      const before = state.matches.size
      yield* scan(state, dir, SKILL_PATTERN)
      // Fork delta: upstream 1.19.6 only scans **/SKILL.md here, so a pulled
      // skill whose entry file is <name>.md is downloaded but never registered.
      // Ported from opencode 2.2.5 packages/core/src/config/plugin/skill-scan.ts:29-36,
      // narrowed to the single <dirname>.md entry file for pulled directories.
      if (state.matches.size !== before) continue
      const named = path.join(dir, `${path.basename(dir)}.md`)
      if (!(yield* fsys.existsSafe(named))) continue
      state.matches.add(named)
    }
  }

  // Discover builtin skills from @opencode-ai/skill bundle
  const builtinRoot = Flag.HORDECODE_DISABLE_BUILTIN_SKILLS
    ? ""
    : yield* extractBuiltinBundle(fsys as never).pipe(
        Effect.catch((e) =>
          Effect.logWarning("failed to extract builtin skills", { error: e }).pipe(
            Effect.as("" as string),
          ),
        ),
      )
  if (builtinRoot) {
    bundledRoots.push(builtinRoot)
    yield* scan(state, builtinRoot, SKILL_PATTERN, { dot: true, scope: "builtin" })
  }

  // Extract harness skills to disk. Ported from MiMo 0.1.12
  // packages/opencode/src/skill/index.ts:206 (skip the bundle extraction when
  // the matching disable flag is set), with HORDECODE_DISABLE_HARNESS_SKILLS.
  if (!disableHarnessSkills) {
    const harnessRoot = yield* extractHarnessBundle(fsys as never).pipe(
      Effect.catch((e) =>
        Effect.logWarning("failed to extract harness skills", { error: e }).pipe(
          Effect.as("" as string),
        ),
      ),
    )
    if (harnessRoot) {
      bundledRoots.push(harnessRoot)
      yield* scan(state, harnessRoot, SKILL_PATTERN, { dot: true, scope: "harness" })
    }
  }

  // Extract research skills to disk
  const researchRoot = yield* extractResearchBundle(fsys as never).pipe(
    Effect.catch((e) =>
      Effect.logWarning("failed to extract research skills", { error: e }).pipe(
        Effect.as("" as string),
      ),
    ),
  )
  if (researchRoot) {
    bundledRoots.push(researchRoot)
    yield* scan(state, researchRoot, SKILL_PATTERN, { dot: true, scope: "research" })
  }

  return {
    matches: Array.from(state.matches),
    dirs: Array.from(state.dirs),
    bundledRoots,
  }
})

const loadSkills = Effect.fnUntraced(function* (
  state: State,
  discovered: DiscoveryState,
  events: EventV2Bridge.Service["Service"],
) {
  const matches = Array.from(discovered.matches)
  // Fork delta: bounded-concurrency parse, then ordered registration so the
  // last match in discovery order deterministically wins a duplicate name.
  // Matches upstream 1.19.6's scan order (.claude before .agents) while
  // removing its unbounded-concurrency race.
  const parsed = yield* Effect.forEach(matches, (match) => parse(match, events), { concurrency: 8 })

  yield* Effect.forEach(
    matches,
    (match, index) => register(state, match, parsed[index], discovered.bundledRoots),
    { concurrency: 1, discard: true },
  )

  yield* Effect.logInfo("init", { count: Object.keys(state.skills).length })
})

export class Service extends Context.Service<Service, Interface>()("@opencode/Skill") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const discovery = yield* Discovery.Service
    const config = yield* Config.Service
    const events = yield* EventV2Bridge.Service
    const fsys = yield* FSUtil.Service
    const global = yield* Global.Service
    const flags = yield* RuntimeFlags.Service
    const discovered = yield* InstanceState.make(
      Effect.fn("Skill.discovery")(function* (ctx) {
        return yield* discoverSkills(
          config,
          discovery,
          fsys,
          global,
          flags.disableExternalSkills,
          flags.disableClaudeCodeSkills,
          flags.disableHarnessSkills,
          ctx.directory,
          ctx.worktree,
        )
      }),
    )
    const state = yield* InstanceState.make(
      Effect.fn("Skill.state")(function* () {
        const s: State = { skills: {}, dirs: new Set() }
        // Register the built-in skill BEFORE disk discovery so a user-disk
        // skill with the same name can override it.
        s.skills[CUSTOMIZE_OPENCODE_SKILL_NAME] = {
          name: CUSTOMIZE_OPENCODE_SKILL_NAME,
          description: CUSTOMIZE_OPENCODE_SKILL_DESCRIPTION,
          location: "<built-in>",
          content: CUSTOMIZE_OPENCODE_SKILL_BODY,
        }
        yield* loadSkills(s, yield* InstanceState.get(discovered), events)
        return s
      }),
    )

    const resolveAlias = (name: string, skills: Record<string, Info>): Info | undefined => {
      if (skills[name]) return skills[name]
      if (name === "research:deliberate" && skills["harness:deliberate"]) return skills["harness:deliberate"]
      if (name === "harness:deliberate" && skills["research:deliberate"]) return skills["research:deliberate"]
      return undefined
    }
    const get = Effect.fn("Skill.get")(function* (name: string) {
      const s = yield* InstanceState.get(state)
      return resolveAlias(name, s.skills) ?? s.skills[name]
    })

    // Model-facing resolution. A skill with disable-model-invocation resolves
    // nowhere on this path, so the model can neither list nor load it.
    // Contract: only the skill tool (the model path) calls `require`. A user
    // path must use `get`/`available`, which keep flagged skills reachable.
    const require = Effect.fn("Skill.require")(function* (name: string) {
      const s = yield* InstanceState.get(state)
      const info = resolveAlias(name, s.skills) ?? s.skills[name]
      if (info && !info.disable_model_invocation) return info
      const allowed = Object.values(s.skills)
        .filter((skill) => !skill.disable_model_invocation)
        .map((skill) => skill.name)
        .toSorted()
      return yield* new NotFoundError({ name, available: allowed })
    })

    const all = Effect.fn("Skill.all")(function* () {
      const s = yield* InstanceState.get(state)
      return Object.values(s.skills)
    })

    const dirs = Effect.fn("Skill.dirs")(function* () {
      return (yield* InstanceState.get(discovered)).dirs
    })

    const available = Effect.fn("Skill.available")(function* (agent?: Agent.Info) {
      const s = yield* InstanceState.get(state)
      const list = Object.values(s.skills).toSorted((a, b) => a.name.localeCompare(b.name))
      if (!agent) return list
      return list.filter((skill) => Permission.evaluate("skill", skill.name, agent.permission).action !== "deny")
    })

    // Everything the model may see or act on. Ported from MiMo 0.1.16
    // packages/cli/src/skill/index.ts:346-349.
    const modelInvocable = Effect.fn("Skill.modelInvocable")(function* (agent?: Agent.Info) {
      // Own design: the checkpoint writer and dream never invoke skills, so they get no catalog.
      // distill keeps it: it inventories existing skills, builtin bundles included, to avoid proposing duplicates.
      if (agent && SYSTEM_SPAWNED_AGENT_TYPES.has(agent.name) && agent.name !== "distill") return []
      return (yield* available(agent)).filter((skill) => !skill.disable_model_invocation)
    })

    const refresh = Effect.fn("Skill.refresh")(function* () {
      yield* InstanceState.invalidate(discovered)
      yield* InstanceState.invalidate(state)
    })

    const reload = Effect.fn("Skill.reload")(function* () {
      yield* refresh()
    })

    return Service.of({ get, require, all, dirs, available, modelInvocable, reload, refresh })
  }),
)

// Fork delta: upstream 1.19.6 skill/index.ts:403-428 has no description cap.
// The limit is hard: the ellipsis counts toward it, so a capped description is
// at most `max` characters. A limit below 4 cannot carry the marker; it keeps
// the first `max` characters with no ellipsis instead of producing a negative
// slice.
function capDescription(description: string, max: number | undefined) {
  if (max === undefined || description.length <= max) return description
  if (max < 4) return description.slice(0, max)
  const cut = description.slice(0, max - 3)
  const space = cut.lastIndexOf(" ")
  const head = (space > 0 ? cut.slice(0, space) : cut).trimEnd()
  return `${head}...`
}

export function fmt(list: Info[], opts: { verbose: boolean; maxDescription?: number }) {
  const described = list.filter((skill) => skill.description !== undefined)
  const description = (skill: Info) => capDescription(skill.description ?? "", opts.maxDescription)
  if (described.length === 0) return "No skills are currently available."
  if (opts.verbose) {
    return [
      "<available_skills>",
      ...described
        .toSorted((a, b) => a.name.localeCompare(b.name))
        .flatMap((skill) => [
          "  <skill>",
          `    <name>${skill.name}</name>`,
          `    <description>${description(skill)}</description>`,
          `    <location>${escapeHtml(skill.location)}</location>`,
          "  </skill>",
        ]),
      "</available_skills>",
    ].join("\n")
  }

  return [
    "## Available Skills",
    ...described
      .toSorted((a, b) => a.name.localeCompare(b.name))
      .map((skill) => `- **${skill.name}**: ${description(skill)}`),
  ].join("\n")
}

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [Discovery.node, Config.node, EventV2Bridge.node, FSUtil.node, Global.node, RuntimeFlags.node],
})

export namespace Test {
  export function withCommands(
    commands: Record<string, { description?: string; agent?: string }>,
  ): Layer.Layer<Service> {
    const items = Object.entries(commands).map(([name, c]) => ({
      name,
      description: c.description ?? "",
      location: `test:${name}`,
      content: "",
    }))
    return Layer.succeed(
      Service,
      Service.of({
        all: () => Effect.succeed(items),
        get: () => Effect.die("Skill.Test.withCommands: get not implemented"),
        require: () => Effect.die("Skill.Test.withCommands: require not implemented"),
        dirs: () => Effect.die("Skill.Test.withCommands: dirs not implemented"),
        available: () => Effect.die("Skill.Test.withCommands: available not implemented"),
        modelInvocable: () => Effect.die("Skill.Test.withCommands: modelInvocable not implemented"),
        reload: () => Effect.die("Skill.Test.withCommands: reload not implemented"),
        refresh: () => Effect.die("Skill.Test.withCommands: refresh not implemented"),
      }),
    )
  }
}

export * as Skill from "."
