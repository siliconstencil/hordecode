import { resolve } from "../util/filesystem"

// SX3b: external importers upsert on the session id and rewrite the directory.
// The same source session may be re-imported in place, but an id that already
// belongs to another directory is refused instead of moved.
export function importDirectoryConflict(existing: string | null | undefined, incoming: string) {
  if (!existing) return false
  return resolve(existing) !== resolve(incoming)
}
