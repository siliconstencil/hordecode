import { createStore } from "solid-js/store"
import { dirname } from "node:path"
import { createMemo, For, Match, onCleanup, Show, Switch } from "solid-js"
import { Portal, useRenderer, useTerminalDimensions, type JSX } from "@opentui/solid"
import type { BoxRenderable, ScrollBoxRenderable, TextareaRenderable } from "@opentui/core"
import { useTheme, selectedForeground } from "../../context/theme"
import type { PermissionRequest } from "@opencode-ai/sdk/v2"
import { useSDK } from "../../context/sdk"
import { SplitBorder } from "../../ui/border"
import { useSync } from "../../context/sync"
import { useProject } from "../../context/project"
import { filetype } from "../../util/filetype"
import { Locale } from "../../util/locale"
import { webSearchProviderLabel } from "../../util/tool-display"
import { getScrollAcceleration } from "../../util/scroll"
import { useTuiConfig } from "../../config"
import { OPENCODE_BASE_MODE, useBindings, useCommandShortcut } from "../../keymap"
import { usePathFormatter } from "../../context/path-format"
import { offersAlways } from "../../util/permission-auto"
import { decideDialogCtrlC, isCtrlCPress, useExitIntentOptional } from "../../exit-intent"
import { claimDraftKey, claimDraftReturn, useDialogDraft } from "../../component/prompt/dialog-draft"

type PermissionStage = "permission" | "always" | "reject"

function EditBody(props: { request: PermissionRequest }) {
  const themeState = useTheme()
  const theme = themeState.theme
  const syntax = themeState.syntax
  const config = useTuiConfig()
  const dimensions = useTerminalDimensions()

  const filepath = createMemo(() => {
    const value = props.request.metadata?.filepath
    return typeof value === "string" ? value : ""
  })
  const diff = createMemo(() => {
    const value = props.request.metadata?.diff
    return typeof value === "string" ? value : ""
  })

  const view = createMemo(() => {
    const diffStyle = config.diff_style
    if (diffStyle === "stacked") return "unified"
    return dimensions().width > 120 ? "split" : "unified"
  })

  const ft = createMemo(() => filetype(filepath()))
  const scrollAcceleration = createMemo(() => getScrollAcceleration(config))
  let box: ScrollBoxRenderable | undefined
  useScrollKeys(
    () => box,
    () => diff() !== "",
  )

  return (
    <box flexDirection="column" gap={1}>
      <Show when={diff()}>
        <scrollbox
          ref={(value: ScrollBoxRenderable) => (box = value)}
          height="100%"
          scrollAcceleration={scrollAcceleration()}
          verticalScrollbarOptions={{
            trackOptions: {
              backgroundColor: theme.background,
              foregroundColor: theme.borderActive,
            },
          }}
        >
          <diff
            diff={diff()}
            view={view()}
            filetype={ft()}
            syntaxStyle={syntax()}
            showLineNumbers={true}
            width="100%"
            wrapMode="word"
            fg={theme.text}
            addedBg={theme.diffAddedBg}
            removedBg={theme.diffRemovedBg}
            contextBg={theme.diffContextBg}
            addedSignColor={theme.diffHighlightAdded}
            removedSignColor={theme.diffHighlightRemoved}
            lineNumberFg={theme.diffLineNumber}
            lineNumberBg={theme.diffContextBg}
            addedLineNumberBg={theme.diffAddedLineNumberBg}
            removedLineNumberBg={theme.diffRemovedLineNumberBg}
          />
        </scrollbox>
      </Show>
      <Show when={!diff()}>
        <box paddingLeft={1}>
          <text fg={theme.textMuted}>No diff provided</text>
        </box>
      </Show>
    </box>
  )
}

function TextBody(props: { title: string; description?: string; icon?: string }) {
  const { theme } = useTheme()
  return (
    <>
      <box flexDirection="row" gap={1} paddingLeft={1}>
        <Show when={props.icon}>
          <text fg={theme.textMuted} flexShrink={0}>
            {props.icon}
          </text>
        </Show>
        <text fg={theme.textMuted}>{props.title}</text>
      </box>
      <Show when={props.description}>
        <box paddingLeft={1}>
          <text fg={theme.text}>{props.description}</text>
        </box>
      </Show>
    </>
  )
}

function textValue(value: unknown) {
  return typeof value === "string" ? value : ""
}

function numberValue(value: unknown) {
  return typeof value === "number" ? String(value) : ""
}

function displayValue(value: unknown) {
  return typeof value === "string" ? value : JSON.stringify(value)
}

function wrapText(value: string, width = 48) {
  const lines: string[] = []
  for (let index = 0; index < value.length; index += width) lines.push(value.slice(index, index + width))
  return lines
}

function wrapPath(value: string, width = 48) {
  const segments = value.replace(/\\/g, "/").split("/")
  const lines: string[] = []
  let line = ""
  for (const segment of segments) {
    const next = line + (line && segment ? "/" : "") + segment
    if (line && next.length > width) {
      lines.push(line)
      line = segment
    } else line = next
  }
  if (line) lines.push(line)
  return lines
}

const NO_INPUT: Record<string, unknown> = {}

export function PermissionPrompt(input: { request: PermissionRequest; directory?: string }) {
  // Hordecode-own: the caller passes the first entry of a list that every session update builds again. Read raw, each
  // update rebuilt the question: the selection fell back to "Allow once" under the user's finger and the old scroll box
  // stayed on the renderer. The memo passes on only a different request; a new request id starts a new question.
  const request = createMemo(() => input.request)
  return (
    <Show when={request().id} keyed>
      {(_id: string) => <PermissionQuestion request={request()} directory={input.directory} />}
    </Show>
  )
}

function PermissionQuestion(props: { request: PermissionRequest; directory?: string }) {
  const sdk = useSDK()
  const project = useProject()
  const sync = useSync()
  const [store, setStore] = createStore({
    stage: "permission" as PermissionStage,
  })
  const pathFormatter = usePathFormatter()
  const exitIntent = useExitIntentOptional()

  // Hordecode-own (dialog draft): typed text goes to the hidden composer's draft, not to nobody.
  useDialogDraft({ active: () => store.stage !== "reject", reserved: () => PERMISSION_KEYS })

  const session = createMemo(() => sync.data.session.find((s) => s.id === props.request.sessionID))

  // FORK_DELTA: opencode 1.19.6 packages/tui/src/routes/session/permission.tsx:453,549,624 bind
  // Ctrl+C (app.exit) on the permission prompt to "reject" only. The prompt replaces the composer,
  // so during a busy turn the first Ctrl+C was spent on the reject while the running tools kept
  // going (a doom_loop ask raised by three identical parallel bash calls).
  // A Ctrl+C press while the session is busy now rejects the ask directly (no reject-message
  // stage) and interrupts the turn through the shared exit intent. Escape and idle Ctrl+C keep
  // the upstream behaviour.
  const stopOnCtrlC = (ctx: { event?: { name?: string; ctrl?: boolean } } | undefined) => {
    // The asking session is the one whose turn waits on this prompt.
    const busy = (sync.data.session_status?.[props.request.sessionID]?.type ?? "idle") !== "idle"
    if (!exitIntent || decideDialogCtrlC({ ctrlC: isCtrlCPress(ctx?.event), busy }) !== "stop") return false
    const sid = props.request.sessionID
    const rid = props.request.id
    sdk.client.permission
      .reply({ reply: "reject", requestID: rid, directory: props.directory, workspace: project.workspace.current() })
      .then(() => sync.removePermissionOptimistic(sid, rid))
      .catch(() => sync.removePermissionOptimistic(sid, rid))
    exitIntent.ctrlC()
    return true
  }

  const input = createMemo(() => {
    const tool = props.request.tool
    if (!tool) return NO_INPUT
    const parts = sync.data.part[tool.messageID] ?? []
    for (const part of parts) {
      if (part.type === "tool" && part.callID === tool.callID && part.state.status !== "pending") {
        return part.state.input ?? NO_INPUT
      }
    }
    return NO_INPUT
  })

  const { theme } = useTheme()

  return (
    <Switch>
      <Match when={store.stage === "always"}>
        <Prompt
          title="Always allow"
          body={
            <Switch>
              <Match when={props.request.always.length === 1 && props.request.always[0] === "*"}>
                <TextBody title={"This will allow " + props.request.permission + " until Hordecode is restarted. Undo: /approvals"} />
              </Match>
              <Match when={props.request.permission === "session_contact"}>
                <TextBody
                  title={`This will allow this session and its subagents to reach ${textValue(props.request.metadata?.title) || textValue(props.request.metadata?.to)} until Hordecode is restarted. Undo: /approvals`}
                />
              </Match>
              {/* Hordecode-own (session_approval consent): standing answer for this child's permission questions. */}
              <Match when={props.request.permission === "session_approval"}>
                <TextBody
                  title={
                    props.request.metadata?.action === "grant-approval"
                      ? `This will allow permission asks of ${textValue(props.request.metadata?.target) === "all" ? "any child" : textValue(props.request.metadata?.title) || textValue(props.request.metadata?.child)} to be auto-approved until Hordecode is restarted. Undo: /approvals`
                      : `This will allow this session to answer permission questions of ${textValue(props.request.metadata?.title) || textValue(props.request.metadata?.child)} without asking until Hordecode is restarted. Undo: /approvals`
                  }
                />
              </Match>
              <Match when={true}>
                <box paddingLeft={1} gap={1}>
                  <text fg={theme.textMuted}>This will allow the following patterns until Hordecode is restarted. Undo: /approvals</text>
                  <box>
                    <For each={props.request.always}>
                      {(pattern) => (
                        <text fg={theme.text}>
                          {"- "}
                          {pattern}
                        </text>
                      )}
                    </For>
                  </box>
                </box>
              </Match>
            </Switch>
          }
          options={{ confirm: "Confirm", cancel: "Cancel" }}
          escapeKey="cancel"
          onCtrlC={stopOnCtrlC}
          onSelect={(option) => {
            setStore("stage", "permission")
            if (option === "cancel") return
            {
              const sid = props.request.sessionID
              const rid = props.request.id
              sdk.client.permission
                .reply({
                  reply: "always",
                  requestID: rid,
                  directory: props.directory,
                  workspace: project.workspace.current(),
                })
                .then(() => sync.removePermissionOptimistic(sid, rid))
                .catch(() => sync.removePermissionOptimistic(sid, rid))
            }
          }}
        />
      </Match>
      <Match when={store.stage === "reject"}>
        <RejectPrompt
          onCtrlC={stopOnCtrlC}
          onConfirm={(message) => {
            const sid = props.request.sessionID
            const rid = props.request.id
            sdk.client.permission
              .reply({
                reply: "reject",
                requestID: rid,
                directory: props.directory,
                message: message || undefined,
                workspace: project.workspace.current(),
              })
              .then(() => sync.removePermissionOptimistic(sid, rid))
              .catch(() => sync.removePermissionOptimistic(sid, rid))
          }}
          onCancel={() => {
            setStore("stage", "permission")
          }}
        />
      </Match>
      <Match when={store.stage === "permission"}>
        {(() => {
          const info = () => {
            const permission = props.request.permission
            const data = input()

            if (permission === "edit") {
              const raw = props.request.metadata?.filepath
              const filepath = typeof raw === "string" ? raw : ""
              return {
                icon: "→",
                title: `Edit ${pathFormatter.format(filepath)}`,
                body: <EditBody request={props.request} />,
                ownScroll: true,
              }
            }

            if (permission === "read") {
              // A shell command or a grep that reads an env file asks here too; it has no filePath, only the patterns.
              const raw = data.filePath
              const filePath =
                typeof raw === "string" ? raw : (props.request.patterns ?? []).filter((item) => item !== "*").join(", ")
              return {
                icon: "→",
                title: `Read ${pathFormatter.format(filePath)}`,
                body: (
                  <Show when={filePath}>
                    <box paddingLeft={1}>
                      <text fg={theme.textMuted}>{"Path: " + pathFormatter.format(filePath)}</text>
                      <Show when={props.request.metadata?.command}>
                        <text fg={theme.textMuted}>{"Command: " + String(props.request.metadata?.command)}</text>
                      </Show>
                    </box>
                  </Show>
                ),
              }
            }

            if (permission === "glob") {
              const pattern = typeof data.pattern === "string" ? data.pattern : ""
              return {
                icon: "✱",
                title: `Glob "${pattern}"`,
                body: (
                  <Show when={pattern}>
                    <box paddingLeft={1}>
                      <text fg={theme.textMuted}>{"Pattern: " + pattern}</text>
                    </box>
                  </Show>
                ),
              }
            }

            if (permission === "grep") {
              const pattern = typeof data.pattern === "string" ? data.pattern : ""
              return {
                icon: "✱",
                title: `Grep "${pattern}"`,
                body: (
                  <Show when={pattern}>
                    <box paddingLeft={1}>
                      <text fg={theme.textMuted}>{"Pattern: " + pattern}</text>
                    </box>
                  </Show>
                ),
              }
            }

            if (permission === "list") {
              const raw = data.path
              const dir = typeof raw === "string" ? raw : ""
              return {
                icon: "→",
                title: `List ${pathFormatter.format(dir)}`,
                body: (
                  <Show when={dir}>
                    <box paddingLeft={1}>
                      <text fg={theme.textMuted}>{"Path: " + pathFormatter.format(dir)}</text>
                    </box>
                  </Show>
                ),
              }
            }

            if (permission === "bash") {
              const title =
                typeof data.description === "string" && data.description ? data.description : "Shell command"
              const command = typeof data.command === "string" ? data.command : ""
              return {
                icon: "#",
                title,
                body: (
                  <Show when={command}>
                    <box paddingLeft={1}>
                      <text fg={theme.text}>{"$ " + command}</text>
                    </box>
                  </Show>
                ),
              }
            }

            // Forced-ask memory removal (opencode/src/tool/memory-forget.ts): the ask carries
            // the row identity and the exact path. Show every field a human needs to judge it.
            if (permission === "memory_forget") {
              const meta = props.request.metadata ?? {}
              const id = numberValue(meta.id)
              const mode = textValue(meta.mode) || "archive"
              const scope = textValue(meta.scope)
              const scopeID = textValue(meta.scope_id)
              const type = textValue(meta.type)
              const path = textValue(meta.path)
              const formattedPath = path ? pathFormatter.format(path) : ""
              const file = formattedPath.split(/[\\/]/).pop() ?? ""
              const bytes = numberValue(meta.bytes)
              const pathLines = wrapPath("Path: " + formattedPath)
              const identity = [id && "Id: " + id, scope && "Scope: " + scope, scopeID && "Scope ID: " + scopeID]
                .filter(Boolean)
                .join("  ")
              const facts = [type && "Type: " + type, bytes && "Bytes: " + bytes].filter(Boolean).join("  ")
              return {
                icon: "#",
                title: `Forget memory${id ? " #" + id : ""}`,
                body: (
                  <box paddingLeft={1} flexDirection="column">
                    <For each={pathLines}>{(line) => <text fg={theme.text}>{line}</text>}</For>
                    <Show when={file}>
                      <text fg={theme.text}>{"File: " + file}</text>
                    </Show>
                    <Show when={identity}>
                      <For each={wrapText(identity)}>{(line) => <text fg={theme.textMuted}>{line}</text>}</For>
                    </Show>
                    <Show when={facts}>
                      <For each={wrapText(facts)}>{(line) => <text fg={theme.textMuted}>{line}</text>}</For>
                    </Show>
                    <text fg={theme.textMuted}>{"Mode: " + mode}</text>
                  </box>
                ),
              }
            }

            // Forced-ask delete confirmation (opencode/src/tool/shell.ts askDelete): the ask carries
            // the full command and the paths it removes in metadata, so show both like the bash branch above.
            if (permission === "bash_delete") {
              const meta = props.request.metadata ?? {}
              const command = textValue(meta.command) || textValue(data.command)
              const deletes = Array.isArray(meta.deletes)
                ? meta.deletes.filter((p): p is string => typeof p === "string")
                : Array.isArray(data.deletes)
                  ? data.deletes.filter((p): p is string => typeof p === "string")
                  : (props.request.patterns ?? []).filter((p): p is string => typeof p === "string")
              return {
                icon: "#",
                title: "Deleting shell command",
                body: (
                  <>
                    <box paddingLeft={1} flexDirection="column" flexShrink={0}>
                      <text fg={theme.text} wrapMode="char" flexShrink={0}>
                        {"$ " + command}
                      </text>
                      <Show when={deletes.length > 0}>
                        <text fg={theme.textMuted} flexShrink={0}>
                          Removes
                        </text>
                        <For each={deletes}>
                          {(p) => (
                            <text fg={theme.text} wrapMode="char" flexShrink={0}>
                              {"- " + p}
                            </text>
                          )}
                        </For>
                      </Show>
                    </box>
                  </>
                ),
              }
            }

            // Hordecode-own forced ask (opencode/src/tool/shell.ts isHostState): host state outside the project.
            if (permission === "bash_host_state") {
              const meta = props.request.metadata ?? {}
              const command = textValue(meta.command) || textValue(data.command)
              return {
                icon: "#",
                title: "Shell command changes host state outside the project",
                body: (
                  <>
                    <box paddingLeft={1} flexDirection="column" flexShrink={0}>
                      <text fg={theme.text} wrapMode="char" flexShrink={0}>
                        {"$ " + command}
                      </text>
                      <text fg={theme.textMuted} flexShrink={0}>
                        Installs units, timers, linger or scheduled jobs that outlive this session.
                      </text>
                    </box>
                  </>
                ),
              }
            }

            // Hordecode-own (opencode/src/tool/shell-publish.ts): the effect leaves this machine.
            if (permission === "bash_publish") {
              const command = textValue(props.request.metadata?.command) || textValue(data.command)
              return {
                icon: "#",
                title: "Shell command publishes or reaches another conversation",
                body: (
                  <box paddingLeft={1} flexDirection="column" flexShrink={0}>
                    <text fg={theme.text} wrapMode="char" flexShrink={0}>
                      {"$ " + command}
                    </text>
                    <text fg={theme.textMuted} flexShrink={0}>
                      Others can see the result, and it may not be possible to take it back.
                    </text>
                  </box>
                ),
              }
            }

            if (permission === "task") {
              const type = typeof data.subagent_type === "string" ? data.subagent_type : "Unknown"
              const desc = typeof data.description === "string" ? data.description : ""
              return {
                icon: "#",
                title: `${Locale.titlecase(type)} Task`,
                body: (
                  <Show when={desc}>
                    <box paddingLeft={1}>
                      <text fg={theme.text}>{"◉ " + desc}</text>
                    </box>
                  </Show>
                ),
              }
            }

            // Fork delta (no upstream 1.19.6 counterpart): name the local address.
            if (permission === "webfetch_local") {
              const meta = props.request.metadata ?? {}
              const url = textValue(meta.url)
              return {
                icon: "%",
                title: `Fetch a local network address: ${textValue(meta.address)}`,
                body: (
                  <box paddingLeft={1} flexDirection="column">
                    <For each={wrapText("URL: " + url)}>{(line) => <text fg={theme.textMuted}>{line}</text>}</For>
                  </box>
                ),
              }
            }

            if (permission === "webfetch") {
              const url = typeof data.url === "string" ? data.url : ""
              return {
                icon: "%",
                title: `WebFetch ${url}`,
                body: (
                  <Show when={url}>
                    <box paddingLeft={1}>
                      <text fg={theme.textMuted}>{"URL: " + url}</text>
                    </box>
                  </Show>
                ),
              }
            }

            if (permission === "websearch") {
              const query = typeof data.query === "string" ? data.query : ""
              return {
                icon: "◈",
                title: `${webSearchProviderLabel(data.provider)} "${query}"`,
                body: (
                  <Show when={query}>
                    <box paddingLeft={1}>
                      <text fg={theme.textMuted}>{"Query: " + query}</text>
                    </box>
                  </Show>
                ),
              }
            }

            if (permission === "external_directory") {
              const meta = props.request.metadata ?? {}
              const parent = typeof meta["parentDir"] === "string" ? meta["parentDir"] : undefined
              const filepath = typeof meta["filepath"] === "string" ? meta["filepath"] : undefined
              const pattern = props.request.patterns?.[0]
              const derived =
                typeof pattern === "string" ? (pattern.includes("*") ? dirname(pattern) : pattern) : undefined

              const raw = parent ?? filepath ?? derived
              const dir = pathFormatter.format(raw)
              const patterns = (props.request.patterns ?? []).filter((p): p is string => typeof p === "string")

              return {
                icon: "←",
                title:
                  patterns.length > 1
                    ? `Access ${patterns.length} external directories`
                    : `Access external directory ${dir}`,
                body: (
                  <Show when={patterns.length > 0}>
                    <>
                      <box paddingLeft={1} flexDirection="column" flexShrink={0}>
                        <Show when={typeof meta["command"] === "string"}>
                          <text fg={theme.textMuted} flexShrink={0}>
                            {"Command: " + String(meta["command"])}
                          </text>
                        </Show>
                        <text fg={theme.textMuted} flexShrink={0}>
                          {patterns.length > 1 ? `Patterns (${patterns.length})` : "Patterns"}
                        </text>
                        <For each={patterns}>
                          {(p) => (
                            <text fg={theme.text} wrapMode="char" flexShrink={0}>
                              {"- " + p}
                            </text>
                          )}
                        </For>
                      </box>
                    </>
                  </Show>
                ),
              }
            }

            // Hordecode-own (session_approval consent): the child and the permission the agent wants to answer.
            if (permission === "session_approval") {
              const meta = props.request.metadata ?? {}
              const name = textValue(meta.title) || textValue(meta.child)
              if (meta.action === "approve") {
                const childPatterns = Array.isArray(meta.patterns) ? meta.patterns.map(String) : []
                const asked = textValue(meta.permission) || "permission"
                return {
                  icon: "\u2713",
                  title: `Answer a permission question of child session: ${name}`,
                  body: (
                    <box paddingLeft={1} flexDirection="column">
                      <text fg={theme.text}>{`${asked}${childPatterns.length > 0 ? ": " + childPatterns.join(", ") : ""}`}</text>
                      <text fg={theme.textMuted}>The child asked you; only the user can answer for it.</text>
                    </box>
                  ),
                }
              }
              const any = textValue(meta.target) === "all"
              return {
                icon: "\u2713",
                title: any
                  ? "Auto-approve future permission asks of any child"
                  : `Auto-approve future permission asks of child session: ${name}`,
                body: (
                  <box paddingLeft={1}>
                    <text fg={theme.textMuted}>
                      Future permission asks of {any ? "any child" : "that child"} will be auto-approved until Hordecode is restarted. Undo: /approvals
                    </text>
                  </box>
                ),
              }
            }

            // Hordecode-own (consent boundary): who is contacted, what is said and what can come back.
            if (permission === "session_contact") {
              const meta = props.request.metadata ?? {}
              const send = meta.action === "send"
              const name = textValue(meta.title) || textValue(meta.to)
              return {
                icon: "\u21c4",
                title: send ? `Send a message to another session: ${name}` : `Ask another session: ${name}`,
                body: (
                  <box paddingLeft={1} flexDirection="column">
                    <For each={wrapText(textValue(meta.text))}>{(line) => <text fg={theme.text}>{line}</text>}</For>
                    <text fg={theme.textMuted}>
                      {send
                        ? "It can start work in that session."
                        : "The answer brings content of that conversation into this one and to its model."}
                    </text>
                  </box>
                ),
              }
            }

            if (permission === "peer_inbound") {
              const meta = props.request.metadata ?? {}
              const from = String(meta.from ?? "")
              const name = String(meta.fromName ?? "")
              const tool = String(meta.tool ?? "")
              const detail = (meta.detail ?? {}) as Record<string, unknown>
              const patterns = Array.isArray(meta.patterns) ? meta.patterns.map(String) : []
              const session = name ? `${name} (${from})` : from
              return {
                icon: "⇄",
                title: tool
                  ? `Turn started by session ${session} wants to use ${tool}: allow it?`
                  : `Message from session ${session}: allow it?`,
                body: (
                  <box paddingLeft={1}>
                    <text fg={theme.text}>
                      {tool ? String(detail.command ?? detail.filepath ?? patterns.join("\n")) : String(meta.preview ?? "")}
                    </text>
                  </box>
                ),
              }
            }

            if (permission === "protected_path_unresolved") {
              const files = (props.request.patterns ?? []).filter((p): p is string => typeof p === "string")
              const command = props.request.metadata?.command
              return {
                icon: "#",
                title: "A variable hides which file this command opens",
                body: (
                  <box paddingLeft={1} gap={1}>
                    <text fg={theme.textMuted}>
                      {`It could be a sign-in file: ${files.join(", ")}. Allow it only if you know the file it opens.`}
                    </text>
                    <Show when={typeof command === "string" && command}>
                      <text fg={theme.text}>{"$ " + command}</text>
                    </Show>
                  </box>
                ),
              }
            }

            if (permission === "doom_loop") {
              return {
                icon: "⟳",
                title: "Continue after repeated failures",
                body: (
                  <box paddingLeft={1}>
                    <text fg={theme.textMuted}>This keeps the session running despite repeated failures.</text>
                  </box>
                ),
              }
            }

            const meta = props.request.metadata ?? {}
            const entries = Object.entries(meta).filter(
              ([, value]) => value !== null && value !== undefined && value !== "",
            )
            const patterns = (props.request.patterns ?? []).filter((p): p is string => typeof p === "string")
            return {
              icon: "⚙",
              title: `Call tool ${permission}`,
              body: (
                <box paddingLeft={1} flexDirection="column" gap={1}>
                  <Show when={patterns.length > 0}>
                    <box flexDirection="column">
                      <text fg={theme.textMuted}>Patterns</text>
                      <For each={patterns}>{(pattern) => <text fg={theme.text}>{"- " + pattern}</text>}</For>
                    </box>
                  </Show>
                  <For each={entries}>
                    {([key, value]) => <text fg={theme.textMuted}>{key + ": " + displayValue(value)}</text>}
                  </For>
                  <Show when={patterns.length === 0 && entries.length === 0}>
                    <text fg={theme.textMuted}>No request details were provided.</text>
                  </Show>
                </box>
              ),
            }
          }

          // Read only inside the props below, so new details update the texts and never build the question again.
          const current = createMemo(info)

          const header = () => (
            <box flexDirection="column" gap={0}>
              <box flexDirection="row" gap={1} flexShrink={0}>
                <text fg={theme.warning}>{"△"}</text>
                <text fg={theme.text}>Permission required</text>
              </box>
              <box flexDirection="row" gap={1} paddingLeft={2} flexShrink={0}>
                <text fg={theme.textMuted} flexShrink={0}>
                  {current().icon}
                </text>
                <text fg={theme.text}>{current().title}</text>
              </box>
              {/* Hordecode-own: a background ask names the subagent that raised it. */}
              <Show when={textValue(props.request.metadata?.subagent)}>
                <box paddingLeft={2}>
                  <text fg={theme.textMuted}>{"Subagent: " + textValue(props.request.metadata?.subagent)}</text>
                </box>
              </Show>
            </box>
          )

          const body = (
            <Prompt
              title="Permission required"
              header={header()}
              body={current().body}
              ownScroll={"ownScroll" in current()}
              options={
                offersAlways(props.request)
                  ? { once: "Allow once", always: "Allow always", reject: "Reject" }
                  : { once: "Allow once", reject: "Reject" }
              }
              escapeKey="reject"
              onCtrlC={stopOnCtrlC}
              fullscreen
              onSelect={(option) => {
                if (option === "always") {
                  setStore("stage", "always")
                  return
                }
                if (option === "reject") {
                  if (session()?.parentID) {
                    setStore("stage", "reject")
                    return
                  }
                  {
                    const sid = props.request.sessionID
                    const rid = props.request.id
                    sdk.client.permission
                      .reply({
                        reply: "reject",
                        requestID: rid,
                        directory: props.directory,
                        workspace: project.workspace.current(),
                      })
                      .then(() => sync.removePermissionOptimistic(sid, rid))
                      .catch(() => sync.removePermissionOptimistic(sid, rid))
                  }
                  return
                }
                {
                  const sid = props.request.sessionID
                  const rid = props.request.id
                  sdk.client.permission
                    .reply({
                      reply: "once",
                      requestID: rid,
                      directory: props.directory,
                      workspace: project.workspace.current(),
                    })
                    .then(() => sync.removePermissionOptimistic(sid, rid))
                    .catch(() => sync.removePermissionOptimistic(sid, rid))
                }
              }}
            />
          )

          return body
        })()}
      </Match>
    </Switch>
  )
}

// A question longer than its box must be readable without a mouse before it is answered.
function useScrollKeys(box: () => ScrollBoxRenderable | undefined, enabled: () => boolean) {
  const move = (key: string, desc: string, by: (page: number) => number) => ({
    key,
    desc,
    group: "Permission",
    cmd: () => {
      const target = box()
      target?.scrollBy(by(Math.max(1, target.height - 1)))
    },
  })
  useBindings(() => ({
    mode: OPENCODE_BASE_MODE,
    enabled: enabled(),
    bindings: [
      move("up", "Scroll the question up", () => -1),
      move("down", "Scroll the question down", () => 1),
      move("pageup", "Scroll the question up by one page", (page) => -page),
      move("pagedown", "Scroll the question down by one page", (page) => page),
    ],
  }))
}

// Hordecode: the dialog is capped at 20 rows (opencode 1.19.6 permission.tsx:642). A taller body used to shrink its rows
// below one line, so they painted over each other and the end of a command or a list was gone without a word.
// The body scrolls, its rows never shrink, and a line says when there is more to read before answering.
function ScrollingBody(props: { children: JSX.Element; expandHint?: string }) {
  const { theme } = useTheme()
  const [size, setSize] = createStore({ content: 0, shown: 0 })
  const hidden = createMemo(() => (size.shown > 0 ? Math.max(0, size.content - size.shown) : 0))
  let box: ScrollBoxRenderable | undefined
  useScrollKeys(
    () => box,
    () => hidden() > 0,
  )
  return (
    <>
      <scrollbox
        ref={(value: ScrollBoxRenderable) => (box = value)}
        flexGrow={1}
        flexShrink={1}
        minHeight={Math.min(3, size.content || 1)}
        maxHeight={size.content || undefined}
        onSizeChange={function () {
          setSize("shown", this.height)
        }}
      >
        <box
          flexDirection="column"
          flexShrink={0}
          onSizeChange={function () {
            setSize("content", this.height)
          }}
        >
          {props.children}
        </box>
      </scrollbox>
      <Show when={hidden() > 0}>
        <text fg={theme.warning} flexShrink={0} paddingLeft={1}>
          {`${hidden()} more lines: ↑↓ pgup pgdn${props.expandHint ? ` or ${props.expandHint}` : ""}`}
        </text>
      </Show>
    </>
  )
}

// The Portal of @opentui/solid 0.4.5 only takes its box off the screen; without this every fullscreen question stays alive
// with its listeners until the program ends.
function OwnedPortal(props: { children: JSX.Element }) {
  let box: BoxRenderable | undefined
  onCleanup(() => {
    const left = box
    process.nextTick(() => {
      if (left && !left.isDestroyed && !left.parent) left.destroyRecursively()
    })
  })
  return <Portal ref={(value) => void (box = value as BoxRenderable)}>{props.children}</Portal>
}

type CtrlCHook = (ctx: { event?: { name?: string; ctrl?: boolean } } | undefined) => boolean

function RejectPrompt(props: { onConfirm: (message: string) => void; onCancel: () => void; onCtrlC?: CtrlCHook }) {
  let input: TextareaRenderable
  const { theme } = useTheme()
  const tuiConfig = useTuiConfig()
  const dimensions = useTerminalDimensions()
  const narrow = createMemo(() => dimensions().width < 80)
  useBindings(() => ({
    mode: OPENCODE_BASE_MODE,
    commands: [
      {
        name: "app.exit",
        title: "Cancel permission rejection",
        category: "Permission",
        run(ctx: Parameters<CtrlCHook>[0]) {
          if (props.onCtrlC?.(ctx)) return
          props.onCancel()
        },
      },
    ],
    bindings: [
      { key: "escape", desc: "Cancel permission rejection", group: "Permission", cmd: () => props.onCancel() },
      ...tuiConfig.keybinds.get("app.exit"),
      {
        key: "return",
        desc: "Confirm permission rejection",
        group: "Permission",
        cmd: () => props.onConfirm(input.plainText),
      },
    ],
  }))

  return (
    <box
      backgroundColor={theme.backgroundPanel}
      border={["left"]}
      borderColor={theme.error}
      customBorderChars={SplitBorder.customBorderChars}
    >
      <box gap={1} paddingLeft={1} paddingRight={3} paddingTop={1} paddingBottom={1}>
        <box flexDirection="row" gap={1} paddingLeft={1}>
          <text fg={theme.error}>{"△"}</text>
          <text fg={theme.text}>Reject permission</text>
        </box>
        <box paddingLeft={1}>
          <text fg={theme.textMuted}>Tell Hordecode what to do differently</text>
        </box>
      </box>
      <box
        flexDirection={narrow() ? "column" : "row"}
        flexShrink={0}
        paddingTop={1}
        paddingLeft={2}
        paddingRight={3}
        paddingBottom={1}
        backgroundColor={theme.backgroundElement}
        justifyContent={narrow() ? "flex-start" : "space-between"}
        alignItems={narrow() ? "flex-start" : "center"}
        gap={1}
      >
        <textarea
          ref={(val: TextareaRenderable) => {
            input = val
            val.traits = { status: "REJECT" }
          }}
          focused
          textColor={theme.text}
          focusedTextColor={theme.text}
          cursorColor={theme.primary}
          cursorStyle={tuiConfig.cursor}
        />
        <box flexDirection="row" gap={2} flexShrink={0}>
          <text fg={theme.text}>
            enter <span style={{ fg: theme.textMuted }}>confirm</span>
          </text>
          <text fg={theme.text}>
            esc <span style={{ fg: theme.textMuted }}>cancel</span>
          </text>
        </box>
      </box>
    </box>
  )
}

const PERMISSION_KEYS: ReadonlySet<string> = new Set(["h", "l"])

function Prompt<const T extends Record<string, string>>(props: {
  title: string
  header?: JSX.Element
  body: JSX.Element
  /** The body brings its own scroll area (the diff of an edit). */
  ownScroll?: boolean
  options: T
  escapeKey?: keyof T
  onCtrlC?: CtrlCHook
  fullscreen?: boolean
  onSelect: (option: keyof T) => void
}) {
  const { theme } = useTheme()
  const tuiConfig = useTuiConfig()
  const dimensions = useTerminalDimensions()
  const keys = Object.keys(props.options) as (keyof T)[]
  const [store, setStore] = createStore({
    selected: keys[0],
    expanded: false,
  })
  const narrow = createMemo(() => dimensions().width < 80)
  const fullscreenHint = useCommandShortcut("permission.prompt.fullscreen")

  useBindings(() => ({
    mode: OPENCODE_BASE_MODE,
    commands: [
      {
        name: "app.exit",
        title: "Reject permission",
        category: "Permission",
        run(ctx: Parameters<CtrlCHook>[0]) {
          if (props.onCtrlC?.(ctx)) return
          if (!props.escapeKey) return
          props.onSelect(props.escapeKey)
        },
      },
      {
        name: "permission.prompt.fullscreen",
        title: "Toggle permission fullscreen",
        category: "Permission",
        run() {
          if (!props.fullscreen) return
          setStore("expanded", (v) => !v)
        },
      },
    ],
    bindings: [
      {
        key: "left",
        desc: "Previous permission option",
        group: "Permission",
        cmd: () => {
          const idx = keys.indexOf(store.selected)
          const next = keys[(idx - 1 + keys.length) % keys.length]
          setStore("selected", next)
        },
      },
      {
        key: "h",
        desc: "Previous permission option",
        group: "Permission",
        cmd: () => {
          if (claimDraftKey("h")) return
          const idx = keys.indexOf(store.selected)
          const next = keys[(idx - 1 + keys.length) % keys.length]
          setStore("selected", next)
        },
      },
      {
        key: "right",
        desc: "Next permission option",
        group: "Permission",
        cmd: () => {
          const idx = keys.indexOf(store.selected)
          const next = keys[(idx + 1) % keys.length]
          setStore("selected", next)
        },
      },
      {
        key: "l",
        desc: "Next permission option",
        group: "Permission",
        cmd: () => {
          if (claimDraftKey("l")) return
          const idx = keys.indexOf(store.selected)
          const next = keys[(idx + 1) % keys.length]
          setStore("selected", next)
        },
      },
      {
        key: "return",
        desc: "Select permission option",
        group: "Permission",
        cmd: () => {
          if (claimDraftReturn()) return
          props.onSelect(store.selected)
        },
      },
      ...(props.escapeKey
        ? [
            {
              key: "escape",
              desc: "Reject permission",
              group: "Permission",
              cmd: () => props.onSelect(props.escapeKey!),
            },
          ]
        : []),
      ...(props.escapeKey ? tuiConfig.keybinds.get("app.exit") : []),
      ...(props.fullscreen ? tuiConfig.keybinds.get("permission.prompt.fullscreen") : []),
    ],
  }))

  const hint = createMemo(() => (store.expanded ? "minimize" : "fullscreen"))
  useRenderer()

  const content = () => (
    <box
      backgroundColor={theme.backgroundPanel}
      border={["left"]}
      borderColor={theme.warning}
      customBorderChars={SplitBorder.customBorderChars}
      {...(store.expanded
        ? { top: dimensions().height * -1 + 1, bottom: 1, left: 2, right: 2, position: "absolute" }
        : {
            top: 0,
            // FORK_DELTA: P13 raises opencode 1.19.6 packages/tui/src/routes/session/permission.tsx:642
            // maxHeight 15 to 20 so a memory target path stays visible next to a long reason.
            maxHeight: 20,
            bottom: 0,
            left: 0,
            right: 0,
            position: "relative",
          })}
    >
      <box gap={1} paddingLeft={1} paddingRight={3} paddingTop={1} paddingBottom={1} flexGrow={1}>
        <Show
          when={props.header}
          fallback={
            <box flexDirection="row" gap={1} paddingLeft={1} flexShrink={0}>
              <text fg={theme.warning}>{"△"}</text>
              <text fg={theme.text}>{props.title}</text>
            </box>
          }
        >
          <box paddingLeft={1} flexShrink={0}>
            {props.header}
          </box>
        </Show>
        <Show when={!props.ownScroll} fallback={props.body}>
          <ScrollingBody expandHint={props.fullscreen && !store.expanded ? fullscreenHint() : undefined}>
            {props.body}
          </ScrollingBody>
        </Show>
      </box>
      <box
        flexDirection={narrow() ? "column" : "row"}
        flexShrink={0}
        gap={1}
        paddingTop={1}
        paddingLeft={2}
        paddingRight={3}
        paddingBottom={1}
        backgroundColor={theme.backgroundElement}
        justifyContent={narrow() ? "flex-start" : "space-between"}
        alignItems={narrow() ? "flex-start" : "center"}
      >
        <box flexDirection="row" gap={1} flexShrink={0}>
          <For each={keys}>
            {(option) => (
              <box
                paddingLeft={1}
                paddingRight={1}
                backgroundColor={option === store.selected ? theme.warning : theme.backgroundMenu}
                onMouseOver={() => setStore("selected", option)}
                onMouseUp={() => {
                  setStore("selected", option)
                  props.onSelect(option)
                }}
              >
                <text fg={option === store.selected ? selectedForeground(theme, theme.warning) : theme.textMuted}>
                  {props.options[option]}
                </text>
              </box>
            )}
          </For>
        </box>
        <box flexDirection="row" gap={2} flexShrink={0}>
          <Show when={props.fullscreen}>
            <text fg={theme.text}>
              {fullscreenHint()} <span style={{ fg: theme.textMuted }}>{hint()}</span>
            </text>
          </Show>
          {/* From 80 to 89 columns the row has no room for all three; "enter confirm" was cut in the middle. */}
          <Show when={narrow() || dimensions().width >= 90}>
            <text fg={theme.text}>
              {"⇆"} <span style={{ fg: theme.textMuted }}>select</span>
            </text>
          </Show>
          <text fg={theme.text}>
            enter <span style={{ fg: theme.textMuted }}>confirm</span>
          </text>
        </box>
      </box>
    </box>
  )

  return (
    <Show when={!store.expanded} fallback={<OwnedPortal>{content()}</OwnedPortal>}>
      {content()}
    </Show>
  )
}
