// Liquid Glass UI · MIT · Copyright (c) 2026 Bilal Abdullah Gürşen
// https://github.com/bilalgursen/liquid-glass/blob/main/src/components/liquid-glass/glass-date-reel.tsx
// Split into controller, public component and wheel rendering for Union MCP.
import {DateInputSegment,type DateInputSegmentData} from '@ui-sdk/react/date-input'
import {TimeInputSegment} from '@ui-sdk/react/time-input'
import {useEffect,useLayoutEffect,useMemo,useRef,type ComponentProps,type CSSProperties,type FocusEvent,type KeyboardEvent,type PointerEvent} from 'react'
import {rubberBand} from './engine'
import {DATE_REEL,NODES,compose,fade,mod,index,valueAt,specOf,type Reels,type GlassDateReelMode} from './date-reel-model'

export function ReelRow({
  segments,
  disabled,
  readOnly,
  reels,
  locale,
  step,
  years,
  mode,
  ctl,
  playing,
}: {
  segments: DateInputSegmentData[]
  disabled: boolean
  readOnly: boolean
  reels: Reels
  locale: string | undefined
  step: number
  years: [number, number]
  mode: GlassDateReelMode
  ctl: { setValue: (value: string | null) => boolean }
  playing: boolean
}) {
  const editable = segments.filter((s) => s.editable)
  // One visible row, with a full touch target around the 36px selection.
  const height = DATE_REEL.row * 3

  // A value that changed from outside the reels (a key, a typed digit, the controller, a month that
  // shortens the day) turns the reels to it on the spring, the shorter way round, one after another.
  // A key or a typed digit turns them on the spring a release lands on; the controller, on a softer one.
  useLayoutEffect(() => {
    const pace = performance.now() - reels.keyAt < 250 ? DATE_REEL.spring : DATE_REEL.set
    let order = 0
    for (const s of editable) {
      const reel = reels.reels.get(s.type)
      if (!reel || s.value === null) continue
      // A value past a reel that ends (a year typed outside its wheel) holds the reel at its end.
      const want = reel.spec.cyclic ? index(reel.spec, s.value) : Math.max(0, Math.min(reel.spec.count - 1, index(reel.spec, s.value)))
      const current = reel.spec.cyclic ? mod(reel.target, reel.spec.count) : reel.target
      // A live snapshot can re-render the parent before the user's wheel settles.
      if (reel.commit && reel.value === s.value) continue
      reel.value = s.value
      if (want === current) continue
      if (reel.motion === 'drag') continue
      let to = want
      if (reel.spec.cyclic) {
        const n = reel.spec.count
        let d = mod(want - current, n)
        if (d > n / 2) d -= n
        to = reel.target + d
      }
      reels.settle(reel, to, { wait: order * DATE_REEL.stagger, pace })
      order++
    }
  })

  return (
    <>
      {/* The band: one flat fill across every reel, behind the entry each one holds. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 z-[1] rounded-xl bg-black/[0.05] dark:bg-white/[0.1]"
        style={{ top: height / 2 - DATE_REEL.row / 2, height: DATE_REEL.row }}
      />
      {editable.map((s, i) => (
        <ReelColumn key={s.type} segment={s} disabled={disabled} readOnly={readOnly} order={i} reels={reels} locale={locale} step={step} years={years} mode={mode} ctl={ctl} height={height} playing={playing} />
      ))}
      {/* The text between segments (slashes, a colon) is UI SDK's and stays out of sight: reels stand side by side. */}
      {segments
        .filter((s) => !s.editable)
        .map((s) => (
          <Segment key={s.key} mode={mode} segment={s} className="hidden" />
        ))}
    </>
  )
}

function Segment({ mode, ...props }: { mode: GlassDateReelMode } & ComponentProps<typeof DateInputSegment>) {
  return mode === 'time' ? <TimeInputSegment {...(props as ComponentProps<typeof TimeInputSegment>)} /> : <DateInputSegment {...props} />
}

function ReelColumn({
  segment,
  disabled,
  readOnly,
  order,
  reels,
  locale,
  step,
  years,
  mode,
  ctl,
  height,
  playing,
}: {
  segment: DateInputSegmentData
  disabled: boolean
  readOnly: boolean
  order: number
  reels: Reels
  locale: string | undefined
  step: number
  years: [number, number]
  mode: GlassDateReelMode
  ctl: { setValue: (value: string | null) => boolean }
  height: number
  playing: boolean
}) {
  const el = useRef<HTMLDivElement>(null)
  const drum = useRef<HTMLSpanElement>(null)
  const lens = useRef<HTMLSpanElement>(null)
  const spec = useMemo(
    () => specOf(segment, locale, step, years),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [segment.type, segment.min, segment.max, locale, step, years[0], years[1]],
  )

  // The reel's model: made once, its entries kept up to date (a month changes the days).
  useLayoutEffect(() => {
    let reel = reels.reels.get(segment.type)
    const raw = segment.value === null ? 0 : index(spec, segment.value)
    const at = spec.cyclic ? raw : Math.max(0, Math.min(spec.count - 1, raw))
    if (!reel) {
      reel = {
        spec,
        pos: at,
        target: at,
        value: segment.value,
        motion: 'rest',
        spring: { x: at, v: 0 },
        pace: DATE_REEL.spring,
        rate: DATE_REEL.friction,
        wait: 0,
        commit: false,
        wheelTarget: at,
        wheelIdle: 0,
        drag: null,
        el: null,
        drum: [],
        lens: [],
        shown: [],
      }
      reels.reels.set(segment.type, reel)
    } else if (reel.spec !== spec) {
      const resting = reel.motion === 'rest'
      reel.spec = spec
      if (resting) reel.pos = reel.target = reel.spring.x = at
    }
    reel.el = el.current
    reel.drum = Array.from(drum.current?.children ?? []) as HTMLElement[]
    reel.lens = Array.from(lens.current?.children ?? []) as HTMLElement[]
    reel.shown = []
    reels.draw(reel)
  }, [reels, segment.type, spec]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => void reels.reels.delete(segment.type), [reels, segment.type])

  // A page can be built on one day and opened on another. React keeps the attributes it finds there, so the reel would be
  // read out as the day the page was built: they are set to what it shows.
  useLayoutEffect(() => {
    const input = el.current?.querySelector('input')
    if (!input || segment.value === null) return
    const said = { 'aria-valuenow': String(segment.value), 'aria-valuemax': String(segment.max), 'aria-valuetext': segment.text }
    for (const [name, now] of Object.entries(said)) if (input.getAttribute(name) !== now) input.setAttribute(name, now)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // The wheel turns the reel too (not the page); it lands on the nearest entry once the wheel stops.
  useEffect(() => {
    const node = el.current
    if (!node) return
    const onWheel = (e: WheelEvent) => {
      const reel = reels.reels.get(segment.type)
      if (!reel || disabled || readOnly) return
      e.preventDefault()
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * node.clientHeight : e.deltaY
      if (reel.motion !== 'wheel') {
        reel.wheelTarget = reel.motion === 'rest' ? reel.target : reel.pos
        reel.spring.x = reel.pos
      }
      reel.motion = 'wheel'
      reel.commit = true
      reel.wait = 0
      reel.wheelIdle = 0
      reel.wheelTarget += dy / DATE_REEL.wheel
      if (!spec.cyclic) reel.wheelTarget = Math.max(0, Math.min(spec.count - 1, reel.wheelTarget))
      reels.wake()
    }
    node.addEventListener('wheel', onWheel, { passive: false })
    return () => node.removeEventListener('wheel', onWheel)
  }, [reels, segment.type, disabled, readOnly, spec])

  const rowPx = DATE_REEL.drag

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const reel = reels.reels.get(segment.type)
    if (!reel || disabled || e.button !== 0) return
    // The press focuses the reel's input (for the keyboard) without placing a caret or selecting,
    // and without the focus ring: an input shows it however it was focused, so a press marks it
    // (`data-pressed`) and the ring waits for a key.
    e.preventDefault()
    const input = e.currentTarget.querySelector('input') as HTMLInputElement | null
    if (input) {
      input.dataset.pressed = ''
      input.focus({ preventScroll: true })
    }
    if (readOnly) return
    e.currentTarget.setPointerCapture(e.pointerId)
    // A reel caught while it turns stops where it is.
    reel.motion = 'drag'
    reel.wait = 0
    reel.drag = { y0: e.clientY, pos0: reel.pos, samples: [{ t: performance.now(), y: e.clientY }], moved: 0, pointer: e.pointerId }
    reels.syncPending()
    e.currentTarget.closest('[data-slot]')?.setAttribute('data-dragging', '')
  }

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const reel = reels.reels.get(segment.type)
    const drag = reel?.drag
    if (!reel || !drag || drag.pointer !== e.pointerId) return
    drag.moved = Math.max(drag.moved, Math.abs(e.clientY - drag.y0))
    drag.samples.push({ t: performance.now(), y: e.clientY })
    if (drag.samples.length > 8) drag.samples.shift()
    // One row per row of arc at the band: the drum's face moves with the finger.
    const raw = drag.pos0 - (e.clientY - drag.y0) / rowPx
    const { limit, resistance } = DATE_REEL.stretch
    const last = reel.spec.count - 1
    reel.pos = reel.spec.cyclic ? raw : raw < 0 ? -rubberBand(-raw, limit, resistance) : raw > last ? last + rubberBand(raw - last, limit, resistance) : raw
    reels.draw(reel)
  }

  const onPointerCancel = (e: PointerEvent<HTMLDivElement>) => {
    const reel = reels.reels.get(segment.type)
    if (!reel?.drag || reel.drag.pointer !== e.pointerId) return
    reel.drag = null
    e.currentTarget.closest('[data-slot]')?.removeAttribute('data-dragging')
    const { spec, value } = reel
    const at = reels.land(reel, value === null ? 0 : index(spec, value))
    // Return to the nearest copy of the committed value on a cyclic reel.
    reel.spring.v = 0
    reels.settle(reel, spec.cyclic ? at + Math.round((reel.pos - at) / spec.count) * spec.count : at)
  }

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const reel = reels.reels.get(segment.type)
    const drag = reel?.drag
    if (!reel || !drag || drag.pointer !== e.pointerId) return
    reel.drag = null
    e.currentTarget.closest('[data-slot]')?.removeAttribute('data-dragging')
    const { spec } = reel
    // A tap off the band turns the entry that was tapped in.
    if (drag.moved < 4) {
      const box = e.currentTarget.getBoundingClientRect()
      const R = DATE_REEL.radius * DATE_REEL.row
      const y = Math.max(-1, Math.min(1, (e.clientY - (box.top + box.height / 2)) / R))
      const rows = Math.asin(y) / DATE_REEL.angle
      reels.settle(reel, reels.land(reel, reel.pos + rows), { commit: true })
      return
    }
    // The finger's speed over its last moves (60 ms), in entries a second: none if it had stopped.
    const now = performance.now()
    const recent = drag.samples.filter((s) => now - s.t < 60)
    const first = recent[0]
    const end = recent[recent.length - 1]
    const span = first && end ? (end.t - first.t) / 1000 : 0
    const v = span > 0.004 ? -((end.y - first.y) / rowPx) / span : 0
    reel.spring.v = v
    const past = !spec.cyclic && (reel.pos < 0 || reel.pos > spec.count - 1)
    if (!past && Math.abs(v) > 0.5) {
      // A flick glides on and slows by friction; it lands on the entry it reaches, and the glide is
      // reshaped a little so that it ends there exactly.
      const target = reels.land(reel, reel.pos + v / DATE_REEL.friction)
      const rate = v / (target - reel.pos)
      if (rate > 1 && rate < 8) {
        reel.target = target
        reel.rate = rate
        reel.motion = 'glide'
        reel.commit = true
        reel.wait = 0
        reels.wake()
        return
      }
      reels.settle(reel, target, { commit: true })
      reel.spring.v = v
      return
    }
    reels.settle(reel, reels.land(reel, reel.pos), { commit: true })
  }

  // Keys the reel takes over from UI SDK. With a minute step, the arrow keys go from entry to entry
  // (UI SDK steps by one minute), and a typed minute between two entries is taken to the nearer one
  // when the reel is left. The year reel ends where its wheel ends (UI SDK's year runs from 1 to
  // 9999 and goes round): Home and End go to its first and last year, and the arrows stop there.
  const onKeyDownCapture = (e: KeyboardEvent) => {
    reels.keyAt = performance.now()
    if (e.key !== 'Shift' && e.target instanceof HTMLElement) delete e.target.dataset.pressed
    if (readOnly || disabled || segment.value === null) return
    const at = index(spec, segment.value)
    let to: number | null = null
    if (spec.type === 'year') {
      const by = { ArrowUp: 1, ArrowDown: -1, PageUp: 5, PageDown: -5 }[e.key]
      if (e.key === 'Home') to = 0
      else if (e.key === 'End') to = spec.count - 1
      else if (by) to = Math.max(0, Math.min(spec.count - 1, at + by))
    } else if (spec.step > 1) {
      const by = { ArrowUp: 1, ArrowDown: -1, PageUp: 3, PageDown: -3 }[e.key]
      if (by) to = at + by
    }
    if (to === null) return
    e.preventDefault()
    e.stopPropagation()
    ctl.setValue(compose(reelSegments(reels), mode, { [spec.type]: valueAt(spec, to) }))
  }
  const onBlur = (e: FocusEvent<HTMLInputElement>) => {
    delete e.currentTarget.dataset.pressed
    if (spec.step === 1 || segment.value === null || segment.value % spec.step === 0) return
    ctl.setValue(compose(reelSegments(reels), mode, { minute: valueAt(spec, index(spec, segment.value)) }))
  }

  // How many days there are and which years follows the date, and on a page built on another day React must find as many
  // elements as it draws, or it throws the page away and draws it all again. So there are always 31 days (those the month
  // does not have are not laid out), and a year may differ from the one it finds.
  const labels = useMemo(() => Array.from({ length: spec.type === 'day' ? 31 : Math.min(spec.count, 400) }, (_, i) => spec.label(spec.min + i * spec.step)), [spec])
  const item = 'absolute inset-x-0 top-1/2 text-center whitespace-nowrap will-change-transform'
  const itemStyle: CSSProperties = { height: DATE_REEL.row, marginTop: -DATE_REEL.row / 2, lineHeight: `${DATE_REEL.row}px`, opacity: 0 }

  return (
    <div
      ref={el}
      data-reel={segment.type}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onKeyDownCapture={onKeyDownCapture}
      className="relative cursor-grab touch-none px-2 text-lg tabular-nums in-data-dragging:cursor-grabbing in-data-disabled:cursor-default in-data-disabled:opacity-50"
      style={{ height, '--reel-i': order } as CSSProperties}
    >
      {/* As wide as its widest entry. */}
      <span aria-hidden className="invisible grid font-medium" style={{ height: DATE_REEL.row, lineHeight: `${DATE_REEL.row}px`, marginTop: height / 2 - DATE_REEL.row / 2 }}>
        {labels.map((l, i) => (
          <span key={i} hidden={i >= spec.count} suppressHydrationWarning className="col-start-1 row-start-1 whitespace-nowrap">
            {l}
          </span>
        ))}
      </span>
      {/* The drum: every row, faint, under the band. */}
      <span
        ref={drum}
        aria-hidden
        data-reel-drum=""
        className="pointer-events-none absolute inset-x-2 inset-y-0 z-0 text-neutral-500 in-data-reel-intro:opacity-0 dark:text-neutral-400"
        style={{ transition: fade(playing ? order : 0) }}
      >
        {Array.from({ length: NODES }, (_, i) => (
          <span key={i} data-reel-item="" className={item} style={itemStyle} />
        ))}
      </span>
      {/* What the band holds, sharp, over it. */}
      <span
        ref={lens}
        aria-hidden
        data-reel-drum=""
        data-reel-window=""
        className="pointer-events-none absolute inset-x-2 z-[2] overflow-hidden font-medium text-neutral-900 in-data-reel-intro:opacity-0 in-data-invalid:text-[#FF3B30] dark:text-white dark:in-data-invalid:text-[#FF453A]"
        style={{ top: height / 2 - DATE_REEL.row / 2, height: DATE_REEL.row, transition: fade(playing ? order : 0) }}
      >
        {Array.from({ length: NODES }, (_, i) => (
          <span key={i} data-reel-item="" className={item} style={{ ...itemStyle, top: DATE_REEL.row / 2 }} />
        ))}
      </span>
      {/* UI SDK's segment: the spinbutton the keyboard, the form and assistive technology use, over the
          whole reel, its text out of sight. No on-screen keyboard: on a phone the reel is turned.
          UI SDK selects the segment's text whenever its value changes while it has focus. iOS draws
          that selection itself, over the page, and ignores ::selection on a field: a dark box at the
          start of the reel, in the band, all the while it turns. It leaves out the selection of a
          field that is fully transparent, so a field focused by a press is (`data-pressed`). */}
      <Segment
        mode={mode}
        segment={segment}
        inputMode="none"
        onBlur={onBlur}
        className="absolute inset-0 z-[3] size-full cursor-[inherit] appearance-none rounded-xl bg-transparent text-transparent caret-transparent outline-none! selection:bg-transparent data-pressed:opacity-0 focus-visible:not-data-pressed:ring-2 focus-visible:not-data-pressed:ring-[#3291FF]"
      />
    </div>
  )
}

/** The segments as the reels last saw them (for composing a value from a key the reel took over). */
function reelSegments(reels: Reels): DateInputSegmentData[] {
  return Array.from(reels.reels.values()).map(
    (r) => ({ type: r.spec.type, value: r.value, editable: true, key: r.spec.type, text: '', min: r.spec.min, max: r.spec.min + (r.spec.count - 1) * r.spec.step, empty: r.value === null, label: '' }) as DateInputSegmentData,
  )
}
