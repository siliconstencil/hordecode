// Shell commands that a user approved through the permission system in this process.
// The set lives in memory only, so a task file in a repository can never mark its own
// command as approved; a command read from disk runs only after the same command was
// scheduled through the cron tool and approved in this process.
const approved = new Set<string>()

export const approveShell = (command: string) => {
  approved.add(command)
}

export const isShellApproved = (command: string) => approved.has(command)

const told = new Set<string>()

/**
 * What to do with a due job whose command is not approved: "tell" the session the first time, "skip" after that.
 * An approval lives in this process only, so after a restart every fire of such a job woke the model for one more
 * "not executed", without end.
 */
export const shellFire = (taskID: string, command: string): "run" | "tell" | "skip" => {
  if (isShellApproved(command)) return "run"
  const key = `${taskID}\u0000${command}`
  if (told.has(key)) return "skip"
  told.add(key)
  return "tell"
}
