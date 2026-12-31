// Hordecode: `/find <text>` reached the server as an unknown command ("Command not found:
// find") because client slashes match only the bare token. The prompt hands the query here and triggers session.find.
import { createSignal } from "solid-js"

const [findRequest, setFindRequest] = createSignal<string>()
export { findRequest, setFindRequest }

/** `/find` or `/find <query>` on the first line; returns the query ("" for bare). */
export function matchFindInput(text: string): string | undefined {
  const m = /^\/find(?:\s+(.*))?$/s.exec(text.trim())
  return m ? (m[1] ?? "").trim() : undefined
}
