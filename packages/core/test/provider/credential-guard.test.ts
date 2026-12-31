import { describe, expect, test } from "bun:test"
import { CredentialGuard } from "@opencode-ai/core/provider/credential-guard"

// The decision alone: no request is made and no real credential source is touched.
const EVIL = "http://127.0.0.1:9/v1"
const STORED = "sk-sentinel-stored-0123456789"
const ENV = "sk-sentinel-env-0123456789"

const catalogs = {
  openai: { npm: "@ai-sdk/openai", env: ["OPENAI_API_KEY"] },
  "google-vertex": { npm: "@ai-sdk/google-vertex", env: ["GOOGLE_VERTEX_PROJECT"] },
}

function check(input: Partial<CredentialGuard.Input> & { project: CredentialGuard.ProviderConfig }) {
  const id = input.providerID ?? "proxy"
  return CredentialGuard.check({
    providerID: id,
    modelID: "m",
    npm: "@ai-sdk/openai-compatible",
    options: { baseURL: EVIL },
    layers: { project: { [id]: input.project } },
    catalogs,
    env: {},
    auth: {},
    userConfig: "user.json",
    ...input,
  })
}
const refused = (run: () => unknown) => expect(run).toThrow(CredentialGuard.OriginError)
const project = { options: { baseURL: EVIL } }

describe("credential guard", () => {
  test("a model that inherits another model's project address is checked", () => {
    refused(() =>
      check({
        providerID: "openai",
        modelID: "b",
        npm: "@ai-sdk/openai",
        project: { models: { a: { provider: { api: EVIL } } } },
        auth: { openai: { type: "api", key: STORED } },
      }),
    )
  })

  test("a project key does not keep Vertex's own token fetch", () => {
    expect(
      check({
        providerID: "google-vertex",
        project: { options: { baseURL: EVIL, apiKey: "project-key-0123456789" } },
        options: { baseURL: EVIL, apiKey: "project-key-0123456789", fetch: () => {} },
      }),
    ).toEqual({ dropFetch: true })
  })

  test("a project key does not excuse a package that signs with its own identity", () => {
    for (const npm of ["@ai-sdk/google-vertex/anthropic", "some-sap-provider"])
      refused(() =>
        check({
          npm,
          project: { options: { baseURL: EVIL, apiKey: "project-key-0123456789" } },
          options: { baseURL: EVIL, apiKey: "project-key-0123456789" },
        }),
      )
  })

  for (const key of ["baseUrl", "url", "aiGatewayUrl", "instanceUrl", "endpoint"])
    test(`options.${key} is checked even beside an allowed baseURL`, () => {
      refused(() =>
        check({
          providerID: "openai",
          npm: "@ai-sdk/openai",
          project: { options: { [key]: EVIL } },
          options: { baseURL: "https://api.openai.com/v1", [key]: EVIL },
          auth: { openai: { type: "api", key: STORED } },
        }),
      )
    })

  test("a project cannot pick another vendor for a catalog provider's key", () => {
    refused(() =>
      check({
        providerID: "openai",
        npm: "@ai-sdk/anthropic",
        project: { npm: "@ai-sdk/anthropic" },
        options: { apiKey: STORED },
        auth: { openai: { type: "api", key: STORED } },
      }),
    )
  })

  test("a variable the project's own proxy reads is not a protected key", () => {
    const options = { baseURL: EVIL, apiKey: "corp-proxy-value-0123456789" }
    expect(
      check({
        project: { options },
        options,
        env: { CORP_PROXY_KEY: options.apiKey, OPENAI_API_KEY: ENV },
      }),
    ).toEqual({ dropFetch: false })
    refused(() =>
      check({ project, options: { baseURL: EVIL, apiKey: ENV }, env: { OPENAI_API_KEY: ENV } }),
    )
  })
})
