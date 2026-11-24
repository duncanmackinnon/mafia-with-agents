import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { CREATURE_COLORS, CREATURE_SPECIES, decodeCreature, encodeCreature } from '../shared/creatures'
import { CreatureFallback } from './creatures/CreatureFallback'
import type { CreaturePose } from './creatures/renderer'

export interface CharacterPortraitProps { seed: string; className?: string; human?: boolean; interactive?: boolean }
const DEFAULT_POSE: CreaturePose = { yaw: 0.17, pitch: -0.025 }

/** All seats use public, role-neutral creatures. Human status never changes an explicit genome. */
export function CharacterPortrait({ seed, className = '', interactive = false }: CharacterPortraitProps) {
  const genome = useMemo(() => decodeCreature(seed), [seed])
  const identity = encodeCreature(genome)
  const palette = CREATURE_COLORS[genome.color]
  const descriptionId = useId()
  const container = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const fallback = useRef<HTMLDivElement>(null)
  const pose = useRef<CreaturePose>({ ...DEFAULT_POSE })
  const drag = useRef<{ pointerId: number; x: number; y: number } | null>(null)
  const redraw = useRef<(() => void) | null>(null)
  const [rendering, setRendering] = useState<'fallback' | 'webgl'>('fallback')

  useEffect(() => {
    let stopped = false
    let frame = 0
    let cancelStill: (() => void) | undefined
    let engine: typeof import('./creatures/renderer') | undefined
    let webglFailed = false
    let visible = true
    let size = { width: 320, height: 320 }
    let previousFrame = 0
    const target = canvas.current, wrapper = container.current
    if (!target || !wrapper) return
    setRendering('fallback')
    const reduced = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : undefined
    const showFallbackPose = () => {
      if (fallback.current) fallback.current.style.transform = interactive ? `perspective(600px) rotateY(${Math.sin(pose.current.yaw) * 13}deg) rotateX(${-pose.current.pitch * 15}deg)` : ''
    }
    const paint = (time = 0) => {
      if (stopped || !engine || !target.isConnected) return
      const ok = engine.renderCreatureFrame(target, genome, size.width, size.height, { ...pose.current, time })
      setRendering((current) => current === (ok ? 'webgl' : 'fallback') ? current : ok ? 'webgl' : 'fallback')
      if (!ok) { webglFailed = true; showFallbackPose() }
    }
    const tick = (time: number) => {
      if (stopped || webglFailed || !interactive || reduced?.matches || !visible || document.hidden) { frame = 0; return }
      if (time - previousFrame >= 1000 / 24) { previousFrame = time; paint(time / 1000) }
      frame = requestAnimationFrame(tick)
    }
    const resume = () => {
      cancelAnimationFrame(frame); frame = 0
      if (!stopped && !webglFailed && interactive && !reduced?.matches && visible && !document.hidden) frame = requestAnimationFrame(tick)
      else if (interactive) paint()
    }
    const render = () => {
      showFallbackPose()
      if (!engine || stopped) return
      if (interactive) { paint(); resume() }
      else {
        cancelStill?.()
        cancelStill = engine.requestCreatureStill(target, genome, size.width, size.height, (ok) => { if (!stopped) setRendering(ok ? 'webgl' : 'fallback') })
      }
    }
    const measure = () => {
      const bounds = wrapper.getBoundingClientRect()
      const density = Math.min(window.devicePixelRatio || 1, 2)
      const scale = Math.min(1, 600 / Math.max(bounds.width * density, bounds.height * density, 1))
      const next = { width: Math.max(64, Math.round((bounds.width || 160) * density * scale)), height: Math.max(64, Math.round((bounds.height || 160) * density * scale)) }
      if (next.width !== size.width || next.height !== size.height) { size = next; render() }
    }
    redraw.current = render
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : undefined
    resize?.observe(wrapper)
    measure()
    const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; if (interactive) resume() }, { rootMargin: '100px' }) : undefined
    observer?.observe(wrapper)
    const onVisibility = () => { if (interactive) resume() }
    document.addEventListener('visibilitychange', onVisibility)
    reduced?.addEventListener('change', resume)
    // DOM-only environments get the illustrated creature without attempting a WebGL context.
    if (typeof window.WebGL2RenderingContext !== 'undefined') {
      void import('./creatures/renderer').then((module) => { if (!stopped) { engine = module; render() } }).catch(() => { if (!stopped) setRendering('fallback') })
    }
    return () => {
      stopped = true; cancelAnimationFrame(frame); cancelStill?.(); resize?.disconnect(); observer?.disconnect()
      document.removeEventListener('visibilitychange', onVisibility); reduced?.removeEventListener('change', resume)
      redraw.current = null; drag.current = null
    }
  }, [identity, interactive])

  const rotate = (yaw: number, pitch: number) => {
    pose.current = { yaw, pitch: Math.max(-0.40, Math.min(0.32, pitch)) }
    redraw.current?.()
  }
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (!interactive || (event.pointerType === 'mouse' && event.button !== 0)) return
    event.preventDefault(); event.currentTarget.focus()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
  }
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const previous = drag.current
    if (!previous || previous.pointerId !== event.pointerId) return
    rotate(pose.current.yaw + (event.clientX - previous.x) * 0.013, pose.current.pitch + (event.clientY - previous.y) * 0.007)
    previous.x = event.clientX; previous.y = event.clientY
  }
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!interactive || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home'].includes(event.key)) return
    event.preventDefault()
    if (event.key === 'Home') rotate(DEFAULT_POSE.yaw, DEFAULT_POSE.pitch)
    else rotate(pose.current.yaw + (event.key === 'ArrowLeft' ? -0.18 : event.key === 'ArrowRight' ? 0.18 : 0), pose.current.pitch + (event.key === 'ArrowUp' ? -0.08 : event.key === 'ArrowDown' ? 0.08 : 0))
  }
  return <div ref={container} className={`character-portrait creature-portrait ${className}`} data-renderer={rendering} data-creature={identity}
    role={interactive ? 'group' : undefined} aria-hidden={interactive ? undefined : true} aria-label={interactive ? `${CREATURE_SPECIES[genome.species]} creature preview` : undefined} aria-describedby={interactive ? descriptionId : undefined}
    tabIndex={interactive ? 0 : undefined} onPointerDown={down} onPointerMove={move} onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }} onLostPointerCapture={() => { drag.current = null }} onBlur={() => { drag.current = null }} onKeyDown={key}
    style={{ position: 'relative', display: 'block', overflow: 'hidden', background: `linear-gradient(145deg, color-mix(in srgb, ${palette.body}, #fff4df 72%), color-mix(in srgb, ${palette.body}, #dce0d0 42%))`, cursor: interactive ? 'grab' : undefined, touchAction: interactive ? 'none' : undefined }}>
    <div ref={fallback} style={{ position: 'absolute', inset: 0, visibility: rendering === 'webgl' ? 'hidden' : 'visible', pointerEvents: 'none' }}><CreatureFallback genome={genome} /></div>
    <canvas ref={canvas} aria-hidden="true" style={{ display: 'block', position: 'absolute', inset: 0, width: '100%', height: '100%', visibility: rendering === 'webgl' ? 'visible' : 'hidden', pointerEvents: 'none' }} />
    {interactive && <span id={descriptionId} className="sr-only">Drag to turn your creature. Use the arrow keys to rotate, or Home to face forward.</span>}
  </div>
}
