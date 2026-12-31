// Metadata for a tool part settled to `error` after its process or run died.
//
// message-v2.ts (opencode 1.19.6 message-v2.ts:344) sends an interrupted error
// part that carries a string `metadata.output` to the model as a successful
// result with that output. That fits an in-process user abort (the user saw it),
// but a settle after the owner process exited kept the streaming `output: ""`,
// so the model was told the call succeeded with empty output.
// Here: empty output is dropped, so message-v2 sends `output-error` with the
// error text; partial output is kept with the error appended, so the model sees
// both what ran and that it was interrupted.
export function interruptedMetadata(
  metadata: Record<string, unknown> | undefined,
  error: string,
): Record<string, unknown> {
  const { output, ...rest } = metadata ?? {}
  if (typeof output === "string" && output.trim().length > 0)
    return { ...rest, output: `${output}\n\n[${error}]`, interrupted: true }
  return { ...rest, interrupted: true }
}
