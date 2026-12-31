/**
 * Hordecode-own (opencode 1.19.6 exits at once): output to a pipe is written later, so `horde export <id> | jq` got the
 * first 64 KB only. An empty write calls back before the rest is out (Bun 1.4.5), end() does not. A reader that has
 * gone reports an error instead, so that ends the wait too. Call it last: nothing can be printed afterwards.
 */
export function flushOutput(out: NodeJS.WriteStream = process.stdout) {
  if (out.isTTY || out.writableEnded) return Promise.resolve()
  return new Promise<void>((resolve) => {
    out.once("error", () => resolve())
    out.end(() => resolve())
  })
}
