// Pan (drag) + zoom (wheel / pinch, zoom-to-cursor) for an SVG whose content lives in one <g>.
// The transform is written straight to the DOM in requestAnimationFrame: panning never re-renders React.
// Shared by CircuitView and ChipView so both feel the same.
import { useCallback, useEffect, useRef } from 'react'

export interface View {
  x: number
  y: number
  k: number
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface PanZoomOptions {
  minK: number
  maxK: number
  /** Called (in the animation frame) after every view change, e.g. to update level-of-detail. */
  onView?: (view: View) => void
  /** A press that didn't move: the element under the pointer when it went down. */
  onClick?: (target: Element | null) => void
  /** Called when the container resizes and the user hasn't panned/zoomed yet (e.g. to refit). */
  onResize?: () => void
}

const CLICK_SLOP = 4

/** Bumped by `refitAllViews`; each view refits once on its next resize even after the user zoomed. */
let refitEpoch = 0

/**
 * Ask every pan/zoom view to refit on its next resize, even if the user has panned or zoomed. Call it just
 * before a deliberate layout change (e.g. the diagram Focus mode), so the diagram fills its new size.
 */
export function refitAllViews() {
  refitEpoch++
}

export function usePanZoom(opts: PanZoomOptions) {
  const optsRef = useRef(opts)
  useEffect(() => {
    optsRef.current = opts
  })

  const containerRef = useRef<HTMLDivElement | null>(null)
  const svgEl = useRef<SVGSVGElement | null>(null)
  const gRef = useRef<SVGGElement | null>(null)
  const view = useRef<View>({ x: 0, y: 0, k: 1 })
  const interacted = useRef(false)
  const raf = useRef(0)
  const anim = useRef(0)

  const containerSize = () => {
    const r = containerRef.current?.getBoundingClientRect()
    return { width: r?.width ?? 0, height: r?.height ?? 0 }
  }

  const clampK = useCallback((k: number) => {
    const { minK, maxK } = optsRef.current
    return Math.min(maxK, Math.max(minK, k))
  }, [])

  const apply = useCallback(() => {
    cancelAnimationFrame(raf.current)
    raf.current = requestAnimationFrame(() => {
      const v = view.current
      gRef.current?.setAttribute('transform', `translate(${v.x},${v.y}) scale(${v.k})`)
      optsRef.current.onView?.(v)
    })
  }, [])

  const setView = useCallback(
    (v: View) => {
      cancelAnimationFrame(anim.current)
      view.current = v
      apply()
    },
    [apply],
  )

  /** Smoothly animate to `target` (zoom interpolated in log space so it feels uniform). */
  const animateTo = useCallback(
    (target: View, ms = 450) => {
      cancelAnimationFrame(anim.current)
      interacted.current = true
      const from = { ...view.current }
      const t0 = performance.now()
      const lk0 = Math.log(from.k)
      const lk1 = Math.log(target.k)
      const tick = (now: number) => {
        const t = Math.min(1, (now - t0) / ms)
        const e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2 // easeInOutCubic
        const k = Math.exp(lk0 + (lk1 - lk0) * e)
        // Interpolate the world point at the screen center so the motion doesn't swing.
        const size = containerSize()
        const cx = size.width / 2
        const cy = size.height / 2
        const w0 = { x: (cx - from.x) / from.k, y: (cy - from.y) / from.k }
        const w1 = { x: (cx - target.x) / target.k, y: (cy - target.y) / target.k }
        const wx = w0.x + (w1.x - w0.x) * e
        const wy = w0.y + (w1.y - w0.y) * e
        view.current = t === 1 ? target : { k, x: cx - wx * k, y: cy - wy * k }
        apply()
        if (t < 1) anim.current = requestAnimationFrame(tick)
      }
      anim.current = requestAnimationFrame(tick)
    },
    [apply],
  )

  /** View that fits `rect` (world units) in the container with `pad` (fraction) margin. */
  const viewForRect = useCallback(
    (rect: Rect, maxK = Infinity, pad = 0.05): View | null => {
      const { width: cw, height: ch } = containerSize()
      if (!cw || !ch) return null
      const k = clampK(
        Math.min(cw / Math.max(rect.width, 1e-6), ch / Math.max(rect.height, 1e-6), maxK) * (1 - 2 * pad),
      )
      return { k, x: cw / 2 - (rect.x + rect.width / 2) * k, y: ch / 2 - (rect.y + rect.height / 2) * k }
    },
    [clampK],
  )

  const fitRect = useCallback(
    (rect: Rect, maxK?: number, animate = false) => {
      const v = viewForRect(rect, maxK)
      if (!v) return
      if (animate) animateTo(v)
      else setView(v)
    },
    [viewForRect, animateTo, setView],
  )

  const zoomAt = useCallback(
    (px: number, py: number, factor: number) => {
      cancelAnimationFrame(anim.current)
      const v = view.current
      const k = clampK(v.k * factor)
      const f = k / v.k
      view.current = { k, x: px - (px - v.x) * f, y: py - (py - v.y) * f }
      interacted.current = true
      apply()
    },
    [apply, clampK],
  )

  const zoomCenter = useCallback(
    (factor: number) => {
      const { width, height } = containerSize()
      zoomAt(width / 2, height / 2, factor)
    },
    [zoomAt],
  )

  // Refit on resize until the user interacts (or once after `refitAllViews`).
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    let seenEpoch = refitEpoch
    const ro = new ResizeObserver(() => {
      if (seenEpoch !== refitEpoch) {
        seenEpoch = refitEpoch
        interacted.current = false
      }
      if (!interacted.current) optsRef.current.onResize?.()
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Wheel needs a non-passive listener to preventDefault (React's onWheel is passive). Attached through a
  // callback ref because the <svg> may mount later than the component.
  const svgRef = useCallback(
    (svg: SVGSVGElement | null) => {
      svgEl.current = svg
      if (!svg) return
      const onWheel = (e: WheelEvent) => {
        e.preventDefault()
        const r = svg.getBoundingClientRect()
        const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY
        // Pinch on trackpads arrives as ctrl+wheel with small deltas: make it more sensitive.
        const factor = Math.exp(-delta * (e.ctrlKey ? 0.01 : 0.0015))
        zoomAt(e.clientX - r.left, e.clientY - r.top, factor)
      }
      svg.addEventListener('wheel', onWheel, { passive: false })
      return () => svg.removeEventListener('wheel', onWheel)
    },
    [zoomAt],
  )

  // Pointer pan (1 pointer) + pinch zoom (2 pointers). A press that doesn't move is a click.
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const gesture = useRef<{
    target: EventTarget | null
    sx: number
    sy: number
    moved: boolean
    pinch?: number
  }>({ target: null, sx: 0, sy: 0, moved: false })

  const local = (e: React.PointerEvent) => {
    const r = svgEl.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // pointer already gone (or synthetic); panning still works without capture
    }
    const p = local(e)
    pointers.current.set(e.pointerId, p)
    if (pointers.current.size === 1) gesture.current = { target: e.target, sx: p.x, sy: p.y, moved: false }
    else {
      gesture.current.moved = true
      gesture.current.pinch = undefined
    }
    containerRef.current?.classList.add('pz-dragging')
  }

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const prev = pointers.current.get(e.pointerId)
    if (!prev) return
    const p = local(e)
    const g = gesture.current
    if (pointers.current.size === 1) {
      if (!g.moved && Math.hypot(p.x - g.sx, p.y - g.sy) < CLICK_SLOP) return
      g.moved = true
      cancelAnimationFrame(anim.current)
      view.current = { ...view.current, x: view.current.x + p.x - prev.x, y: view.current.y + p.y - prev.y }
      interacted.current = true
      apply()
      pointers.current.set(e.pointerId, p)
    } else {
      pointers.current.set(e.pointerId, p)
      const [a, b] = [...pointers.current.values()]
      const dist = Math.hypot(a.x - b.x, a.y - b.y)
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      if (g.pinch) zoomAt(mid.x, mid.y, dist / g.pinch)
      g.pinch = dist
    }
  }

  const onPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!pointers.current.delete(e.pointerId)) return
    if (pointers.current.size > 0) {
      gesture.current.pinch = undefined
      return
    }
    containerRef.current?.classList.remove('pz-dragging')
    const g = gesture.current
    if (g.moved || e.type === 'pointercancel') return
    optsRef.current.onClick?.(g.target instanceof Element ? g.target : null)
  }

  /** Forget that the user panned/zoomed (resize will refit again). */
  const resetInteraction = useCallback(() => {
    interacted.current = false
  }, [])

  return {
    containerRef,
    svgRef,
    gRef,
    view,
    resetInteraction,
    setView,
    animateTo,
    viewForRect,
    fitRect,
    zoomAt,
    zoomCenter,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp },
  }
}
