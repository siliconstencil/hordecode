import path from "path"

// Hordecode-own: one rule for comparing paths on case-insensitive filesystems. Windows and macOS
// (default APFS/HFS+) treat `C:\Users\A` and `c:\users\a` as the same directory; Linux does not.
// Fold for comparison only: a folded path is never stored, shown or opened.
// `platform` is a seam so tests can force a platform; production reads process.platform.
export const seam: { platform: NodeJS.Platform | undefined } = { platform: undefined }

export function insensitive(platform: NodeJS.Platform = seam.platform ?? process.platform) {
  return platform === "win32" || platform === "darwin"
}

export function fold(p: string) {
  return insensitive() ? p.toLowerCase() : p
}

export function equal(a: string, b: string) {
  return fold(a) === fold(b)
}

function trim(root: string) {
  if (root.length > 1 && (root.endsWith("/") || root.endsWith("\\")) && path.parse(root).root !== root)
    return root.slice(0, -1)
  return root
}

/** True when `child` is `root` itself or nested under it, folding case where the platform does. */
export function within(root: string, child: string) {
  const r = fold(trim(root))
  const c = fold(child)
  if (c === r) return true
  const base = r.endsWith(path.sep) ? r : r + path.sep
  return c.startsWith(base)
}

/** The part of `child` below `root` (original case), or undefined when it is not inside. */
export function below(root: string, child: string) {
  if (!within(root, child)) return undefined
  const r = trim(root)
  return child.slice(r.length).replace(/^[\\/]+/, "")
}

export * as PathCase from "./path-case"
