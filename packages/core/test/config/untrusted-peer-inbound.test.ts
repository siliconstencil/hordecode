import { describe, expect, test } from "bun:test"
import { ConfigUntrusted } from "../../src/config/untrusted"

// Hordecode-own: a project outside every trusted root may tighten peer.inbound, never loosen it. The rule lives in
// the untrusted-config filter (config/untrusted.ts); this pins what the peer channel needs from it.
describe("peer.inbound from an untrusted project", () => {
  test("cannot loosen the user's setting, can deny", () => {
    const applied = (inbound: string) =>
      (ConfigUntrusted.sanitize({ peer: { inbound } } as never).config as { peer?: { inbound?: string } }).peer?.inbound
    expect(applied("auto")).toBeUndefined()
    expect(applied("deny")).toBe("deny")
  })
})
