import type { AssistantMessage } from "@opencode-ai/sdk/v2"
import type { TuiPlugin, TuiPluginApi } from "@opencode-ai/plugin/tui"
import type { BuiltinTuiPlugin } from "../builtins"
import { createMemo, createSignal, onCleanup, createEffect, Show } from "solid-js"
import { streamingTPS, completedTPS, formatTPS } from "../../util/tps"
import { contextAnswer, contextUsage } from "../../util/context-usage"
import { cacheLineFor, cacheTickDelay, type CacheTTL } from "../../util/cache-state"
import { formatCost } from "../../util/cost"
import { subagentSpend, tokenTotal } from "../../util/session-spend"

const id = "internal:sidebar-telemetry"

// TS1: Hordecode-own counter mode. opencode 1.19.6 has no equivalent, so the
// wire format and persistence key are decided here and judged by this suite.
export type CounterMode = "both" | "turns" | "steps"
export const COUNTER_KV_KEY = "sidebar_telemetry_counter"

export function parseCounterMode(value: unknown): CounterMode {
  if (value === "turns" || value === "steps") return value
  return "both"
}

export function nextCounterMode(mode: CounterMode): CounterMode {
  if (mode === "both") return "turns"
  if (mode === "turns") return "steps"
  return "both"
}

export function counterLabel(counts: { turns: number; steps: number }, mode: CounterMode): string {
  if (mode === "turns") return `${counts.turns} turns`
  if (mode === "steps") return `${counts.steps} steps`
  return `${counts.turns} turns · ${counts.steps} steps`
}

type CounterKv = {
  get: (key: string, fallback: CounterMode) => CounterMode
  set: (key: string, value: CounterMode) => unknown
}

export function cycleCounter(kv: CounterKv, current: CounterMode): CounterMode {
  const next = nextCounterMode(current)
  kv.set(COUNTER_KV_KEY, next)
  return next
}

function formatLatency(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

//  Bulgu C: guard `time.completed` before calling `completedTPS`.
// Mirrors the established `:108` pattern (assemble only when both
// `time.completed` and `time.created` are present). When
// `time.completed` is absent we fall through to `streamingTPS`, which
// already handles the in-flight case; the previous non-null assertion
// crashed if the message existed but completion was not yet recorded.
// Exported so the race-condition can be regression-tested directly.
export function tpsForLast(
  last: AssistantMessage | undefined,
  now: number,
  getCombinedText: () => string,
): number | null {
  if (!last) return null
  if (!last.time.completed) {
    if (!last.time.created) return null
    return streamingTPS(getCombinedText(), last.time.created, now)
  }
  return completedTPS(last.tokens.output, last.tokens.reasoning, last.time.created, last.time.completed)
}

function formatTokens(count: number): string {
  if (count < 1000) return `${count}`
  if (count < 1_000_000) return `${(count / 1000).toFixed(count % 1000 === 0 ? 0 : 1)}K`
  return `${(count / 1_000_000).toFixed(count % 1_000_000 === 0 ? 0 : 1)}M`
}

function renderProgressBar(percent: number, width: number = 5): string {
  const clamped = Math.max(0, Math.min(100, percent))
  const filled = Math.round((clamped / 100) * width)
  const empty = width - filled
  return "■".repeat(filled) + "□".repeat(empty)
}

export function View(props: { api: TuiPluginApi; session_id: string }) {
  const [open, setOpen] = createSignal(true)
  const theme = () => props.api.theme.current
  const messages = createMemo(() => props.api.state.session.messages(props.session_id) ?? [])
  const session = createMemo(() => props.api.state.session.get(props.session_id))
  const cost = createMemo(() => session()?.cost ?? 0)
  // Hordecode: subagents spend in child sessions, so a conversation's shown cost
  // and tokens are its own row plus every descendant's row.
  const subagents = createMemo(() => subagentSpend(props.session_id, (id) => props.api.state.session.children(id)))
  const shownCost = createMemo(() => cost() + subagents().cost)
  const [now, setNow] = createSignal(Date.now())

  const assistants = createMemo(() =>
    messages().filter(
      (m): m is AssistantMessage => m.role === "assistant" && !!(m as AssistantMessage).time?.completed,
    ),
  )

  const lastAssistant = createMemo(() =>
    messages().findLast((item): item is AssistantMessage => item.role === "assistant"),
  )

  // TS1: server counts only. The windowed message list is exactly what this
  // change exists to stop showing as a session total, so it is not a fallback.
  const counts = createMemo(() => props.api.state.session.counts?.(props.session_id))
  const [counterMode, setCounterMode] = createSignal<CounterMode>(
    parseCounterMode(props.api.kv.get(COUNTER_KV_KEY, "both")),
  )
  const counterText = createMemo(() => {
    const value = counts()
    return value ? counterLabel(value, counterMode()) : "--"
  })
  const cycleMode = (event: { stopPropagation(): void }) => {
    event.stopPropagation()
    setCounterMode(cycleCounter(props.api.kv, counterMode()))
  }

  const costModel = createMemo(() => {
    const l = lastAssistant()
    if (!l) return undefined
    return props.api.state.provider?.find((item) => item.id === l.providerID)?.models[l.modelID]
  })

  const isStreaming = createMemo(() => {
    const l = lastAssistant()
    return l && !l.time.completed
  })

  createEffect(() => {
    if (!isStreaming()) return
    const intervalId = setInterval(() => setNow(Date.now()), 250)
    onCleanup(() => clearInterval(intervalId))
  })

  const tps = createMemo(() => {
    const l = lastAssistant()
    return tpsForLast(l, now(), () => {
      if (!l) return ""
      const parts = props.api.state.part(l.id)
      return parts
        .filter((p) => p.type === "text" || p.type === "reasoning")
        .map((p) => ("text" in p ? p.text : ""))
        .join("")
    })
  })

  const tpsLabel = createMemo(() => formatTPS(tps()))

  // Last finished request with token usage: the prompt cache entry it wrote or hit lives from its start time.
  const lastRequest = createMemo(() =>
    messages().findLast(
      (m): m is AssistantMessage =>
        m.role === "assistant" && !!(m as AssistantMessage).time?.completed && (m as AssistantMessage).tokens.output > 0,
    ),
  )
  const [tick, setTick] = createSignal(Date.now())
  const cacheInput = createMemo(() => {
    const l = lastRequest()
    if (!l) return undefined
    const model = props.api.state.provider.find((item) => item.id === l.providerID)?.models[l.modelID] as
      | { cachePromptTTL?: CacheTTL; cost?: { cache?: { write?: number }} }
      | undefined
    return { providerID: l.providerID, start: l.time.created, tokens: l.tokens, model }
  })
  // One timer at a time, only while the cache entry is warm: it re-arms itself from the tick it fires.
  createEffect(() => {
    tick()
    const input = cacheInput()
    if (!input) return
    const delay = cacheTickDelay({ ...input, now: Date.now() })
    if (delay === undefined) return
    const id = setTimeout(() => setTick(Date.now()), delay)
    onCleanup(() => clearTimeout(id))
  })
  const cacheLine = createMemo(() => {
    const input = cacheInput()
    if (!input) return undefined
    return cacheLineFor({ ...input, now: Math.max(tick(), input.start) })
  })

  const contextStats = createMemo(() => {
    const answer = contextAnswer(messages())
    const l = answer?.message
    const model =
      (l ? props.api.state.provider.find((item) => item.id === l.providerID)?.models[l.modelID] : undefined) ??
      props.api.state.provider.map((p) => Object.values(p.models ?? {})[0]).find((m) => m !== undefined)
    if (!model) return { tokens: 0, percent: null, limit: null, cap: null, modelName: l?.modelID ?? null }
    const usage = contextUsage({
      tokens: answer ? answer.tokens : { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      model,
      config: props.api.state.config,
    })
    return { tokens: usage.tokens, percent: usage.percent, limit: usage.limit, cap: usage.cap, modelName: l?.modelID ?? null }
  })

  const stats = createMemo(() => {
    const asts = assistants()
    if (asts.length === 0) return null
    let totalInput = 0
    let totalOutput = 0
    let totalReasoning = 0
    let totalCacheRead = 0
    let totalLatency = 0
    let latencyCount = 0
    for (const a of asts) {
      totalInput += a.tokens.input
      totalOutput += a.tokens.output
      totalReasoning += a.tokens.reasoning
      totalCacheRead += a.tokens.cache.read
      if (a.time.completed && a.time.created) {
        totalLatency += a.time.completed - a.time.created
        latencyCount++
      }
    }
    const denom = totalInput + totalCacheRead
    return {
      steps: asts.length,
      hitRate: denom > 0 ? totalCacheRead / denom : null,
      avgLatency: latencyCount > 0 ? totalLatency / latencyCount : null,
      totalCacheRead,
      totalInput,
      totalOutput,
      totalReasoning,
      totalDenom: denom,
    }
  })

  const totalTokens = createMemo(() => tokenTotal(session()?.tokens) + subagents().tokens)

  const toolStats = createMemo(() => {
    let total = 0
    let errors = 0
    for (const a of assistants()) {
      const parts = props.api.state.part(a.id) ?? []
      for (const p of parts) {
        if (p.type !== "tool") continue
        total++
        if (p.state.status === "error") errors++
      }
    }
    const steps = assistants().length || 1
    return { total, errors, ok: total - errors, perStep: total > 0 ? (total / steps).toFixed(1) : null }
  })

  const contextPercentColor = createMemo(() => {
    const pct = contextStats().percent
    if (pct === null) return theme().textMuted
    if (pct >= 90) return theme().error
    if (pct >= 70) return theme().warning
    return theme().textMuted
  })

  return (
    <box flexShrink={0} gap={0}>
      <box flexDirection="row" justifyContent="space-between" width="100%" onMouseDown={() => setOpen((x) => !x)}>
        <text fg={theme().text}>
          <b>
            {open() ? "▼ " : "▶ "}Telemetry
          </b>
        </text>
        {/* TS1: own handler stops propagation, so only the title toggles the panel. */}
        <text fg={theme().textMuted} onMouseDown={cycleMode}>
          {" "}
          {counterText()}
        </text>
      </box>

      {/* Collapsible key-value grid -- title left, value right */}
      <Show when={open()}>
        <box paddingTop={0} paddingBottom={0} gap={0}>
          {/* Values never wrap: a value wider than the panel (e.g. Tokens once the rsn count appears) would give its row
              a second line and shift the rows below; observed as a blank line under Tokens and merged Tools/Speed rows. */}
          {/* Row 1: Context */}
          <box flexDirection="row" justifyContent="space-between">
            <text fg={theme().text}>{"Context ".padEnd(8)}</text>
            <text fg={theme().textMuted} wrapMode="none">
              <span style={{ fg: theme().text }}>{contextStats().tokens > 0 ? formatTokens(contextStats().tokens) : "—"}</span>
              <Show when={contextStats().limit}>
                {(lim) => <span style={{ fg: theme().textMuted }}>/{formatTokens(lim())}</span>}
              </Show>
              <Show when={contextStats().percent !== null && contextStats().percent !== undefined ? contextStats().percent : undefined}>
                {(pct) => (
                  <span style={{ fg: contextPercentColor() }}>
                    {" "}
                    [{renderProgressBar(pct(), 5)}] {pct()}%
                  </span>
                )}
              </Show>
              <Show when={contextStats().cap}>
                {(cap) => <span style={{ fg: theme().textMuted }}> limit {formatTokens(cap())}</span>}
              </Show>

            </text>
          </box>

          {/* Row 2: Tokens -- compact, dots removed, single space */}
          <box flexDirection="row" justifyContent="space-between">
            <text fg={theme().text}>{"Tokens  ".padEnd(8)}</text>
            <text fg={theme().textMuted} wrapMode="none">
              {stats() ? (
                <>
                  <span style={{ fg: theme().text }}>{formatTokens(stats()?.totalInput ?? 0)}</span> in{" "}
                  <span style={{ fg: theme().text }}>{formatTokens(stats()?.totalOutput ?? 0)}</span> out
                  <Show when={(stats()?.totalReasoning ?? 0) > 0}>
                    {" "}
                    <span style={{ fg: theme().text }}>{formatTokens(stats()?.totalReasoning ?? 0)}</span> rsn
                  </Show>
                </>
              ) : (
                "--"
              )}
            </text>
          </box>

          <box flexDirection="row" justifyContent="space-between">
            <text fg={theme().text}>{"Cache   ".padEnd(8)}</text>
            <text fg={theme().textMuted} wrapMode="none">
              {stats()?.hitRate !== null && stats()?.hitRate !== undefined ? (
                <>
                  <span style={{ fg: theme().text }}>{((stats()?.hitRate ?? 0) * 100).toFixed(1)}%</span> (
                  {formatTokens(stats()?.totalCacheRead ?? 0)}/{formatTokens(stats()?.totalDenom ?? 0)})
                </>
              ) : (
                "--"
              )}
            </text>
          </box>

          <box flexDirection="row" justifyContent="space-between">
            {/* TS1b: "/step, last 100" needs 47 columns at 42 wide, so the
                suffix stays short and the row title carries the scope. */}
            <text fg={theme().text}>{"Tools(100)"}</text>
            <text fg={theme().textMuted} wrapMode="none">
              {toolStats().total === 0 ? (
                "--"
              ) : (
                <>
                  <span style={{ fg: theme().text }}>{toolStats().total}</span>
                  <Show when={toolStats().errors === 0}> · {toolStats().ok} ok</Show>
                  <Show when={toolStats().errors > 0}>
                    <span style={{ fg: theme().error }}> · {toolStats().errors} err</span>
                  </Show>{" "}
                  · {toolStats().perStep}/step
                </>
              )}
            </text>
          </box>

          <box flexDirection="row" justifyContent="space-between">
            <text fg={theme().text}>{"Speed   ".padEnd(8)}</text>
            <text fg={theme().textMuted} wrapMode="none">
              <Show when={tpsLabel()} fallback={"-- t/s"}>
                {(label) => <span style={{ fg: theme().text }}>{label()}</span>}
              </Show>
              <Show when={stats()?.avgLatency}>{(lat) => <> · {formatLatency(lat())}</>}</Show>
            </text>
          </box>

          <Show when={cacheLine()}>
            {(label) => (
              <box flexDirection="row" justifyContent="space-between">
                <text fg={theme().text}>{"TTL     ".padEnd(8)}</text>
                <text fg={theme().textMuted} wrapMode="none">{label()}</text>
              </box>
            )}
          </Show>

          <box flexDirection="row" justifyContent="space-between">
            <text fg={theme().text}>{"Usage   ".padEnd(8)}</text>
            <text fg={theme().textMuted} wrapMode="none">
              <span style={{ fg: theme().text }}>{formatCost(shownCost(), costModel(), lastAssistant()?.providerID)}</span> spent
              <Show when={subagents().cost > 0}>
                {` (incl. ${formatCost(subagents().cost, costModel(), lastAssistant()?.providerID)} subagents)`}
              </Show>
              {" · "}{formatTokens(totalTokens())} tkn
            </text>
          </box>
        </box>
      </Show>
    </box>
  )
}

const tui: TuiPlugin = async (api) => {
  api.slots.register({
    order: 100,
    slots: {
      sidebar_content(_ctx, props) {
        return <View api={api} session_id={props.session_id} />
      },
    },
  })
}

const plugin: BuiltinTuiPlugin = {
  id,
  tui,
}

export default plugin
