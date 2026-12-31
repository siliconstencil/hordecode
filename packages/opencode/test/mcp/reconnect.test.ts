import { expect, test } from "bun:test"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Effect } from "effect"
import { MCP } from "../../src/mcp/index"
import { McpCatalog } from "../../src/mcp/catalog"
import { McpReconnect } from "../../src/mcp/reconnect"
import { TestInstance } from "../fixture/fixture"
import { pollWithTimeout, testEffect } from "../lib/effect"

const it = testEffect(LayerNode.compile(MCP.node))
const fixture = path.join(import.meta.dir, "../fixture/mcp-reconnect-stdio.ts")

const setup = Effect.gen(function* () {
  const { directory } = yield* TestInstance
  const logFile = path.join(directory, "mcp.log")
  const blockFile = path.join(directory, "mcp.block")
  const lines = (kind: string) =>
    existsSync(logFile)
      ? readFileSync(logFile, "utf8")
          .split("\n")
          .filter((line) => line.startsWith(kind))
      : []
  const mcp = yield* MCP.Service
  yield* mcp.add("srv", {
    type: "local",
    command: [process.execPath, fixture],
    environment: { MCP_LOG_FILE: logFile, MCP_BLOCK_FILE: blockFile },
  })
  const alive = () =>
    lines("start").filter((line) => {
      try {
        process.kill(Number(line.slice(6)), 0)
        return true
      } catch {
        return false
      }
    }).length
  const call = (tools: Record<string, MCP.McpTool>, name: string) =>
    Effect.promise(async () => {
      const entry = tools[`srv_${name}`]
      const item = McpCatalog.convertTool(entry.def, entry.client, entry.server, entry.timeouts, entry.live)
      return item.execute!({}, { toolCallId: "call", messages: [] }).then(
        (result: { content: Array<{ text: string }> }) => result.content[0].text,
        (error: Error) => `ERROR ${error.message}`,
      )
    })
  const statusOf = mcp.status().pipe(Effect.map((all) => all.srv))
  const waitFor = (wanted: string, timeout: "5 seconds" | "20 seconds" = "5 seconds") =>
    pollWithTimeout(
      statusOf.pipe(Effect.map((s) => (s?.status === wanted ? s : undefined))),
      `status never became ${wanted}`,
      timeout,
    )
  return { mcp, lines, alive, call, statusOf, waitFor, blockFile }
})

it.instance("a local server that exits comes back on its own", () =>
  Effect.gen(function* () {
    const { mcp, lines, call, statusOf, waitFor } = yield* setup
    const answer = yield* call(yield* mcp.tools(), "die")
    expect(answer).toContain("closed the connection")
    expect(answer).toContain("was not repeated")
    yield* pollWithTimeout(statusOf.pipe(Effect.map((s) => (s?.status === "failed" ? s : undefined))), "drop not seen")
    yield* waitFor("connected")
    expect(lines("start").length).toBe(2)
    expect(lines("call die").length).toBe(1)
  }),
)

it.instance("the tool list stays while the server is away, and a call brings it back at once", () =>
  Effect.gen(function* () {
    const { mcp, lines, alive, call, waitFor } = yield* setup
    const before = yield* mcp.tools()
    yield* call(before, "die")
    yield* waitFor("failed")
    expect(Object.keys(yield* mcp.tools())).toEqual(Object.keys(before))
    expect(Object.keys(yield* mcp.clients())).toEqual(["srv"])
    // `before` was resolved with the dead client, as a running step does. Two calls share one restart.
    const answers = yield* Effect.all([call(before, "ping"), call(before, "ping")], { concurrency: 2 })
    expect(answers[0]).toStartWith("pong")
    expect(answers[1]).toBe(answers[0])
    yield* Effect.sleep("1500 millis")
    expect(lines("start").length).toBe(2)
    expect(alive()).toBe(1)
  }),
)

it.instance("disconnect stops the reconnect", () =>
  Effect.gen(function* () {
    const { mcp, lines, call, statusOf, waitFor } = yield* setup
    yield* call(yield* mcp.tools(), "die")
    yield* waitFor("failed")
    yield* mcp.disconnect("srv")
    yield* Effect.sleep("1500 millis")
    expect(yield* statusOf).toEqual({ status: "disabled" })
    expect(yield* mcp.tools()).toEqual({})
    expect(lines("start").length).toBe(1)
  }),
)

it.instance("connects at the same time leave one server process", () =>
  Effect.gen(function* () {
    const { mcp, alive, call } = yield* setup
    yield* Effect.all([mcp.connect("srv"), mcp.connect("srv"), mcp.connect("srv")], { concurrency: 3 })
    yield* pollWithTimeout(
      Effect.sync(() => (alive() === 1 ? true : undefined)),
      "more than one server process left",
    )
    expect(yield* call(yield* mcp.tools(), "ping")).toStartWith("pong")
  }),
)

it.instance("a server that is down comes back when it can start again", () =>
  Effect.gen(function* () {
    const { mcp, lines, call, statusOf, waitFor, blockFile } = yield* setup
    writeFileSync(blockFile, "")
    yield* call(yield* mcp.tools(), "die")
    yield* pollWithTimeout(
      Effect.sync(() => (lines("start").length >= 2 ? true : undefined)),
      "no attempt while down",
    )
    expect((yield* statusOf)?.status).toBe("failed")
    rmSync(blockFile)
    yield* waitFor("connected", "20 seconds")
    expect(yield* call(yield* mcp.tools(), "ping")).toStartWith("pong")
  }),
)

it.instance("a call stopped while it waits for the server is not sent", () =>
  Effect.gen(function* () {
    const { mcp, lines, call, waitFor } = yield* setup
    const before = yield* mcp.tools()
    yield* call(before, "die")
    yield* waitFor("failed")
    const stop = new AbortController()
    const pending = McpCatalog.callTool(
      before.srv_ping.client,
      "ping",
      {},
      {
        server: "srv",
        tool: "ping",
        signal: stop.signal,
        ...before.srv_ping.timeouts,
        live: before.srv_ping.live,
      },
    ).then(
      () => "sent",
      () => "stopped",
    )
    stop.abort()
    expect(yield* Effect.promise(() => pending)).toBe("stopped")
    expect(lines("call ping").length).toBe(0)
  }),
)

test("attempts are bounded, also for a server that dies right after each start", () => {
  expect(McpReconnect.DELAYS_MS).toEqual([1_000, 2_000, 4_000, 8_000, 16_000])
  expect(McpReconnect.attemptsAfterDrop(3, 2_000)).toBe(3)
  expect(McpReconnect.attemptsAfterDrop(3, McpReconnect.STABLE_MS)).toBe(0)
})
