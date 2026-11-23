import fs from "node:fs"
import path from "node:path"

// XH slice 3 (SX1): who may deliver a peer message to this instance. The
// policy is always the receiver's own config; the sender never decides.
export type PeerAcceptMode = "off" | "same-directory" | "allowlist"

export type PeerRefusalReason = "accept-off" | "cross-directory" | "not-in-allowlist" | "directory-mismatch"

export type PeerAdmission = { admitted: true; hold: boolean } | { admitted: false; reason: PeerRefusalReason }

/**
 * Canonical form of a directory for comparison. A peer instance registers the
 * directory it was started in; the same path may reach us through a symlink or
 * a relative form, so compare real paths and fall back to resolve() when the
 * directory is gone.
 */
export function realDirectory(directory: string): string {
  try {
    return fs.realpathSync(directory)
  } catch {
    return path.resolve(directory)
  }
}

function allowlistEntries(allowlist: readonly string[]): { ids: string[]; directories: string[] } {
  const ids: string[] = []
  const directories: string[] = []
  for (const raw of allowlist) {
    const entry = raw.trim()
    if (!entry) continue
    if (path.isAbsolute(entry)) directories.push(realDirectory(entry))
    else ids.push(entry)
  }
  return { ids, directories }
}

/**
 * Admit or refuse one sender for one receiver.
 *
 * - `off`: every sender is refused, including a same-directory one. This is
 *   the default, so an instance that enables peer but never sets accept still
 *   refuses inbound messages with a receipt and an audit row instead of
 *   delivering them.
 * - `same-directory`: only a sender whose realpath equals the receiver's
 *   directory is admitted.
 * - `allowlist`: same as same-directory, plus an explicit instance id, or a
 *   listed directory. A directory admits the sender but holds its first
 *   message (`known === false`) for the hold window so the human can see the
 *   new instance id before a cross-directory conversation starts.
 */
export function admitPeer(input: {
  mode: PeerAcceptMode
  allowlist: readonly string[]
  receiverDirectory: string
  sender: { instanceId: string; directory: string }
  known?: boolean
}): PeerAdmission {
  if (input.mode === "off") return { admitted: false, reason: "accept-off" }
  const receiver = realDirectory(input.receiverDirectory)
  if (receiver === realDirectory(input.sender.directory)) return { admitted: true, hold: false }
  if (input.mode === "same-directory") return { admitted: false, reason: "cross-directory" }
  const entries = allowlistEntries(input.allowlist)
  if (entries.ids.includes(input.sender.instanceId)) return { admitted: true, hold: false }
  if (entries.directories.includes(realDirectory(input.sender.directory))) {
    return { admitted: true, hold: input.known !== true }
  }
  return { admitted: false, reason: "not-in-allowlist" }
}
