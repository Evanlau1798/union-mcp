// Liquid Glass UI · MIT · Copyright (c) 2026 Bilal Abdullah Gürşen
// https://github.com/bilalgursen/liquid-glass/blob/main/src/components/liquid-glass/glass-date-reel.tsx
// Split into controller, public component and wheel rendering for Union MCP.
import type { ComponentProps } from 'react'
import type { DateInput, DateInputSegmentData } from '@ui-sdk/react/date-input'
import { stepSpring, type Spring } from './engine'

export type GlassDateReelMode = 'datetime' | 'date' | 'time'

type DateInputProps = ComponentProps<typeof DateInput>

export type GlassDateReelProps = {
  /** Which reels: date and time (default), the date alone, or the time alone. */
  mode?: GlassDateReelMode
  /** The value, as UI SDK's Date Input takes it: `"2026-12-10T09:00"`, `"2026-12-10"` or `"09:00"`. Pass it to control the picker. */
  value?: string | null
  /** The value it starts with when uncontrolled. Left out, the reels start at now. */
  defaultValue?: string | null
  /** Runs once a reel has come to rest on a new entry, and on every change from the keyboard. */
  onValueChange?: DateInputProps['onValueChange']
  /** True while a drag or wheel gesture has an uncommitted value. */
  onPendingChange?: (pending: boolean) => void
  /** The earliest value (ISO). Also where the year reel begins (default: 100 years back). */
  min?: string
  /** The latest value (ISO). Also where the year reel ends (default: 20 years ahead). */
  max?: string
  /** A 12 or 24 hour clock. Defaults to the locale's. */
  hourCycle?: 12 | 24
  /** The language for the reels' order, month names and AM/PM. Defaults to the page's. */
  locale?: string
  /** Dates that can't be chosen (UI SDK's matchers). Date modes only. */
  unavailable?: DateInputProps['unavailable']
  /** Minutes between two entries of the minute reel: 1 (default), 5, 10, 15 or 30. */
  minuteStep?: 1 | 5 | 10 | 15 | 30
  /** The reels turn in, one after another, the first time the picker is seen. Default `true`. */
  intro?: boolean
  disabled?: boolean
  readOnly?: boolean
  required?: boolean
  /** Submits the ISO value under this name. */
  name?: string
  form?: string
  /** UI SDK's controller (`createDateInputController()`, or `createTimeInputController()` with `mode="time"`), to set the value from elsewhere: the reels turn to it. */
  controller?: { setValue: (value: string | null) => boolean; getValue: () => string | null }
  'aria-label'?: string
  'aria-labelledby'?: string
  /** On the picker: its width (it is as wide as its reels by default). */
  className?: string
}

/**
 * The reels' geometry and motion, in rows (one row = `row` px). Measured on Arc UI's Date reel:
 * do not tune casually.
 *   angle   — a row turns the drum this far (radians: 20°)
 *   radius  — the drum's radius, in rows
 *   depth   — how far the eye is, in radii (the perspective that narrows a row as it turns away)
 *   fade    — a row's opacity is cos(angle)^fade
 *   drag    — px the finger moves for one row (about a row of the drum's arc at the band)
 *   friction — a flick glides on with velocity × e^(−friction·t), and lands on the entry it reaches
 *   spring  — a reel let go or stepped by a key settles on this spring
 *   set     — a value set from outside (the controller, a reset) turns the reels on this softer one
 *   stretch — past its first or last entry a reel follows the finger through rubberBand(d, limit, resistance)
 *   wheel   — px of a wheel's deltaY for one row, followed on a stiffer spring (`wheelSpring`)
 *   stagger — seconds between two reels setting off together (the way in, a value set from outside)
 *   intro   — rows each reel turns on its way in (one more for each reel after the first)
 *   reveal  — the reels' fade on their way in: its length, its curve, and how long after its start the reel turns
 */
export const DATE_REEL = {
  row: 36,
  angle: (20 * Math.PI) / 180,
  radius: 3.36,
  depth: 4,
  fade: 1.5,
  drag: 42,
  friction: 3,
  spring: { omega: 17.5, zeta: 1.04 },
  set: { omega: 12.75, zeta: 1.04 },
  stretch: { limit: 3, resistance: 0.5 },
  wheel: 60,
  wheelSpring: { omega: 52.5, zeta: 1.18 },
  stagger: 0.07,
  intro: 6,
  reveal: { duration: 0.36, ease: 'cubic-bezier(.22,1,.36,1)', turn: 0.12 },
}

// Rows drawn on each side of the band: past 4, a row has turned away (its angle passes 90°).
const SIDE = 5
const NODES = SIDE * 2 + 1

/** Calls `change` whenever the page's language (`<html lang>`) changes: a site that switches language without a reload. */
const onPageLang = (change: () => void) => {
  const watch = new MutationObserver(change)
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
  return () => watch.disconnect()
}
/** The fade of a reel on its way in, after the reels before it. */
const fade = (order: number) => `opacity ${DATE_REEL.reveal.duration}s ${DATE_REEL.reveal.ease} ${order * DATE_REEL.stagger}s`
const mod = (a: number, n: number) => ((a % n) + n) % n
const pad2 = (v: number) => String(v).padStart(2, '0')
const daysIn = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate()

type Type = DateInputSegmentData['type']

/** What a reel shows: its entries (min + i × step, i < count), whether it goes round, and their names. */
type Spec = { type: Type; min: number; count: number; step: number; cyclic: boolean; label: (value: number) => string }

type Reel = {
  spec: Spec
  /** Position in entries (fractional while it turns; a cyclic reel's may leave 0…count, its names go round). */
  pos: number
  /** The entry the reel was last sent to (an index), and the value UI SDK holds for it. */
  target: number
  value: number | null
  motion: 'rest' | 'drag' | 'glide' | 'spring' | 'wheel'
  spring: Spring
  /** The spring it settles on (DATE_REEL.spring, or DATE_REEL.set for a value set from outside). */
  pace: { omega: number; zeta: number }
  /** Glide: the rate the remaining distance falls at (per second). */
  rate: number
  /** Seconds before its motion starts (a stagger). */
  wait: number
  /** The motion is the user's: commit the entry it lands on. */
  commit: boolean
  wheelTarget: number
  wheelIdle: number
  drag: { y0: number; pos0: number; samples: { t: number; y: number }[]; moved: number; pointer: number } | null
  el: HTMLElement | null
  drum: HTMLElement[]
  lens: HTMLElement[]
  shown: string[]
}

const index = (spec: Spec, value: number) => Math.round((value - spec.min) / spec.step)
const valueAt = (spec: Spec, i: number) => spec.min + (spec.cyclic ? mod(i, spec.count) : Math.max(0, Math.min(spec.count - 1, i))) * spec.step

/** The ISO value for these segments with one of them changed (empty ones take now). */
function compose(segments: DateInputSegmentData[], mode: GlassDateReelMode, change: Partial<Record<Type, number>>) {
  const now = new Date()
  const f: Partial<Record<Type, number>> = {}
  for (const s of segments) if (s.editable) f[s.type] = change[s.type] ?? s.value ?? undefined
  const has = (t: Type) => segments.some((s) => s.type === t)
  const twelve = has('dayPeriod')
  const hour24 = !has('hour')
    ? 0
    : twelve
      ? ((f.hour ?? (now.getHours() % 12 || 12)) % 12) + ((f.dayPeriod ?? (now.getHours() >= 12 ? 1 : 0)) === 1 ? 12 : 0)
      : (f.hour ?? now.getHours())
  let time = `${pad2(hour24)}:${pad2(f.minute ?? 0)}`
  if (has('second')) time += `:${pad2(f.second ?? 0)}`
  if (mode === 'time') return time
  const year = f.year ?? now.getFullYear()
  const month = f.month ?? now.getMonth() + 1
  const day = Math.min(f.day ?? now.getDate(), daysIn(year, month))
  const date = `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`
  return mode === 'date' ? date : `${date}T${time}`
}

/** Now, as the value of this mode, on the minute step. */
function nowValue(mode: GlassDateReelMode, step: number) {
  const d = new Date()
  d.setMinutes(Math.round(d.getMinutes() / step) * step, 0, 0)
  const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  const date = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
  return mode === 'time' ? time : mode === 'date' ? date : `${date}T${time}`
}

/** All the reels of one picker, and the one loop that turns them. */
class Reels {
  reels = new Map<Type, Reel>()
  raf = 0
  last = 0
  reduced = false
  commit: (type: Type, value: number) => void = () => {}
  /** When a key last went down in a reel: a value that changes just after it is the key's. */
  keyAt = -Infinity

  onPendingChange?: (pending: boolean) => void
  private pending = false

  syncPending() {
    if (!this.onPendingChange) return
    const pending = Array.from(this.reels.values()).some(r => r.drag || r.commit)
    if (pending === this.pending) return
    this.pending = pending
    this.onPendingChange(pending)
  }

  wake() {
    this.syncPending()
    if (this.raf || typeof window === 'undefined') return
    this.last = performance.now()
    this.raf = requestAnimationFrame(this.frame)
  }

  stop() {
    cancelAnimationFrame(this.raf)
    this.raf = 0
  }

  frame = (now: number) => {
    this.raf = 0
    const dt = Math.min(0.05, Math.max(0, (now - this.last) / 1000))
    this.last = now
    let moving = false
    for (const reel of this.reels.values()) {
      const was = reel.pos
      if (this.step(reel, dt)) moving = true
      // (A reel that has not moved is laid out as it is: whatever else moves one draws it there.)
      if (reel.pos !== was) this.draw(reel)
    }
    if (moving) this.wake()
    else this.syncPending()
  }

  /** Sends a reel to an entry on the spring, from where it is and as fast as it goes. */
  settle(reel: Reel, target: number, { commit = false, wait = 0, pace = DATE_REEL.spring } = {}) {
    reel.target = target
    reel.pace = pace
    reel.commit = commit
    reel.wait = wait
    reel.motion = 'spring'
    reel.spring.x = reel.pos
    if (this.reduced) reel.wait = 0
    this.wake()
  }

  /** The entry a reel would land on from where it is, going `delta` entries on (clamped when it ends). */
  land(reel: Reel, at: number) {
    const i = Math.round(at)
    return reel.spec.cyclic ? i : Math.max(0, Math.min(reel.spec.count - 1, i))
  }

  step(reel: Reel, dt: number): boolean {
    if (reel.motion === 'rest' || reel.motion === 'drag') return false
    if (reel.wait > 0) {
      reel.wait -= dt
      return true
    }
    if (this.reduced && reel.motion !== 'wheel') {
      reel.pos = reel.target
      return this.rest(reel)
    }
    if (reel.motion === 'glide') {
      const left = (reel.target - reel.pos) * Math.exp(-reel.rate * dt)
      reel.pos = reel.target - left
      reel.spring.v = reel.rate * left
      if (Math.abs(left) < 0.002) {
        reel.pos = reel.target
        return this.rest(reel)
      }
      return true
    }
    if (reel.motion === 'wheel') {
      reel.wheelIdle += dt
      const idle = reel.wheelIdle > 0.15
      if (idle) reel.wheelTarget = this.land(reel, reel.wheelTarget)
      const moving = !this.reduced && stepSpring(reel.spring, reel.wheelTarget, DATE_REEL.wheelSpring, dt)
      reel.pos = this.reduced ? this.land(reel, reel.wheelTarget) : reel.spring.x
      if (!moving && idle) {
        reel.target = reel.wheelTarget
        return this.rest(reel)
      }
      return true
    }
    const moving = stepSpring(reel.spring, reel.target, reel.pace, dt)
    reel.pos = reel.spring.x
    return moving || !this.rest(reel)
  }

  /** The reel has landed: keep its position small, and hand UI SDK the entry if the user turned it there. */
  rest(reel: Reel) {
    const { spec } = reel
    reel.motion = 'rest'
    reel.spring.v = 0
    if (spec.cyclic) {
      const wrapped = mod(reel.target, spec.count)
      reel.pos += wrapped - reel.target
      reel.target = wrapped
    }
    reel.spring.x = reel.pos
    if (reel.commit) {
      reel.commit = false
      const value = valueAt(spec, reel.target)
      if (value !== reel.value) {
        reel.value = value
        this.commit(spec.type, value)
      }
    }
    return false
  }

  /** Lays the reel's rows on the drum: up and down a circle, narrowed by perspective, faded as they turn away. */
  draw(reel: Reel) {
    const { row, angle, radius, depth, fade } = DATE_REEL
    const R = radius * row
    const D = depth * R
    const base = Math.round(reel.pos)
    for (let k = -SIDE; k <= SIDE; k++) {
      const i = base + k
      const slot = mod(i, NODES)
      const off = i - reel.pos
      const theta = off * angle
      const inside = reel.spec.cyclic || (i >= 0 && i < reel.spec.count)
      const text = inside ? reel.spec.label(valueAt(reel.spec, i)) : ''
      const visible = Math.abs(theta) < Math.PI / 2 - 1e-3
      const cos = Math.cos(theta)
      const p = D / (D + R * (1 - cos))
      const transform = visible ? `translate3d(0px, ${(R * Math.sin(theta)).toFixed(2)}px, 0px) scale(${p.toFixed(4)}, ${(p * cos).toFixed(4)})` : 'scale(0)'
      const opacity = visible ? Math.pow(cos, fade).toFixed(3) : '0'
      for (const [nodes, lens] of [
        [reel.drum, false],
        [reel.lens, true],
      ] as const) {
        const node = nodes[slot]
        if (!node) continue
        if (reel.shown[slot + (lens ? NODES : 0)] !== text) {
          node.textContent = text
          reel.shown[slot + (lens ? NODES : 0)] = text
        }
        node.style.transform = transform
        node.style.opacity = lens ? (visible ? '1' : '0') : opacity
      }
    }
  }
}

/** The names of a type's entries in this locale. */
function specOf(segment: DateInputSegmentData, locale: string | undefined, step: number, years: [number, number]): Spec {
  const { type } = segment
  if (type === 'month') {
    const fmt = new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' })
    const names = Array.from({ length: 12 }, (_, m) => fmt.format(Date.UTC(2001, m, 1)))
    return { type, min: 1, count: 12, step: 1, cyclic: true, label: (v) => names[v - 1] ?? '' }
  }
  if (type === 'year') return { type, min: years[0], count: years[1] - years[0] + 1, step: 1, cyclic: false, label: String }
  if (type === 'dayPeriod') {
    const fmt = new Intl.DateTimeFormat(locale, { hour: 'numeric', hour12: true, timeZone: 'UTC' })
    const name = (h: number) => fmt.formatToParts(Date.UTC(2001, 0, 1, h)).find((p) => p.type === 'dayPeriod')?.value ?? (h < 12 ? 'AM' : 'PM')
    const names = [name(9), name(21)]
    return { type, min: 0, count: 2, step: 1, cyclic: false, label: (v) => names[v] ?? '' }
  }
  const s = type === 'minute' ? step : 1
  const twoDigits = type === 'minute' || type === 'second' || (type === 'hour' && segment.min === 0)
  return {
    type,
    min: segment.min,
    count: Math.floor((segment.max - segment.min) / s) + 1,
    step: s,
    cyclic: true,
    label: (v) => (twoDigits ? pad2(v) : String(v)),
  }
}

export type { DateInputProps }
export { Reels, NODES, onPageLang, compose, nowValue, fade, mod, index, valueAt, specOf }
