// Subprocess integration tests for `opencode serve`. Spawns the real CLI in
// headless mode and exercises it over HTTP — this is the only test tier that
// catches bugs spanning argv → server boot → routing → instance loading.
//
// `serve` is long-lived: the harness returns a handle (url/port/kill/exited)
// and kills the process when the test scope closes. The OS-assigned port is
// parsed off the "listening on http://..." line.
import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { HttpClient, HttpClientRequest } from "effect/unstable/http"
import path from "node:path"
import { cliIt, TEST_SERVER_AUTHORIZATION } from "../../lib/cli-process"

const cliEntry = path.resolve(import.meta.dir, "../../../src/index.ts")

describe("opencode serve (subprocess)", () => {
  // Smoke test: server starts, binds a port, and /global/health responds.
  // If this fails, all other serve tests likely will too — debug here first.
  cliIt.live(
    "starts, binds a port, and serves /global/health",
    ({ opencode }) =>
      Effect.gen(function* () {
        const server = yield* opencode.serve()
        expect(server.port).toBeGreaterThan(0)
        expect(server.url).toMatch(/^http:\/\//)

        const client = yield* HttpClient.HttpClient
        const res = yield* client.execute(
          HttpClientRequest.get(`${server.url}/global/health`).pipe(
            HttpClientRequest.setHeader("authorization", TEST_SERVER_AUTHORIZATION),
          ),
        )
        expect(res.status).toBe(200)
        // GlobalHealth schema is { success: true, ... } | { success: false, error }.
        // We don't lock in further shape here — any 200 with parseable JSON is
        // enough proof the routing + auth-bypass + instance loading is alive.
        const body = yield* res.json
        expect(body).toBeDefined()
      }),
    60_000,
  )

  // The scope-close finalizer must actually terminate the child. Without this
  // test a regression in the kill path (e.g. a future refactor that forgets
  // to wire the finalizer) would leak processes on every test run.
  cliIt.live(
    "kills the subprocess on scope close",
    ({ opencode }) =>
      Effect.gen(function* () {
        // Inner scope so we can observe `.exited` resolving after it closes.
        const exitedPromise = yield* Effect.scoped(
          Effect.gen(function* () {
            const server = yield* opencode.serve()
            // Capture the Promise, not the resolved value — scope closes after
            // this gen returns, at which point the finalizer kills the child.
            return server.exited
          }),
        )
        // After scope close: finalizer fired, process must have exited.
        const code = yield* Effect.promise(() => exitedPromise)
        // Bun reports the exit code; SIGTERM-killed processes return non-null
        // (typically 143 on POSIX). We just require resolution within a sane
        // window — anything else means the kill didn't take.
        expect(typeof code === "number" || code === null).toBe(true)
      }),
    60_000,
  )

  // A generated password is printed once at start, and only to the terminal.
  cliIt.live(
    "prints a generated password exactly once",
    ({ home }) =>
      Effect.promise(async () => {
        const child = Bun.spawn(["bun", "run", "--conditions=browser", cliEntry, "serve", "--port", "0"], {
          cwd: home,
          stdout: "pipe",
          stderr: "pipe",
          env: {
            PATH: process.env.PATH!,
            HOME: home,
            TMPDIR: process.env.TMPDIR ?? home,
            OPENCODE_TEST_HOME: home,
            XDG_CONFIG_HOME: path.join(home, ".config"),
            XDG_DATA_HOME: path.join(home, ".local/share"),
            XDG_STATE_HOME: path.join(home, ".local/state"),
            XDG_CACHE_HOME: path.join(home, ".cache"),
            HORDECODE_DB: path.join(home, "serve.db"),
            OPENCODE_DISABLE_PROJECT_CONFIG: "1",
            OPENCODE_DISABLE_AUTOUPDATE: "1",
            OPENCODE_DISABLE_MODELS_FETCH: "1",
            OPENCODE_PURE: "1",
          },
        })
        let out = ""
        const read = async (stream: ReadableStream<Uint8Array>) => {
          const reader = stream.getReader()
          for (let next = await reader.read(); !next.done; next = await reader.read())
            out += new TextDecoder().decode(next.value)
        }
        const drained = Promise.all([read(child.stdout), read(child.stderr)])
        const password = () => out.match(/ password (\S+) \(generated/)?.[1]
        for (let i = 0; i < 600 && !password(); i++) await Bun.sleep(50)
        const value = password()
        const url = out.match(/listening on (http:\S+)/)![1]!
        // A request and a shutdown both run before the output is counted.
        await fetch(new URL("/global/health", url), { headers: { authorization: `Basic ${btoa(`hordecode:${value}`)}` } })
        child.kill("SIGTERM")
        await child.exited
        await drained
        const files = await Array.fromAsync(new Bun.Glob("**/*.log").scan({ cwd: home, absolute: true, dot: true }))
        const logs = (await Promise.all(files.map((file) => Bun.file(file).text()))).join("")
        expect(value!.length).toBeGreaterThanOrEqual(32)
        expect(out.split(value!).length - 1).toBe(1)
        expect(logs).not.toContain(value!)
      }),
    60_000,
  )
})
