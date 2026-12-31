import tty from "tty"

/**
 * True when a closed terminal (SIGHUP) should end this process: it has one. Under `nohup` or a service manager there is none.
 */
export const hangupEnds = (isatty: (fd: number) => boolean = tty.isatty) => isatty(0) || isatty(1)

/**
 * `nohup` starts a process with SIGHUP ignored, but the signal-exit package, used by several dependencies, takes the signal
 * over and ends the process, so `nohup horde serve` ended with its terminal. It leaves that to any other handler.
 * The original setting cannot be read here: in the compiled program signal-exit is loaded first.
 */
export function keepDetached(emitter: { on(event: string, handler: () => void): unknown } = process, ends = hangupEnds()) {
  if (!ends) emitter.on("SIGHUP", () => {})
}
