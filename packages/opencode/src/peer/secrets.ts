import fs from "node:fs"
import path from "node:path"
import { ProtectedPath } from "@/permission/protected-path"

// Hordecode-own: files a peer-triggered turn may never read or write, whatever the rules allow. Wider than
// ProtectedPath.files(): env files, private keys and credential stores by name.
const NAMES = new Set(["auth.json", "mcp-auth.json", ".npmrc", ".netrc", ".pypirc", ".git-credentials"])
const DIRECTORIES = new Set([".ssh", ".aws", ".gnupg"])
const PATTERNS = [
  /^\.env(\..+)?$/,
  /\.env$/,
  /^id_(rsa|dsa|ecdsa|ed25519)/,
  /\.(pem|key|p12|pfx|keystore|jks)$/,
  /^\.?credentials?(\.(json|ya?ml|toml|ini|txt))?$/,
]

function named(target: string) {
  const full = path.resolve(target)
  const base = path.basename(full).toLowerCase()
  if (base === ".env.example") return false
  if (NAMES.has(base) || PATTERNS.some((pattern) => pattern.test(base))) return true
  return full.split(path.sep).some((segment) => DIRECTORIES.has(segment))
}

export function isSecretPath(target: string): boolean {
  if (named(target) || ProtectedPath.match(target)) return true
  try {
    return named(fs.realpathSync(path.resolve(target)))
  } catch {
    return false
  }
}

// Whether a shell command names a secret file. Static text only: an expanded or computed name passes this check,
// which is why a peer-triggered shell call also always asks the user.
export function commandNamesSecret(command: string): boolean {
  return command
    .split(/[\s;|&<>()'"`=]+/)
    .filter(Boolean)
    .some((word) => !word.startsWith("-") && named(word))
}

export const REFUSAL = "a message from another session never gets credential, key or env files; ask the user directly"

export * as PeerSecrets from "./secrets"
