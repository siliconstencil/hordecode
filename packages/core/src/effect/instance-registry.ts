type Disposer = (directory: string) => Promise<void>
type Phase = "normal" | "late"

const disposers = new Set<{ fn: Disposer; phase: Phase }>()

export function registerDisposer(disposer: Disposer, opts?: { phase?: Phase }) {
  const entry = { fn: disposer, phase: opts?.phase ?? "normal" }
  disposers.add(entry)
  return () => {
    disposers.delete(entry)
  }
}

export async function disposeInstance(directory: string) {
  const normal = [...disposers].filter((d) => d.phase === "normal").map((d) => d.fn(directory))
  await Promise.allSettled(normal)
  const late = [...disposers].filter((d) => d.phase === "late").map((d) => d.fn(directory))
  await Promise.allSettled(late)
}
