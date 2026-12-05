// How numbers and times of the console are written. Times are Beijing time,
// as the traffic card says, whatever zone the machine is set to.

const ZONE = 'Asia/Shanghai'
const format = new Intl.DateTimeFormat('en-US', {
  timeZone: ZONE,
  hourCycle: 'h23',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

interface Clock {
  month: string
  day: string
  hour: string
  minute: string
  second: string
}
const clocks = new Map<number, Clock>()

function clock(ms: number): Clock {
  const second = Math.floor(ms / 1000)
  let value = clocks.get(second)
  if (!value) {
    const parts = Object.fromEntries(format.formatToParts(second * 1000).map(({ type, value }) => [type, value]))
    value = { month: parts.month, day: parts.day, hour: parts.hour, minute: parts.minute, second: parts.second }
    // The log holds a hundred events and a day holds 86,400 seconds: a page or
    // two of lookups between emptyings.
    if (clocks.size > 4096) clocks.clear()
    clocks.set(second, value)
  }
  return value
}

/** `12/05 14:38:33` */
export function stamp(ms: number): string {
  const c = clock(ms)
  return `${c.month}/${c.day} ${c.hour}:${c.minute}:${c.second}`
}

/** The hour where a bucket starts: `13:00`. */
export function hourOf(ms: number): string {
  return `${clock(ms).hour}:00`
}

/** An hour on the chart's axis: `13:00`, or the date at midnight: `12/05`. */
export function axisLabel(ms: number): string {
  const c = clock(ms)
  return c.hour === '00' ? `${c.month}/${c.day}` : `${c.hour}:${c.minute}`
}

/** A count as the console writes it: `12,345`. */
export function count(n: number): string {
  return n.toLocaleString('en-US')
}

/** An average to one decimal, without a trailing `.0`: `0.8`, `2,057.5`. */
export function average(n: number): string {
  return count(Number(n.toFixed(1)))
}

/** The ticks of the traffic chart's y axis. Zero is always one; the others go
 * by 1, 2 or 5 × 10ⁿ from half the peak, rounded down, up to the peak. */
export function niceScale(max: number): { top: number; step: number } {
  if (!(max > 0)) return { top: 4, step: 1 }
  const half = max / 2
  const unit = 10 ** Math.floor(Math.log10(half))
  const lead = Math.floor(half / unit)
  const step = Math.max(1, (lead <= 1 ? 1 : lead <= 3 ? 2 : 5) * unit)
  return { step, top: Math.ceil(max / step) * step }
}
