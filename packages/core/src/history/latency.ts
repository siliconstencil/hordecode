export * as HistoryLatency from "./latency"

// Fork addition: upstream opencode v1.19.6 and MiMo v0.1.11 do not measure history
// search. A ring of the last 200 search durations in this process; the archive
// the latency trigger reads its p95.
const SIZE = 200
const samples: number[] = []
let next = 0

export function record(ms: number) {
  if (!Number.isFinite(ms) || ms < 0) return
  if (samples.length < SIZE) samples.push(ms)
  else samples[next] = ms
  next = (next + 1) % SIZE
}

export function p95() {
  if (samples.length < 20) return undefined
  const sorted = [...samples].sort((a, b) => a - b)
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!)
}

export function resetForTest() {
  samples.length = 0
  next = 0
}
