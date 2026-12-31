import { lookup } from "dns/promises"

// Resolver seam: tests replace `resolver.lookup` so a hostname check never depends on the machine having DNS.
export const resolver = { lookup }

const BLOCKED_HOSTNAMES = new Set([
  "metadata.google.internal",
  "metadata.goog",
  "kubernetes.default.svc",
])

// Loopback and private
// addresses are "local". The webfetch tools ask before reaching one (permission `webfetch_local`), and every
// other caller of assertSafeUrl refuses them. HORDECODE_WEBFETCH_ALLOW_LOCAL=1 (OPENCODE_ fallback) allows
// them without asking. Link-local, CGN and cloud metadata are blocked in every case. Departs from MiMo Code
// 0.1.11 util/ssrf.ts (no loopback entry); upstream issues #36376/#42435 were closed without a fix.
const allowLocalEnv = (process.env["HORDECODE_WEBFETCH_ALLOW_LOCAL"] ?? process.env["OPENCODE_WEBFETCH_ALLOW_LOCAL"]) === "1"
export const policy = { allowLocal: allowLocalEnv }

const LOCAL_IPV4_PREFIXES = [
  "10.", // private class A
  "127.", // loopback
]

const LOCAL_IPV4_RANGES: Array<{ start: number; end: number }> = [
  { start: ip4ToInt("172.16.0.0"), end: ip4ToInt("172.31.255.255") }, // private class B
  { start: ip4ToInt("192.168.0.0"), end: ip4ToInt("192.168.255.255") }, // private class C
]

const BLOCKED_IPV4_PREFIXES = [
  "0.", // current network
]

const BLOCKED_IPV4_RANGES: Array<{ start: number; end: number }> = [
  { start: ip4ToInt("169.254.0.0"), end: ip4ToInt("169.254.255.255") }, // link-local
  { start: ip4ToInt("100.64.0.0"), end: ip4ToInt("100.127.255.255") }, // shared address (CGN)
  { start: ip4ToInt("100.100.100.200"), end: ip4ToInt("100.100.100.200") }, // Alibaba Cloud metadata
]

function ip4ToInt(ip: string): number {
  const parts = ip.split(".")
  return ((+parts[0]! << 24) | (+parts[1]! << 16) | (+parts[2]! << 8) | +parts[3]!) >>> 0
}

function inRanges(ip: string, prefixes: string[], ranges: Array<{ start: number; end: number }>) {
  if (prefixes.some((prefix) => ip.startsWith(prefix))) return true
  const n = ip4ToInt(ip)
  return ranges.some((range) => n >= range.start && n <= range.end)
}

type Verdict = "public" | "local" | "blocked"

function classifyIPv4(ip: string): Verdict {
  if (inRanges(ip, BLOCKED_IPV4_PREFIXES, BLOCKED_IPV4_RANGES)) return "blocked"
  return inRanges(ip, LOCAL_IPV4_PREFIXES, LOCAL_IPV4_RANGES) ? "local" : "public"
}

// IPv6 cloud metadata sits inside the unique-local range, so it is named before that range.
const BLOCKED_IPV6 = new Set(["::", "fd00:ec2::254", "fd20:ce::254"])

// Eight 16-bit groups of an IPv6 literal, a dotted IPv4 tail accepted; undefined when it does not parse.
function ipv6Groups(ip: string): number[] | undefined {
  let text = ip.toLowerCase()
  const zone = text.indexOf("%")
  if (zone >= 0) text = text.slice(0, zone)
  const dotted = text.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/)
  if (dotted) {
    const parts = dotted[2]!.split(".").map(Number)
    if (parts.some((n) => !Number.isInteger(n) || n > 255)) return undefined
    text = `${dotted[1]}${((parts[0]! << 8) | parts[1]!).toString(16)}:${((parts[2]! << 8) | parts[3]!).toString(16)}`
  }
  const halves = text.split("::")
  if (halves.length > 2) return undefined
  const parse = (part: string) => (part === "" ? [] : part.split(":"))
  const head = parse(halves[0]!)
  const tail = halves.length === 2 ? parse(halves[1]!) : []
  if (halves.length === 1 && head.length !== 8) return undefined
  if (halves.length === 2 && head.length + tail.length > 7) return undefined
  const groups = [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail]
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return undefined
  return groups.map((g) => parseInt(g, 16))
}

const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`

function classifyIPv6(ip: string): Verdict {
  const normalized = ip.toLowerCase()
  if (BLOCKED_IPV6.has(normalized)) return "blocked"
  const g = ipv6Groups(normalized)
  // A literal that does not parse is not trusted as public.
  if (!g) return "blocked"
  const zero = (from: number, to: number) => g.slice(from, to).every((n) => n === 0)
  if (zero(0, 8)) return "blocked" // unspecified
  if (zero(0, 7) && g[7] === 1) return "local" // loopback
  if (g[0] === 0xfd00 && g[1] === 0xec2 && zero(2, 7) && g[7] === 0x254) return "blocked" // AWS metadata
  if (g[0] === 0xfd20 && g[1] === 0xce && zero(2, 7) && g[7] === 0x254) return "blocked" // metadata
  if ((g[0]! & 0xffc0) === 0xfe80) return "blocked" // link-local
  if ((g[0]! & 0xfe00) === 0xfc00) return "local" // unique local
  if ((g[0]! & 0xffc0) === 0xfec0) return "local" // site-local (deprecated)
  // Forms that carry an IPv4 address are judged by that address:
  // ::a.b.c.d (compatible), ::ffff:a.b.c.d (mapped), ::ffff:0:a.b.c.d (translated), 64:ff9b::/96 (NAT64).
  if (zero(0, 6)) return classifyIPv4(v4(g[6]!, g[7]!))
  if (zero(0, 5) && g[5] === 0xffff) return classifyIPv4(v4(g[6]!, g[7]!))
  if (zero(0, 4) && g[4] === 0xffff && g[5] === 0) return classifyIPv4(v4(g[6]!, g[7]!))
  if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)) return classifyIPv4(v4(g[6]!, g[7]!))
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return "blocked" // local-use NAT64 (RFC 8215)
  if (g[0] === 0x2002) return classifyIPv4(v4(g[1]!, g[2]!)) // 6to4
  return "public"
}

const MAX_REDIRECTS = 5

export async function safeFetch(
  url: string,
  init?: RequestInit,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  await assertSafeUrl(url)
  let currentUrl = url
  for (let i = 0; i < MAX_REDIRECTS; i++) {
    const response = await fetchImpl(currentUrl, { ...init, redirect: "manual" })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location")
      if (!location) return response
      currentUrl = new URL(location, currentUrl).toString()
      await assertSafeUrl(currentUrl)
      continue
    }
    return response
  }
  throw new Error("SSRF protection: too many redirects")
}

export type UrlCheck = {
  /** Set when the URL reaches a loopback or private address that has not been allowed by the environment. */
  local?: { target: string; reason: string }
}

// Throws for the always-blocked destinations; reports a local one and leaves the decision to the caller.
export async function inspectUrl(url: string): Promise<UrlCheck> {
  const parsed = new URL(url)
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "")
  // What a permission ask and its rules name: host and port.
  const target = `${parsed.hostname}:${parsed.port || (parsed.protocol === "https:" ? "443" : "80")}`
  const local = (reason: string, name = target): UrlCheck =>
    policy.allowLocal ? {} : { local: { target: name, reason: `SSRF protection: ${reason}` } }

  if (BLOCKED_HOSTNAMES.has(hostname)) {
    throw new Error(`SSRF protection: blocked hostname "${hostname}"`)
  }
  if (hostname === "localhost" || hostname.endsWith(".localhost")) return local(`blocked hostname "${hostname}"`)

  // Numeric IPv4 check (before DNS)
  if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) {
    const verdict = classifyIPv4(hostname)
    if (verdict === "public") return {}
    const reason = `blocked private/internal IP "${hostname}"`
    if (verdict === "blocked") throw new Error(`SSRF protection: ${reason}`)
    return local(reason)
  }

  // Numeric IPv6 check (before DNS)
  if (hostname.includes(":")) {
    const verdict = classifyIPv6(hostname)
    if (verdict === "public") return {}
    const reason = `blocked private/internal IPv6 "${hostname}"`
    if (verdict === "blocked") throw new Error(`SSRF protection: ${reason}`)
    return local(reason)
  }

  // DNS resolution check to prevent DNS rebinding
  try {
    // Hordecode R10: check every address the name resolves to, not only the first.
    const found = (await resolver.lookup(hostname, { all: true })) as unknown
    const list = (Array.isArray(found) ? found : [found]) as Array<{ address: string; family: number }>
    let first: { address: string; reason: string } | undefined
    for (const { address, family } of list) {
      const verdict = family === 4 ? classifyIPv4(address) : classifyIPv6(address)
      if (verdict === "public") continue
      const reason = `hostname "${hostname}" resolves to blocked ${family === 4 ? "IP" : "IPv6"} "${address}"`
      if (verdict === "blocked") throw new Error(`SSRF protection: ${reason}`)
      first ??= { address, reason }
    }
    return first ? local(first.reason, `${target} (${first.address})`) : {}
  } catch (e: unknown) {
    if (e instanceof Error && e.message.startsWith("SSRF protection:")) throw e
    throw new Error(`SSRF protection: DNS resolution failed for "${hostname}"`)
  }
}

export async function assertSafeUrl(url: string): Promise<void> {
  const { local } = await inspectUrl(url)
  if (local) throw new Error(local.reason)
}
