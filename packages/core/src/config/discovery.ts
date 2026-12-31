export * as ConfigDiscovery from "./discovery"

import path from "node:path"

// One ordered discovery vocabulary shared by the V1 runtime loader (opencode
// config/paths.ts, config/config.ts) and the V2 location loader (core config.ts), so both
// read the same file set. `hordecode.*` are the primary names; `opencode.*` are the
// lower-priority compatibility names. Within a directory `.json` precedes `.jsonc`; the
// direct project walk reads `.jsonc` before `.json`.
export const families = {
  opencode: ["opencode.json", "opencode.jsonc"],
  hordecode: ["hordecode.json", "hordecode.jsonc"],
} as const

export type Family = keyof typeof families

// Direct project file names for one config prefix in the V1 walk order (.jsonc first).
export function filesFor(name: string): string[] {
  return [`${name}.jsonc`, `${name}.json`]
}

// Every candidate file name the direct project walk visits: opencode family first, then
// hordecode, matching the V1 loader's merge order.
export const names: string[] = [...families.opencode, ...families.hordecode]

// The global directory is also read by the runtime loader's global loader, which
// visits the legacy config.json before both families so hordecode still wins
// (packages/opencode/src/config/config.ts:458-463).
export const globalNames: readonly string[] = ["config.json", ...names]

// Files a config directory contributes. A `.opencode` directory carries only the
// opencode compatibility names and a `.hordecode` directory only the primary hordecode
// names. Any other directory (the global config dir or an explicit CONFIG_DIR) carries
// both families, opencode first so hordecode wins on merge.
export function namesForDirectory(directory: string): readonly string[] {
  const base = path.basename(directory)
  if (base === ".opencode") return families.opencode
  if (base === ".hordecode") return families.hordecode
  return names
}

// env-supplied inputs resolved at call time, so a location layer opened after
// the process started sees the current environment. HORDECODE_* is the primary name and
// OPENCODE_* the compatibility fallback, matching the V1 runtime loader
// (packages/opencode/src/config/config.ts:646,749 and core flag/flag.ts:47,87).
export function envFile(env: Record<string, string | undefined> = process.env): string | undefined {
  return env.HORDECODE_CONFIG ?? env.OPENCODE_CONFIG
}

export function envDirectory(env: Record<string, string | undefined> = process.env): string | undefined {
  return env.HORDECODE_CONFIG_DIR ?? env.OPENCODE_CONFIG_DIR
}

export function envContent(env: Record<string, string | undefined> = process.env): string | undefined {
  return env.HORDECODE_CONFIG_CONTENT ?? env.OPENCODE_CONFIG_CONTENT
}

// Precedence of the non-default inputs, lowest first. The V2 loader inserts them into
// its document list in this order: env file below project files, env directory above
// project files, inline content above every directory, managed settings last
// (packages/opencode/src/config/config.ts:646-808).
export const inputOrder = ["file", "directory", "content", "managed"] as const

export type Input = (typeof inputOrder)[number]
