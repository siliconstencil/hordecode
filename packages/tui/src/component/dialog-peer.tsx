import { createMemo, createSignal, onMount } from "solid-js"
import type { PeerInstanceInfo } from "@opencode-ai/sdk/v2"
import { useDialog } from "../ui/dialog"
import { DialogSelect } from "../ui/dialog-select"
import { useSDK } from "../context/sdk"
import { useClipboard } from "../context/clipboard"
import { useToast } from "../ui/toast"

// XH slice 3: local view of the peer-db/1 channel. The server already applied
// this instance's peer.accept policy, so every row here is one this instance
// may message; stale rows are shown but marked.
export function DialogPeer() {
  const dialog = useDialog()
  const sdk = useSDK()
  const clipboard = useClipboard()
  const toast = useToast()
  const [peers, setPeers] = createSignal<PeerInstanceInfo[]>()

  onMount(async () => {
    dialog.setSize("medium")
    const result = await sdk.client.peer.instances().catch(() => undefined)
    setPeers(result?.data ?? [])
  })

  const options = createMemo(() => {
    const list = peers()
    if (!list) return [{ title: "Loading peer instances...", value: "__loading__", description: undefined as string | undefined }]
    if (list.length === 0)
      return [
        {
          title: "No peer instances admitted",
          value: "__empty__",
          description:
            "Enable peer.enabled and set peer.accept to same-directory or allowlist, then start another instance on this data home.",
        },
      ]
    return list.map((peer) => ({
      title: `${peer.stale ? "[stale] " : ""}${peer.id}`,
      value: peer.id,
      description: `${peer.directory}  v${peer.version}`,
    }))
  })

  function copy(id: string) {
    if (id.startsWith("__")) {
      dialog.clear()
      return
    }
    void clipboard
      .write?.(id)
      .then(() => toast.show({ message: "Peer instance id copied", variant: "success" }))
      .catch(() => toast.show({ message: "Could not copy peer instance id", variant: "error" }))
    dialog.clear()
  }

  return <DialogSelect title="Peers" options={options()} onSelect={(option) => copy(option.value)} />
}
