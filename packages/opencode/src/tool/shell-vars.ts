import type { Node } from "web-tree-sitter"
import { ProtectedPath } from "@/permission/protected-path"

// Hordecode-own: what a bash word can hold when the same command line assigns its variables. Upstream opencode
// 1.19.6 packages/opencode/src/tool/shell.ts:369-372 skips every `$` word; Hordecode checks it, so it has to know
// the value. A value counts only when the assignment surely ran before the word; every other assignment that may
// have run since then is checked too. Anything else is unknown and is asked.

type Write = {
  // The node that performs the write: an assignment statement, a `for` loop or a command such as `read`.
  node: Node
  // The possible values; undefined when they cannot be known statically.
  values?: Node[]
  // The one assignment, when `node` is a statement that holds several.
  item?: Node
}

const LIMIT = 64
const LOOPS = new Set(["for_statement", "c_style_for_statement", "while_statement"])
const SUBSHELLS = new Set(["subshell", "command_substitution", "process_substitution"])
// Builtins that write the variables they name.
const WRITERS = new Set(["read", "mapfile", "readarray", "getopts", "let", "unset"])
// Commands that can write any variable of the shell.
const OPAQUE = new Set(["eval", "source", "."])
const NUMERIC = /^\$\(\s*(seq(\s+-?\d+){1,3}|date\s+["']?\+%s(%\d?N)?["']?)\s*\)$/
const REFERENCE = /\$\{(\w+)\}|\$([A-Za-z_]\w*)/g

function contains(outer: Node, inner: Node) {
  return outer.startIndex <= inner.startIndex && inner.endIndex <= outer.endIndex
}

function ancestors(node: Node) {
  const out: Node[] = []
  for (let cur = node.parent; cur; cur = cur.parent) out.push(cur)
  return out
}

function children(node: Node) {
  return node.children.flatMap((item) => (item ? [item] : []))
}

// Quotes inside a word (`"$D"/x`, `/a/"b c"`) are shell syntax, not part of the path.
export function dequote(text: string) {
  return text.replace(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g, (_, a: string | undefined, b: string | undefined) => a ?? b ?? "")
}

function collect(root: Node) {
  const writes = new Map<string, Write[]>()
  const opaque: Node[] = []
  const add = (name: string, write: Write) => writes.set(name, [...(writes.get(name) ?? []), write])
  const names = (node: Node, text: string) => {
    for (const [name] of text.matchAll(/[A-Za-z_]\w*/g)) add(name, { node })
  }

  for (const item of root.descendantsOfType("variable_assignment")) {
    if (!item) continue
    let node = item
    if (node.parent?.type === "variable_assignments") node = node.parent
    // `x=1 cmd` sets x for cmd only; `x=1 > file` has no command and sets it for the shell.
    if (node.parent?.type === "command") {
      if (node.parent.childForFieldName("name")?.text) continue
      node = node.parent
    }
    const target = item.childForFieldName("name")
    if (!target) continue
    const name = target.type === "subscript" ? target.childForFieldName("name")?.text : target.text
    if (!name) continue
    const declared = node.parent?.type === "declaration_command" ? node.parent : undefined
    // `declare -i/-u/-n x=..` stores something other than the text.
    const plain = !declared || children(declared).every((part) => !/^[-+]/.test(part.text) || /^-[xrg]+$/.test(part.text))
    const value = item.childForFieldName("value")
    const direct = target.type !== "subscript" && item.text.startsWith(`${name}=`)
    add(name, { item, node: declared ?? node, values: plain && direct ? (value ? [value] : []) : undefined })
  }
  for (const item of root.descendantsOfType("for_statement")) {
    const name = item?.childForFieldName("variable")?.text
    if (!item || !name) continue
    const values = item.childrenForFieldName("value").flatMap((part) => (part ? [part] : []))
    add(name, { node: item, values: values.length ? values : undefined })
  }
  for (const item of root.descendantsOfType(["declaration_command", "unset_command"])) {
    if (!item) continue
    const keyword = item.child(0)?.text ?? ""
    if (keyword === "export" || keyword === "readonly") continue
    // `declare -n a=b` makes writes to a land in b.
    if (/\s-\w*n/.test(item.text) && item.type === "declaration_command") opaque.push(item)
    for (const part of children(item)) if (part.type === "variable_name") add(part.text, { node: item })
    if (item.type === "unset_command") names(item, item.text)
  }
  for (const item of root.descendantsOfType("command")) {
    if (!item) continue
    const words = children(item)
      .filter((part) => part.type !== "variable_assignment")
      .map((part) => dequote(part.text))
    while (words[0] === "builtin" || words[0] === "command") words.shift()
    if (OPAQUE.has(words[0]!)) opaque.push(item)
    if (WRITERS.has(words[0]!)) names(item, words.slice(1).join(" "))
    if (words[0] === "printf" && words[1]?.startsWith("-v")) names(item, words[1].slice(2) || (words[2] ?? ""))
  }
  return { writes, opaque }
}

// Whether `write` has run on every path that reaches `at`. `works` is a command that is known to succeed.
function dominates(write: Node, at: Node, works?: Node) {
  if (write.type === "for_statement") {
    const body = write.childForFieldName("body")
    return !!body && contains(body, at)
  }
  for (let cur = write; ; ) {
    const parent = cur.parent
    // `x=a & cmd` and a pipeline member run in a child shell.
    if (!parent || parent.type === "pipeline" || cur.nextSibling?.type === "&") return false
    if (contains(parent, at)) {
      if (cur.startIndex >= at.startIndex) return false
      if (parent.type !== "if_statement") return true
      // The branches of an `if` exclude each other; its condition runs before all of them.
      const branch = children(parent).find((part) => contains(part, at))
      const then = children(parent).find((part) => part.type === "then")
      return !/^(elif|else)_clause$/.test(branch?.type ?? "") || cur.startIndex < (then?.startIndex ?? 0)
    }
    // The grammar puts all of `a && b > f` below the redirect; the shell applies it to `b` only.
    if (parent.type === "redirected_statement" && cur.type === "list") {
      cur = parent
      continue
    }
    if (parent.type !== "list") return false
    // The first item of a list always runs; a later one surely ran only behind an unbroken `&&` chain.
    const before = cur.previousSibling?.type === "&&" ? cur.previousSibling.previousSibling : undefined
    const first =
      parent.firstChild?.startIndex === cur.startIndex ||
      (!!works && before?.startIndex === works.startIndex && before.endIndex === works.endIndex)
    if (!first && !(cur.previousSibling?.type === "&&" && parent.nextSibling?.type === "&&")) return false
    cur = parent
  }
}

// Whether `write` may run before `at`.
function reaches(write: Node, at: Node) {
  if (ancestors(write).some((item) => SUBSHELLS.has(item.type) && !contains(item, at))) return false
  if (write.startIndex < at.startIndex) return true
  return ancestors(at).some((item) => item.type === "function_definition" || (LOOPS.has(item.type) && contains(item, write)))
}

// `S="$S"`: the value is read before this assignment runs. In a loop or a function an earlier round may have run it.
function reads(write: Write, at: Node) {
  if (!write.item || !contains(write.item, at)) return false
  return !ancestors(at).some((item) => item.type === "function_definition" || LOOPS.has(item.type))
}

export type Resolved = { words: string[] } | { unknown: true }

export function shellVars(root: Node, works?: Node) {
  const { writes, opaque } = collect(root)
  const functions = root.descendantsOfType("function_definition").length > 0
  const memo = new Map<number, string[] | undefined>()

  // The values `name` can hold at `at`; null when the command line does not write it before.
  function lookup(name: string, at: Node): string[] | undefined | null {
    const seen = (writes.get(name) ?? []).filter((write) => reaches(write.node, at) && !reads(write, at))
    if (!seen.length) return null
    const sure = seen.filter((write) => dominates(write.node, at, works)).at(-1)
    if (!sure) return
    // Text order is not run order for a write inside a function.
    const since = (node: Node) =>
      node.startIndex > sure.node.startIndex || ancestors(node).some((item) => item.type === "function_definition")
    if (opaque.some((item) => reaches(item, at) && since(item))) return
    const out = new Set<string>()
    for (const write of seen) {
      if (write !== sure && !since(write.node)) continue
      if (!write.values) return
      if (!write.values.length) out.add("")
      for (const value of write.values) {
        const items = literal(value)
        if (!items) return
        for (const item of items) out.add(item)
      }
      if (out.size > LIMIT) return
    }
    return [...out]
  }

  // The text an assigned value or a loop word stands for.
  function literal(node: Node): string[] | undefined {
    if (memo.has(node.id)) return memo.get(node.id)
    // A value that needs itself (`x=$x/..` in a loop) is unknown.
    memo.set(node.id, undefined)
    const out = compute(node)
    memo.set(node.id, out)
    return out
  }

  function compute(node: Node): string[] | undefined {
    // Only digits come out of these; any digit stands for all of them.
    if (node.type === "command_substitution" && NUMERIC.test(node.text) && !functions) return ["1"]
    if (node.type === "raw_string") return /[$`]/.test(node.text) ? undefined : [dequote(node.text)]
    if (node.type === "concatenation" && children(node).some((part) => part.type === "raw_string" && /[$`]/.test(part.text)))
      return
    if (!["word", "number", "string", "concatenation", "simple_expansion", "expansion"].includes(node.type)) return
    if (!node.text.includes("$") && !node.text.includes("`")) return [dequote(node.text)]
    const out = expand(node.text, node)
    return out && "words" in out ? out.words : undefined
  }

  // `text` with every variable the command line writes replaced by its values. Environment names stay as
  // `${NAME}` for ProtectedPath.expandWord. Undefined when the word needs no change.
  function expand(text: string, at: Node): Resolved | undefined {
    const plain = dequote(text)
    const names = new Set([...plain.matchAll(REFERENCE)].map((match) => match[1] ?? match[2]!))
    const bound = new Map<string, string[]>()
    for (const name of names) {
      const values = lookup(name, at)
      if (values === undefined) return { unknown: true }
      if (values) bound.set(name, values)
      else if (ProtectedPath.unresolvable("${" + name + "}")) return { unknown: true }
    }
    // `${x:-y}`, `$(cmd)` and backticks stay unknown.
    if (/[$`]/.test(plain.replace(REFERENCE, ""))) return { unknown: true }
    // Outside quotes the shell splits a value at blanks into several words.
    const quoted = /^"(?:[^"\\]|\\.)*"$/.test(text)
    let out = [""]
    let last = 0
    for (const match of [...plain.matchAll(REFERENCE), undefined]) {
      const before = plain.slice(last, match?.index)
      const name = match && (match[1] ?? match[2]!)
      const values = name === undefined ? [""] : (bound.get(name) ?? ["${" + name + "}"])
      if (name !== undefined && !quoted && at.parent?.type !== "variable_assignment" && values.some((v) => /\s/.test(v)))
        return { unknown: true }
      if (out.length * values.length > LIMIT) return { unknown: true }
      out = out.flatMap((item) => values.map((value) => item + before + value))
      last = match ? match.index + match[0].length : last
    }
    return { words: [...new Set(out)] }
  }

  return {
    // What `word`, used at `at`, stands for. Undefined: nothing in it depends on this command line.
    resolve(word: string, at: Node): Resolved | undefined {
      const plain = dequote(word)
      const written = [...plain.matchAll(REFERENCE)].some((match) => {
        const list = writes.get(match[1] ?? match[2]!) ?? []
        return list.some((write) => reaches(write.node, at))
      })
      if (written) return expand(word, at)
      return dequote(word) !== word && !/^(["'])(?:(?!\1).)*\1$/s.test(word) ? { words: [plain] } : undefined
    },
  }
}
