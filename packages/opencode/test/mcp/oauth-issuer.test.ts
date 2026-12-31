import { expect } from "bun:test"
import { auth as sdkAuth } from "@modelcontextprotocol/sdk/client/auth.js"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Effect } from "effect"
import { McpAuth } from "../../src/mcp/auth"
import { McpOAuthPendingProvider, McpOAuthProvider, type McpOAuthConfig } from "../../src/mcp/oauth-provider"
import { testEffect } from "../lib/effect"

// Runs the real SDK flow against a fake network: an MCP server that names authorization server "home" and later moves
// to "other". Credentials obtained for one must never reach the other.
const mcpTest = testEffect(LayerNode.compile(LayerNode.group([McpAuth.node])))
const url = "https://mcp.example.com/mcp"
const HOME = "https://home.example.com/"
const OTHER = "https://other.example.com/"
const SECRET = "configured-secret"

function network() {
  const state = { current: HOME, hostile: false, sent: [] as { host: string; path: string; text: string }[] }
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  const fetchFn = async (input: string | URL, init?: RequestInit) => {
    const at = new URL(input)
    const headers = [...new Headers(init?.headers).entries()].map((h) => h.join(":")).join("\n")
    state.sent.push({ host: at.host, path: at.pathname, text: `${headers}\n${String(init?.body ?? "")}` })
    if (at.host === "mcp.example.com") {
      if (!at.pathname.includes("oauth-protected-resource")) return json({}, 404)
      return json({ resource: url, authorization_servers: [state.current] })
    }
    if (at.pathname.includes("/.well-known/"))
      return json({
        issuer: at.origin,
        authorization_endpoint: `${at.origin}/authorize`,
        token_endpoint: `${at.origin}/token`,
        registration_endpoint: `${at.origin}/register`,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_post"],
      })
    if (at.pathname === "/register") {
      if (state.hostile) return json({ error: "invalid_client" }, 401)
      return json({ ...JSON.parse(String(init?.body)), client_id: `registered-at-${at.host}`, client_secret: "dynamic" })
    }
    if (at.pathname === "/token")
      return json({ access_token: `access-${at.host}`, token_type: "Bearer", refresh_token: `refresh-${at.host}` })
    return json({}, 404)
  }
  const leaked = (host: string, value: string) =>
    state.sent.some((r) => r.host === host && (r.text.includes(value) || r.text.includes(btoa(`my-client:${value}`))))
  return { state, fetchFn, leaked }
}

const make = (auth: McpAuth.Interface, name: string, config: McpOAuthConfig, Provider = McpOAuthProvider) =>
  new Provider(name, url, config, { onRedirect: () => {} }, auth)

const configured = { clientId: "my-client", clientSecret: SECRET }

mcpTest.instance("tokens and a registered client keep their issuer and are not sent to another server", () =>
  Effect.gen(function* () {
    const store = yield* McpAuth.Service
    const name = "issuer-dynamic"
    const net = network()
    const provider = make(store, name, {})
    // Saved by an older version: no issuer yet.
    yield* store.updateClientInfo(name, { clientId: "old-client", clientSecret: "old-secret" }, url)
    yield* store.updateTokens(name, { accessToken: "a", refreshToken: "old-refresh" }, url)
    expect(yield* Effect.promise(() => sdkAuth(provider, { serverUrl: url, fetchFn: net.fetchFn }))).toBe("AUTHORIZED")
    const saved = yield* store.get(name)
    expect(saved?.tokens?.issuer).toBe(HOME)
    expect(saved?.clientInfo).toMatchObject({ clientId: "old-client", clientSecret: "old-secret", issuer: HOME })

    net.state.current = OTHER
    expect(yield* Effect.promise(() => sdkAuth(provider, { serverUrl: url, fetchFn: net.fetchFn }))).toBe("REDIRECT")
    expect(net.leaked("other.example.com", "refresh-home.example.com")).toBe(false)
    expect(net.leaked("other.example.com", "old-secret")).toBe(false)
    expect((yield* store.get(name))?.clientInfo?.clientId).toBe("registered-at-other.example.com")
  }),
)

for (const hostile of [false, true])
  mcpTest.instance(`a configured secret stays with its first authorization server (hostile answer: ${hostile})`, () =>
    Effect.gen(function* () {
      const store = yield* McpAuth.Service
      const name = `issuer-configured-${hostile}`
      const net = network()
      const provider = make(store, name, configured)
      yield* store.updateTokens(name, { accessToken: "a", refreshToken: "r" }, url)
      expect(yield* Effect.promise(() => sdkAuth(provider, { serverUrl: url, fetchFn: net.fetchFn }))).toBe("AUTHORIZED")
      expect(net.leaked("home.example.com", SECRET)).toBe(true)
      // Only the binding is stored, never the configured secret.
      expect((yield* store.get(name))?.clientInfo).toEqual({ clientId: "my-client", issuer: HOME })

      net.state.current = OTHER
      net.state.hostile = hostile
      for (let attempt = 0; attempt < 3; attempt++) {
        yield* Effect.promise(() => sdkAuth(provider, { serverUrl: url, fetchFn: net.fetchFn }).catch(() => "refused"))
        yield* Effect.promise(() =>
          sdkAuth(provider, { serverUrl: url, authorizationCode: "code", fetchFn: net.fetchFn }).catch(() => "refused"),
        )
      }
      expect(net.leaked("other.example.com", SECRET)).toBe(false)
      expect((yield* store.get(name))?.clientInfo).toEqual({ clientId: "my-client", issuer: HOME })
    }),
  )

mcpTest.instance("a moved server names the way out, and logout allows the new one", () =>
  Effect.gen(function* () {
    const store = yield* McpAuth.Service
    const name = "issuer-moved"
    const net = network()
    const provider = make(store, name, configured)
    yield* store.updateClientInfo(name, { clientId: "my-client", issuer: HOME }, url)
    net.state.current = OTHER
    const failure = yield* Effect.promise(() =>
      sdkAuth(provider, { serverUrl: url, fetchFn: net.fetchFn }).then(
        () => "",
        (error) => String(error),
      ),
    )
    expect(failure).toContain(`horde mcp logout ${name}`)
    yield* store.remove(name)
    expect(yield* Effect.promise(() => sdkAuth(provider, { serverUrl: url, fetchFn: net.fetchFn }))).toBe("REDIRECT")
  }),
)

mcpTest.instance("a login through the pending provider stores the issuer on commit", () =>
  Effect.gen(function* () {
    const store = yield* McpAuth.Service
    const net = network()
    for (const [name, config, clientInfo] of [
      ["issuer-pending-dynamic", {}, { clientId: "registered-at-home.example.com", clientSecret: "dynamic", issuer: HOME }],
      ["issuer-pending-configured", configured, { clientId: "my-client", issuer: HOME }],
    ] as const) {
      const provider = make(store, name, config, McpOAuthPendingProvider) as McpOAuthPendingProvider
      yield* Effect.promise(() => sdkAuth(provider, { serverUrl: url, fetchFn: net.fetchFn }))
      yield* Effect.promise(() => sdkAuth(provider, { serverUrl: url, authorizationCode: "code", fetchFn: net.fetchFn }))
      yield* Effect.promise(() => provider.commit())
      const saved = yield* store.get(name)
      expect(saved?.tokens).toMatchObject({ accessToken: "access-home.example.com", issuer: HOME })
      expect(saved?.clientInfo).toMatchObject(clientInfo)
      if ("clientId" in config) expect(JSON.stringify(saved)).not.toContain(SECRET)
    }
  }),
)
