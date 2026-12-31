import { useDialog } from "../ui/dialog"
import { DialogSelect } from "../ui/dialog-select"
import { useRoute } from "../context/route"
import { useSync } from "../context/sync"
import { createMemo, createResource, createSignal, onMount } from "solid-js"
import { useProject } from "../context/project"
import { useTheme } from "../context/theme"
import { useSDK } from "../context/sdk"
import { useLocal } from "../context/local"
import { DialogSessionRename } from "./dialog-session-rename"
import { createDebouncedSignal } from "../util/signal"
import { useToast } from "../ui/toast"
import { openWorkspaceSelect, type WorkspaceSelection, warpWorkspaceSession } from "./dialog-workspace-create"
import { Spinner } from "./spinner"
import { errorMessage } from "../util/error"
import { DialogSessionDeleteFailed } from "./dialog-session-delete-failed"
import { useCommandShortcut } from "../keymap"
import { classifySession } from "@opencode-ai/core/session/visibility"
import { supervisorRowsBySession } from "../context/supervisor-rows"
import { sessionListLocation } from "../util/session-location"
import { buildSessionTree, isToggleValue, toggleParentID, treeRowValue } from "./session-tree"

export type DialogSessionListQueryOptions = {
  filter: { path?: string; scope?: string }
  search?: string
}

export function createDialogSessionListQuery(options: DialogSessionListQueryOptions) {
  const limit = options.search ? 30 : 100
  const search = options.search?.trim() || undefined
  return {
    roots: true,
    limit,
    ...(search ? { search } : {}),
    ...(options.filter.path ? { path: options.filter.path } : {}),
    ...(options.filter.scope ? { scope: options.filter.scope } : {}),
  }
}

// Hordecode: gutter marker for a session row. busy/retry spins; a finished subagent child keeps a
// terminal marker from its supervisor row so finished work stays visible.
// Departs from opencode-1.19.6 dialog-session-list.tsx (spinner only).
export function sessionGutterMarker(
  status: { type?: string } | undefined,
  supervisorRows: readonly { mode?: string; status?: string }[] | undefined,
): "working" | "done" | "failed" | "cancelled" | undefined {
  if (status?.type === "busy" || status?.type === "retry") return "working"
  const row = supervisorRows?.find((r) => r.mode === "subagent")
  if (row?.status === "completed") return "done"
  if (row?.status === "failed") return "failed"
  if (row?.status === "cancelled") return "cancelled"
  return undefined
}

export function listableSession(
  session: { id: string; parentID?: string | null },
  currentSessionID: string | undefined,
  supervisorRows: readonly { mode?: string; agent?: string }[] | undefined,
) {
  if (session.parentID === undefined) return true
  if (currentSessionID === undefined || session.parentID !== currentSessionID) return false
  return classifySession(
    session,
    supervisorRows?.map((row) => ({ mode: row.mode ?? "", agent: row.agent ?? "" })),
  ).renderable
}

export const SYSTEM_SESSION_LIMIT = 20

// Hordecode: System rows are curator output and open read-only, so the list offers no
// mutating action on them: pin has no effect (the Pinned group is built from the
// conversation list) and rename would change Hordecode's own record. Delete stays available
// (59e0f6bbcd) so a user can clear old curator sessions; it keeps its confirmation step.
export const SYSTEM_ROW_BLOCKED_ACTIONS: ReadonlySet<string> = new Set([
  "session.pin.toggle",
  "session.rename",
])
export function systemRowActionDisabled(command: string, systemRow: boolean): boolean {
  return systemRow && SYSTEM_ROW_BLOCKED_ACTIONS.has(command)
}

// Row title for an automatic memory-curator session in the "System" group.
export function systemSessionTitle(x: { title: string; agent?: string }) {
  const kind = x.agent === "distill" ? "Auto distill" : x.agent === "dream" ? "Auto dream" : "System"
  return x.title && !x.title.toLowerCase().startsWith(kind.toLowerCase()) ? `${kind}: ${x.title}` : x.title || kind
}

// Hordecode: a System session (automatic or manual dream/distill pass) is always filed under
// "System" and never in a date group, whether or not it is already in the loaded list (a session
// created during this TUI run arrives through sync events). A root whose recorded agent is a
// curator, or whose id the `system: true` fetch returned, is a System session; the System group is
// the fetched list plus any loaded System root it missed, newest first. Departs from
// opencode-1.19.6 dialog-session-list.tsx (no System group).
const SYSTEM_SESSION_AGENTS: ReadonlySet<string> = new Set(["dream", "distill"])
export function splitSystemSessions<T extends { id: string; parentID?: string | null; agent?: string; time: { updated: number } }>(
  loaded: readonly T[],
  fetched: readonly T[],
): { conversations: T[]; system: T[] } {
  const fetchedIDs = new Set(fetched.map((x) => x.id))
  const isSystem = (x: T) => fetchedIDs.has(x.id) || (!x.parentID && SYSTEM_SESSION_AGENTS.has(x.agent ?? ""))
  const extra = loaded.filter((x) => isSystem(x) && !fetchedIDs.has(x.id))
  return {
    conversations: loaded.filter((x) => !isSystem(x)),
    system: [...fetched, ...extra].sort((a, b) => b.time.updated - a.time.updated),
  }
}

export async function loadDialogSessionList<T>(input: {
  filter: Record<string, unknown>
  list: () => Promise<{ data?: T[] }>
}): Promise<T[] | undefined> {
  try {
    const result = await input.list()
    return result.data
  } catch {
    return undefined
  }
}

export function DialogSessionList() {
  const dialog = useDialog()
  const route = useRoute()
  const sync = useSync()
  const project = useProject()
  const { theme } = useTheme()
  const sdk = useSDK()
  const local = useLocal()
  const toast = useToast()
  const [toDelete, setToDelete] = createSignal<string>()
  const [search, setSearch] = createDebouncedSignal("", 150)
  const deleteHint = useCommandShortcut("session.delete")
  const quickSwitch1 = useCommandShortcut("session.quick_switch.1")
  const quickSwitch9 = useCommandShortcut("session.quick_switch.9")

  const [searchResults, { refetch }] = createResource(
    () => ({ query: search(), filter: sync.session.query() }),
    async (input) => {
      if (!input.query) return undefined
      const result = await sdk.client.session
        .list({ search: input.query, limit: 30, ...input.filter })
        .catch(() => undefined)
      return result?.data ?? []
    },
  )

  // Hordecode: automatic dream/distill sessions are hidden from the default list but did real work;
  // they are fetched with `system: true` and shown last under "System" so they can be reopened.
  const [systemSessions, { refetch: refetchSystem }] = createResource(
    () => sync.session.query(),
    async (filter) => {
      const result = await sdk.client.session
        .list({ ...filter, system: true, limit: SYSTEM_SESSION_LIMIT })
        .catch(() => undefined)
      return result?.data ?? []
    },
  )

  const currentSessionID = createMemo(() => (route.data.type === "session" ? route.data.sessionID : undefined))
  const sessions = createMemo(() => searchResults() ?? sync.data.session)

  // A child session is listed only if the render prohibition would allow it. Rows are looked up
  // across every supervisor bucket because hydration stores child rows under the parent key;
  // MiMo 0.1.11 dialog-session-list.tsx:130-150. Applied to every depth by listableChild below.

  function recover(session: NonNullable<ReturnType<typeof sessions>[number]>) {
    const workspace = project.workspace.get(session.workspaceID!)
    const list = () => dialog.replace(() => <DialogSessionList />)
    const warp = async (selection: WorkspaceSelection) => {
      const workspaceID = await (async () => {
        if (selection.type === "none") return null
        if (selection.type === "existing") return selection.workspaceID
        let result
        try {
          result = await sdk.client.experimental.workspace.create({ type: selection.workspaceType, branch: null })
        } catch (err) {
          toast.show({
            title: "Failed to create workspace",
            message: errorMessage(err),
            variant: "error",
          })
          return
        }
        const workspace = result?.data
        if (!workspace) {
          toast.show({
            title: "Failed to create workspace",
            message: errorMessage(result?.error ?? "no response"),
            variant: "error",
          })
          return
        }
        await project.workspace.sync()
        return workspace.id
      })()
      if (workspaceID === undefined) return
      await warpWorkspaceSession({
        dialog,
        sdk,
        sync,
        project,
        toast,
        sourceWorkspaceID: session.workspaceID,
        workspaceID,
        sessionID: session.id,
        copyChanges: false,
        done: list,
      })
    }
    dialog.replace(() => (
      <DialogSessionDeleteFailed
        session={session.title}
        workspace={workspace?.name ?? session.workspaceID!}
        onDone={list}
        onDelete={async () => {
          const current = currentSessionID()
          const info = current ? sync.data.session.find((item) => item.id === current) : undefined
          const result = await sdk.client.experimental.workspace.remove({ id: session.workspaceID! })
          if (result.error) {
            toast.show({
              variant: "error",
              title: "Failed to delete workspace",
              message: errorMessage(result.error),
            })
            return false
          }
          await project.workspace.sync()
          await sync.session.refresh()
          if (search()) await refetch()
          if (info?.workspaceID === session.workspaceID) {
            route.navigate({ type: "home" })
          }
          return true
        }}
        onRestore={() => {
          void openWorkspaceSelect({
            dialog,
            sdk,
            sync,
            project,
            toast,
            onSelect: (selection) => {
              void warp(selection)
            },
          })
          return false
        }}
      />
    ))
  }

  // Hordecode: top-level order is a recency snapshot of roots taken when the dialog opens, so rows do
  // not jump while browsing; children are placed under their parent by buildSessionTree.
  function orderByRecency(sessionsList: NonNullable<ReturnType<typeof sessions>>, withChildren: boolean) {
    return sessionsList
      .filter((x) => withChildren || !x.parentID)
      .toSorted((a, b) => b.time.updated - a.time.updated)
      .map((x) => x.id)
  }

  const [browseOrder] = createSignal<string[]>(orderByRecency(sync.data.session, false))
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set())

  const quickSwitchHint = createMemo(() => {
    const first = quickSwitch1()
    const last = quickSwitch9()
    if (!first || !last) return undefined
    return quickSwitchRange(first, last)
  })
  const quickSwitchFooterHints = createMemo(() => {
    const hint = quickSwitchHint()
    return hint && local.session.slots().length > 0 ? [{ title: "switch", label: hint }] : []
  })

  const options = createMemo(() => {
    const today = new Date().toDateString()
    const current = currentSessionID()
    const searchResult = searchResults()
    const split = splitSystemSessions(sessions(), systemSessions() ?? [])
    const all = split.conversations
    const sessionMap = new Map(all.map((x) => [x.id, x]))
    const supervisorRows = supervisorRowsBySession(sync.data.supervisor)
    const listableChild = (x: { id: string; parentID?: string | null }) =>
      classifySession(
        x,
        supervisorRows(x.id).map((row) => ({ mode: row.mode ?? "", agent: row.agent ?? "" })),
      ).renderable

    const displayOrder = (searchResult ? orderByRecency(searchResult, true) : browseOrder()).filter((id) =>
      sessionMap.has(id),
    )

    const pinned = local.session.pinned().filter((id) => sessionMap.has(id) && (!sessionMap.get(id)!.parentID || listableChild(sessionMap.get(id)!)))
    const pinnedSet = new Set(pinned)
    const slotByID = new Map<string, number>(local.session.slots().map((id, i) => [id, i + 1]))
    const tree = (rootOrder: readonly string[], orphansAsRoots: boolean, skip: ReadonlySet<string>) =>
      buildSessionTree({
        sessions: all,
        rootOrder,
        listableChild,
        expanded: expanded(),
        reveal: [current],
        skip,
        orphansAsRoots,
      })

    function buildOption(id: string, category: string, depth = 0) {
      const x = sessionMap.get(id)
      if (!x) return undefined
      const indent = depth > 0 ? "  ".repeat(depth - 1) + "└ " : ""
      const date = new Date(x.time.created)
      const timeStr =
        date.toDateString() === today
          ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
          : `${date.getMonth() + 1}/${date.getDate()} ` +
            date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      const location = sessionListLocation({
        directory: x.directory,
        path: x.path,
        mainDirectory: project.data.project.mainDir,
        worktree: project.data.project.worktree,
      })
      const dirStr = location ? ` - ${location}` : ""
      const footer = `${timeStr}${dirStr}`

      const isDeleting = toDelete() === x.id
      const marker = sessionGutterMarker(sync.data.session_status?.[x.id], supervisorRows(x.id))
      const slot = slotByID.get(x.id)
      const gutter =
        marker === "working"
          ? () => <Spinner />
          : marker === "done"
            ? () => <text fg={theme.success}>✓</text>
            : marker === "failed"
              ? () => <text fg={theme.error}>✗</text>
              : marker === "cancelled"
                ? () => <text fg={theme.textMuted}>⊘</text>
                : slot !== undefined
                  ? () => <text fg={theme.accent}>{slot}</text>
                  : undefined
      return {
        title: isDeleting ? `Press ${deleteHint()} again to confirm` : `${indent}${x.title}`,
        bg: isDeleting ? theme.error : undefined,
        value: x.id,
        category,
        footer,
        gutter,
      }
    }

    function rowOptions(rows: ReturnType<typeof tree>, categoryOf: (rootID: string) => string) {
      return rows
        .map((row) => {
          const category = categoryOf(row.rootID)
          if (row.kind === "session") return buildOption(row.id, category, row.depth)
          const indent = "  ".repeat(Math.max(0, row.depth - 1)) + "  "
          return {
            title: row.kind === "more" ? `${indent}▸ ${row.hidden} more` : `${indent}▾ fewer`,
            value: treeRowValue(row),
            category,
          }
        })
        .filter((x) => x !== undefined)
    }
    const dateCategory = (rootID: string) => {
      const x = sessionMap.get(rootID)
      if (!x) return ""
      const label = new Date(x.time.updated).toDateString()
      return label === today ? "Today" : label
    }
    const pinnedRows = tree(pinned, true, new Set())
    const pinnedShown = new Set(pinnedRows.flatMap((r) => (r.kind === "session" ? [r.id] : [])))
    const remainingRows = tree(
      displayOrder.filter((id) => !pinnedShown.has(id)),
      searchResult !== undefined,
      pinnedSet,
    )
    // While searching, only System sessions among the matches are shown, still under System.
    const matched = searchResult ? new Set(searchResult.map((x) => x.id)) : undefined
    const systemRows = split.system
      .filter((x) => !matched || matched.has(x.id))
      .map((x) => ({
        title: toDelete() === x.id ? `Press ${deleteHint()} again to confirm` : systemSessionTitle(x),
        bg: toDelete() === x.id ? theme.error : undefined,
        value: x.id,
        category: "System",
        // A running manual pass keeps its busy spinner under System.
        gutter:
          sessionGutterMarker(sync.data.session_status?.[x.id], undefined) === "working" ? () => <Spinner /> : undefined,
        footer: new Date(x.time.updated).toLocaleString([], {
          month: "numeric",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        }),
      }))
    return [...rowOptions(pinnedRows, () => "Pinned"), ...rowOptions(remainingRows, dateCategory), ...systemRows]
  })

  onMount(() => {
    dialog.setSize("large")
  })

  const isSystemRow = (id: unknown) =>
    typeof id === "string" &&
    splitSystemSessions(sessions(), systemSessions.latest ?? []).system.some((x) => x.id === id)
  // Checked at trigger time, not as a reactive `disabled`: a per-option disabled function on
  // these actions crashed DialogSelect's footer after the dialog closed (slash-enter tests).
  const refuseOnSystemRow = (command: string, id: string) => {
    if (!systemRowActionDisabled(command, isSystemRow(id))) return false
    toast.show({ message: "System sessions are read-only: pin and rename are off.", variant: "info" })
    return true
  }

  return (
    <DialogSelect
      title="Sessions"
      options={options()}
      skipFilter={true}
      current={currentSessionID()}
      onFilter={setSearch}
      onMove={() => {
        setToDelete(undefined)
      }}
      onSelect={(option) => {
        if (isToggleValue(option.value)) {
          const parentID = toggleParentID(option.value)
          setExpanded((prev) => {
            const next = new Set(prev)
            if (next.has(parentID)) next.delete(parentID)
            else next.add(parentID)
            return next
          })
          return
        }
        route.navigate({
          type: "session",
          sessionID: option.value,
        })
        dialog.clear()
      }}
      actions={[
        {
          command: "session.pin.toggle",
          title: "pin/unpin",
          onTrigger: (option: { value: string }) => {
            if (refuseOnSystemRow("session.pin.toggle", option.value)) return
            if (isToggleValue(option.value)) return
            local.session.togglePin(option.value)
          },
        },
        {
          command: "session.delete",
          title: "delete",
          onTrigger: async (option) => {
            if (isToggleValue(option.value)) return
            if (refuseOnSystemRow("session.delete", option.value)) return
            if (toDelete() === option.value) {
              const session = sessions().find((item) => item.id === option.value)
              const status = session?.workspaceID ? project.workspace.status(session.workspaceID) : undefined

              try {
                const result = await sdk.client.session.delete({
                  sessionID: option.value,
                })
                if (result.error) {
                  if (session?.workspaceID) {
                    recover(session)
                  } else {
                    toast.show({
                      variant: "error",
                      title: "Failed to delete session",
                      message: errorMessage(result.error),
                    })
                  }
                  setToDelete(undefined)
                  return
                }
              } catch (err) {
                if (session?.workspaceID) {
                  recover(session)
                } else {
                  toast.show({
                    variant: "error",
                    title: "Failed to delete session",
                    message: errorMessage(err),
                  })
                }
                setToDelete(undefined)
                return
              }
              if (status && status !== "connected") {
                await sync.session.refresh()
              }
              if (search()) await refetch()
              if (systemSessions()?.some((x) => x.id === option.value)) await refetchSystem()
              setToDelete(undefined)
              return
            }
            setToDelete(option.value)
          },
        },
        {
          command: "session.rename",
          title: "rename",
          onTrigger: async (option) => {
            if (isToggleValue(option.value)) return
            if (refuseOnSystemRow("session.rename", option.value)) return
            dialog.replace(() => <DialogSessionRename session={option.value} />)
          },
        },
      ]}
      footerHints={quickSwitchFooterHints()}
    />
  )
}

function quickSwitchRange(first: string, last: string) {
  const prefix = first.slice(0, -1)
  if (first.endsWith("1") && last === `${prefix}9`) return `${prefix}1-9`
  return `${first} through ${last}`
}
