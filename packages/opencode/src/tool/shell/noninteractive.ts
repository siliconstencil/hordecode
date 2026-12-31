// Non-interactive defaults for pipe-backed shell commands: no pager, prompt, editor or progress bar can
// block them or pollute the captured output. Interactive commands and PTYs keep the user's settings.
// opencode 96f17ba0f (#72433) packages/core/src/shell.ts NON_INTERACTIVE_ENV.
export const NON_INTERACTIVE_ENV = {
  TERM: "dumb",
  NO_COLOR: "1",
  COLORTERM: "",
  PAGER: "cat",
  GIT_PAGER: "cat",
  GH_PAGER: "cat",
  GIT_TERMINAL_PROMPT: "0",
  GIT_EDITOR: "false",
  GIT_SEQUENCE_EDITOR: "false",
  DEBIAN_FRONTEND: "noninteractive",
  CARGO_TERM_PROGRESS_WHEN: "never",
  PIP_NO_INPUT: "1",
  PIP_PROGRESS_BAR: "off",
} as const
