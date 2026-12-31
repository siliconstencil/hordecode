// Hordecode-own (peer relay): whether this process has a person in front of it. A headless `horde run` answers no
// permission prompt, so it must not take another session's ask and leave the sender waiting.
export const PeerPresence = { headless: false }
