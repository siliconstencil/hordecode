import path from "path"

// Follows opencode 1.19.6 packages/opencode/src/config/entry-name.ts:8-19 (fix e94d46af86, #25713):
// anchored prefix strip on an already-relative path.
function stripPrefix(relativePath: string, prefixes: string[]) {
  const normalized = relativePath.replaceAll("\\", "/")
  for (const prefix of prefixes) {
    if (normalized.startsWith(prefix)) return normalized.slice(prefix.length)
  }
}

export function configEntryNameFromPath(relativePath: string, prefixes: string[]) {
  const candidate = stripPrefix(relativePath, prefixes) ?? path.basename(relativePath)
  const ext = path.extname(candidate)
  return ext.length ? candidate.slice(0, -ext.length) : candidate
}
