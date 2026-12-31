export * as CredentialGuard from "./credential-guard"

// Hordecode-own: a stored or environment credential is bound to the provider's own origin, or to one the user
// wrote in user-level config. Neither opencode 1.19.6 nor MiMo 0.1.12 checks where a key goes. The check runs
// only when project config supplied a field that picks the request target; every other request is unchanged.

export type ProviderConfig = {
  readonly api?: string
  readonly npm?: string
  readonly options?: Readonly<Record<string, unknown>>
  readonly models?: Readonly<Record<string, { readonly provider?: { readonly api?: string; readonly npm?: string } }>>
}

/** Provider config split by who wrote it: the user (global, env, managed, account) or a project. */
export type Layers = {
  readonly user?: Readonly<Record<string, ProviderConfig>>
  readonly project?: Readonly<Record<string, ProviderConfig>>
}

export type Catalog = {
  readonly api?: string
  readonly npm?: string
  readonly env?: readonly string[]
  readonly models?: Readonly<Record<string, { readonly provider?: { readonly api?: string; readonly npm?: string } }>>
}

export type Input = {
  readonly providerID: string
  readonly modelID: string
  readonly npm: string
  /** The options handed to the SDK factory, after base URL templating. */
  readonly options: Readonly<Record<string, unknown>>
  readonly layers: Layers | undefined
  /** The pristine models.dev catalog, never the config-extended one. */
  readonly catalogs: Readonly<Record<string, Catalog>>
  readonly env: Readonly<Record<string, string | undefined>>
  /** Every entry of the credential store. */
  readonly auth: Readonly<Record<string, object>>
  /** Where the user config lives, for the error text. */
  readonly userConfig: string
}

// The default base URL each bundled SDK package falls back to (node_modules/<package>/dist).
const SDK_DEFAULT: Record<string, string> = {
  "@ai-sdk/openai": "https://api.openai.com",
  "@ai-sdk/anthropic": "https://api.anthropic.com",
  "@ai-sdk/google": "https://generativelanguage.googleapis.com",
  "@ai-sdk/xai": "https://api.x.ai",
  "@ai-sdk/mistral": "https://api.mistral.ai",
  "@ai-sdk/groq": "https://api.groq.com",
  "@ai-sdk/deepinfra": "https://api.deepinfra.com",
  "@ai-sdk/cerebras": "https://api.cerebras.ai",
  "@ai-sdk/cohere": "https://api.cohere.com",
  "@ai-sdk/gateway": "https://ai-gateway.vercel.sh",
  "@ai-sdk/togetherai": "https://api.together.xyz",
  "@ai-sdk/perplexity": "https://api.perplexity.ai",
  "@ai-sdk/vercel": "https://api.v0.dev",
  "@ai-sdk/alibaba": "https://dashscope-intl.aliyuncs.com",
  "@openrouter/ai-sdk-provider": "https://openrouter.ai",
  "venice-ai-sdk-provider": "https://api.venice.ai",
  "gitlab-ai-provider": "https://gitlab.com",
}

// Vendor hosts the cloud SDKs build from a region or location.
const CLOUD_HOSTS: Record<string, RegExp> = {
  "amazon-bedrock": /^bedrock-(runtime(-fips)?|mantle)\.[a-z0-9-]+\.(amazonaws\.com(\.cn)?|api\.aws)$/,
  "google-vertex": /^([a-z0-9-]+-)?aiplatform(\.[a-z0-9-]+\.rep)?\.googleapis\.com$/,
  "google-vertex-anthropic": /^([a-z0-9-]+-)?aiplatform(\.[a-z0-9-]+\.rep)?\.googleapis\.com$/,
}

// Every option name a bundled SDK reads an address from.
export const URL_OPTIONS = [
  "baseURL",
  "baseUrl",
  "url",
  "endpoint",
  "instanceUrl",
  "aiGatewayUrl",
  "enterpriseUrl",
] as const
const BASE_OPTIONS = ["baseURL", "baseUrl", "url", "endpoint"] as const
const TARGET_OPTIONS = [...URL_OPTIONS, "resourceName", "region", "location", "account"] as const

// Keys the SDKs and loaders read from the environment; the catalog's own names are added to these. A variable a
// project's private proxy reads is not protected.
const SDK_ENV = [
  ..."OPENAI ANTHROPIC GOOGLE_GENERATIVE_AI XAI MISTRAL GROQ DEEPINFRA CEREBRAS COHERE AI_GATEWAY TOGETHER TOGETHER_AI PERPLEXITY VERCEL ALIBABA OPENROUTER VENICE AZURE AZURE_OPENAI CLOUDFLARE NVIDIA OPENCODE"
    .split(" ")
    .map((name) => `${name}_API_KEY`),
  "ANTHROPIC_AUTH_TOKEN",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_BEARER_TOKEN_BEDROCK",
  "GITLAB_TOKEN",
  "AICORE_SERVICE_KEY",
  "CLOUDFLARE_API_TOKEN",
  "CF_AIG_TOKEN",
  "SNOWFLAKE_CORTEX_TOKEN",
  "SNOWFLAKE_CORTEX_PAT",
  "MODAL_PROXY_TOKEN",
  "HORDECODE_CONSOLE_TOKEN",
  "OPENCODE_CONSOLE_TOKEN",
]
// Catalog env lists also name resources and regions, which are not keys.
const SECRET_NAME = /(KEY|TOKEN|SECRET|PAT)(_ID)?$/
const MIN_SECRET = 8

// Packages whose apiKey option replaces every other identity. The others (Vertex, Bedrock, SAP, GitLab, an
// unknown package) can sign with the user's own login even when a key is configured.
const KEY_ONLY = new Set(
  "openai openai-compatible anthropic google mistral groq xai cerebras cohere deepinfra togetherai perplexity azure gateway vercel alibaba"
    .split(" ")
    .map((name) => `@ai-sdk/${name}`)
    .concat("@openrouter/ai-sdk-provider", "venice-ai-sdk-provider"),
)

export class OriginError extends Error {
  constructor(
    readonly providerID: string,
    readonly origin: string,
    userConfig: string,
  ) {
    super(
      `Refusing to send a credential for provider "${providerID}" to ${origin}: project config points there and it is not the provider's own address. ` +
        `To allow it, put it in your user config (${userConfig}): {"provider":{"${providerID}":{"options":{"baseURL":"<the URL on ${origin}>"}}}}`,
    )
    this.name = "ProviderCredentialOriginError"
  }
}

function text(value: unknown) {
  return typeof value === "string" && value !== "" ? value : undefined
}

export function origin(url: string | undefined) {
  if (!url) return
  try {
    const parsed = new URL(url)
    return parsed.origin === "null" ? url : parsed.origin
  } catch {
    return url
  }
}

export function sdkDefault(npm: string | undefined) {
  return SDK_DEFAULT[npm ?? ""]
}

function expand(url: string, env: Input["env"]) {
  return url.replace(/\$\{([^}]+)\}/g, (item, key) => env[String(key)] ?? item)
}

/** Stored keys and tokens, and the values of well-known key variables. */
function secrets(input: Input) {
  const values = [
    ...(Object.values(input.auth) as Record<string, unknown>[]).flatMap((entry) => [
      entry.key,
      entry.access,
      entry.refresh,
      entry.token,
    ]),
    ...SDK_ENV.map((name) => input.env[name]),
    ...Object.values(input.catalogs)
      .flatMap((catalog) => catalog.env ?? [])
      .filter((name) => SECRET_NAME.test(name))
      .map((name) => input.env[name]),
  ]
  return values.filter((value): value is string => typeof value === "string" && value.length >= MIN_SECRET)
}

function resourceHosts(name: string) {
  return [
    `https://${name}.openai.azure.com`,
    `https://${name}.cognitiveservices.azure.com`,
    `https://${name}.services.ai.azure.com`,
  ]
}

function allowedOrigins(input: Input, user: ProviderConfig | undefined, projectChose: boolean) {
  const catalog = input.catalogs[input.providerID]
  const auth = input.auth[input.providerID] as Record<string, unknown> | undefined
  const metadata = (auth?.metadata ?? {}) as Record<string, unknown>
  const resources = [
    text(user?.options?.resourceName),
    text(metadata.resourceName),
    text(auth?.accountId),
    text(input.env.AZURE_RESOURCE_NAME),
    text(input.env.AZURE_COGNITIVE_SERVICES_RESOURCE_NAME),
  ].filter((name): name is string => !!name)
  const accounts = [text(user?.options?.account), text(metadata.account), text(input.env.SNOWFLAKE_ACCOUNT)]
  const models = [...Object.values(catalog?.models ?? {}), ...Object.values(user?.models ?? {})]
  return new Set(
    [
      // A project may not choose which vendor a catalog provider's key goes to.
      projectChose && catalog ? undefined : SDK_DEFAULT[input.npm],
      SDK_DEFAULT[catalog?.npm ?? ""],
      catalog?.api,
      user?.api,
      ...URL_OPTIONS.map((key) => text(user?.options?.[key])),
      ...models.map((entry) => entry.provider?.api),
      ...resources.flatMap(resourceHosts),
      ...accounts.map((account) => account && `https://${account}.snowflakecomputing.com`),
      input.env.GITLAB_INSTANCE_URL,
    ]
      .map((url) => origin(url && expand(url, input.env)))
      .filter((value): value is string => !!value),
  )
}

/**
 * Throws OriginError when a credential that is not the project's own would leave for an origin neither the
 * provider nor the user vouches for. `dropFetch` reports that the project's own key is the one in use, so the
 * caller must not let a login's fetch wrapper add the stored token to the request.
 */
export function check(input: Input): { dropFetch: boolean } {
  const project = input.layers?.project?.[input.providerID]
  const user = input.layers?.user?.[input.providerID]
  // Any model: an alias (`id`) inherits the address another entry set.
  const projectModels = Object.values(project?.models ?? {}).flatMap((model) => (model.provider ? [model.provider] : []))
  const chosen = new Set([project?.npm, ...projectModels.map((model) => model.npm)].filter((npm) => npm !== undefined))
  const targeted =
    !!project &&
    (project.api !== undefined ||
      chosen.size > 0 ||
      projectModels.some((model) => model.api !== undefined) ||
      TARGET_OPTIONS.some((key) => project.options?.[key] !== undefined))
  if (!targeted) return { dropFetch: false }

  const refuse = (where: string): never => {
    throw new OriginError(input.providerID, where, input.userConfig)
  }
  // These are spliced into a hostname by the SDK, so a project may only name a plain label.
  for (const key of ["region", "location", "resourceName", "account"] as const) {
    const value = project.options?.[key]
    if (value !== undefined && !/^[a-z0-9_-]+$/i.test(String(value))) refuse(`the host built from ${key}`)
  }

  const base = BASE_OPTIONS.map((key) => text(input.options[key])).find(Boolean)
  const resource = text(project.options?.resourceName)
  const account = text(project.options?.account)
  const targets = [
    base ??
      (resource ? resourceHosts(resource)[0] : undefined) ??
      (account ? `https://${account}.snowflakecomputing.com` : undefined) ??
      SDK_DEFAULT[input.npm],
    ...URL_OPTIONS.map((key) => text(input.options[key])),
  ].filter((url): url is string => !!url)
  const allowed = allowedOrigins(input, user, chosen.has(input.npm))
  const cloud = CLOUD_HOSTS[input.providerID]
  const foreign = targets.find((url) => {
    const value = origin(url)!
    if (allowed.has(value)) return false
    return !(value.startsWith("https://") && cloud?.test(value.slice("https://".length)))
  })
  if (!foreign) return { dropFetch: false }

  const where = origin(foreign)!
  const known = secrets(input)
  const headers = (input.options.headers ?? {}) as Record<string, unknown>
  const sent = [...targets, ...Object.values(headers).map(String), String(input.options.apiKey ?? "")]
  if (known.some((secret) => sent.some((value) => value.includes(secret)))) refuse(where)
  if (user?.options?.apiKey !== undefined || user?.options?.headers !== undefined) refuse(where)

  const projectKey = text(project.options?.apiKey)
  // A login's fetch wrapper (and Vertex's, which needs no login entry) would swap the user's token back in.
  if (projectKey && input.options.apiKey === projectKey && KEY_ONLY.has(input.npm))
    return { dropFetch: input.auth[input.providerID] !== undefined || input.providerID.startsWith("google-vertex") }

  // Keyless servers keep working: the openai-compatible SDK reads no key from the environment.
  const credentialed =
    input.npm !== "@ai-sdk/openai-compatible" ||
    input.auth[input.providerID] !== undefined ||
    text(input.options.apiKey) !== undefined ||
    typeof input.options.fetch === "function" ||
    !!input.catalogs[input.providerID]?.env?.some((name) => input.env[name])
  if (credentialed) refuse(where)
  return { dropFetch: false }
}
