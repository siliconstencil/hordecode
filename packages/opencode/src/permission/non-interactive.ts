// Hordecode-own: `horde run` refuses every ask it cannot put to a person and sends a correction message that starts
// with this marker. The permission reply passes such a correction to the other pending asks of the tree, so parallel
// calls continue too; any other reject with a message (a TUI reject with feedback) keeps the bare sibling rejection of
// opencode 1.19.6 permission/index.ts:137 and MiMo 0.1.12 permission/index.ts:233.
export const NON_INTERACTIVE_REJECTION = "Non-interactive run: "

export function isNonInteractiveRejection(message: string | undefined): boolean {
  return message?.startsWith(NON_INTERACTIVE_REJECTION) === true
}
