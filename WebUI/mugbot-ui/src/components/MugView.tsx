import { useRef } from 'react'
import { HANDLE_UNDER_TOOL, degToMm, limits, mmToDeg, type Area, type MugProfile } from '../utils/mug'
import type { Stroke } from '../utils/gcode'
import type { DesignItem, PrintedItem } from '../types/session'

// The mug unrolled flat, cut open at the handle: across = mm round the mug, up = towards the rim.
// Shows the no-go zones, the scanned area, artwork already printed, the job's glaze lines (at the
// width the glaze spreads to), design items (draggable when editable) and the nozzle.

const WIDTH_PER_FLOW = 3.7 // mm of glaze line width per uL/mm (test prints, Nov 2026)

interface MugViewProps {
  mug: MugProfile
  scanArea?: Area
  printed?: PrintedItem[]
  strokes?: Stroke[]
  start?: { x: number; y: number } | null
  nozzle?: number[]
  // Part of the job between start ◆ and end ■ (print step), highlighted; clicks report machine X/Y
  range?: { a: { x: number; y: number }; b: { x: number; y: number }; active: 'a' | 'b'; lines: [number, number][][] } | null
  onPick?: (x: number, y: number) => void
  items?: DesignItem[]
  selected?: string | null
  onSelect?: (id: string | null) => void
  onItemChange?: (item: DesignItem) => void
}

function MugView({ mug, scanArea, printed, strokes, start, nozzle, range, onPick, items, selected, onSelect, onItemChange }: MugViewProps) {
  const svgRef = useRef<SVGSVGElement>(null)
  const drag = useRef<{ id: string; mode: 'move' | 'size'; x: number; y: number; item: DesignItem } | null>(null)

  const circ = Math.PI * mug.diameter
  const x0deg = HANDLE_UNDER_TOOL - 360 // left edge of the view: the handle
  const sx = (deg: number) => degToMm(mug, deg - x0deg)
  const sy = (y: number) => mug.height - y
  const l = limits(mug)
  const rect = (a: Area) => ({ x: sx(a.x0), y: sy(a.y1), width: sx(a.x1) - sx(a.x0), height: a.y1 - a.y0 })

  // Screen point -> mm in the view
  const toView = (e: React.PointerEvent) => {
    const m = svgRef.current!.getScreenCTM()!.inverse()
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m)
    return { x: p.x, y: p.y }
  }
  const down = (e: React.PointerEvent, item: DesignItem, mode: 'move' | 'size') => {
    if (!onItemChange) return
    e.stopPropagation()
    ;(e.target as Element).setPointerCapture(e.pointerId)
    const p = toView(e)
    drag.current = { id: item.id, mode, x: p.x, y: p.y, item }
    onSelect?.(item.id)
  }
  const move = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d || !onItemChange) return
    const p = toView(e)
    const dx = p.x - d.x, dy = p.y - d.y
    if (d.mode === 'move') {
      onItemChange({ ...d.item, cx: +(d.item.cx + mmToDeg(mug, dx)).toFixed(2), cy: +(d.item.cy - dy).toFixed(2) })
    } else {
      // Bottom-right corner: grow from the centre, keeping the shape
      const h = Math.max(10, d.item.height + dy * 2)
      onItemChange({ ...d.item, height: +h.toFixed(1) })
    }
  }
  const up = () => { drag.current = null }

  return (
    <svg ref={svgRef} viewBox={`-2 -2 ${circ + 4} ${mug.height + 4}`} className="w-100 mug-view"
      onPointerMove={move} onPointerUp={up}
      onPointerDown={(e) => {
        onSelect?.(null)
        if (onPick) {
          const p = toView(e)
          onPick(x0deg + mmToDeg(mug, p.x), mug.height - p.y)
        }
      }}
      style={{ cursor: onPick ? 'crosshair' : undefined }}>
      <rect x={0} y={0} width={circ} height={mug.height} fill="#fdfdfc" stroke="#adb5bd" strokeWidth={0.4} rx={1} />
      {/* No-go zones round the handle (both ends of the unrolled mug) and the printable area */}
      <rect x={0} y={0} width={sx(l.xMin)} height={mug.height} fill="#f5c2c7" />
      <rect x={sx(l.xMax)} y={0} width={circ - sx(l.xMax)} height={mug.height} fill="#f5c2c7" />
      <text x={1.5} y={5} fontSize={3.5} fill="#842029">handle</text>
      <rect {...rect({ x0: l.xMin, x1: l.xMax, y0: l.yMin, y1: l.yMax })} fill="none" stroke="#adb5bd" strokeDasharray="2 1.5" strokeWidth={0.35} />
      <line x1={sx(HANDLE_UNDER_TOOL - 180)} y1={0} x2={sx(HANDLE_UNDER_TOOL - 180)} y2={mug.height} stroke="#dee2e6" strokeWidth={0.3} />
      <text x={sx(HANDLE_UNDER_TOOL - 180) + 1} y={mug.height - 1.5} fontSize={2.8} fill="#868e96">opposite handle</text>
      <text x={circ - 12} y={mug.height - 1.5} fontSize={2.8} fill="#868e96">base ↓</text>

      {scanArea && <rect {...rect(scanArea)} fill="#0d6efd" fillOpacity={0.06} stroke="#0d6efd" strokeOpacity={0.5} strokeWidth={0.3} />}
      {printed?.map((p, i) => (
        <g key={i}>
          <rect {...rect(p.bounds)} fill="#6c757d" fillOpacity={0.18} stroke="#6c757d" strokeWidth={0.3} />
          <text x={sx(p.bounds.x0) + 1} y={sy(p.bounds.y1) + 4} fontSize={3} fill="#495057">{p.name}</text>
        </g>
      ))}

      {strokes?.map((s, i) => (
        <polyline key={i} points={s.pts.map(([x, y]) => `${sx(x)},${sy(y)}`).join(' ')} fill="none" stroke="#212529"
          strokeWidth={Math.max(0.3, s.flow * WIDTH_PER_FLOW)} strokeLinecap="round" strokeLinejoin="round" />
      ))}

      {items?.map((it) => {
        const w = it.height * it.aspect
        const x = sx(it.cx) - w / 2, y = sy(it.cy) - it.height / 2
        const sel = it.id === selected
        return (
          <g key={it.id} style={{ cursor: onItemChange ? 'move' : 'default' }}
            onPointerDown={(e) => down(e, it, 'move')}>
            {it.kind === 'qr'
              ? <QrGlyph x={x} y={y} s={it.height} />
              : it.file && <image href={`/api/files/${encodeURIComponent(it.file)}`} x={x} y={y} width={w} height={it.height}
                  preserveAspectRatio="none" opacity={0.55} />}
            <rect x={x} y={y} width={w} height={it.height} fill="transparent" stroke={sel ? '#fd7e14' : '#20c997'}
              strokeWidth={sel ? 0.6 : 0.4} strokeDasharray={sel ? undefined : '1.5 1'} />
            {sel && onItemChange && (
              <rect x={x + w - 2.5} y={y + it.height - 2.5} width={5} height={5} fill="#fd7e14" style={{ cursor: 'nwse-resize' }}
                onPointerDown={(e) => down(e, it, 'size')} />
            )}
          </g>
        )
      })}

      {start && <circle cx={sx(start.x)} cy={sy(start.y)} r={1.6} fill="none" stroke="#198754" strokeWidth={0.6} />}
      {range && (
        <g>
          {range.lines.map((l, i) => (
            <polyline key={i} points={l.map(([x, y]) => `${sx(x)},${sy(y)}`).join(' ')} fill="none" stroke="#fd7e14"
              strokeOpacity={0.75} strokeWidth={1.2} strokeLinecap="round" strokeLinejoin="round" />
          ))}
          <g transform={`translate(${sx(range.a.x)},${sy(range.a.y)})`}>
            <rect x={-1.8} y={-1.8} width={3.6} height={3.6} transform="rotate(45)" fill="#fd7e14"
              stroke={range.active === 'a' ? '#000' : '#fff'} strokeWidth={0.5} />
          </g>
          <rect x={sx(range.b.x) - 1.6} y={sy(range.b.y) - 1.6} width={3.2} height={3.2} fill="#6f42c1"
            stroke={range.active === 'b' ? '#000' : '#fff'} strokeWidth={0.5} />
        </g>
      )}
      {nozzle && <circle cx={sx(nozzle[0])} cy={sy(nozzle[1])} r={1.3} fill="#dc3545" />}
    </svg>
  )
}

// Placeholder for a QR code while positioning: the three finder squares
function QrGlyph({ x, y, s }: { x: number; y: number; s: number }) {
  const f = s * 0.26
  const sq = (fx: number, fy: number) => (
    <g key={`${fx},${fy}`}>
      <rect x={fx} y={fy} width={f} height={f} fill="#adb5bd" />
      <rect x={fx + f / 7} y={fy + f / 7} width={(f * 5) / 7} height={(f * 5) / 7} fill="#fff" />
      <rect x={fx + (2 * f) / 7} y={fy + (2 * f) / 7} width={(f * 3) / 7} height={(f * 3) / 7} fill="#adb5bd" />
    </g>
  )
  return <g>{[sq(x, y), sq(x + s - f, y), sq(x, y + s - f)]}<text x={x + s / 2 - 3} y={y + s / 2 + 1.5} fontSize={4} fill="#868e96">QR</text></g>
}

export default MugView
