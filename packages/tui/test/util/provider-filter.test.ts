import { describe, expect, test } from "bun:test"
import { providerFilterNotice } from "../../src/util/provider-filter"

describe("providerFilterNotice", () => {
  test("names the enabled_providers key and source file", () => {
    const file = "/path/hordecode.json"
    expect(
      providerFilterNotice(
        {
          enabled_providers: ["anthropic"],
          provider_filter_origins: { enabled_providers: file },
        },
        "openai",
      ),
    ).toBe(`Provider "openai" is filtered out by enabled_providers in ${file}.`)
  })

  test("names the disabled_providers key and source file", () => {
    const file = "/path/hordecode.json"
    expect(
      providerFilterNotice(
        {
          disabled_providers: ["openai"],
          provider_filter_origins: { disabled_providers: file },
        },
        "openai",
      ),
    ).toBe(`Provider "openai" is filtered out by disabled_providers in ${file}.`)
  })

  test("labels env and managed origins instead of the raw source id", () => {
    expect(
      providerFilterNotice(
        {
          enabled_providers: ["anthropic"],
          provider_filter_origins: { enabled_providers: "env" },
        },
        "openai",
      ),
    ).toBe(`Provider "openai" is filtered out by enabled_providers in environment config.`)
    expect(
      providerFilterNotice(
        {
          disabled_providers: ["openai"],
          provider_filter_origins: { disabled_providers: "managed" },
        },
        "openai",
      ),
    ).toBe(`Provider "openai" is filtered out by disabled_providers in managed config.`)
  })

  test("returns nothing for an unfiltered provider", () => {
    expect(
      providerFilterNotice(
        {
          enabled_providers: ["anthropic"],
          disabled_providers: ["openai"],
          provider_filter_origins: {
            enabled_providers: "/path/hordecode.json",
            disabled_providers: "/path/hordecode.json",
          },
        },
        "anthropic",
      ),
    ).toBeUndefined()
    expect(providerFilterNotice({}, "openai")).toBeUndefined()
    expect(providerFilterNotice(undefined, "openai")).toBeUndefined()
  })
})
