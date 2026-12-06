// Scroll bars that show themselves only while something scrolls. The stylesheet
// paints a scroller's thumb when the scroller carries `data-scrolling`, so this
// marks whichever element scrolled — the console's page, a dialogue, a licence
// text — and takes the mark away once it has stopped.
//
// One listener for the whole window: scroll events do not bubble, so it listens
// in the capture phase, where they are on their way down to the element.

const SHOWN = 'data-scrolling'
const STILL_AFTER = 500

const timers = new WeakMap<Element, number>()

function mark(event: Event) {
  const scroller = event.target
  if (!(scroller instanceof HTMLElement)) return
  // Nothing to show a bar for when there is nothing to scroll.
  if (scroller.scrollHeight <= scroller.clientHeight && scroller.scrollWidth <= scroller.clientWidth) return
  scroller.setAttribute(SHOWN, 'true')
  const running = timers.get(scroller)
  if (running !== undefined) clearTimeout(running)
  timers.set(
    scroller,
    window.setTimeout(() => {
      scroller.removeAttribute(SHOWN)
      timers.delete(scroller)
    }, STILL_AFTER),
  )
}

document.addEventListener('scroll', mark, { capture: true, passive: true })
