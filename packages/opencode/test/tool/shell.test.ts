import { HarnessEnv } from "@opencode-ai/core/session/harness-env"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { $ } from "bun"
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
import { ShellTool } from "../../src/tool/shell"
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

  // Field case (reports/0.1.6/FIELD-LOG.md:32-34): from the project root, a chained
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

const currentBranch = async (dir: string) =>
  (await $`git rev-parse --abbrev-ref HEAD`.cwd(dir).quiet().text()).trim()

const commitFile = async (dir: string, file: string, body: string, message: string) => {
  await fs.writeFile(path.join(dir, file), body)
  await $`git add ${file}`.cwd(dir).quiet()
  await $`git commit -m ${message}`.cwd(dir).quiet()
}

// A real divergence: `other` and the checked-out branch each rewrite file.txt.
const prepareConflict = async (dir: string) => {
  const branch = await currentBranch(dir)
  await commitFile(dir, "file.txt", "base\n", "base")
  await $`git checkout -b other`.cwd(dir).quiet()
  await commitFile(dir, "file.txt", "other\n", "other")
  await $`git checkout ${branch}`.cwd(dir).quiet()
  await commitFile(dir, "file.txt", "main\n", "main")
}

// A clean divergence: `other` only adds a file the base never touched.
const prepareClean = async (dir: string) => {
  const branch = await currentBranch(dir)
  await commitFile(dir, "base.txt", "base\n", "base")
  await $`git checkout -b other`.cwd(dir).quiet()
  await commitFile(dir, "other.txt", "other\n", "other")
  await $`git checkout ${branch}`.cwd(dir).quiet()
}

describe("tool.shell merge conflict ownership notice", () => {
  it.live("appends the ownership notice on a real conflicted merge without changing exit", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped({ git: true })
      yield* Effect.promise(() => prepareConflict(tmp))
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const result = yield* run({ command: "git merge other" })
          // Git's own exit survives; the notice only appends to output.
          expect(result.metadata.exit).toBe(1)
          expect(result.output).toContain("CONFLICT")
          expect(result.output).toContain("THE CONFLICT MAY NOT BE YOURS TO RESOLVE")
          expect(result.output).toContain("git merge --abort")
          expect(result.output).toContain("`other`")
        }),
      )
    }),
  )

  it.live("appends nothing on a clean merge", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped({ git: true })
      yield* Effect.promise(() => prepareClean(tmp))
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const result = yield* run({ command: "git merge --no-edit other" })
          expect(result.metadata.exit).toBe(0)
          expect(result.output).not.toContain("THE CONFLICT MAY NOT BE YOURS TO RESOLVE")
        }),
      )
    }),
  )

  it.live("appends nothing when the output merely prints CONFLICT", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped({ git: true })
      yield* runIn(
        tmp,
        Effect.gen(function* () {
          const result = yield* run({ command: "echo CONFLICT" })
          expect(result.metadata.exit).toBe(0)
          expect(result.output).toContain("CONFLICT")
          expect(result.output).not.toContain("THE CONFLICT MAY NOT BE YOURS TO RESOLVE")
        }),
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
