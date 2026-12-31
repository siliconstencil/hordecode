import type { Event, OpencodeClient } from "@opencode-ai/sdk/v2"
import { Effect } from "effect"
import type { ACPSession } from "./session"

type Known = {
  parentID?: string
  directory: string
}

/**
 * Resolves the ACP session that owns a Hordecode session id.
 *
 * ACP registers only the root sessions it creates or loads, while subagents
 * (task, supervisor) run in child sessions whose parent_id chain ends at an
 * ACP root. A session is read once through the session API when it asks, and
 * cached then; lifecycle events only refresh or evict cached entries.
 */
export class Resolver {
  private readonly known = new Map<string, Known>()

  constructor(
    private readonly input: {
      sdk: OpencodeClient
      session: ACPSession.Interface
    },
  ) {}

  observe(event: Event) {
    if (event.type === "session.deleted") {
      this.known.delete(event.properties.info.id)
      return
    }
    if (event.type !== "session.updated") return
    const cached = this.known.get(event.properties.info.id)
    if (!cached) return
    this.known.set(event.properties.info.id, {
      parentID: event.properties.info.parentID,
      directory: event.properties.info.directory,
    })
  }

  async resolve(sessionID: string): Promise<{ session: ACPSession.Info; directory: string } | undefined> {
    let current = sessionID
    let directory: string | undefined
    for (let hop = 0; hop < 16; hop++) {
      const acp = await Effect.runPromise(this.input.session.tryGet(current))
      if (acp) return { session: acp, directory: directory ?? acp.cwd }

      const known = await this.info(current)
      if (!known) return undefined
      directory ??= known.directory
      if (!known.parentID) return undefined
      current = known.parentID
    }
    return undefined
  }

  private async info(sessionID: string): Promise<Known | undefined> {
    const cached = this.known.get(sessionID)
    if (cached) return cached

    const response = await this.input.sdk.session.get({ sessionID }).catch(() => undefined)
    const info = response?.data
    if (!info) return undefined

    const known = { parentID: info.parentID, directory: info.directory }
    this.known.set(sessionID, known)
    return known
  }
}

export * as ACPSubagent from "./subagent"
