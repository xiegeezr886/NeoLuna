// The one place that answers the Escape key: whatever was opened last closes
// first, and nothing behind it notices.
const handlers: (() => void)[] = []

if (typeof document !== 'undefined') {
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !handlers.length) return
    event.preventDefault()
    handlers[handlers.length - 1]?.()
  })
}

/** Registers `handler`; the function it returns takes it back. */
export function onEscape(handler: () => void): () => void {
  handlers.push(handler)
  return () => {
    const index = handlers.indexOf(handler)
    if (index >= 0) handlers.splice(index, 1)
  }
}
