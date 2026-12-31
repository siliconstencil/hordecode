import type { Node } from "web-tree-sitter"

// Hordecode-own: the same bash command with its words written the plain way. The permission checks read words as text, so
// `cat .en\v`, `r"m" -rf src`, `cat $'\x2eenv'` and `cat $(echo .env)` named nothing they know. The shell removes the
// quoting before it runs the command; the checks have to see that result too. The caller judges both texts.
// opencode 1.19.6/2.5.0 and MiMo 0.1.12 have no such step.

const WORDS = new Set(["word", "concatenation", "string", "ansi_c_string", "translated_string", "command_substitution"])
const PLAIN = /^[\w@%+=:,./~*?[\]{}-]+$/

const ESCAPES: Record<string, string> = { a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" }

function ansi(text: string) {
  return text.replace(
    /\\(?:x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8})|([0-7]{1,3})|c(.)|([\s\S]))/g,
    (_, x?: string, u?: string, U?: string, octal?: string, control?: string, other?: string) => {
      const hex = x ?? u ?? U
      if (hex) return Number.parseInt(hex, 16) <= 0x10ffff ? String.fromCodePoint(Number.parseInt(hex, 16)) : ""
      if (octal) return String.fromCharCode(Number.parseInt(octal, 8) & 0xff)
      if (control) return String.fromCharCode(control.charCodeAt(0) & 0x1f)
      return ESCAPES[other!] ?? other!
    },
  )
}

function closing(text: string, from: number) {
  for (let i = from; i < text.length; i++) {
    if (text[i] === "\\") i++
    else if (text[i] === "'") return i
  }
  return -1
}

type Word = {
  // What the shell makes of the word; variables stay as written.
  text: string
  variable: boolean
}

// Undefined when the word holds something only the run can tell.
function plainWord(text: string): Word | undefined {
  let out = ""
  let variable = false
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === "\\") {
      const next = text[++i]
      if (next === undefined) return
      if (next === "\n") continue
      if (quoted && !'$`"\\'.includes(next)) out += "\\"
      out += next
      continue
    }
    if (char === '"') {
      quoted = !quoted
      continue
    }
    if (char === "'" && !quoted) {
      const end = text.indexOf("'", i + 1)
      if (end < 0) return
      out += text.slice(i + 1, end)
      i = end
      continue
    }
    if (char === "`") return
    if (char !== "$") {
      out += char
      continue
    }
    const next = text[i + 1]
    if (!quoted && next === "'") {
      const end = closing(text, i + 2)
      if (end < 0) return
      out += ansi(text.slice(i + 2, end))
      i = end
      continue
    }
    if (!quoted && next === '"') continue
    const name = /^\$(\w+|\{\w+\})/.exec(text.slice(i))
    if (!name) return
    variable = true
    out += name[0]
    i += name[0].length - 1
  }
  return { text: out, variable }
}

// `$(echo TEXT)` and `$(printf TEXT)` with nothing to work out are TEXT.
function constant(node: Node): string | undefined {
  const inner = node.namedChildren.filter((item) => item !== null)
  if (inner.length !== 1 || inner[0].type !== "command") return
  const words = inner[0].namedChildren.map((item) => (item ? plainWord(item.text) : undefined))
  if (words.some((word) => !word || word.variable)) return
  const [head, ...rest] = words.map((word) => word!.text)
  const name = head.split("/").at(-1)
  if (name !== "echo" && name !== "printf") return
  while (name === "echo" && /^-[neE]+$/.test(rest[0] ?? "")) rest.shift()
  if (name === "printf" && rest[0]?.startsWith("-")) return
  if (name === "printf" && rest[0]?.includes("%")) {
    if (!/^(%s(\\n)?)$/.test(rest[0])) return
    rest.shift()
  }
  return rest.join(" ").replace(/(\\n|\n)+$/, "")
}

function render(word: Word) {
  if (word.variable) return `"${word.text.replace(/["`\\]/g, "\\$&")}"`
  if (PLAIN.test(word.text)) return word.text
  return `'${word.text.replaceAll("'", `'\\''`)}'`
}

function respelled(node: Node): string | undefined {
  const text = node.text
  // `\;` ends a `find -exec`; the plain character would end the statement.
  if (/^\\[;(){}!]$/.test(text)) return
  // One pair of double quotes: only a line continuation inside it changes the name.
  if (node.type === "string" && !text.includes("\\\n") && !/[`]|\$\(/.test(text)) return
  if (node.type === "word" && !text.includes("\\")) return
  let source = text
  const base = node.startIndex
  const inside = node.type === "command_substitution" ? [node] : node.descendantsOfType("command_substitution")
  for (const item of inside.toReversed()) {
    if (!item) continue
    const value = constant(item)
    if (value === undefined) return
    // Unquoted, the shell splits the text into words; as the whole word it can simply stand there.
    if (item === node) return value
    source = source.slice(0, item.startIndex - base) + value + source.slice(item.endIndex - base)
  }
  const word = plainWord(source)
  if (!word) return
  // `"$D"/x` is read as it is.
  const hidden = inside.length > 0 || /\\|\$['"]/.test(text)
  if (word.variable && !hidden && node.parent?.type !== "command_name") return
  const out = render(word)
  return out === text ? undefined : out
}

/** The command text without the line breaks inside its words (`cat .e\\<newline>nv`); undefined when it has none. */
export function joinLines(root: Node): string | undefined {
  // Inside single quotes and in a heredoc with a quoted delimiter the backslash is text.
  const kept = root.descendantsOfType(["raw_string", "heredoc_body", "comment"])
  let changed = false
  const out = root.text.replace(/(?<=[^\s\\])\\\n(?=\S)/g, (match, offset: number) => {
    const at = root.startIndex + offset
    if (kept.some((item) => item && item.startIndex <= at && at < item.endIndex)) return match
    changed = true
    return ""
  })
  return changed ? out : undefined
}

/** The command text in plain spelling; undefined when it is already plain. */
export function respell(root: Node): string | undefined {
  const edits: { start: number; end: number; text: string }[] = []
  const visit = (node: Node) => {
    if (WORDS.has(node.type)) {
      const text = respelled(node)
      if (text !== undefined) {
        edits.push({ start: node.startIndex, end: node.endIndex, text })
        return
      }
    }
    for (const child of node.children) if (child) visit(child)
  }
  visit(root)
  if (!edits.length) return
  let out = root.text
  for (const edit of edits.toReversed())
    out = out.slice(0, edit.start - root.startIndex) + edit.text + out.slice(edit.end - root.startIndex)
  return out
}
