'use client'

// Liquid Glass UI · MIT · Copyright (c) 2026 Bilal Abdullah Gürşen
// https://github.com/bilalgursen/liquid-glass/blob/main/src/components/liquid-glass/glass-date-reel.tsx
// Split into controller, public component and wheel rendering for Union MCP.
import {DateInput,createDateInputController,type DateInputSegmentData} from '@ui-sdk/react/date-input'
import {TimeInput,createTimeInputController} from '@ui-sdk/react/time-input'
import {useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore,type ComponentProps} from 'react'
import {DATE_REEL,Reels,onPageLang,nowValue,compose,type DateInputProps,type GlassDateReelProps} from './date-reel-model'
import {ReelRow} from './date-reel-row'
export type {GlassDateReelProps,GlassDateReelMode} from './date-reel-model'

export function GlassDateReel({
  mode = 'datetime',
  value,
  defaultValue,
  onValueChange,
  onPendingChange,
  min,
  max,
  hourCycle,
  locale,
  unavailable,
  minuteStep = 1,
  intro = true,
  controller,
  className = '',
  ...rest
}: GlassDateReelProps) {
  const own = useMemo(() => (mode === 'time' ? createTimeInputController() : createDateInputController()), [mode])
  const ctl = controller ?? own
  const reels = useMemo(() => new Reels(), [])
  // Month names and AM/PM in the page's language; English on the server and while hydrating, as UI SDK's segments are.
  // Followed while the picker is on the page, and handed to UI SDK too: it reads the page's language once, when the
  // picker mounts, and its hour cycle (whether there is an AM/PM reel) comes from it.
  const names = useSyncExternalStore(
    onPageLang,
    () => locale ?? (document.documentElement.lang || navigator.language),
    () => locale ?? 'en-US',
  )
  const [start] = useState(() => (value === undefined && defaultValue === undefined ? nowValue(mode, minuteStep) : defaultValue))
  const segmentsRef = useRef<DateInputSegmentData[]>([])
  const invalidRef = useRef(false)
  const root = useRef<HTMLDivElement>(null)
  const [introState, setIntro] = useState<'wait' | 'play' | 'done'>(intro ? 'wait' : 'done')

  reels.onPendingChange = onPendingChange
  reels.commit = (type, v) => {
    const next = compose(segmentsRef.current, mode, { [type]: v })
    ctl.setValue(next)
  }

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const read = () => (reels.reduced = media.matches || document.documentElement.dataset.reduced === 'true')
    read()
    media.addEventListener('change', read)
    return () => {
      media.removeEventListener('change', read)
      reels.stop()
    }
  }, [reels])

  // The way in: the first time half of it is on screen, each reel turns in from DATE_REEL.intro rows
  // back (a reel that ends comes from its other end), one after another, as it fades in.
  useEffect(() => {
    if (introState !== 'wait' || !root.current) return
    const el = root.current
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return
        io.disconnect()
        let order = 0
        for (const reel of reels.reels.values()) {
          const { spec } = reel
          const to = reel.target
          let from = to - DATE_REEL.intro - order
          if (!spec.cyclic && from < 0) from = to + DATE_REEL.intro + order < spec.count ? to + DATE_REEL.intro + order : to === 0 ? Math.min(spec.count - 1, 1) : 0
          reel.pos = from
          reel.motion = 'glide'
          reel.rate = DATE_REEL.friction
          reel.wait = order * DATE_REEL.stagger + DATE_REEL.reveal.turn
          reel.commit = false
          reels.draw(reel)
          order++
        }
        setIntro('play')
        reels.wake()
      },
      { threshold: 0.5 },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [introState, reels])

  const thisYear = new Date().getFullYear()
  const years: [number, number] = [min ? Number(min.slice(0, 4)) || thisYear - 100 : thisYear - 100, max ? Number(max.slice(0, 4)) || thisYear + 20 : thisYear + 20]

  const shared = {
    value,
    defaultValue: start,
    onValueChange,
    min,
    max,
    hourCycle,
    locale: names,
    controller: ctl,
    className: 'relative isolate flex',
    ...rest,
  }

  // A page can be built on one day and opened on another. React keeps the attributes it finds there, so whether the date is
  // allowed is put right (what each reel says of itself: ReelColumn). The inputs tell: a Field can mark the root as well.
  useLayoutEffect(() => {
    const invalid = invalidRef.current
    const field = root.current?.firstElementChild
    if (!field || invalid === !!field.querySelector('[aria-invalid]')) return
    for (const el of [field, ...field.querySelectorAll('[data-type]')]) {
      el.toggleAttribute('data-invalid', invalid)
      if (el.tagName !== 'INPUT') continue
      if (invalid) el.setAttribute('aria-invalid', 'true')
      else el.removeAttribute('aria-invalid')
    }
  }, [])

  const render = ({ segments, disabled, readOnly, invalid }: { segments: DateInputSegmentData[]; disabled: boolean; readOnly: boolean; invalid: boolean }) => {
    segmentsRef.current = segments
    invalidRef.current = invalid
    return <ReelRow segments={segments} disabled={disabled} readOnly={readOnly} reels={reels} locale={names} step={minuteStep} years={years} mode={mode} ctl={ctl} playing={introState === 'play'} />
  }

  return (
    <div ref={root} data-reel-intro={introState === 'wait' ? '' : undefined} className={`relative inline-flex select-none ${className}`}>
      {mode === 'time' ? (
        <TimeInput {...(shared as ComponentProps<typeof TimeInput>)}>{render as never}</TimeInput>
      ) : (
        <DateInput {...(shared as DateInputProps)} granularity={mode === 'date' ? 'day' : 'minute'} unavailable={unavailable}>
          {render as never}
        </DateInput>
      )}
    </div>
  )
}

export default GlassDateReel
