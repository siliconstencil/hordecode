import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { assertSafeUrl, resolver } from "../../src/util/ssrf"

const realLookup = resolver.lookup
const resolveTo = (address: string, family: 4 | 6 = 4) => {
  resolver.lookup = (async () => ({ address, family })) as unknown as typeof resolver.lookup
}
beforeEach(() => resolveTo("93.184.216.34"))
afterEach(() => {
  resolver.lookup = realLookup
})

describe("assertSafeUrl", () => {
  test("accepts a hostname that resolves to a public address", async () => {
    await expect(assertSafeUrl("http://example.com/a")).resolves.toBeUndefined()
  })

  test("blocks metadata hostnames before any lookup", async () => {
    resolver.lookup = (async () => {
      throw new Error("lookup must not run")
    }) as unknown as typeof resolver.lookup
    await expect(assertSafeUrl("http://metadata.google.internal/x")).rejects.toThrow("blocked hostname")
  })

  test("blocks numeric private IPv4 and IPv6 literals", async () => {
    for (const url of ["http://10.0.0.1/", "http://172.16.0.9/", "http://192.168.1.5/", "http://169.254.169.254/", "http://100.64.0.1/", "http://[fe80::1]/", "http://[fd00::1]/"])
      await expect(assertSafeUrl(url)).rejects.toThrow("SSRF protection")
  })

  test("blocks a hostname that resolves to a private address (DNS rebinding)", async () => {
    resolveTo("10.1.2.3")
    await expect(assertSafeUrl("http://rebind.example/")).rejects.toThrow('resolves to blocked IP "10.1.2.3"')
    resolveTo("fe80::1", 6)
    await expect(assertSafeUrl("http://rebind6.example/")).rejects.toThrow("resolves to blocked IPv6")
  })

  // R10: local development servers can be fetched once the operator opts in (HORDECODE_WEBFETCH_ALLOW_LOCAL=1).
  test("loopback is allowed when the operator opts in: local development servers can be fetched", async () => {
    const { policy } = await import("../../src/util/ssrf")
    const prev = policy.allowLocal
    policy.allowLocal = true
    try {
      await expect(assertSafeUrl("http://127.0.0.1:3000/")).resolves.toBeUndefined()
      await expect(assertSafeUrl("http://[::1]/")).resolves.toBeUndefined()
    } finally {
      policy.allowLocal = prev
    }
  })

  test("fails closed when the name does not resolve", async () => {
    resolver.lookup = (async () => {
      throw new Error("ENOTFOUND")
    }) as unknown as typeof resolver.lookup
    await expect(assertSafeUrl("http://nope.invalid/")).rejects.toThrow('DNS resolution failed for "nope.invalid"')
  })
})

// R10: loopback is blocked unless the operator opts in.
import { describe as describeR10, expect as expectR10, test as testR10 } from "bun:test"
import { assertSafeUrl as assertR10, policy as policyR10 } from "../../src/util/ssrf"
describeR10("ssrf loopback (R10)", () => {
  testR10("blocks 127.0.0.1, ::1 and localhost by default", async () => {
    const prev = policyR10.allowLocal
    policyR10.allowLocal = false
    try {
      await expectR10(assertR10("http://127.0.0.1:8080/")).rejects.toThrow("SSRF protection")
      await expectR10(assertR10("http://[::1]/")).rejects.toThrow("SSRF protection")
      await expectR10(assertR10("http://localhost/")).rejects.toThrow("SSRF protection")
      await expectR10(assertR10("http://192.168.1.1/")).rejects.toThrow("SSRF protection")
    } finally {
      policyR10.allowLocal = prev
    }
  })
  testR10("allows loopback when configured, metadata stays blocked", async () => {
    const prev = policyR10.allowLocal
    policyR10.allowLocal = true
    try {
      await expectR10(assertR10("http://127.0.0.1:8080/")).resolves.toBeUndefined()
      await expectR10(assertR10("http://169.254.169.254/")).rejects.toThrow("SSRF protection")
    } finally {
      policyR10.allowLocal = prev
    }
  })
})

// A local destination is reported for an ask, the always-blocked ones still throw.
import { inspectUrl, resolver as resolverL } from "../../src/util/ssrf"
describeR10("ssrf local classification", () => {
  testR10("names host and port, and the resolved address of a name", async () => {
    const prev = policyR10.allowLocal
    const lookup = resolverL.lookup
    policyR10.allowLocal = false
    resolverL.lookup = (async () => [{ address: "10.1.2.3", family: 4 }]) as unknown as typeof resolverL.lookup
    try {
      expectR10((await inspectUrl("http://127.0.0.1:3000/a")).local?.target).toBe("127.0.0.1:3000")
      expectR10((await inspectUrl("https://[::1]/")).local?.target).toBe("[::1]:443")
      expectR10((await inspectUrl("http://localhost:8080/")).local?.target).toBe("localhost:8080")
      expectR10((await inspectUrl("http://dev.example/")).local?.target).toBe("dev.example:80 (10.1.2.3)")
    } finally {
      policyR10.allowLocal = prev
      resolverL.lookup = lookup
    }
  })
  testR10("metadata and link-local stay blocked even when local addresses are allowed", async () => {
    const prev = policyR10.allowLocal
    const lookup = resolverL.lookup
    policyR10.allowLocal = true
    resolverL.lookup = (async () => [
      { address: "10.1.2.3", family: 4 },
      { address: "169.254.169.254", family: 4 },
    ]) as unknown as typeof resolverL.lookup
    try {
      for (const url of [
        "http://[fd00:ec2::254]/",
        "http://[fe90::1]/",
        "http://100.100.100.200/",
        "http://metadata.google.internal./",
        "http://mixed.example/",
      ])
        await expectR10(inspectUrl(url)).rejects.toThrow("SSRF protection")
    } finally {
      policyR10.allowLocal = prev
      resolverL.lookup = lookup
    }
  })
})

describe("IPv6 forms that carry an IPv4 address", () => {
  const { inspectUrl } = require("../../src/util/ssrf") as typeof import("../../src/util/ssrf")
  const verdict = async (url: string) => {
    try {
      const r = await inspectUrl(url)
      return r.local ? "local" : "public"
    } catch (e) {
      return (e as Error).message.startsWith("SSRF protection") ? "blocked" : "error"
    }
  }
  const cases: Array<[string, string]> = [
    ["::7f00:1", "local"],
    ["::127.0.0.1", "local"],
    ["::ffff:0:7f00:1", "local"],
    ["::ffff:0:a00:1", "local"],
    ["64:ff9b::7f00:1", "local"],
    ["64:ff9b::a9fe:a9fe", "blocked"],
    ["64:ff9b::808:808", "public"],
    ["2002:7f00:1::", "local"],
    ["2002:c0a8:101::1", "local"],
    ["2002:a9fe:a9fe::", "blocked"],
    ["2002:808:808::1", "public"],
    ["fec0::1", "local"],
    ["FEC0::1", "local"],
    ["::ffff:a9fe:a9fe", "blocked"],
    ["2606:4700::1111", "public"],
  ]
  test("URL literals", async () => {
    for (const [ip, want] of cases) expect([ip, await verdict(`http://[${ip}]/`)]).toEqual([ip, want])
  })
  test("resolved addresses", async () => {
    for (const [ip, want] of [...cases, ["fe80::1%eth0", "blocked"] as [string, string]]) {
      resolveTo(ip, 6)
      expect([ip, await verdict("http://host.example/")]).toEqual([ip, want])
    }
  })
  test("an address that does not parse is not public", async () => {
    resolveTo("1:2:3", 6)
    expect(await verdict("http://host.example/")).toBe("blocked")
  })
})
