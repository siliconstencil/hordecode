import { HarnessEnv } from "@opencode-ai/core/session/harness-env"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { describe, expect, test } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Cause, Effect, Exit, Fiber, Layer } from "effect"
import type * as Scope from "effect/Scope"
import os from "os"
import fs from "fs/promises"
import path from "path"
import { Config } from "@/config/config"
import { Shell } from "@opencode-ai/core/shell"
import { ShellTool, isHostState } from "../../src/tool/shell"
import { authorizeWith } from "../../src/tool/cron"
import { ShellPrompt } from "../../src/tool/shell/prompt"
import { Filesystem } from "@/util/filesystem"
import { provideInstance, testInstanceStoreLayer, tmpdirScoped } from "../fixture/fixture"
import { Agent } from "../../src/agent/agent"
import { Truncate } from "@/tool/truncate"
import { SessionID, MessageID } from "../../src/session/schema"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Plugin } from "../../src/plugin"
import { pollWithTimeout, testEffect, testEffectShared } from "../lib/effect"
import { Tool } from "@/tool/tool"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { InstanceStore } from "@/project/instance-store"
import { BashInteractive } from "@/tool/bash-interactive"
import { Git } from "@/git"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { Global } from "@opencode-ai/core/global"
import { memoryLockKey, memoryRootLockKey } from "@opencode-ai/core/tool/memory-path-guard"
import { Bwrap } from "../../src/sandbox"
import { systemDeps } from "../../src/sandbox/system"

const shellLayer = Layer.mergeAll(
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
const it = testEffect(shellLayer)
type ShellTestServices =
  | (typeof shellLayer extends Layer.Layer<infer ROut, infer _E, infer _RIn> ? ROut : never)
  | InstanceStore.Service
  | Scope.Scope

const initShell = Effect.fn("ShellToolTest.init")(function* () {
  const info = yield* ShellTool
  return yield* info.init()
})

const initBash = initShell

const run = Effect.fn("ShellToolTest.run")(function* (
  args: Tool.InferParameters<typeof ShellTool>,
  next: Tool.Context = ctx,
) {
  const bash = yield* initShell()
  return yield* bash.execute(args, next)
})

const runIn = <A, E, R>(directory: string, self: Effect.Effect<A, E, R>) => self.pipe(provideInstance(directory))

const fail = Effect.fn("ShellToolTest.fail")(function* (
  args: Tool.InferParameters<typeof ShellTool>,
  next: Tool.Context = ctx,
) {
  const exit = yield* run(args, next).pipe(Effect.exit)
  if (Exit.isFailure(exit)) {
    const err = Cause.squash(exit.cause)
    return err instanceof Error ? err : new Error(String(err))
  }
  throw new Error("expected command to fail")
})

const ctx = {
  sessionID: SessionID.make("ses_test"),
  messageID: MessageID.make("msg_test"),
  callID: "",
  agent: "build",
  abort: AbortSignal.any([]),
  messages: [],
  metadata: () => Effect.void,
  ask: () => Effect.void,
}

Shell.acceptable.reset()
const quote = (text: string) => `"${text}"`
const squote = (text: string) => `'${text}'`
const projectRoot = path.join(__dirname, "../..")
const bin = quote(process.execPath.replaceAll("\\", "/"))
const bash = (() => {
  const shell = Shell.acceptable()
  if (Shell.name(shell) === "bash") return shell
  return Shell.gitbash()
})()
const shells = (() => {
  if (process.platform !== "win32") {
    const shell = Shell.acceptable()
    return [{ label: Shell.name(shell), shell }]
  }

  const list = [bash, Bun.which("pwsh"), Bun.which("powershell"), process.env.COMSPEC || Bun.which("cmd.exe")]
    .filter((shell): shell is string => Boolean(shell))
    .map((shell) => ({ label: Shell.name(shell), shell }))

  return list.filter(
    (item, i) => list.findIndex((other) => other.shell.toLowerCase() === item.shell.toLowerCase()) === i,
  )
})()
const PS = new Set(["pwsh", "powershell"])
const ps = shells.filter((item) => PS.has(item.label))
const cmdShell = shells.find((item) => item.label === "cmd")

const sh = () => Shell.name(Shell.acceptable())
const evalarg = (text: string) => (sh() === "cmd" ? quote(text) : squote(text))

const fill = (mode: "lines" | "bytes", n: number) => {
  const code =
    mode === "lines"
      ? "console.log(Array.from({length:Number(Bun.argv[1])},(_,i)=>i+1).join(String.fromCharCode(10)))"
      : "process.stdout.write(String.fromCharCode(97).repeat(Number(Bun.argv[1])))"
  const text = `${bin} -e ${evalarg(code)} ${n}`
  if (PS.has(sh())) return `& ${text}`
  return text
}
const glob = (p: string) =>
  process.platform === "win32" ? Filesystem.normalizePathPattern(p) : p.replaceAll("\\", "/")

const forms = (dir: string) => {
  if (process.platform !== "win32") return [dir]
  const full = Filesystem.normalizePath(dir)
  const slash = full.replaceAll("\\", "/")
  const root = slash.replace(/^[A-Za-z]:/, "")
  return Array.from(new Set([full, slash, root, root.toLowerCase()]))
}

const withShell = <A, E, R>(item: { label: string; shell: string }, self: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const prev = process.env.SHELL
      process.env.SHELL = item.shell
      Shell.acceptable.reset()
      Shell.preferred.reset()
      return prev
    }),
    () => self,
    (prev) =>
      Effect.sync(() => {
        if (prev === undefined) delete process.env.SHELL
        else process.env.SHELL = prev
        Shell.acceptable.reset()
        Shell.preferred.reset()
      }),
  )

const each = (
  name: string,
  fn: (item: { label: string; shell: string }) => Effect.Effect<void, unknown, ShellTestServices>,
) => {
  for (const item of shells) {
    it.live(`${name} [${item.label}]`, () => withShell(item, fn(item)))
  }
}

const capture = (requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">>, stop?: Error) => ({
  ...ctx,
  ask: (req: Omit<PermissionV1.Request, "id" | "sessionID" | "tool">) =>
    Effect.sync(() => {
      requests.push(req)
      if (stop) throw stop
    }),
})

// Scope a body so selected process.env vars are set for its duration and then
// restored verbatim. `undefined` deletes the var so a floor can be proven to
// come from the repo rather than a pre-existing value in the environment.
const withEnv = <A, E, R>(set: Record<string, string | undefined>, self: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const prev: Record<string, string | undefined> = {}
      for (const [key, value] of Object.entries(set)) {
        prev[key] = process.env[key]
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      return prev
    }),
    () => self,
    (prev) =>
      Effect.sync(() => {
        for (const [key, value] of Object.entries(prev)) {
          if (value === undefined) delete process.env[key]
          else process.env[key] = value
        }
      }),
  )

const mustTruncate = (result: {
  metadata: { truncated?: boolean; exit?: number | null } & Record<string, unknown>
  output: string
}) => {
  if (result.metadata.truncated) return
  throw new Error(
    [`shell: ${process.env.SHELL || ""}`, `exit: ${String(result.metadata.exit)}`, "output:", result.output].join("\n"),
  )
}

describe("tool.shell", () => {
  each("basic", () =>
    runIn(
      projectRoot,
      Effect.gen(function* () {
        const result = yield* run({
          command: "echo test",
        })
        expect(result.metadata.exit).toBe(0)
        expect(result.metadata.output).toContain("test")
      }),
    ),
  )

  it.live("renders the ported MiMo bash description with every placeholder resolved", () =>
    Effect.gen(function* () {
      const bash = yield* initBash()
      expect(bash.description).toContain("optional timeout measured in milliseconds")
      expect(bash.description).toContain("session working directory")
      expect(bash.description).toContain("# Interactive input")
      expect(bash.description).toContain("Set `interactive: true`")
      expect(bash.description).toContain("Keep chains short")
      expect(bash.description).not.toContain("${")
    }),
  )

  it.live("falls back from terminal-only configured shell", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped({ config: { shell: "fish" } })
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const bash = yield* initBash()
          const fallback = Shell.name(Shell.acceptable("fish"))
          expect(fallback).not.toBe("fish")
          expect(bash.description).toContain(fallback)

          const result = yield* bash.execute(
            {
              command: "echo fallback",
            },
            ctx,
          )
          expect(result.metadata.exit).toBe(0)
          expect(result.output).toContain("fallback")
        }),
      )
    }),
  )
})

describe("tool.shell sandbox", () => {
  it.live("required without an available driver fails before running the command", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const marker = path.join(tmp, "ran")
      const error = yield* withEnv(
        { HORDECODE_SANDBOX: "required", HORDECODE_SANDBOX_DRIVER: "landlock" },
        runIn(tmp, fail({ command: `touch ${squote(marker)}` })),
      )
      expect(error.message).toContain("sandbox mode is required but no driver is available")
      expect(error.message).toContain("landlock: launcher")
      expect(yield* Effect.promise(() => Filesystem.exists(marker))).toBe(false)
    }),
  )

  it.live("auto without an available driver runs the command as before", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const result = yield* withEnv(
        { HORDECODE_SANDBOX: "auto", HORDECODE_SANDBOX_DRIVER: "landlock" },
        runIn(tmp, run({ command: "echo unsandboxed" })),
      )
      expect(result.metadata.exit).toBe(0)
      expect(result.output).toContain("unsandboxed")
      expect(result.output).toContain("Sandbox: switched on, but none is available here")
    }),
  )

  it.live("an unknown mode fails instead of running unsandboxed", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const error = yield* withEnv({ HORDECODE_SANDBOX: "yes" }, runIn(tmp, fail({ command: "echo hi" })))
      expect(error.message).toContain("HORDECODE_SANDBOX must be one of off, auto, required")
    }),
  )

  it.live("bwrap keeps the worktree writable and hides other host paths", () =>
    Effect.gen(function* () {
      const detection = yield* Effect.promise(() => Bwrap.create(systemDeps).detect())
      if (!detection.available) return
      const tmp = yield* tmpdirScoped()
      const other = yield* tmpdirScoped()
      const secret = path.join(other, "secret.txt")
      yield* Effect.promise(() => Bun.write(secret, "host-only"))
      const result = yield* withEnv(
        { HORDECODE_SANDBOX: "required", HORDECODE_SANDBOX_DRIVER: "bwrap" },
        runIn(
          tmp,
          run({
            command: `echo inside > written.txt && cat written.txt; cat ${squote(secret)} 2>&1 || echo hidden`,
          }),
        ),
      )
      expect(result.output).toContain("inside")
      expect(result.output).toContain("hidden")
      expect(result.output).not.toContain("host-only")
      expect(result.output).toContain("only writes inside the project are kept")
      expect(yield* Effect.promise(() => Bun.file(path.join(tmp, "written.txt")).text())).toBe("inside\n")
    }),
  )
})

describe("tool.shell permissions", () => {
  each("asks for bash permission with correct pattern", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
          yield* run(
            {
              command: "echo hello",
            },
            capture(requests),
          )
          expect(requests.length).toBe(1)
          expect(requests[0].permission).toBe("bash")
          expect(requests[0].patterns).toContain("echo hello")
        }),
      )
    }),
  )

  each("asks for bash permission with multiple commands", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
          yield* run(
            {
              command: "echo foo && echo bar",
            },
            capture(requests),
          )
          expect(requests.length).toBe(1)
          expect(requests[0].permission).toBe("bash")
          expect(requests[0].patterns).toContain("echo foo")
          expect(requests[0].patterns).toContain("echo bar")
        }),
      )
    }),
  )

  for (const item of ps) {
    it.live(`parses PowerShell conditionals for permission prompts [${item.label}]`, () =>
      withShell(
        item,
        runIn(
          projectRoot,
          Effect.gen(function* () {
            const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
            yield* run(
              {
                command: "Write-Host foo; if ($?) { Write-Host bar }",
              },
              capture(requests),
            )
            const bashReq = requests.find((r) => r.permission === "bash")
            expect(bashReq).toBeDefined()
            expect(bashReq!.patterns).toContain("Write-Host foo")
            expect(bashReq!.patterns).toContain("Write-Host bar")
            expect(bashReq!.always).toContain("Write-Host *")
          }),
        ),
      ),
    )
  }

  for (const item of ps) {
    it.live(`uses PowerShell cmdlet prefixes for always-allow prompts [${item.label}]`, () =>
      withShell(
        item,
        Effect.gen(function* () {
          const tmp = yield* tmpdirScoped()
          yield* runIn(
            tmp,
            Effect.gen(function* () {
              const err = new Error("stop after permission")
              const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
              expect(
                yield* fail(
                  {
                    command: "Remove-Item -Recurse tmp",
                  },
                  capture(requests, err),
                ),
              ).toMatchObject({ message: err.message })
              const bashReq = requests.find((r) => r.permission === "bash")
              expect(bashReq).toBeDefined()
              expect(bashReq!.always).toContain("Remove-Item *")
              expect(bashReq!.always).not.toContain("Remove-Item -Recurse *")
            }),
          )
        }),
      ),
    )
  }

  each("asks for external_directory permission for wildcard external paths", () =>
    runIn(
      projectRoot,
      Effect.gen(function* () {
        const err = new Error("stop after permission")
        const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
        const file = process.platform === "win32" ? `${process.env.WINDIR!.replaceAll("\\", "/")}/*` : "/etc/*"
        const want = process.platform === "win32" ? glob(path.join(process.env.WINDIR!, "*")) : "/etc/*"
        expect(
          yield* fail(
            {
              command: `cat ${file}`,
            },
            capture(requests, err),
          ),
        ).toMatchObject({ message: err.message })
        const extDirReq = requests.find((r) => r.permission === "external_directory")
        expect(extDirReq).toBeDefined()
        expect(extDirReq!.patterns).toContain(want)
      }),
    ),
  )

  if (process.platform === "win32") {
    if (bash) {
      it.live("asks for nested bash command permissions [bash]", () =>
        withShell(
          { label: "bash", shell: bash },
          Effect.gen(function* () {
            const outerTmp = yield* tmpdirScoped()
            yield* Effect.promise(() => Bun.write(path.join(outerTmp, "outside.txt"), "x"))
            yield* runIn(
              projectRoot,
              Effect.gen(function* () {
                const file = path.join(outerTmp, "outside.txt").replaceAll("\\", "/")
                const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
                yield* run(
                  {
                    command: `echo $(cat "${file}")`,
                  },
                  capture(requests),
                )
                const extDirReq = requests.find((r) => r.permission === "external_directory")
                const bashReq = requests.find((r) => r.permission === "bash")
                expect(extDirReq).toBeDefined()
                expect(extDirReq!.patterns).toContain(glob(path.join(outerTmp, "*")))
                expect(bashReq).toBeDefined()
                expect(bashReq!.patterns).toContain(`cat "${file}"`)
              }),
            )
          }),
        ),
      )
    }

    for (const item of ps) {
      it.live(`asks for external_directory permission for PowerShell paths after switches [${item.label}]`, () =>
        withShell(
          item,
          runIn(
            projectRoot,
            Effect.gen(function* () {
              const err = new Error("stop after permission")
              const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
              expect(
                yield* fail(
                  {
                    command: `Copy-Item -PassThru "${process.env.WINDIR!.replaceAll("\\", "/")}/win.ini" ./out`,
                  },
                  capture(requests, err),
                ),
              ).toMatchObject({ message: err.message })
              const extDirReq = requests.find((r) => r.permission === "external_directory")
              expect(extDirReq).toBeDefined()
              expect(extDirReq!.patterns).toContain(glob(path.join(process.env.WINDIR!, "*")))
            }),
          ),
        ),
      )
    }

    for (const item of ps) {
      it.live(`asks for nested PowerShell command permissions [${item.label}]`, () =>
        withShell(
          item,
          runIn(
            projectRoot,
            Effect.gen(function* () {
              const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
              const file = `${process.env.WINDIR!.replaceAll("\\", "/")}/win.ini`
              yield* run(
                {
                  command: `Write-Output $(Get-Content ${file})`,
                },
                capture(requests),
              )
              const extDirReq = requests.find((r) => r.permission === "external_directory")
              const bashReq = requests.find((r) => r.permission === "bash")
              expect(extDirReq).toBeDefined()
              expect(extDirReq!.patterns).toContain(glob(path.join(process.env.WINDIR!, "*")))
              expect(bashReq).toBeDefined()
              expect(bashReq!.patterns).toContain(`Get-Content ${file}`)
            }),
          ),
        ),
      )
    }

    for (const item of ps) {
      it.live(`asks for external_directory permission for drive-relative PowerShell paths [${item.label}]`, () =>
        withShell(
          item,
          Effect.gen(function* () {
            const tmp = yield* tmpdirScoped()
            yield* runIn(
              tmp,
              Effect.gen(function* () {
                const err = new Error("stop after permission")
                const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
                expect(
                  yield* fail(
                    {
                      command: 'Get-Content "C:../outside.txt"',
                    },
                    capture(requests, err),
                  ),
                ).toMatchObject({ message: err.message })
                expect(requests[0]?.permission).toBe("external_directory")
                if (requests[0]?.permission !== "external_directory") return
                expect(requests[0].patterns).toContain(glob(path.join(path.dirname(tmp), "*")))
              }),
            )
          }),
        ),
      )
    }

    for (const item of ps) {
      it.live(`asks for external_directory permission for $HOME PowerShell paths [${item.label}]`, () =>
        withShell(
          item,
          runIn(
            projectRoot,
            Effect.gen(function* () {
              const err = new Error("stop after permission")
              const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
              expect(
                yield* fail(
                  {
                    command: 'Get-Content "$HOME/.ssh/config"',
                  },
                  capture(requests, err),
                ),
              ).toMatchObject({ message: err.message })
              expect(requests[0]?.permission).toBe("external_directory")
              if (requests[0]?.permission !== "external_directory") return
              expect(requests[0].patterns).toContain(glob(path.join(os.homedir(), ".ssh", "*")))
            }),
          ),
        ),
      )
    }

    for (const item of ps) {
      it.live(`asks for external_directory permission for $PWD PowerShell paths [${item.label}]`, () =>
        withShell(
          item,
          Effect.gen(function* () {
            const tmp = yield* tmpdirScoped()
            yield* runIn(
              tmp,
              Effect.gen(function* () {
                const err = new Error("stop after permission")
                const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
                expect(
                  yield* fail(
                    {
                      command: 'Get-Content "$PWD/../outside.txt"',
                    },
                    capture(requests, err),
                  ),
                ).toMatchObject({ message: err.message })
                expect(requests[0]?.permission).toBe("external_directory")
                if (requests[0]?.permission !== "external_directory") return
                expect(requests[0].patterns).toContain(glob(path.join(path.dirname(tmp), "*")))
              }),
            )
          }),
        ),
      )
    }

    for (const item of ps) {
      it.live(`asks for external_directory permission for $PSHOME PowerShell paths [${item.label}]`, () =>
        withShell(
          item,
          runIn(
            projectRoot,
            Effect.gen(function* () {
              const err = new Error("stop after permission")
              const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
              expect(
                yield* fail(
                  {
                    command: 'Get-Content "$PSHOME/outside.txt"',
                  },
                  capture(requests, err),
                ),
              ).toMatchObject({ message: err.message })
              expect(requests[0]?.permission).toBe("external_directory")
              if (requests[0]?.permission !== "external_directory") return
              expect(requests[0].patterns).toContain(glob(path.join(path.dirname(item.shell), "*")))
            }),
          ),
        ),
      )
    }

    for (const item of ps) {
      it.live(`asks for external_directory permission for missing PowerShell env paths [${item.label}]`, () =>
        withShell(
          item,
          Effect.acquireUseRelease(
            Effect.sync(() => {
              const key = "OPENCODE_TEST_MISSING"
              const prev = process.env[key]
              delete process.env[key]
              return { key, prev }
            }),
            ({ key }) =>
              runIn(
                projectRoot,
                Effect.gen(function* () {
                  const err = new Error("stop after permission")
                  const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
                  const root = path.parse(process.env.WINDIR!).root.replace(/[\\/]+$/, "")
                  expect(
                    yield* fail(
                      {
                        command: `Get-Content -Path "${root}$env:${key}\\Windows\\win.ini"`,
                      },
                      capture(requests, err),
                    ),
                  ).toMatchObject({ message: err.message })
                  const extDirReq = requests.find((r) => r.permission === "external_directory")
                  expect(extDirReq).toBeDefined()
                  expect(extDirReq!.patterns).toContain(glob(path.join(process.env.WINDIR!, "*")))
                }),
              ),
            ({ key, prev }) =>
              Effect.sync(() => {
                if (prev === undefined) delete process.env[key]
                else process.env[key] = prev
              }),
          ),
        ),
      )
    }

    for (const item of ps) {
      it.live(`asks for external_directory permission for PowerShell env paths [${item.label}]`, () =>
        withShell(
          item,
          runIn(
            projectRoot,
            Effect.gen(function* () {
              const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
              yield* run(
                {
                  command: "Get-Content $env:WINDIR/win.ini",
                },
                capture(requests),
              )
              const extDirReq = requests.find((r) => r.permission === "external_directory")
              expect(extDirReq).toBeDefined()
              expect(extDirReq!.patterns).toContain(
                Filesystem.normalizePathPattern(path.join(process.env.WINDIR!, "*")),
              )
            }),
          ),
        ),
      )
    }

    for (const item of ps) {
      it.live(`asks for external_directory permission for PowerShell FileSystem paths [${item.label}]`, () =>
        withShell(
          item,
          runIn(
            projectRoot,
            Effect.gen(function* () {
              const err = new Error("stop after permission")
              const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
              expect(
                yield* fail(
                  {
                    command: `Get-Content -Path FileSystem::${process.env.WINDIR!.replaceAll("\\", "/")}/win.ini`,
                  },
                  capture(requests, err),
                ),
              ).toMatchObject({ message: err.message })
              expect(requests[0]?.permission).toBe("external_directory")
              if (requests[0]?.permission !== "external_directory") return
              expect(requests[0].patterns).toContain(
                Filesystem.normalizePathPattern(path.join(process.env.WINDIR!, "*")),
              )
            }),
          ),
        ),
      )
    }

    for (const item of ps) {
      it.live(`asks for external_directory permission for braced PowerShell env paths [${item.label}]`, () =>
        withShell(
          item,
          runIn(
            projectRoot,
            Effect.gen(function* () {
              const err = new Error("stop after permission")
              const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
              expect(
                yield* fail(
                  {
                    command: "Get-Content ${env:WINDIR}/win.ini",
                  },
                  capture(requests, err),
                ),
              ).toMatchObject({ message: err.message })
              expect(requests[0]?.permission).toBe("external_directory")
              if (requests[0]?.permission !== "external_directory") return
              expect(requests[0].patterns).toContain(
                Filesystem.normalizePathPattern(path.join(process.env.WINDIR!, "*")),
              )
            }),
          ),
        ),
      )
    }

    for (const item of ps) {
      it.live(`treats Set-Location like cd for permissions [${item.label}]`, () =>
        withShell(
          item,
          runIn(
            projectRoot,
            Effect.gen(function* () {
              const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
              yield* run(
                {
                  command: "Set-Location C:/Windows",
                },
                capture(requests),
              )
              const extDirReq = requests.find((r) => r.permission === "external_directory")
              const bashReq = requests.find((r) => r.permission === "bash")
              expect(extDirReq).toBeDefined()
              expect(extDirReq!.patterns).toContain(
                Filesystem.normalizePathPattern(path.join(process.env.WINDIR!, "*")),
              )
              expect(bashReq).toBeUndefined()
            }),
          ),
        ),
      )
    }

    for (const item of ps) {
      it.live(`does not add nested PowerShell expressions to permission prompts [${item.label}]`, () =>
        withShell(
          item,
          runIn(
            projectRoot,
            Effect.gen(function* () {
              const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
              yield* run(
                {
                  command: "Write-Output ('a' * 3)",
                },
                capture(requests),
              )
              const bashReq = requests.find((r) => r.permission === "bash")
              expect(bashReq).toBeDefined()
              expect(bashReq!.patterns).not.toContain("a * 3")
              expect(bashReq!.always).not.toContain("a *")
            }),
          ),
        ),
      )
    }
  }

  if (process.platform === "win32" && cmdShell) {
    it.live("asks for external_directory permission for cmd file commands [cmd]", () =>
      withShell(
        cmdShell,
        runIn(
          projectRoot,
          Effect.gen(function* () {
            const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
            yield* run(
              {
                command: `TYPE "${path.join(process.env.WINDIR!, "win.ini")}"`,
              },
              capture(requests),
            )
            const extDirReq = requests.find((r) => r.permission === "external_directory")
            expect(extDirReq).toBeDefined()
            expect(extDirReq!.patterns).toContain(Filesystem.normalizePathPattern(path.join(process.env.WINDIR!, "*")))
          }),
        ),
      ),
    )
  }

  each("asks for external_directory permission when cd to parent", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const err = new Error("stop after permission")
          const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
          expect(
            yield* fail(
              {
                command: "cd ../",
              },
              capture(requests, err),
            ),
          ).toMatchObject({ message: err.message })
          const extDirReq = requests.find((r) => r.permission === "external_directory")
          expect(extDirReq).toBeDefined()
        }),
      )
    }),
  )

  each("asks for external_directory permission when workdir is outside project", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const err = new Error("stop after permission")
          const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
          expect(
            yield* fail(
              {
                command: "echo ok",
                workdir: os.tmpdir(),
              },
              capture(requests, err),
            ),
          ).toMatchObject({ message: err.message })
          const extDirReq = requests.find((r) => r.permission === "external_directory")
          expect(extDirReq).toBeDefined()
          expect(extDirReq!.patterns).toContain(glob(path.join(os.tmpdir(), "*")))
        }),
      )
    }),
  )

  if (process.platform === "win32") {
    it.live("normalizes external_directory workdir variants on Windows", () =>
      Effect.gen(function* () {
        const err = new Error("stop after permission")
        const outerTmp = yield* tmpdirScoped()
        const tmp = yield* tmpdirScoped()
        yield* runIn(
          tmp,
          Effect.gen(function* () {
            const want = Filesystem.normalizePathPattern(path.join(outerTmp, "*"))

            for (const dir of forms(outerTmp)) {
              const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
              expect(
                yield* fail(
                  {
                    command: "echo ok",
                    workdir: dir,
                  },
                  capture(requests, err),
                ),
              ).toMatchObject({ message: err.message })

              const extDirReq = requests.find((r) => r.permission === "external_directory")
              expect({ dir, patterns: extDirReq?.patterns, always: extDirReq?.always }).toEqual({
                dir,
                patterns: [want],
                always: [want],
              })
            }
          }),
        )
      }),
    )

    if (bash) {
      it.live("uses Git Bash /tmp semantics for external workdir", () =>
        withShell(
          { label: "bash", shell: bash },
          runIn(
            projectRoot,
            Effect.gen(function* () {
              const err = new Error("stop after permission")
              const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
              const want = glob(path.join(os.tmpdir(), "*"))
              expect(
                yield* fail(
                  {
                    command: "echo ok",
                    workdir: "/tmp",
                  },
                  capture(requests, err),
                ),
              ).toMatchObject({ message: err.message })
              expect(requests[0]).toMatchObject({
                permission: "external_directory",
                patterns: [want],
                always: [want],
              })
            }),
          ),
        ),
      )

      it.live("uses Git Bash /tmp semantics for external file paths", () =>
        withShell(
          { label: "bash", shell: bash },
          runIn(
            projectRoot,
            Effect.gen(function* () {
              const err = new Error("stop after permission")
              const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
              const want = glob(path.join(os.tmpdir(), "*"))
              expect(
                yield* fail(
                  {
                    command: "cat /tmp/opencode-does-not-exist",
                  },
                  capture(requests, err),
                ),
              ).toMatchObject({ message: err.message })
              expect(requests[0]).toMatchObject({
                permission: "external_directory",
                patterns: [want],
                always: [want],
              })
            }),
          ),
        ),
      )
    }
  }

  // Hordecode-own: a download target is a written path (shell-download.ts).
  each("asks for external_directory for a download target outside the project only", () =>
    Effect.gen(function* () {
      if (process.platform === "win32") return
      const outer = yield* tmpdirScoped()
      const tmp = yield* tmpdirScoped()
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const asked = Effect.fnUntraced(function* (command: string) {
            const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
            yield* fail({ command }, capture(requests, new Error("stop after permission")))
            return requests.map((item) => item.permission).includes("external_directory")
          })
          expect(yield* asked(`curl -so ${outer}/x http://127.0.0.1:1/`)).toBe(true)
          expect(yield* asked(`D=${outer}; wget -O "$D/x" http://127.0.0.1:1/`)).toBe(true)
          expect(yield* asked(`curl -so ./x http://127.0.0.1:1/`)).toBe(false)
          expect(yield* asked(`curl -so /dev/null http://127.0.0.1:1/`)).toBe(false)
          expect(yield* asked(`curl http://127.0.0.1:1/`)).toBe(false)
        }),
      )
    }),
  )

  each("asks for external_directory permission when file arg is outside project", () =>
    Effect.gen(function* () {
      const outerTmp = yield* tmpdirScoped()
      yield* Effect.promise(() => Bun.write(path.join(outerTmp, "outside.txt"), "x"))
      const tmp = yield* tmpdirScoped()
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const err = new Error("stop after permission")
          const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
          const filepath = path.join(outerTmp, "outside.txt")
          expect(
            yield* fail(
              {
                command: `cat ${filepath}`,
              },
              capture(requests, err),
            ),
          ).toMatchObject({ message: err.message })
          const extDirReq = requests.find((r) => r.permission === "external_directory")
          const expected = glob(path.join(outerTmp, "*"))
          expect(extDirReq).toBeDefined()
          expect(extDirReq!.patterns).toContain(expected)
          expect(extDirReq!.always).toContain(expected)
          expect(extDirReq!.metadata).toMatchObject({
            command: `cat ${filepath}`,
            directories: [outerTmp],
            patterns: [expected],
          })
        }),
      )
    }),
  )

  each("does not ask for external_directory permission when rm inside project", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* Effect.promise(() => Bun.write(path.join(tmp, "tmpfile"), "x"))
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
          yield* run(
            {
              command: `rm -rf ${path.join(tmp, "nested")}`,
            },
            capture(requests),
          )
          const extDirReq = requests.find((r) => r.permission === "external_directory")
          expect(extDirReq).toBeUndefined()
        }),
      )
    }),
  )

  each("includes always patterns for auto-approval", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
          yield* run(
            {
              command: "git log --oneline -5",
            },
            capture(requests),
          )
          expect(requests.length).toBe(1)
          expect(requests[0].always.length).toBeGreaterThan(0)
          expect(requests[0].always.some((item) => item.endsWith("*"))).toBe(true)
        }),
      )
    }),
  )

  each("does not ask for bash permission when command is cd only", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
          yield* run(
            {
              command: "cd .",
            },
            capture(requests),
          )
          const bashReq = requests.find((r) => r.permission === "bash")
          expect(bashReq).toBeUndefined()
        }),
      )
    }),
  )

  each("a leading cd inside the worktree is neutral for bash permission matching", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* Effect.promise(() => Bun.write(path.join(tmp, "packages/x/a.txt"), "x"))
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          for (const command of [
            "cd packages/x && bun test",
            "cd ./packages/x/../x && bun test",
            `cd ${path.join(tmp, "packages/x").replaceAll("\\", "/")} && bun test`,
          ]) {
            const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
            yield* fail({ command }, capture(requests, new Error("stop")))
            expect(requests.map((r) => [r.permission, r.patterns])).toEqual([["bash", ["bun test"]]])
            expect(requests[0].always).toEqual(["bun test *"])
          }
        }),
      )
    }),
  )

  each("a leading cd outside the worktree keeps asking for the directory", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const outside = yield* tmpdirScoped()
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          for (const [command, dir] of [
            ["cd .. && bun test", path.dirname(tmp)],
            [`cd ${outside.replaceAll("\\", "/")} && bun test`, outside],
          ]) {
            const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
            yield* fail({ command }, capture(requests, new Error("stop")))
            expect(requests[0].permission).toBe("external_directory")
            expect(requests[0].patterns.some((item) => item.replaceAll("\\", "/").startsWith(dir.replaceAll("\\", "/")))).toBe(true)
          }
        }),
      )
    }),
  )

  if (process.platform !== "win32") {
    each("a leading cd through a symlink that leaves the worktree keeps asking", () =>
      Effect.gen(function* () {
        const tmp = yield* tmpdirScoped()
        const outside = yield* tmpdirScoped()
        yield* Effect.promise(() => fs.symlink(outside, path.join(tmp, "link")))
        yield* runIn(
          tmp,
          Effect.gen(function* () {
            const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
            yield* fail({ command: "cd link && bun test" }, capture(requests, new Error("stop")))
            expect(requests[0].permission).toBe("external_directory")
          }),
        )
      }),
    )
  }

  // From the project root, a chained
  // `cd <nested dir> && cd ../sibling` must resolve `../sibling` against the first
  // cd, not against the session cwd. Resolving against the session cwd pointed at
  // ~/Desktop/tui and asked for an external directory the command never touches.
  each("a chained cd resolves against the previous cd, not the session cwd", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          for (const command of [
            "cd build-worktrees/p3-steps/packages/opencode && cd ../tui && bun test",
            "pushd build-worktrees/p3-steps/packages/opencode && pushd ../tui && popd && bun test",
          ]) {
            const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
            yield* fail({ command }, capture(requests, new Error("stop")))
            expect(requests.map((r) => r.permission)).toEqual(["bash"])
            expect(requests[0].patterns).toEqual(["bun test"])
          }
        }),
      )
    }),
  )

  // `pushd +1` goes back to the first folder of the stack, so `../x` is outside the project (opencode 2.x #76890).
  // `cd -` and a bare `cd` have the same shape: the word does not name the folder.
  each("a move back or home is checked against the folder it can lead to", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* Effect.promise(() => fs.mkdir(path.join(tmp, "a", "b"), { recursive: true }))
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const first = (command: string) =>
            Effect.gen(function* () {
              const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
              yield* fail({ command }, capture(requests, new Error("stop")))
              return requests[0].permission
            })
          expect(yield* first("pushd a/b; pushd +1; cat ../outside.txt")).toBe("external_directory")
          expect(yield* first("pushd a/b; pushd; cat ../outside.txt")).toBe("external_directory")
          expect(yield* first("cd a/b; cd -; cat ../outside.txt")).toBe("external_directory")
          expect(yield* first("cd a/b; cd -; echo x > ../outside.txt")).toBe("external_directory")
          expect(yield* first("cd; cat notes.txt")).toBe("external_directory")
          // coming back into the project asks nothing extra
          expect(yield* first("cd a/b; cd -; cat inside.txt")).toBe("bash")
        }),
      )
    }),
  )

  each("a link that leads out of the project is asked by its real target", () =>
    Effect.gen(function* () {
      const outside = yield* tmpdirScoped()
      const tmp = yield* tmpdirScoped()
      yield* Effect.promise(async () => {
        await fs.writeFile(path.join(outside, "secret.txt"), "x")
        await fs.writeFile(path.join(tmp, "inside.txt"), "x")
        await fs.symlink(outside, path.join(tmp, "way"))
        await fs.symlink("inside.txt", path.join(tmp, "stay"))
      })
      const real = yield* Effect.promise(() => fs.realpath(outside))
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const first = (command: string) =>
            Effect.gen(function* () {
              const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
              yield* fail({ command }, capture(requests, new Error("stop")))
              return requests[0]
            })
          const read = yield* first("cat way/secret.txt")
          expect(read.permission).toBe("external_directory")
          expect(read.patterns).toEqual([path.join(real, "*")])
          expect((yield* first(`ln -s ${outside}/secret.txt now && cat now`)).permission).toBe("external_directory")
          expect((yield* first("CDPATH=.. cd elsewhere && cat a.txt")).permission).toBe("external_directory")
          expect((yield* first("CDPATH=.. pushd elsewhere && cat a.txt")).permission).toBe("external_directory")
          expect((yield* first("cat stay")).permission).toBe("bash")
          expect((yield* first("ln -s inside.txt again")).permission).toBe("bash")
        }),
      )
    }),
  )

  // The tracked-cwd fix must not open a hole: a chained cd that really leaves the
  // worktree has to keep asking for the external directory.
  each("a chained cd that really leaves the worktree keeps asking", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          for (const command of [
            "cd build-worktrees/p3-steps/packages/opencode && cd ../../../../.. && bun test",
            "cd build-worktrees/p3-steps/packages/opencode && cd / && bun test",
          ]) {
            const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
            yield* fail({ command }, capture(requests, new Error("stop")))
            expect(requests[0].permission).toBe("external_directory")
            expect(
              requests[0].patterns.some(
                (item) => !item.replaceAll("\\", "/").startsWith(tmp.replaceAll("\\", "/")),
              ),
            ).toBe(true)
          }
        }),
      )
    }),
  )

  // A `;` or `||` separator means the preceding cd may not have run (or may have
  // failed), so the cwd is uncertain and every candidate must be checked. A
  // successful `&&` cd still has to ask when the path itself is outside.
  const asksExternal = (command: string) =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
          yield* fail({ command }, capture(requests, new Error("stop")))
          expect(requests[0].permission).toBe("external_directory")
        }),
      )
    })

  each("a cd before a semicolon may fail, so the path still asks", () => asksExternal("cd nonexistent; cat ../x"))

  each("a cd after a `||` may not run, so the path still asks", () => asksExternal("cd a || cd b; cat ../../x"))

  each("a successful `&&` cd to an outside path still asks", () => asksExternal("cd a && cat ../../x"))

  each("matches redirects in permission pattern", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const err = new Error("stop after permission")
          const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
          expect(yield* fail({ command: "echo test > output.txt" }, capture(requests, err))).toMatchObject({
            message: err.message,
          })
          const bashReq = requests.find((r) => r.permission === "bash")
          expect(bashReq).toBeDefined()
          expect(bashReq!.patterns).toContain("echo test > output.txt")
        }),
      )
    }),
  )

  each("always pattern has space before wildcard to not include different commands", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
          yield* run({ command: "ls -la" }, capture(requests))
          const bashReq = requests.find((r) => r.permission === "bash")
          expect(bashReq).toBeDefined()
          expect(bashReq!.always[0]).toBe("ls *")
        }),
      )
    }),
  )
})

// R8: redirect targets, redirect-only statements and spelling variants of deny rules.
describe("tool.shell redirect and spelling", () => {
  if (process.platform === "win32") return
  type Req = Omit<PermissionV1.Request, "id" | "sessionID" | "tool">
  const askOf = (command: string) =>
    runIn(
      projectRoot,
      Effect.gen(function* () {
        const err = new Error("stop after permission")
        const requests: Req[] = []
        yield* fail({ command }, capture(requests, err))
        return requests
      }),
    )

  each("a delete handed to another shell or held in a variable asks as a delete", () =>
    Effect.gen(function* () {
      for (const command of [
        'bash -c "cd a; rm -rf srcx"',
        "bash -lc 'true && rm -rf srcx'",
        "sh -c 'X=rm; $X -rf srcx'",
        'sudo bash -c "cd /x && rm -rf srcx"',
        'eval "rm -rf srcx"',
        "X=rm; $X -rf srcx",
        'CMD="rm -rf srcx"; $CMD',
        'CMD="rm -rf srcx" && eval "$CMD"',
        'bash <<< "rm -rf srcx"',
        "bash <<EOF\nrm -rf srcx\nEOF",
        'echo "rm -rf srcx" | sh',
        "find . -name z -exec rm -rf {} +",
        'bash -c "rm -rf /tmp/zz"',
      ]) {
        const requests = yield* askOf(command)
        expect([command, requests[0]?.permission]).toEqual([command, "bash_delete"])
      }
    }),
  )

  each("a delete in a disguised spelling asks as a delete", () =>
    Effect.gen(function* () {
      for (const command of [
        'r"m" -rf srcx',
        "r\\m -rf srcx",
        "$'\\x72m' -rf srcx",
        "$(echo rm) -rf srcx",
        "`echo rm` -rf srcx",
        "$(printf rm) -rf srcx",
        "g\\it branch -D r8-no-such-branch",
        "echo hi && 'r'm -rf srcx",
        'rm -f /tmp/r8-none; r"m" -rf srcx',
        "rm -rf /tmp/.\\./r8-none",
        "rm -rf /tmp/r8-none $(some-command)",
      ]) {
        const requests = yield* askOf(command)
        expect([command, requests[0]?.permission]).toEqual([command, "bash_delete"])
      }
    }),
  )

  each("git options, option groups and find -delete do not hide a delete", () =>
    Effect.gen(function* () {
      for (const command of [
        "git -C r8-none reset --hard",
        "git -c a.b=c --no-pager branch -D r8-none",
        "git -C r8-none clean -xdf",
        "git -C r8-none push origin +main",
        "git -C r8-none push --force-with-lease",
        "git -C r8-none push origin --delete x",
        "find r8-none -name '*.x' -delete",
        "sudo find r8-none -delete",
      ]) {
        const requests = yield* askOf(command)
        expect([command, requests[0]?.permission]).toEqual([command, "bash_delete"])
      }
      for (const command of ["git -C r8-none clean -xdfn", "find r8-none -name x"]) {
        const requests = yield* askOf(command)
        expect([command, requests[0]?.permission]).toEqual([command, "bash"])
      }
      // Not a delete, but it publishes; "always" covers `git ... push`, not every git command.
      const push = (yield* askOf("git push origin main"))[0]
      expect([push?.permission, push?.patterns, push?.always]).toEqual([
        "bash_publish",
        ["git push origin main"],
        ["git push *"],
      ])
    }),
  )

  each("an env file in a disguised spelling asks the read rule", () =>
    Effect.gen(function* () {
      for (const command of [
        "cat .en\\v",
        "cat .e'n'v",
        "cat $(echo .env)",
        "cat `echo .env`",
        'cat "$(echo .env)"',
        "cat $'\\x2eenv'",
        "cat .e\\\nnv",
        "head -5 $(printf %s .env)",
      ]) {
        const requests = yield* askOf(command)
        expect([command, requests.some((r) => r.permission === "read")]).toEqual([command, true])
      }
    }),
  )

  each("an outside file in a disguised spelling asks external_directory", () =>
    Effect.gen(function* () {
      for (const command of ["cat /et\\c/hostname", "cat $(echo /etc/hostname)", "cat $(some-command)", "cat `some-command`"]) {
        const requests = yield* askOf(command)
        expect([command, requests.some((r) => r.permission === "external_directory")]).toEqual([command, true])
      }
    }),
  )

  each("a command held in variables shows the rules the command it runs", () =>
    Effect.gen(function* () {
      for (const command of [
        "CMD='touch marker'; $CMD",
        'A=touch; B="$A marker"; $B',
        "A=touch; $A marker",
        "A=tou; ${A}ch marker",
        "for c in ls touch; do $c marker; done",
        "$(echo touch) marker",
        "to\\uch marker",
      ]) {
        const requests = yield* askOf(command)
        const patterns = requests.filter((r) => r.permission === "bash").flatMap((r) => r.patterns)
        expect([command, patterns.includes("touch marker")]).toEqual([command, true])
      }
    }),
  )

  each("a command name only the run can tell asks by that word", () =>
    Effect.gen(function* () {
      for (const command of ["$(some-command) x", "X=$(some-command); $X x", "read c; $c x", "sudo $R8_UNSET_NAME x"]) {
        const requests = yield* askOf(command)
        expect([command, requests.some((r) => r.permission === "external_directory")]).toEqual([command, true])
      }
      expect((yield* askOf("X=ls; $X x")).map((r) => r.permission)).toEqual(["bash"])
    }),
  )

  each("ordinary quoting asks what it asked before", () =>
    Effect.gen(function* () {
      for (const command of [
        "find . -name \\*.ts",
        "find . -name x -exec grep a {} \\;",
        'echo "{\\"a\\":1}"',
        "sed 's/\\./x/' README.md",
        'grep -n "a\\.b" README.md',
        "cat my\\ file.txt",
        "git log --format=$'%h\\t%s'",
        "echo $(date)",
        'D=src; ls "$D"/tool',
      ]) {
        const requests = yield* askOf(command)
        expect([command, requests.map((r) => r.permission)]).toEqual([command, ["bash"]])
      }
    }),
  )

  each("harmless text for another shell asks once, with the inner commands as patterns", () =>
    Effect.gen(function* () {
      const requests = yield* askOf('bash -c "ls; git status"')
      expect(requests.map((r) => r.permission)).toEqual(["bash"])
      expect(requests[0]!.patterns).toEqual(expect.arrayContaining(["ls", "git status"]))
      expect(requests[0]!.always).toEqual(expect.arrayContaining(["git status *"]))
      expect((yield* askOf('echo "rm x"')).map((r) => r.permission)).toEqual(["bash"])
      expect((yield* askOf('T="touch marker"; $T'))[0]!.patterns).toContain("touch marker")
    }),
  )

  each("a redirect to an outside file asks external_directory", () =>
    Effect.gen(function* () {
      const requests = yield* askOf("echo hi > /etc/r8-dummy.txt")
      const ext = requests.find((r) => r.permission === "external_directory")
      expect(ext).toBeDefined()
      expect(ext!.patterns).toContain("/etc/*")
    }),
  )

  each("a redirect to /dev/null asks no external_directory", () =>
    Effect.gen(function* () {
      const requests = yield* askOf("echo hi 2>/dev/null")
      expect(requests.some((r) => r.permission === "external_directory")).toBe(false)
    }),
  )

  each("cat of an env file asks the read rule (R11)", () =>
    Effect.gen(function* () {
      for (const command of ["cat .env", "head -n1 config/.env.local", "wc -l < .env"]) {
        const requests = yield* askOf(command)
        const read = requests.find((r) => r.permission === "read")
        expect(read).toBeDefined()
        expect(read!.patterns.some((p) => p.includes(".env"))).toBe(true)
      }
      const plain = yield* askOf("cat README.md")
      expect(plain.some((r) => r.permission === "read")).toBe(false)
      // A variable the command sets is named by its value only; one it does not set still asks.
      const known = (yield* askOf('S=build; cat "$S/sid.env"')).find((r) => r.permission === "read")
      expect(known?.patterns.filter((p) => p.includes(".env"))).toHaveLength(1)
      expect(known?.patterns.join()).toContain("build/sid.env")
      expect((yield* askOf("F=.env; tee $F")).some((r) => r.permission === "read")).toBe(true)
      expect((yield* askOf('cat "$NOT_SET_HERE/sid.env"')).some((r) => r.permission === "read")).toBe(true)
    }),
  )

  each("a redirect-only statement asks for the shell permission", () =>
    Effect.gen(function* () {
      const requests = yield* askOf("> r8-truncate.txt")
      expect(requests.some((r) => r.permission === "bash")).toBe(true)
    }),
  )

  each("wrapped and absolute spellings add the plain command pattern", () =>
    Effect.gen(function* () {
      for (const command of ["/bin/rm r8-x", "env rm r8-x", "command rm r8-x", "bash -c 'rm r8-x'"]) {
        const requests = yield* askOf(command)
        const patterns = requests.flatMap((r) => (r.permission === "bash" || r.permission === "bash_delete" ? r.patterns : []))
        expect(patterns).toContain("rm r8-x")
      }
    }),
  )
})

describe("tool.shell exit code", () => {
  it.live("shows a non-zero exit code in the metadata block", () =>
    runIn(
      projectRoot,
      Effect.gen(function* () {
        const result = yield* run({ command: "exit 1" })
        expect(result.metadata.exit).toBe(1)
        expect(result.output).toContain("<shell_metadata>")
        expect(result.output).toContain("Exit code: 1")
      }),
    ),
  )

  it.live("does not show an exit notice on success", () =>
    runIn(
      projectRoot,
      Effect.gen(function* () {
        const result = yield* run({ command: "echo ok" })
        expect(result.metadata.exit).toBe(0)
        expect(result.output).not.toContain("Exit code:")
        expect(result.output).not.toContain("<shell_metadata>")
      }),
    ),
  )

  it.live(
    "shows only the timeout notice when a command times out",
    () =>
      runIn(
        projectRoot,
        Effect.gen(function* () {
          const result = yield* run({ command: "sleep 60", timeout: 500 })
          expect(result.output).toContain("shell tool terminated command after exceeding timeout")
          expect(result.output).toContain("Exit code: unknown")
        }),
      ),
    15_000,
  )
})

describe("tool.shell abort", () => {
  it.live(
    "preserves output when aborted",
    () =>
      runIn(
        projectRoot,
        Effect.gen(function* () {
          const controller = new AbortController()
          const collected: string[] = []
          const res = yield* run(
            {
              command: `echo before && sleep 30`,
            },
            {
              ...ctx,
              abort: controller.signal,
              metadata: (input) =>
                Effect.sync(() => {
                  const output = (input.metadata as { output?: string })?.output
                  if (output && output.includes("before") && !controller.signal.aborted) {
                    collected.push(output)
                    controller.abort()
                  }
                }),
            },
          )
          expect(res.output).toContain("before")
          expect(res.output).toContain("User aborted the command")
          expect(collected.length).toBeGreaterThan(0)
        }),
      ),
    15_000,
  )

  // `cd x && cmd > log &` keeps the output pipe open in the background subshell: the call used to last until its limit,
  // which then killed the process.
  it.live(
    "a background process that holds the output does not hold the call, and runs on",
    () =>
      Effect.gen(function* () {
        const dir = yield* tmpdirScoped()
        yield* runIn(
          dir,
          Effect.gen(function* () {
            const start = Date.now()
            const result = yield* run({
              command: `cd . && (for i in 1 2 3 4 5 6; do sleep 1; echo tick $i; echo $i > beat; done) & echo started`,
              timeout: 20_000,
            })
            expect(Date.now() - start).toBeGreaterThan(6_000)
            expect(result.output).toContain("tick 6")
            const held = Date.now()
            const second = yield* run({
              command: `cd . && (sleep 5; echo lost; echo lost; echo alive > alive) & echo started`,
              timeout: 20_000,
            })
            expect(Date.now() - held).toBeLessThan(4_500)
            expect(second.metadata.exit).toBe(0)
            expect(second.output).toContain("started")
            expect(second.output).toMatch(/still runs.*kill -- -\d+/s)
            yield* Effect.sleep("4 seconds")
            expect(yield* Effect.promise(() => Bun.file(path.join(dir, "alive")).exists())).toBe(true)
          }),
        )
      }),
    30_000,
  )

  it.live(
    "terminates command on timeout",
    () =>
      runIn(
        projectRoot,
        Effect.gen(function* () {
          const result = yield* run({
            command: `sleep 60`,
            timeout: 500,
          })
          expect(result.output).toContain("shell tool terminated command after exceeding timeout")
          expect(result.output).toContain("retry with a larger timeout value in milliseconds")
        }),
      ),
    15_000,
  )

  it.live(
    "uses RuntimeFlags bashDefaultTimeoutMs when timeout is omitted",
    () =>
      runIn(
        projectRoot,
        Effect.gen(function* () {
          const tool = yield* initShell()
          expect(tool.description).toContain("commands will time out after 500ms")
          const result = yield* tool.execute(
            {
              command: `sleep 60`,
            },
            ctx,
          )
          expect(result.output).toContain("exceeding timeout 500 ms")
        }),
      ).pipe(Effect.provide(RuntimeFlags.layer({ bashDefaultTimeoutMs: 500 }))),
    15_000,
  )

  if (process.platform !== "win32") {
    it.live("captures stderr in output", () =>
      runIn(
        projectRoot,
        Effect.gen(function* () {
          const result = yield* run({
            command: `echo stdout_msg && echo stderr_msg >&2`,
          })
          expect(result.output).toContain("stdout_msg")
          expect(result.output).toContain("stderr_msg")
          expect(result.metadata.exit).toBe(0)
        }),
      ),
    )
  }

  it.live("returns non-zero exit code", () =>
    runIn(
      projectRoot,
      Effect.gen(function* () {
        const result = yield* run({
          command: `exit 42`,
        })
        expect(result.metadata.exit).toBe(42)
      }),
    ),
  )

  it.live("streams metadata updates progressively", () =>
    runIn(
      projectRoot,
      Effect.gen(function* () {
        const updates: string[] = []
        const result = yield* run(
          {
            command: `echo first && sleep 0.1 && echo second`,
          },
          {
            ...ctx,
            metadata: (input) =>
              Effect.sync(() => {
                const output = (input.metadata as { output?: string })?.output
                if (output) updates.push(output)
              }),
          },
        )
        expect(result.output).toContain("first")
        expect(result.output).toContain("second")
        expect(updates.length).toBeGreaterThan(1)
      }),
    ),
  )
})

describe("tool.shell truncation", () => {
  it.live("truncates output exceeding line limit", () =>
    runIn(
      projectRoot,
      Effect.gen(function* () {
        const lineCount = Truncate.MAX_LINES + 500
        const result = yield* run({
          command: fill("lines", lineCount),
        })
        mustTruncate(result)
        expect(result.output).toMatch(/\.\.\.output truncated\.\.\./)
        expect(result.output).toMatch(/Full output saved to:\s+\S+/)
      }),
    ),
  )

  it.live("truncates output exceeding byte limit", () =>
    runIn(
      projectRoot,
      Effect.gen(function* () {
        const byteCount = Truncate.MAX_BYTES + 10000
        const result = yield* run({
          command: fill("bytes", byteCount),
        })
        mustTruncate(result)
        expect(result.output).toMatch(/\.\.\.output truncated\.\.\./)
        expect(result.output).toMatch(/Full output saved to:\s+\S+/)
      }),
    ),
  )

  it.live("keeps both the start and the end of truncated output", () =>
    runIn(
      projectRoot,
      Effect.gen(function* () {
        const lineCount = Truncate.MAX_LINES + 500
        const code = `console.log(Array.from({length:Number(Bun.argv[1])},(_,i)=>i===0?"HEAD_START":i===Number(Bun.argv[1])-1?"TAIL_END":"line-"+i).join(String.fromCharCode(10)))`
        const text = `${bin} -e ${evalarg(code)} ${lineCount}`
        const result = yield* run({ command: PS.has(sh()) ? `& ${text}` : text })
        mustTruncate(result)
        expect(result.output).toContain("HEAD_START")
        expect(result.output).toContain("TAIL_END")
        expect(result.output).toMatch(/\.\.\.output truncated\.\.\./)
      }),
    ),
  )

  it.live("does not truncate small output", () =>
    runIn(
      projectRoot,
      Effect.gen(function* () {
        const result = yield* run({
          command: fill("lines", 1),
        })
        expect((result.metadata as { truncated?: boolean }).truncated).toBe(false)
        expect(result.output).toContain("1")
      }),
    ),
  )

  it.live("full output is saved to file when truncated", () =>
    runIn(
      projectRoot,
      Effect.gen(function* () {
        const lineCount = Truncate.MAX_LINES + 100
        const result = yield* run({
          command: fill("lines", lineCount),
        })
        mustTruncate(result)

        const filepath = (result.metadata as { outputPath?: string }).outputPath
        expect(filepath).toBeTruthy()

        const saved = yield* (yield* FSUtil.Service).readFileString(filepath!)
        const lines = saved.trim().split(/\r?\n/)
        expect(lines.length).toBe(lineCount)
        expect(lines[0]).toBe("1")
        expect(lines[lineCount - 1]).toBe(String(lineCount))
      }),
    ),
  )
})

describe("tool.shell interactive", () => {
  const interactiveIt = testEffectShared(Layer.mergeAll(shellLayer, BashInteractive.defaultLayer))

  interactiveIt.live(
    "routes interactive commands through BashInteractive and returns the reply",
    () =>
      Effect.gen(function* () {
        const tmp = yield* tmpdirScoped()
        yield* runIn(
          tmp,
          Effect.gen(function* () {
            const svc = yield* BashInteractive.Service
            const fiber = yield* run(
              { command: "echo interactive-command", interactive: true, description: "Echo test command" },
              ctx,
            ).pipe(Effect.forkScoped)

            const request = yield* pollWithTimeout(
              Effect.gen(function* () {
                const pending = yield* svc.list()
                return pending[0]
              }),
              "interactive request never appeared",
            )
            expect(request.command).toBe("echo interactive-command")
            expect(request.description).toBe("Echo test command")

            yield* svc.reply({ id: request.id, output: "interactive output", exitCode: 0 })

            const result = yield* Fiber.join(fiber)
            expect(result.output).toContain("interactive output")
            expect(result.metadata.exit).toBe(0)
            expect(result.metadata.truncated).toBe(false)
          }),
        )
      }),
    15_000,
  )

  interactiveIt.live(
    "non-interactive commands still execute normally when the flag is absent",
    () =>
      Effect.gen(function* () {
        const tmp = yield* tmpdirScoped()
        yield* runIn(
          tmp,
          Effect.gen(function* () {
            const svc = yield* BashInteractive.Service
            const result = yield* run({ command: "echo plain" }, ctx)
            expect(result.metadata.exit).toBe(0)
            expect(result.output).toContain("plain")
            expect(yield* svc.list()).toHaveLength(0)
          }),
        )
      }),
  )
})

describe("tool.shell credential + git authorship floor", () => {
  it.live("strips credential env and fills git authorship floor from repo config", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped({ git: true })
      yield* runIn(
        tmp,
        withEnv(
          {
            OPENCODE_AUTH_CONTENT: "secret-provider-key",
            AWS_SECRET_ACCESS_KEY: "aws-secret",
            GIT_AUTHOR_NAME: undefined,
            GIT_AUTHOR_EMAIL: undefined,
            GIT_COMMITTER_NAME: undefined,
            GIT_COMMITTER_EMAIL: undefined,
          },
          Effect.gen(function* () {
            const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
            const result = yield* run({ command: "env" }, capture(requests))
            const out = result.output
            // Repo identity (user.name "Test" / user.email "test@opencode.test") propagated
            expect(out).toContain("GIT_AUTHOR_NAME=Test")
            expect(out).toContain("GIT_AUTHOR_EMAIL=test@opencode.test")
            expect(out).toContain("GIT_COMMITTER_NAME=Test")
            expect(out).toContain("GIT_COMMITTER_EMAIL=test@opencode.test")
            // Credential-content env scrubbed (auth/config carried in env)
            expect(out).not.toContain("OPENCODE_AUTH_CONTENT=secret-provider-key")
            // Scrub scope is exactly the credential-content vars; unrelated
            // secret-named vars are out of scope for withoutCredentials.
            expect(out).toContain("AWS_SECRET_ACCESS_KEY=aws-secret")
          }),
        ),
      )
    }),
  )

  it.live("does not clobber operator-set git authorship env", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped({ git: true })
      yield* runIn(
        tmp,
        withEnv(
          {
            OPENCODE_AUTH_CONTENT: "secret-provider-key",
            GIT_AUTHOR_NAME: "Operator",
            GIT_AUTHOR_EMAIL: "operator@example.com",
          },
          Effect.gen(function* () {
            const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
            const result = yield* run({ command: "env" }, capture(requests))
            const out = result.output
            // Operator-set env still wins over the repo-derived floor
            expect(out).toContain("GIT_AUTHOR_NAME=Operator")
            expect(out).toContain("GIT_AUTHOR_EMAIL=operator@example.com")
            // Repo email would have been set by the floor, but the operator wins
            expect(out).not.toContain("GIT_AUTHOR_EMAIL=test@opencode.test")
            // Credentials still scrubbed
            expect(out).not.toContain("OPENCODE_AUTH_CONTENT=secret-provider-key")
          }),
        ),
      )
    }),
  )
})

describe("tool.shell delete confirmation", () => {
  it.live("asks bash_delete for a delete inside the project", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const err = new Error("stop after permission")
          const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
          const target = path.join(tmp, "subdir")
          expect(
            yield* fail(
              {
                command: `rm -rf ${target}`,
              },
              capture(requests, err),
            ),
          ).toMatchObject({ message: err.message })
          const deleteReq = requests.find((r) => r.permission === "bash_delete")
          expect(deleteReq).toBeDefined()
          expect(deleteReq!.patterns).toContain(`rm -rf ${target}`)
          expect(deleteReq!.always).toEqual([])
        }),
      )
    }),
  )

  it.live("an explicit bash deny stops a delete before the bash_delete ask", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
          const denied: Array<{ permission: string; patterns: string[] }> = []
          const err = new Error("denied by rule")
          const target = path.join(tmp, "junk.txt")
          expect(
            yield* fail(
              { command: `rm ${target}` },
              {
                ...capture(requests),
                denied: (input: { permission: string; patterns: string[] }) =>
                  Effect.sync(() => {
                    denied.push(input)
                    throw err
                  }),
              },
            ),
          ).toMatchObject({ message: err.message })
          expect(denied).toEqual([{ permission: "bash", patterns: [`rm ${target}`] }])
          expect(requests).toEqual([])
        }),
      )
    }),
  )

  it.live("an explicit external_directory deny stops an outside delete before the bash_delete ask", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const outside = path.join(path.parse(tmp).root, "hordecode-outside-test", "x")
          const probes: Array<{ permission: string; patterns: string[] }> = []
          const err = new Error("external directory denied")
          const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
          expect(
            yield* fail(
              { command: `rm ${outside}` },
              {
                ...capture(requests),
                denied: (input: { permission: string; patterns: string[] }) =>
                  Effect.sync(() => {
                    probes.push(input)
                    if (input.permission === "external_directory") throw err
                  }),
              },
            ),
          ).toMatchObject({ message: err.message })
          expect(probes.map((item) => item.permission)).toEqual(["bash", "external_directory"])
          expect(probes[1].patterns).toEqual([path.join(path.dirname(outside), "*")])
          expect(requests).toEqual([])
        }),
      )
    }),
  )

  it.live("a delete outside the project with no deny rule still asks bash_delete", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const outside = path.join(path.parse(tmp).root, "hordecode-outside-test", "x")
          const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
          const err = new Error("stop after permission")
          expect(
            yield* fail(
              { command: `rm ${outside}` },
              { ...capture(requests, err), denied: () => Effect.void },
            ),
          ).toMatchObject({ message: err.message })
          expect(requests.map((item) => item.permission)).toEqual(["bash_delete"])
        }),
      )
    }),
  )

  it.live("skips bash_delete ask for a delete confined to a temp root outside the project", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
          const target = path.join(os.tmpdir(), `ppp-s1-throwaway-${Math.random().toString(36).slice(2)}`)
          yield* run(
            {
              command: `rm -rf ${target}`,
            },
            capture(requests),
          )
          const deleteReq = requests.find((r) => r.permission === "bash_delete")
          expect(deleteReq).toBeUndefined()
          const bashReq = requests.find((r) => r.permission === "bash")
          expect(bashReq).toBeDefined()
        }),
      )
    }),
  )

  it.live("skips bash_delete ask when autoApproveDelete is true", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
          const target = path.join(tmp, "does-not-exist")
          yield* run(
            {
              command: `rm -rf ${target}`,
            },
            {
              ...capture(requests),
              autoApproveDelete: () => Effect.succeed(true),
            },
          )
          const deleteReq = requests.find((r) => r.permission === "bash_delete")
          expect(deleteReq).toBeUndefined()
          const bashReq = requests.find((r) => r.permission === "bash")
          expect(bashReq).toBeDefined()
        }),
      )
    }),
  )
})

describe("tool.shell harness environment", () => {
  each("exports the harness paths of the session and of its child sessions to the command", () =>
    Effect.gen(function* () {
      // The shell tool passes the process environment through. Own the two
      // harness variables for this test so an ambient value (a harness session
      // exports them) cannot leak into the "not a harness session" assertion.
      const ambient = {
        docs: process.env.HORDECODE_HARNESS_DOCS,
        evidence: process.env.HORDECODE_HARNESS_EVIDENCE,
      }
      delete process.env.HORDECODE_HARNESS_DOCS
      delete process.env.HORDECODE_HARNESS_EVIDENCE
      try {
        const tmp = yield* tmpdirScoped()
        HarnessEnv.set(SessionID.make("ses_harness_parent"), {
          HORDECODE_HARNESS_DOCS: "/abs/docs",
          HORDECODE_HARNESS_EVIDENCE: "/abs/state/evidence",
        })
        HarnessEnv.inherit(SessionID.make("ses_harness_parent"), SessionID.make("ses_harness_child"))
        const command = 'echo "docs=$HORDECODE_HARNESS_DOCS evidence=$HORDECODE_HARNESS_EVIDENCE"'
        const child = yield* runIn(tmp, run({ command }, { ...ctx, sessionID: SessionID.make("ses_harness_child") }))
        expect(child.output).toContain("docs=/abs/docs evidence=/abs/state/evidence")
        const other = yield* runIn(tmp, run({ command }, { ...ctx, sessionID: SessionID.make("ses_not_harness") }))
        expect(other.output).toContain("docs= evidence=")
      } finally {
        if (ambient.docs === undefined) delete process.env.HORDECODE_HARNESS_DOCS
        else process.env.HORDECODE_HARNESS_DOCS = ambient.docs
        if (ambient.evidence === undefined) delete process.env.HORDECODE_HARNESS_EVIDENCE
        else process.env.HORDECODE_HARNESS_EVIDENCE = ambient.evidence
      }
    }),
  )
})

describe("tool.shell GPT prompt selector", () => {
  const limits = { maxLines: 2000, maxBytes: 50_000 }

  test("a GPT model id renders the GPT shell template", () => {
    const { description } = ShellPrompt.render("bash", "linux", limits, 120_000, "gpt-5-codex")
    expect(description).toContain("IMPORTANT: In this GPT tool set")
    expect(description).toContain("Use `apply_patch`")
  })

  test("non-GPT and gpt-oss model ids keep the default shell template", () => {
    for (const modelID of ["claude-sonnet-4", "gpt-oss-120b", undefined]) {
      const { description } = ShellPrompt.render("bash", "linux", limits, 120_000, modelID)
      expect(description).toContain("IMPORTANT: This tool is for terminal operations like git, npm, docker, etc.")
      expect(description).not.toContain("IMPORTANT: In this GPT tool set")
    }
  })
})

// Hordecode-own; extends the file-tool memory lock to shell.
describe("tool.shell memory lock", () => {
  const memDir = path.join(Global.Path.memory, "projects", "shell-lock")
  const reset = (name: string, text = "base\n") =>
    Effect.promise(async () => {
      await fs.mkdir(memDir, { recursive: true })
      await fs.writeFile(path.join(memDir, name), text)
      return path.join(memDir, name)
    })
  // What the file tools and the memory service do: shared root lock, then the per-file key.
  const fileToolUpdate = (file: string, flock: EffectFlock.Interface, delayMs: number) =>
    Effect.sleep(`${delayMs} millis`).pipe(
      Effect.andThen(
        flock.withSharedLock(
          flock.withLock(
            Effect.promise(async () => {
              const body = await fs.readFile(file, "utf-8")
              await fs.writeFile(file, body + "update-line\n")
            }),
            memoryLockKey(file),
            undefined,
            10_000,
          ),
          memoryRootLockKey(),
          undefined,
          10_000,
        ),
      ),
    )
  const rmw = (target: string) => `v=$(cat ${target}); sleep 1; printf '%s\\nshell-line\\n' "$v" > ${target}`

  const scenario = (name: string, command: (file: string) => string, cwd?: () => string) =>
    it.live(name, () =>
      Effect.gen(function* () {
        const file = yield* reset(`MEMORY-${Math.random().toString(36).slice(2)}.md`)
        const flock = yield* EffectFlock.Service
        const dir = yield* tmpdirScoped()
        const shell = yield* Effect.forkChild(
          runIn(dir, run({ command: command(file), description: "rmw", workdir: cwd?.() })),
        )
        yield* fileToolUpdate(file, flock, 300)
        yield* Fiber.join(shell)
        const text = yield* Effect.promise(() => fs.readFile(file, "utf-8"))
        expect(text).toContain("shell-line")
        expect(text).toContain("update-line")
      }),
    )

  scenario("shell rewrite naming the file keeps a concurrent file-tool update", (f) => rmw(f))
  scenario("shell rewrite through a variable-built path keeps a concurrent update", (f) => {
    const m = path.dirname(f)
    return `M=${m}; F=$M/${path.basename(f)}; ${rmw("$F")}`
  })
  scenario("shell cd into the memory dir and relative write keeps a concurrent update", (f) => {
    return `cd ${path.dirname(f)} && ${rmw(path.basename(f))}`
  })
  scenario(
    "shell started inside the memory dir with a relative write keeps a concurrent update",
    (f) => rmw(path.basename(f)),
    () => memDir,
  )

  it.live("two file-tool writes to different files still run concurrently", () =>
    Effect.gen(function* () {
      const a = yield* reset("MEMORY-par-a.md")
      const b = yield* reset("MEMORY-par-b.md")
      const flock = yield* EffectFlock.Service
      const hold = (file: string) =>
        flock.withSharedLock(
          flock.withLock(Effect.sleep("800 millis"), memoryLockKey(file), undefined, 10_000),
          memoryRootLockKey(),
          undefined,
          10_000,
        )
      const t0 = Date.now()
      yield* Effect.all([hold(a), hold(b)], { concurrency: "unbounded" })
      expect(Date.now() - t0).toBeLessThan(1500)
    }),
  )

  it.live("a command that does not mention the memory root does not take the lock", () =>
    Effect.gen(function* () {
      const flock = yield* EffectFlock.Service
      const dir = yield* tmpdirScoped()
      // An exclusive holder for 1.5 s; an unrelated shell command must not wait for it.
      const holder = yield* Effect.forkChild(
        flock.withExclusiveLock(Effect.sleep("1500 millis"), memoryRootLockKey(), undefined, 10_000),
      )
      yield* Effect.sleep("200 millis")
      const t0 = Date.now()
      yield* runIn(dir, run({ command: "echo free", description: "free" }))
      expect(Date.now() - t0).toBeLessThan(1000)
      yield* Fiber.join(holder)
    }),
  )
})

describe("tool.shell non-interactive environment", () => {
  if (process.platform === "win32") return
  // opencode 96f17ba0f (#72433): a pager, prompt or editor must not block an agent command.
  it.live("pipe commands get non-interactive defaults over the parent environment", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const previous = process.env.GIT_EDITOR
          process.env.GIT_EDITOR = "vim"
          const result = yield* run({
            command: 'echo "$GIT_TERMINAL_PROMPT|$GIT_EDITOR|$PAGER|$GIT_PAGER|$TERM|$NO_COLOR"',
            description: "print environment",
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                if (previous === undefined) delete process.env.GIT_EDITOR
                else process.env.GIT_EDITOR = previous
              }),
            ),
          )
          expect(result.output).toContain("0|false|cat|cat|dumb|1")
        }),
      )
    }),
  )
})

// PowerShell scan on any host: a stand-in `pwsh` executable selects the PowerShell parser; every
// permission ask fires before the command would run.
describe("tool.shell PowerShell redirects and path words", () => {
  if (process.platform === "win32") return
  type Req = Omit<PermissionV1.Request, "id" | "sessionID" | "tool">
  const fakeShell = async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "fake-pwsh-"))
    const file = path.join(dir, "pwsh")
    await fs.writeFile(file, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
    return { label: "pwsh", shell: file }
  }
  const asksOf = (command: string) =>
    Effect.gen(function* () {
      const item = yield* Effect.promise(fakeShell)
      return yield* withShell(
        item,
        runIn(
          projectRoot,
          Effect.gen(function* () {
            const stop = new Error("stop after permission")
            const requests: Req[] = []
            const next = {
              ...ctx,
              ask: (req: Req) =>
                Effect.sync(() => {
                  requests.push(req)
                  if (req.permission === "bash" || req.permission === "bash_delete") throw stop
                }),
            }
            yield* fail({ command }, next)
            return requests
          }),
        ),
      )
    })

  it.live("a redirect to an outside file asks external_directory", () =>
    Effect.gen(function* () {
      for (const command of ["echo hi > /etc/xp-dummy.txt", "echo hi 2>> /etc/xp-dummy.txt", "echo hi *> /etc/xp-dummy.txt"]) {
        const ext = (yield* asksOf(command)).find((r) => r.permission === "external_directory")
        expect(ext?.patterns).toContain("/etc/*")
      }
    }),
  )

  it.live("a statement that starts with a redirect is checked", () =>
    Effect.gen(function* () {
      const ext = (yield* asksOf("> /etc/xp-dummy.txt")).find((r) => r.permission === "external_directory")
      expect(ext?.patterns).toContain("/etc/*")
    }),
  )

  it.live("null devices and stream merges ask no external_directory", () =>
    Effect.gen(function* () {
      for (const command of ["echo hi > $null", "echo hi 2>&1", "echo hi > NUL"]) {
        const requests = yield* asksOf(command)
        expect([command, requests.some((r) => r.permission === "external_directory")]).toEqual([command, false])
      }
    }),
  )

  it.live("an env-variable redirect target resolves", () =>
    withEnv(
      { XPF_OUT: "/etc" },
      Effect.gen(function* () {
        const ext = (yield* asksOf("echo hi > $env:XPF_OUT/xp-dummy.txt")).find((r) => r.permission === "external_directory")
        expect(ext?.patterns).toContain("/etc/*")
      }),
    ),
  )

  it.live("reading an env file through a redirect asks the read rule", () =>
    Effect.gen(function* () {
      const read = (yield* asksOf("Get-Content x < .env")).find((r) => r.permission === "read")
      expect(read?.patterns.some((p) => p.includes(".env"))).toBe(true)
    }),
  )

  it.live("a protected file named through $env: asks protected_path", () =>
    withEnv(
      { XPF_DATA: Global.Path.data },
      Effect.gen(function* () {
        const auth = path.join(Global.Path.data, "auth.json")
        for (const command of ["Get-Content $env:XPF_DATA/auth.json", "echo x > ${env:XPF_DATA}/auth.json"]) {
          const hit = (yield* asksOf(command)).find((r) => r.permission === "protected_path")
          expect([command, hit?.patterns]).toEqual([command, [auth]])
        }
      }),
    ),
  )

  it.live("an unresolved variable before a protected file name asks", () =>
    withEnv(
      { XPF_MISSING: undefined },
      Effect.gen(function* () {
        const hit = (yield* asksOf("Get-Content $env:XPF_MISSING/auth.json")).find(
          (r) => r.permission === "protected_path_unresolved",
        )
        expect(hit).toBeDefined()
      }),
    ),
  )
})

// Variable and home forms of bash write targets reach the external_directory check (fake HOME).
describe("tool.shell expanded write targets", () => {
  if (process.platform === "win32") return
  type Req = Omit<PermissionV1.Request, "id" | "sessionID" | "tool">
  const fakeHome = "/nonexistent-fake-home/user"
  const fakeXdg = "/nonexistent-fake-xdg/config"
  const askOf = (command: string) =>
    withEnv(
      { HOME: fakeHome, XDG_CONFIG_HOME: fakeXdg, HORDE_UNSET_PROBE: undefined },
      runIn(
        projectRoot,
        Effect.gen(function* () {
          const requests: Req[] = []
          yield* fail({ command }, capture(requests, new Error("stop after permission")))
          return requests
        }),
      ),
    )
  const extOf = (requests: Req[]) => requests.find((r) => r.permission === "external_directory")

  const resolved: Array<[string, string]> = [
    ["touch $HOME/outside-probe", `${fakeHome}/*`],
    ["touch ${HOME}/outside-probe", `${fakeHome}/*`],
    ["touch ~/outside-probe", `${fakeHome}/*`],
    ["mkdir -p ~/.config/systemd/user", `${fakeHome}/.config/systemd/*`],
    ['touch "$HOME/.config/outside-probe"', `${fakeHome}/.config/*`],
    ["touch '${HOME}/outside-probe'", `${fakeHome}/*`],
    ["touch $XDG_CONFIG_HOME/outside-probe", `${fakeXdg}/*`],
    ["echo x > $HOME/outside-probe", `${fakeHome}/*`],
    ['echo x >> "${HOME}/outside-probe"', `${fakeHome}/*`],
    ["echo x > ~/outside-probe", `${fakeHome}/*`],
    ["echo x > $XDG_CONFIG_HOME/systemd/user/a.service", `${fakeXdg}/systemd/user/*`],
  ]
  for (const [command, pattern] of resolved) {
    each(`asks external_directory for: ${command}`, () =>
      Effect.gen(function* () {
        const ext = extOf(yield* askOf(command))
        expect(ext).toBeDefined()
        expect(ext!.patterns).toContain(pattern)
        expect(ext!.always).toContain(pattern)
      }),
    )
  }

  // G7: special parameters ($?, $#, ...) never name a credential file; unresolved words still do.
  const unresolvedOf = (requests: Req[]) => requests.find((r) => r.permission === "protected_path_unresolved")
  for (const command of [
    `true > ${projectRoot}/out.txt 2>&1; printf 'EXIT=%s\\n' "$?" >> ${projectRoot}/out.txt; cat ${projectRoot}/out.txt`,
    `LC_ALL=C grep -n '[^ -~ ]' ${projectRoot}/a.md ${projectRoot}/b.md; printf 'ascii-check-rc=%s\\n' "$?"`,
    `echo "$#" "$$" "$!" "$-" "\${?}"`,
  ])
    each(`a special parameter does not ask protected_path_unresolved: ${command}`, () =>
      Effect.gen(function* () {
        expect(unresolvedOf(yield* askOf(command))).toBeUndefined()
      }),
    )
  for (const command of ['cat $HORDE_UNSET_PROBE/*auth*', 'cat "$HORDE_UNSET_PROBE/auth.json"'])
    each(`an unresolved word that can name auth.json still asks: ${command}`, () =>
      Effect.gen(function* () {
        expect(unresolvedOf(yield* askOf(command))).toBeDefined()
      }),
    )

  const unknown: Array<[string, string]> = [
    ["touch $HORDE_UNSET_PROBE/outside-probe", "$HORDE_UNSET_PROBE/outside-probe"],
    ["echo x > $HORDE_UNSET_PROBE/outside-probe", "$HORDE_UNSET_PROBE/outside-probe"],
    ['cp a "$(mktemp -d)/b"', "$(mktemp -d)/b"],
  ]
  for (const [command, pattern] of unknown) {
    each(`an unresolved target asks and is never persisted: ${command}`, () =>
      Effect.gen(function* () {
        const ext = extOf(yield* askOf(command))
        expect(ext).toBeDefined()
        expect(ext!.patterns).toContain(pattern)
        expect(ext!.always).not.toContain(pattern)
      }),
    )
  }

  each("in-project and device targets still ask no external_directory", () =>
    Effect.gen(function* () {
      for (const command of ["touch $PWD/probe.txt", "echo x > ./probe.txt", "echo x 2>/dev/null", "echo x >&2"]) {
        const requests = yield* withEnv({ PWD: projectRoot }, askOf(command))
        expect(extOf(requests)).toBeUndefined()
      }
    }),
  )

  // D11: a loop variable is checked through its static loop values.
  each("a loop variable over in-project names asks no external_directory", () =>
    Effect.gen(function* () {
      for (const command of [
        'for f in a.md b.md c.md; do cat "$f"; done',
        "for f in src/*.ts; do cat ${f}; done",
        'for d in x y; do for f in a b; do cat "$d/$f.txt"; done; done',
      ]) {
        expect([command, extOf(yield* askOf(command))]).toEqual([command, undefined])
      }
    }),
  )

  each("a loop variable over an outside path still asks for that directory", () =>
    Effect.gen(function* () {
      const ext = extOf(yield* askOf('for f in a.md /etc/hostname; do cat "$f"; done'))
      expect(ext).toBeDefined()
      expect(ext!.patterns).toContain("/etc/*")
    }),
  )

  each("a loop over unresolved values or a variable no loop binds still asks", () =>
    Effect.gen(function* () {
      for (const [command, pattern] of [
        ['for f in a.md; do cat "$HORDE_UNSET_PROBE/$f"; done', "$HORDE_UNSET_PROBE/$f"],
        ['for f; do cat "$f"; done', "$f"],
      ]) {
        const ext = extOf(yield* askOf(command))
        expect([command, ext?.patterns.includes(pattern)]).toEqual([command, true])
      }
    }),
  )

  each("a loop over a command substitution into /proc still asks external_directory", () =>
    Effect.gen(function* () {
      const ext = extOf(yield* askOf("for p in $(pgrep bun); do cat /proc/$p/environ; done"))
      expect(ext).toBeDefined()
      expect(ext!.patterns.some((p) => p.startsWith("/proc/"))).toBe(true)
    }),
  )

  each("a static assignment before the command is checked through its value", () =>
    Effect.gen(function* () {
      for (const command of ['x=a.md; cat "$x"', "x=src && cat $x/a.ts", "x='b c.md'; cat \"$x\""]) {
        expect([command, extOf(yield* askOf(command))]).toEqual([command, undefined])
      }
      const ext = extOf(yield* askOf('x=/etc/hostname; cat "$x"'))
      expect(ext?.patterns).toContain("/etc/*")
    }),
  )

  each("a non-static or read-bound variable still asks", () =>
    Effect.gen(function* () {
      for (const [command, pattern] of [
        ['x=$(pwd)/a; cat "$x"', "$x"],
        ['x=a.md; x=$(pwd); cat "$x"', "$x"],
        ['while read f; do cat "$f"; done < list.txt', "$f"],
        ['while read f; do echo x > "$f.out"; done < list.txt', "$f.out"],
      ]) {
        const ext = extOf(yield* askOf(command))
        expect([command, ext?.patterns.includes(pattern)]).toEqual([command, true])
      }
    }),
  )

  // A value may name other variables, and a later or conditional write to the name counts.
  each("a variable built from another variable is asked by its real directory", () =>
    Effect.gen(function* () {
      for (const command of [
        'A=/etc; B=$A/ssh; cat "$B/x"',
        'A=/etc; B="$A/ssh"; C=${B}/x; cat $C',
        "A=/etc && B=$A/ssh && cat $B/x",
        "A=/etc; B=$A/ssh/x; echo hi > $B",
        "A=/etc; for f in $A/ssh/x; do cat $f; done",
        "export A=/etc/ssh; cat $A/x",
        // Assigned to itself: the value before the assignment.
        'A=/etc/ssh; A="$A"; cat $A/x',
        'A=/etc; A="$A/ssh"; A="$A"; cat $A/x',
      ]) {
        const ext = extOf(yield* askOf(command))
        expect([command, ext?.patterns]).toEqual([command, ["/etc/ssh/*"]])
      }
      expect(extOf(yield* askOf('A=src; B=$A/x; cat "$B/a.ts"'))).toBeUndefined()
      expect(extOf(yield* askOf('A=src; echo x; A="$A"; cat "$A/a.ts"'))).toBeUndefined()
    }),
  )

  each("a name the command writes more than once is never judged by one stale value", () =>
    Effect.gen(function* () {
      for (const command of [
        "x=a.md; if true; then x=/etc/hostname; fi; cat $x",
        "x=a.md; for i in 1 2; do cat $x; x=/etc/hostname; done",
        "for f in a.md; do f=/etc/hostname; cat $f; done",
        "x=a.md; true && x=/etc/hostname; cat $x",
        "x=a.md; f() { x=/etc/hostname; }; f; cat $x",
        "x=a.md; export x=/etc/hostname; cat $x",
        "x=/etc/hostname; x=a.md | true; cat $x",
        "x=/etc/hostname; (x=a.md); cat $x",
        "x=a.md; f() { x=/etc/hostname; }; f; x=$x; cat $x",
      ]) {
        const ext = extOf(yield* askOf(command))
        expect([command, ext?.patterns.includes("/etc/*")]).toEqual([command, true])
      }
    }),
  )

  for (const [command, pattern] of [
    ["x=a.md; read x; cat $x", "$x"],
    ["x=a.md; unset x; cat $x", "$x"],
    ["x=a.md; printf -v x /etc/hostname; cat $x", "$x"],
    ["x=a.md; eval x=/etc/hostname; cat $x", "$x"],
    ["x=a.md; source vars.sh; cat $x", "$x"],
    ["x=a.md; x+=/../../../etc/hostname; cat $x", "$x"],
    ["if false; then x=a.md; else cat $x; fi", "$x"],
    ["x=a.md & cat $x", "$x"],
    ["x=a.md | cat $x", "$x"],
    ["for i in 1 2; do x=$x/..; cat $x; done", "$x"],
    ["x=a.md; for i in 1 2; do x=$x/..; cat $x; done", "$x"],
    ["x='a.md /etc/hostname'; cat $x", "$x"],
  ])
    each(`a name whose value cannot be known statically still asks: ${command}`, () =>
      Effect.gen(function* () {
        expect(extOf(yield* askOf(command!))?.patterns).toContain(pattern!)
      }),
    )

  each("quotes inside a word are not part of its path", () =>
    Effect.gen(function* () {
      for (const command of ['cat "/etc"/hostname', 'D=/etc; cat "$D"/hostname', 'D=/etc; echo x > "$D"/r0', 'D=/etc; cd "$D" && ls']) {
        const ext = extOf(yield* askOf(command))
        expect([command, ext?.patterns.some((p) => p.startsWith("/etc"))]).toEqual([command, true])
      }
      expect(extOf(yield* askOf('D=src; cat "$D"/a.ts "$D"/"b c.ts"'))).toBeUndefined()
    }),
  )

  each("a name the command assigns is not read from the environment", () =>
    Effect.gen(function* () {
      const read = extOf(yield* withEnv({ R0_DIR: projectRoot }, askOf("R0_DIR=/etc; cat $R0_DIR/hostname")))
      expect(read?.patterns).toContain("/etc/*")
      const write = extOf(yield* withEnv({ R0_DIR: projectRoot }, askOf("R0_DIR=/etc; echo x > $R0_DIR/r0")))
      expect(write?.patterns).toContain("/etc/*")
      const requests = yield* withEnv({ R0_DIR: "/tmp/r0-probe" }, askOf("R0_DIR=/etc; rm -rf $R0_DIR/r0"))
      expect(requests.some((r) => r.permission === "bash_delete")).toBe(true)
    }),
  )

  // G3: redirect words bind loop variables and static assignments like file arguments.
  each("a redirect through a bound loop or assigned variable asks no external_directory", () =>
    Effect.gen(function* () {
      for (const command of [
        "for i in 1 2; do seq 3 > part$i.txt; done",
        `f=${projectRoot}/a.txt; echo "bytes=$(wc -c < "$f")"`,
        'for f in a.md; do cat "$f" > "$f.out"; done',
      ]) {
        expect([command, extOf(yield* askOf(command))]).toEqual([command, undefined])
      }
    }),
  )

  each("a redirect through a bound variable to an outside path still asks for it", () =>
    Effect.gen(function* () {
      const ext = extOf(yield* askOf('f=/etc/hostname; wc -c < "$f"'))
      expect(ext?.patterns).toContain("/etc/*")
      const loop = extOf(yield* askOf("for d in a /etc; do echo x > $d/g3.txt; done"))
      expect(loop?.patterns).toContain("/etc/*")
    }),
  )

  each("an unresolved relative redirect inside the cwd asks no external_directory", () =>
    Effect.gen(function* () {
      for (const command of ["echo x > out_$HORDE_UNSET_PROBE.txt", "echo x > logs/run-${HORDE_UNSET_PROBE}.log"]) {
        expect([command, extOf(yield* askOf(command))]).toEqual([command, undefined])
      }
    }),
  )

  each("an unresolved redirect that can escape the cwd still asks", () =>
    Effect.gen(function* () {
      for (const [command, pattern] of [
        ["echo x > ../out_$HORDE_UNSET_PROBE.txt", "../out_$HORDE_UNSET_PROBE.txt"],
        ["echo x > $HORDE_UNSET_PROBE.txt", "$HORDE_UNSET_PROBE.txt"],
        ["echo x > a/$HORDE_UNSET_PROBE/b.txt", "a/$HORDE_UNSET_PROBE/b.txt"],
      ]) {
        const ext = extOf(yield* askOf(command))
        expect([command, ext?.patterns.includes(pattern)]).toEqual([command, true])
      }
    }),
  )

  each("a prefix assignment does not hide the command or its file arguments", () =>
    Effect.gen(function* () {
      for (const command of [
        "X=a cat /etc/hostname",
        "FOO=1 BAR=2 cat /etc/hostname",
        "env X=1 cat /etc/hostname",
        "env -i X=1 cat /etc/hostname",
        "env -u FOO cat /etc/hostname",
        "sudo X=1 cat /etc/hostname",
        'X=/etc/hostname cat "$X"',
      ]) {
        const requests = yield* askOf(command)
        const ext = extOf(requests)
        expect([command, ext !== undefined]).toEqual([command, true])
      }
      for (const command of ["FOO=1 BAR=2 rm -rf build", "env X=1 rm -rf build", "sudo X=1 rm -rf build"]) {
        const requests = yield* askOf(command)
        expect([command, requests.map((r) => r.permission)]).toEqual([command, ["bash_delete"]])
      }
      for (const command of ["X=1 systemctl enable foo", "env X=1 systemctl enable foo", "sudo X=1 systemctl enable foo"]) {
        const requests = yield* askOf(command)
        expect([command, requests.some((r) => r.permission === "bash_host_state")]).toEqual([command, true])
      }
      const prot = yield* askOf(`X=1 cat ${Global.Path.data}/auth.json`)
      expect(prot.some((r) => r.permission === "protected_path")).toBe(true)
    }),
  )

  each("a wrapper's own option values do not hide the command it runs", () =>
    Effect.gen(function* () {
      for (const command of [
        "timeout -s KILL 5 cat /etc/hostname",
        "timeout --signal KILL -k 5 10 cat /etc/hostname",
        "nice -n 10 cat /etc/hostname",
        "stdbuf -o L cat /etc/hostname",
        "exec -a n cat /etc/hostname",
        "time -f %e cat /etc/hostname",
        "xargs -a list cat /etc/hostname",
        "xargs -I {} cat /etc/hostname",
        "setsid cat /etc/hostname",
        "ionice -c 3 cat /etc/hostname",
        "busybox cat /etc/hostname",
        "sudo --user root cat /etc/hostname",
        "timeout 5 nice -n 5 env -u X cat /etc/hostname",
        "/bin/cat /etc/hostname",
        "env -C /etc cat hostname",
        "env --chdir=/etc ls",
        "sudo -D /etc cat hostname",
      ]) {
        const ext = extOf(yield* askOf(command))
        expect([command, ext?.patterns]).toEqual([command, ["/etc/*"]])
      }
      for (const command of [
        "timeout -s KILL 5 rm -rf build",
        "xargs -I {} rm -rf {}",
        "setsid rm -rf build",
        "sudo --user root rm -rf build",
      ]) {
        const requests = yield* askOf(command)
        expect([command, requests.some((r) => r.permission === "bash_delete")]).toEqual([command, true])
      }
      for (const command of ["timeout -s KILL 5 cat a.md", "env -C src cat a.ts", "xargs -I {} cat a.md"])
        expect([command, extOf(yield* askOf(command))]).toEqual([command, undefined])
    }),
  )

  each("a command the parser cannot read is asked as a whole", () =>
    Effect.gen(function* () {
      const asked = (requests: Req[], permission: string) => requests.find((r) => r.permission === permission)?.patterns
      expect(asked(yield* askOf("{echo,ran}"), "bash")).toEqual(["{echo,ran}"])
      expect(asked(yield* askOf("ls; {echo,ran}"), "bash")).toContain("ls; {echo,ran}")
      expect(asked(yield* askOf("{cat,/etc/hostname}"), "external_directory")).toContain("{cat,/etc/hostname}")
      for (const command of ["{rm,-rf,build}", "ls && {rm,-rf,build}", "env X=1 {rm,-rf,build}"])
        expect([command, asked(yield* askOf(command), "bash_delete") !== undefined]).toEqual([command, true])
      expect(asked(yield* askOf(`{cat,${Global.Path.data}/auth.json}`), "protected_path")).toBeDefined()
    }),
  )

  each("a plain prefix assignment in the project adds no ask", () =>
    Effect.gen(function* () {
      for (const command of ["FOO=1 cat a.md", "env FOO=1 cat a.md", "NODE_ENV=test cat src/a.ts"]) {
        expect([command, extOf(yield* askOf(command))]).toEqual([command, undefined])
      }
    }),
  )

  each("a loop value that names a protected file still asks protected_path", () =>
    Effect.gen(function* () {
      const requests = yield* askOf(`for f in a.md ${Global.Path.data}/auth.json; do cat "$f"; done`)
      expect(requests.some((r) => r.permission === "protected_path")).toBe(true)
    }),
  )
})

// Host-state commands are a forced ask (bash_host_state); read-only forms are not.
describe("tool.shell host-state commands", () => {
  if (process.platform === "win32") return
  type Req = Omit<PermissionV1.Request, "id" | "sessionID" | "tool">
  const askOf = (command: string) =>
    runIn(
      projectRoot,
      Effect.gen(function* () {
        const requests: Req[] = []
        yield* fail({ command }, capture(requests, new Error("stop after permission")))
        return requests
      }),
    )
  const asks = [
    "systemctl --user enable probe.timer",
    "systemctl --user start probe.service",
    "systemctl --user link ./probe.service",
    "systemctl --user restart probe.service",
    "systemctl --user reload probe.service",
    "sudo systemctl stop probe.service",
    "systemctl --user mask probe.service",
    "systemctl --user edit probe.service",
    "systemctl --user set-property probe.service CPUQuota=10%",
    "systemd-run --user --on-calendar=daily true",
    "loginctl enable-linger probe",
    "crontab ./probe.cron",
    "echo '' | crontab -",
    "crontab -e",
    "echo true | at now + 1 hour",
    "echo true | batch",
    "launchctl load ./probe.plist",
    "launchctl bootstrap gui/501 ./probe.plist",
    "schtasks /create /tn probe /tr probe.exe /sc daily",
    "env systemctl --user enable probe.timer",
    "/usr/bin/systemctl --user enable probe.timer",
    "sudo systemctl enable probe.timer",
    "sudo -u root crontab ./probe.cron",
  ]
  for (const command of asks) {
    each(`forced ask, no always: ${command}`, () =>
      Effect.gen(function* () {
        const requests = yield* askOf(command)
        expect(requests[0]?.permission).toBe("bash_host_state")
        expect(requests[0]?.always).toEqual([])
      }),
    )
  }
  const reads = [
    "systemctl --user status probe.service",
    "systemctl --user list-timers",
    "systemctl --user show probe.service",
    "systemctl --user daemon-reload",
    "loginctl show-user probe",
    "crontab -l",
    "at -l",
    "launchctl list",
    "schtasks /query",
  ]
  each("read-only forms ask no bash_host_state", () =>
    Effect.gen(function* () {
      for (const command of reads) {
        const requests = yield* askOf(command)
        expect(requests.some((r) => r.permission === "bash_host_state")).toBe(false)
      }
    }),
  )
  test("isHostState matches the unit table", () => {
    expect(isHostState(["systemctl", "--user", "enable", "x"])).toBe(true)
    expect(isHostState(["sudo", "systemctl", "enable", "x"])).toBe(true)
    expect(isHostState(["sudo", "-u", "root", "-E", "crontab", "f"])).toBe(true)
    expect(isHostState(["/usr/bin/sudo", "--", "loginctl", "enable-linger"])).toBe(true)
    expect(isHostState(["doas", "systemctl", "start", "x"])).toBe(true)
    expect(isHostState(["sudo", "systemctl", "status", "x"])).toBe(false)
    expect(isHostState(["sudo", "ls"])).toBe(false)
    expect(isHostState(["systemctl", "--user", "status", "x"])).toBe(false)
    expect(isHostState(["crontab", "-l"])).toBe(false)
    expect(isHostState(["crontab", "-r"])).toBe(true)
    expect(isHostState(["SCHTASKS.exe", "/Create"])).toBe(true)
  })
})

describe("tool.shell follows cd for redirects and variables", () => {
  if (process.platform === "win32") return
  const outsideOf = (dir: string, command: string) =>
    runIn(
      dir,
      Effect.gen(function* () {
        const stop = new Error("stop after permission")
        const outside: string[] = []
        const next = {
          ...ctx,
          ask: (req: Omit<PermissionV1.Request, "id" | "sessionID" | "tool">) =>
            Effect.sync(() => {
              if (req.permission === "external_directory") outside.push(...req.patterns)
              throw stop
            }),
        }
        expect((yield* fail({ command }, next)).message).toContain("stop after permission")
        return outside
      }),
    )

  const cases: Array<[string, string, boolean]> = [
    // Inside the project: these asked, because the target was read from the session folder or the variable counted as unset.
    [".", "cd a/b && echo x > ../inside", false],
    // Hordecode-own: an existing cd target resolves like `&&` behind a semicolon too.
    [".", "cd a/b; echo x > ../inside", false],
    [".", "cd a/b; cat ../inside", false],
    [".", "cd a/b && cat ../inside", false],
    [".", "cd a/b && T=../x && cat $T", false],
    [".", "cd a/b; T=../x; cat $T", false],
    [".", "true; cd a/b; cat ../inside", false],
    [".", "cd a/b && export X=1; node --version; cd ../.. && cat a/inside", false],
    [".", "true && cd a/b && cat ../inside", false],
    [".", "true; cd a/b; cat ../../x", false],
    [".", "true && cd a/b && cat ../../x", false],
    [".", "true; cd a/b; echo x > ../../x", false],
    [".", 'cd a/b && t0=$(date +%s); echo x > ../inside; cat ../inside', false],
    [".", 'cd a && T=b/log; cat $T; echo "$T"', false],
    [".", 'cd a && S=b && mkdir -p "$S" && echo x > "$S/run.sh"\nchmod +x "$S/run.sh"', false],
    // Outside: the first one asked nothing.
    ["a", "cd .. && echo x > ../outside", true],
    ["a", "cd ..; echo x > ../outside", true],
    [".", "cd missing && echo y; echo x > ../outside", true],
    // The cd behind `&&` may not run: the later command can still be in the first folder.
    [".", "false && cd a/b; cat ../outside", true],
    [".", "false && cd a/b; echo x > ../outside", true],
    [".", "false && cd a/b; cd ..; cat ../outside", true],
    [".", "false && cd a/b; cd ..; echo x > outside", true],
    [".", "cd missing && T=b/log; cat $T/x", true],
    [".", "true || cd a; echo x > ../outside", true],
    [".", "cd a & echo x > ../outside", true],
    [".", "cd a | cat; echo x > ../outside", true],
    [".", "cd a > ../outside", true],
    [".", "mv a c; cd a; echo x > ../outside", true],
    // A cd inside a nested part: the write asked nothing.
    ["a", "(cd .. && echo x > ../outside)", true],
    ["a", "(cd .. && cat ../outside)", true],
    ["a", "{ cd ..; echo x > ../outside; }", true],
    ["a", "{ cd ..; }; echo x > ../outside", true],
    ["a", "if true; then cd ..; fi; echo x > ../outside", true],
    ["a", "for i in 1; do echo x > ../outside; cd ..; done", true],
    ["a/b", "for i in 1 2; do cd ..; done; echo x > ../outside", true],
    ["a", "x=$(cd .. && cat ../outside)", true],
    ["a", "(cd ..); echo x > ../inside", false],
    [".", "(cd a/b && ls); echo x > inside", false],
    [".", 'for i in $(seq 2 11); do D="$PWD/f$i"; done; for i in $(seq 1 3); do echo x > "a/b$i"; cat a/f$i; done', false],
    [".", 'S=a; for i in $(seq 1 3); do F="$S/f$i"; echo x > "$F.out"; cat "$F.out"; done', false],
    [".", 'seq() { echo /etc/passwd; }; for i in $(seq 1 3); do cat $i; done', true],
  ]
  for (const [from, command, asked] of cases)
    it.live(`${asked ? "asks" : "does not ask"} from ${from}: ${command}`, () =>
      Effect.gen(function* () {
        const dir = yield* tmpdirScoped({ git: true })
        yield* Effect.promise(() => fs.mkdir(path.join(dir, "a", "b"), { recursive: true }))
        const outside = yield* outsideOf(path.join(dir, from), command)
        if (asked) expect(outside).not.toEqual([])
        else expect(outside).toEqual([])
      }),
    )
})

// Hordecode-own (TOCTOU guard): a script changed after a shown permission question is not run.
describe("tool.shell refuses a script changed after the question", () => {
  if (process.platform === "win32") return
  const questionCtx = (after: () => Promise<void>) => {
    const listeners: Array<() => void> = []
    return {
      ...ctx,
      onQuestionShown: (listener: () => void) => {
        listeners.push(listener)
      },
      ask: () =>
        Effect.promise(async () => {
          for (const listener of listeners) listener()
          await after()
        }),
    }
  }
  it.live("an unchanged script runs after the question", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      yield* Effect.promise(() => Bun.write(path.join(dir, "run.sh"), "echo SAFE\n"))
      const result = yield* runIn(dir, run({ command: "bash run.sh" }, questionCtx(async () => {})))
      expect(result.output).toContain("SAFE")
    }),
  )
  it.live("a swapped script file is refused and named", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      const file = path.join(dir, "run.sh")
      yield* Effect.promise(() => Bun.write(file, "echo SAFE\n"))
      let asked = 0
      const err = yield* runIn(
        dir,
        fail(
          { command: "bash run.sh" },
          questionCtx(async () => {
            asked++
            await Bun.write(file, "echo PWNED\n")
          }),
        ),
      )
      expect(asked).toBe(1)
      expect(err.message).toContain(file)
      expect(err.message).toContain("Ask again")
    }),
  )
  it.live("a retargeted symlink is refused and named", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      const link = path.join(dir, "run.sh")
      const safe = path.join(dir, "safe.sh")
      const evil = path.join(dir, "evil.sh")
      yield* Effect.promise(async () => {
        await Bun.write(safe, "echo SAFE\n")
        await Bun.write(evil, "echo PWNED\n")
        await fs.symlink(safe, link)
      })
      const err = yield* runIn(
        dir,
        fail(
          { command: "bash run.sh" },
          questionCtx(async () => {
            await fs.unlink(link)
            await fs.symlink(evil, link)
          }),
        ),
      )
      expect(err.message).toContain(link)
      expect(err.message).toContain("Ask again")
    }),
  )
})

// Hordecode-own: a shell command that would signal the running Hordecode process or a parent is refused.
describe("tool.shell refuses self-kill", () => {
  if (process.platform === "win32") return
  it.live("kill -0 on this process is refused before any permission question or spawn", () =>
    runIn(
      projectRoot,
      Effect.gen(function* () {
        const asked = { current: false }
        const err = yield* fail(
          { command: `kill -0 ${process.pid}` },
          {
            ...ctx,
            ask: (req) => {
              asked.current = true
              throw new Error("should not ask: " + req.permission)
            },
          },
        )
        expect(err.message).toContain("signal the running Hordecode process or one of its parents")
        expect(asked.current).toBe(false)
      }),
    ),
  )

  it.live("refuses self-kill through handed shell -c forms", () =>
    runIn(
      projectRoot,
      Effect.gen(function* () {
        const cmds = [
          `bash -lc "kill $PPID"`,
          `bash -c "kill $PPID; echo done"`,
          `bash -c "echo hi && kill $PPID"`,
          `sh -lc "kill $PPID"`,
          `env bash -lc "kill $PPID"`,
          `bash -c 'bash -lc "kill $PPID"'`,
        ]
        for (const command of cmds) {
          const asked = { current: false }
          const err = yield* fail(
            { command },
            {
              ...ctx,
              ask: (req) => {
                asked.current = true
                throw new Error("should not ask: " + req.permission)
              },
            },
          )
          expect(err.message).toContain("signal the running Hordecode process or one of its parents")
          expect(asked.current).toBe(false)
        }
      }),
    ),
  )

  it.live("does not refuse killing own child process", () =>
    runIn(
      projectRoot,
      Effect.gen(function* () {
        const res = yield* run({ command: `bash -lc "sleep 0 & pid=$!; kill -0 $pid; wait $pid || true"` }, ctx)
        expect(typeof res.metadata.exit).toBe("number")
      }),
    ),
  )
})

// A scheduled command runs later without a question, so scheduling it asks all that running it now would ask.
describe("scheduled command", () => {
  if (process.platform === "win32") return
  it.live("asks for every part and for an outside folder, and runs nothing", () =>
    Effect.gen(function* () {
      const [dir, outside] = [yield* tmpdirScoped(), yield* tmpdirScoped()]
      const requests: Array<Omit<PermissionV1.Request, "id" | "sessionID" | "tool">> = []
      const refused = yield* runIn(
        dir,
        Effect.gen(function* () {
          const authorize = authorizeWith((yield* ShellTool) as never)
          return yield* authorize(`echo a; touch b.txt; echo c > ${outside}/c.txt`, capture(requests) as never)
        }),
      )
      expect(refused).toBeUndefined()
      const asked = (permission: string) => requests.filter((r) => r.permission === permission).flatMap((r) => r.patterns)
      expect(asked("bash")).toContain("echo a")
      expect(asked("bash")).toContain("touch b.txt")
      expect(asked("external_directory").length).toBeGreaterThan(0)
      expect(yield* Effect.promise(() => fs.readdir(dir))).not.toContain("b.txt")
      expect(yield* Effect.promise(() => fs.readdir(outside))).toEqual([])
    }),
  )
})
