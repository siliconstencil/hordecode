import { describe, expect, test } from "bun:test"
import { findUnknownConfigKeys } from "../../src/config/unknown-keys"

describe("findUnknownConfigKeys", () => {
  test("reports an unknown top-level key", () => {
    expect(findUnknownConfigKeys({ unknownKeyXyz: 1 })).toEqual([{ path: "unknownKeyXyz" }])
  })

  test("suggests the closest known top-level key", () => {
    expect(findUnknownConfigKeys({ modle: "x" })).toEqual([{ path: "modle", suggestion: "model" }])
  })

  test("checks keys of the experimental object", () => {
    expect(findUnknownConfigKeys({ experimental: { primary_toolz: [] } })).toEqual([
      { path: "experimental.primary_toolz", suggestion: "primary_tools" },
    ])
  })

  test("does not report experimental.switches as unknown", () => {
    expect(
      findUnknownConfigKeys({ experimental: { switches: { workspaces: true, orchestrator: false, cron: true } } }),
    ).toEqual([])
  })

  test("returns nothing for known keys only", () => {
    expect(findUnknownConfigKeys({ model: "x", experimental: { primary_tools: [] } })).toEqual([])
  })

  test("ignores $schema", () => {
    expect(findUnknownConfigKeys({ $schema: "https://hordecode.com/config.json" })).toEqual([])
  })

  test("returns nothing for non-object input", () => {
    expect(findUnknownConfigKeys(undefined)).toEqual([])
    expect(findUnknownConfigKeys("model")).toEqual([])
    expect(findUnknownConfigKeys(["model"])).toEqual([])
    expect(findUnknownConfigKeys(null)).toEqual([])
  })
})

describe("nested configuration keys", () => {
  const paths = (value: unknown) => findUnknownConfigKeys(value).map((key) => [key.path, key.suggestion])

  test("fields that are dropped are reported", () => {
    expect(paths({ mcp: { a: { type: "local", command: ["x"], disable: true } } })).toEqual([
      ["mcp.a.disable", "enabled: false"],
    ])
    expect(paths({ mcp: { a: { type: "local", command: ["x"], headers: {} } } })).toEqual([["mcp.a.headers", undefined]])
    expect(paths({ provider: { p: { modles: {} } } })).toEqual([["provider.p.modles", "models"]])
  })

  test("every section with fixed keys is checked, at any depth", () => {
    expect(
      findUnknownConfigKeys({
        checkpoint: { auto: false, push_caps: { bogus_cap: 1 } },
        compaction: { prun: true },
        memory: { disable_writes: true },
        db: { idle_minute: 5 },
        attachment: { image: { nonsense: 1 } },
      }).map((key) => key.path),
    ).toEqual(
      expect.arrayContaining([
        "checkpoint.auto",
        "checkpoint.push_caps.bogus_cap",
        "compaction.prun",
        "memory.disable_writes",
        "db.idle_minute",
        "attachment.image.nonsense",
      ]),
    )
  })

  test("sections that take any name stay quiet", () => {
    expect(
      findUnknownConfigKeys({
        command: { mine: { template: "x" } },
        formatter: { mine: { command: ["x"] } },
        lsp: { mine: { command: ["x"], extensions: [".x"] } },
        tools: { my_tool: false },
        tool: { invocation_style_by_tool: { my_tool: "json" } },
        compaction: { auto: false, tail_turns: 2 },
      }),
    ).toEqual([])
  })

  test("permission names that cannot match are reported", () => {
    expect(paths({ permission: { rea: "deny", shell: "ask", webfecth: "deny" } })).toEqual([
      ["permission.rea", "read"],
      ["permission.shell", "bash"],
      ["permission.webfecth", "webfetch"],
    ])
    expect(
      paths({ mcp: { "my.srv": { type: "local", command: ["x"] } }, permission: { "my.srv:do.it": "deny" } }),
    ).toEqual([["permission.my.srv:do.it", "my_srv_do_it"]])
    expect(paths({ agent: { a: { modle: "x", permission: { raed: "deny" } } } })).toEqual([
      ["agent.a.modle", "model"],
      ["agent.a.permission.raed", "read"],
    ])
  })

  test("valid and unknowable names stay quiet", () => {
    expect(
      paths({
        permission: { "*": "allow", "github_*": "ask", github_create_issue: "deny", my_custom_tool: "deny", bash: "ask" },
        mcp: { github: { type: "remote", url: "https://example.com", oauth: false, enabled: true } },
        provider: { p: { npm: "x", options: { anything: 1 }, models: {} } },
        agent: { a: { description: "x", reasoningEffort: "high", thinking: {}, permission: { github_x: "deny" } } },
      }),
    ).toEqual([])
    expect(paths({ permission: "allow" })).toEqual([])
  })
})
