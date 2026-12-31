export * as EscapeTags from "./escape-tags"

/**
 * Escapes the closing tags of our prompt wrappers, in any case or spacing, so stored or quoted text cannot
 * end a wrapper early. Applied when the prompt is built; stored text is left as written.
 */
// opencode f03a54b64 (#71620) packages/core/src/session/runner/to-llm-message.ts escapeCheckpoint.
export function closing(text: string) {
  return text.replace(
    /<\/(conversation-checkpoint|summary|recent-context|conversation|prior-summary|retained-verbatim|system-reminder)(?=[\s/>])([^>]*)>/gi,
    "&lt;/$1$2&gt;",
  )
}
