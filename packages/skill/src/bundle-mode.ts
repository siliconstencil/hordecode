/** The bundle carries text only. The skill texts call their scripts by path, so a file with a shebang is written executable. */
export const bundleMode = (content: string) => (content.startsWith("#!") ? 0o755 : undefined)
