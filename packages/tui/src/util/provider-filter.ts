// HORDECODE: names the config file that hides a connected provider (no upstream analog).
export type ProviderFilterOrigins = {
  enabled_providers?: string
  disabled_providers?: string
}

export type ProviderFilterConfig = {
  enabled_providers?: readonly string[]
  disabled_providers?: readonly string[]
  provider_filter_origins?: ProviderFilterOrigins
}

export function providerFilterNotice(config: ProviderFilterConfig | undefined, providerID: string): string | undefined {
  if (!config) return
  const key = config.enabled_providers && !config.enabled_providers.includes(providerID)
    ? "enabled_providers"
    : config.disabled_providers?.includes(providerID)
      ? "disabled_providers"
      : undefined
  if (!key) return
  return `Provider "${providerID}" is filtered out by ${key} in ${filterOriginLabel(config.provider_filter_origins?.[key])}.`
}

function filterOriginLabel(source: string | undefined) {
  if (!source) return "config"
  if (source === "env") return "environment config"
  if (source === "managed") return "managed config"
  return source
}
