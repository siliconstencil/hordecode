import { useTheme } from "../../context/theme"

// Local return recap note rendered as a persistent, selectable transcript line
// (no upstream equivalent in opencode 1.19.6 or MiMo 0.1.11/0.1.12).
export function RecapNote(props: { text: string }) {
  const { theme } = useTheme()

  return (
    <box paddingLeft={3} marginTop={1} flexShrink={0}>
      <text fg={theme.textMuted} wrapMode="word" selectable>
        {props.text}
      </text>
    </box>
  )
}
