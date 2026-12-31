import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { describe, expect, test } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Cause, Effect, Exit, Layer } from "effect"
import fs from "fs/promises"
import path from "path"
import { Global } from "@opencode-ai/core/global"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Config } from "@/config/config"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Git } from "@/git"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { Truncate } from "@/tool/truncate"
import type { Tool } from "@/tool/tool"
import { Agent } from "../../src/agent/agent"
import { Permission } from "../../src/permission"
import { ProtectedPath } from "../../src/permission/protected-path"
import { InstalledSkill } from "../../src/permission/installed-skill"
import { Plugin } from "../../src/plugin"
import { SessionID, MessageID } from "../../src/session/schema"
import { ShellTool } from "../../src/tool/shell"
import { assertExternalDirectoryEffect } from "../../src/tool/external-directory"
import { provideInstance, testInstanceStoreLayer, tmpdirScoped, trackTmpdir } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

type Request = Omit<PermissionV1.Request, "id" | "sessionID" | "tool">

const auth = () => path.join(Global.Path.data, "auth.json")

const ensureAuth = async () => {
  await fs.mkdir(Global.Path.data, { recursive: true })
  if (!(await Bun.file(auth()).exists())) await Bun.write(auth(), "{}")
}

const layer = Layer.mergeAll(
  AppNodeBuilder.build(
    LayerNode.group([
      CrossSpawnSpawner.node,
      FSUtil.node,
      Plugin.node,
      Truncate.node,
      Config.node,
      Agent.node,
      RuntimeFlags.node,
      Git.node,
      EffectFlock.node,
    ]),
  ),
  testInstanceStoreLayer,
)
const it = testEffect(layer)

const stop = new Error("stop after permission")

function capture() {
  const requests: Request[] = []
  const ctx: Tool.Context = {
    sessionID: SessionID.make("ses_test"),
    messageID: MessageID.make("msg_test"),
    callID: "",
    agent: "build",
    abort: AbortSignal.any([]),
    messages: [],
    metadata: () => Effect.void,
    ask: (req) =>
      Effect.sync(() => {
        requests.push(req)
        throw stop
      }),
  }
  return { requests, ctx }
}

const shell = (command: string, directory: string) =>
  Effect.gen(function* () {
    const { requests, ctx } = capture()
    const tool = yield* (yield* ShellTool).init()
    const exit = yield* tool.execute({ command, description: "probe" }, ctx).pipe(Effect.exit)
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) expect(Cause.squash(exit.cause)).toBe(stop)
    return requests[0]
  }).pipe(provideInstance(directory))

describe("ProtectedPath.match", () => {
  test("matches the literal path, a symlink to it and a hard link to it", async () => {
    await ensureAuth()
    const dir = trackTmpdir(await fs.mkdtemp(path.join(Global.Path.tmp, "pp-")))
    await fs.symlink(auth(), path.join(dir, "link.json"))
    await fs.symlink(path.join(dir, "link.json"), path.join(dir, "chain.json"))
    await fs.link(auth(), path.join(dir, "hard.json"))

    expect(ProtectedPath.match(auth())).toBe(auth())
    expect(ProtectedPath.match(path.join(Global.Path.data, ".", "auth.json"))).toBe(auth())
    expect(ProtectedPath.match(path.join(dir, "link.json"))).toBe(auth())
    expect(ProtectedPath.match(path.join(dir, "chain.json"))).toBe(auth())
    expect(ProtectedPath.match(path.join(dir, "hard.json"))).toBe(auth())
    expect(ProtectedPath.match(path.join(Global.Path.data, "other.json"))).toBeUndefined()
    expect(ProtectedPath.match(path.join(dir, "missing.json"))).toBeUndefined()
  })

  test("matches shell words: quotes, flag values, variables and globs", async () => {
    await ensureAuth()
    process.env["PP_TEST_DATA"] = Global.Path.data
    try {
      const cwd = Global.Path.data
      expect(ProtectedPath.matchWord(`'${auth()}'`, "/")).toBe(auth())
      expect(ProtectedPath.matchWord(`--file=${auth()}`, "/")).toBe(auth())
      expect(ProtectedPath.matchWord("auth.json", cwd)).toBe(auth())
      expect(ProtectedPath.matchWord("$PP_TEST_DATA/auth.json", "/")).toBe(auth())
      expect(ProtectedPath.matchWord("${PP_TEST_DATA}/auth.json", "/")).toBe(auth())
      expect(ProtectedPath.matchWord(`${Global.Path.data}/au*`, "/")).toBe(auth())
      expect(ProtectedPath.matchWord(`${Global.Path.data}/*.json`, "/")).toBe(auth())
      expect(ProtectedPath.matchWord(`${Global.Path.data}/*.txt`, "/")).toBeUndefined()
      expect(ProtectedPath.matchWord("$(echo x)", cwd)).toBeUndefined()
    } finally {
      delete process.env["PP_TEST_DATA"]
    }
  })
})

describe("ProtectedPath Windows shell word forms", () => {
  const withVars = async (vars: Record<string, string | undefined>, fn: () => void | Promise<void>) => {
    const prev: Record<string, string | undefined> = {}
    for (const [k, v] of Object.entries(vars)) {
      prev[k] = process.env[k]
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    try {
      await fn()
    } finally {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  }

  test("variable and home forms resolve before matching", async () => {
    await ensureAuth()
    const parent = path.dirname(Global.Path.data)
    const leaf = path.basename(Global.Path.data)
    await withVars({ HOME: parent, USERPROFILE: parent, APPDATA: parent }, () => {
      const ps = { ps: true }
      for (const word of [
        `$env:USERPROFILE/${leaf}/auth.json`,
        `$env:USERPROFILE\\${leaf}\\auth.json`,
        `\${env:USERPROFILE}/${leaf}/auth.json`,
        `"$env:APPDATA\\${leaf}\\auth.json"`,
        `-Path:$env:APPDATA/${leaf}/auth.json`,
        `$HOME/${leaf}/auth.json`,
        `\${HOME}/${leaf}/auth.json`,
        `%USERPROFILE%\\${leaf}\\auth.json`,
        `%APPDATA%/${leaf}/auth.json`,
        `~\\${leaf}\\auth.json`,
        `~/${leaf}/auth.json`,
        `$env:APPDATA/${leaf}/a\`uth.json`,
      ])
        expect([word, ProtectedPath.matchWord(word, "/", ps)]).toEqual([word, auth()])
    })
  })

  test("a word that cannot be resolved and can name a protected file is flagged, not allowed", async () => {
    await withVars({ PP_MISSING: undefined }, () => {
      for (const word of ["$env:PP_MISSING/auth.json", "%PP_MISSING%\\auth.json", "$PP_MISSING/auth.json", "$(pwd)/auth.json", "$PP_MISSING/*auth*"]) {
        const hit = ProtectedPath.classifyWord(word, "/", { ps: true })
        expect([word, hit.file, hit.unresolved]).toEqual([word, undefined, auth()])
      }
      expect(ProtectedPath.classifyWord("$PP_MISSING/notes.txt", "/").unresolved).toBeUndefined()
      expect(ProtectedPath.classifyWord("$f", "/", { command: "cp $f out" }).unresolved).toBeUndefined()
      expect(ProtectedPath.classifyWord("$f", "/", { command: "f=auth.json; cat $f" }).unresolved).toBe(auth())
      expect(ProtectedPath.classifyWord("$null", "/", { ps: true, command: "gc auth.json > $null" }).unresolved).toBeUndefined()
    })
  })
})

describe("ProtectedPath mcp-auth.json", () => {
  test("is protected like auth.json, by path, symlink and shell word", async () => {
    const mcp = path.join(Global.Path.data, "mcp-auth.json")
    await fs.mkdir(Global.Path.data, { recursive: true })
    if (!(await Bun.file(mcp).exists())) await Bun.write(mcp, "{}")
    const dir = trackTmpdir(await fs.mkdtemp(path.join(Global.Path.tmp, "pp-mcp-")))
    await fs.symlink(mcp, path.join(dir, "link.json"))

    expect(ProtectedPath.match(mcp)).toBe(mcp)
    expect(ProtectedPath.match(path.join(dir, "link.json"))).toBe(mcp)
    expect(ProtectedPath.matchWord("mcp-auth.json", Global.Path.data)).toBe(mcp)
    expect(ProtectedPath.ruleset().some((rule) => rule.pattern === mcp && rule.action === "deny")).toBe(true)
  })
})

describe("ProtectedPath rules", () => {
  it.instance("runtimePermission denies the file over a permissive user and session ruleset", () =>
    Effect.gen(function* () {
      const build = yield* Agent.use.get("build")
      const permissive = Permission.fromConfig({ "*": "allow", protected_path: "allow", read: "allow" })
      const effective = Agent.runtimePermission(build!, permissive)
      expect(Permission.evaluate(ProtectedPath.PERMISSION, auth(), effective).action).toBe("deny")
      expect(Permission.evaluate("read", auth(), effective).action).toBe("allow")
    }),
  )
})

describe("file tool guard", () => {
  it.live("asks protected_path for a symlink inside the project, before the in-project exemption", () =>
    Effect.gen(function* () {
      yield* Effect.promise(ensureAuth)
      const dir = yield* tmpdirScoped({ git: true })
      yield* Effect.promise(() => fs.symlink(auth(), path.join(dir, "creds.json")))
      const { requests, ctx } = capture()
      const exit = yield* assertExternalDirectoryEffect(ctx, path.join(dir, "creds.json"), { bypass: true }).pipe(
        provideInstance(dir),
        Effect.exit,
      )
      expect(Exit.isFailure(exit)).toBe(true)
      expect(requests[0]?.permission).toBe(ProtectedPath.PERMISSION)
      expect(requests[0]?.patterns).toEqual([auth()])
    }),
  )
})

describe.skipIf(process.platform === "win32")("shell tool", () => {
  const cases = (data: string) => [
    `cat ${data}/auth.json`,
    `cp ${data}/auth.json /tmp/x`,
    `echo '{}' | tee ${data}/auth.json`,
    `echo '{}' > ${data}/auth.json`,
    `echo '{}' >> ${data}/auth.json`,
    `wc -c < ${data}/auth.json`,
    `head -c 10 ${data}/au*.json`,
    `true && cat "${data}/auth.json"`,
  ]

  it.live("asks protected_path for reads, copies, tee and redirects", () =>
    Effect.gen(function* () {
      yield* Effect.promise(ensureAuth)
      const dir = yield* tmpdirScoped({ git: true })
      for (const command of cases(Global.Path.data)) {
        const req = yield* shell(command, dir)
        expect({ command, permission: req?.permission, patterns: req?.patterns }).toEqual({
          command,
          permission: ProtectedPath.PERMISSION,
          patterns: [auth()],
        })
      }
    }),
  )

  it.live("asks protected_path for a project symlink to the file", () =>
    Effect.gen(function* () {
      yield* Effect.promise(ensureAuth)
      const dir = yield* tmpdirScoped({ git: true })
      yield* Effect.promise(() => fs.symlink(auth(), path.join(dir, "creds.json")))
      const req = yield* shell("cat creds.json", dir)
      expect(req?.permission).toBe(ProtectedPath.PERMISSION)
    }),
  )

  it.live("leaves ordinary commands to the normal shell ask", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped({ git: true })
      const req = yield* shell("cat README.md", dir)
      expect(req?.permission).toBe("bash")
    }),
  )
})

// F7: a shell redirect into the harness tree asks installed_skill_write.
describe.skipIf(process.platform === "win32")("installed skill shell write lock", () => {
  it.live("asks installed_skill_write for a redirect into the harness bundle", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped({ git: true })
      const file = path.join(Global.Path.data, "harness", "0.1.6", "skills", "eval", "SKILL.md")
      const req = yield* shell(`echo x > ${file}`, dir)
      expect(req?.permission).toBe(InstalledSkill.PERMISSION)
      expect(req?.patterns).toEqual([file])
    }),
  )
})
