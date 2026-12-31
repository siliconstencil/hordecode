import { Database, eq } from "@opencode-ai/core/storage"
import { SupervisorTaskLinkTable } from "./supervisor-task-link.sql"
import { Effect } from "effect"
import { waitIdle as waitWriterIdle } from "@opencode-ai/core/database/writer-gate"
// Sync legacy upsert on spawn with a task: wait for an open Effect-client transaction first, and a
// failed link (a defect from SQLITE_BUSY) never fails the spawn.
export const linkSupervisorTask = (supervisorID: string, sessionID: string, taskID: string, role: string) =>
  waitWriterIdle("task-link.insert").pipe(Effect.andThen(Effect.sync(() => Database.use((db)=>(db).insert(SupervisorTaskLinkTable).values({supervisor_id:supervisorID, session_id:sessionID, task_id:taskID, role, time_created:Date.now(), time_updated:Date.now()}).onConflictDoUpdate({target:[SupervisorTaskLinkTable.supervisor_id, SupervisorTaskLinkTable.task_id], set:{role, time_updated:Date.now()}}).run()))), Effect.ignoreCause({ log: "Warn", message: "supervisor task link failed" }))
export const getTaskSupervisors = (taskID: string) => Effect.sync(()=>Database.use((db)=>(db).select().from(SupervisorTaskLinkTable).where(eq(SupervisorTaskLinkTable.task_id, taskID)).all()))
export const listLinksBySession = (sessionID: string) => Effect.sync(()=>Database.use((db)=>(db).select().from(SupervisorTaskLinkTable).where(eq(SupervisorTaskLinkTable.session_id, sessionID)).all()))
export const listAllLinks = () => Effect.sync(()=>Database.use((db)=>(db).select().from(SupervisorTaskLinkTable).all()))
