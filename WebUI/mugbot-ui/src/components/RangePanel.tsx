import { useState } from 'react'
import { uploadFile, type DuetStatus } from '../utils/duet'
import { partGCode, type ParsedJob, type Vertex } from '../utils/gcode'

// Choose part of the job between a start (◆) and an end (■) and draw just that: as a macro while the
// print is paused (then Resume carries on from the pause point), or as its own print when idle.

export interface RangeSel { key: string; a: number; b: number; active: 'a' | 'b' }

const MACRO_FILE = '0:/macros/_redraw.g'
const PART_FILE = '0:/gcodes/_part.gcode'

interface RangePanelProps {
  job: ParsedJob
  vs: Vertex[]
  sel: { a: number; b: number; active: 'a' | 'b' }
  setSel: (s: { a: number; b: number; active: 'a' | 'b' }) => void
  paused: boolean
  pausedAt: number // index of the last point drawn before the pause
  status: DuetStatus | null
  send: (gcode: string, label?: string) => Promise<void>
  parkY: number
}

function MarkerRow({ sym, name, v, active, lines, value, max, onActivate, onLine, onMm, onSlide }: {
  sym: string; name: string; v: Vertex; active: boolean; lines: number; value: number; max: number
  onActivate: () => void; onLine: (d: number) => void; onMm: (d: number) => void; onSlide: (k: number) => void
}) {
  const btn = 'btn btn-sm btn-outline-secondary px-2'
  return (
    <div className={`p-1 rounded mb-1 ${active ? 'bg-white border' : ''}`}>
      <div className="d-flex align-items-center gap-1 flex-wrap">
        <button className={`btn btn-sm ${active ? 'btn-dark' : 'btn-outline-dark'}`} style={{ width: 82 }}
          onClick={onActivate} title="Clicking the mug moves this marker">
          {sym} {name}
        </button>
        <button className={btn} onClick={() => onLine(-1)} title="Previous line">⏮</button>
        <button className={btn} onClick={() => onMm(-5)}>−5</button>
        <button className={btn} onClick={() => onMm(-1)}>−1</button>
        <button className={btn} onClick={() => onMm(1)}>+1</button>
        <button className={btn} onClick={() => onMm(5)}>+5</button>
        <button className={btn} onClick={() => onLine(1)} title="Next line">⏭</button>
        <span className="small text-muted ms-1">line {v.s + 1}/{lines}, {v.i === 0 ? 'start' : `point ${v.i}`}</span>
      </div>
      <input type="range" className="form-range" min={0} max={max} value={value} onChange={(e) => onSlide(parseInt(e.target.value))} />
    </div>
  )
}

function RangePanel({ job, vs, sel, setSel, paused, pausedAt, status, send, parkY }: RangePanelProps) {
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const a = vs[sel.a], b = vs[sel.b]
  const lines = job.strokes.length

  // Moves keep ◆ on a point that has a line after it and ■ on a point that has a line before it
  const valid = (k: number, which: 'a' | 'b') => (which === 'a' ? vs[k].from >= 0 : vs[k].end >= 0)
  const clampTo = (k: number, which: 'a' | 'b', dir: number) => {
    k = Math.max(0, Math.min(vs.length - 1, k))
    while (!valid(k, which) && k + dir >= 0 && k + dir < vs.length) k += dir
    return k
  }
  const set = (which: 'a' | 'b', k: number) => setSel({ ...sel, [which]: k, active: which })
  const byMm = (which: 'a' | 'b', mm: number) => {
    const cur = vs[sel[which]]
    const target = cur.d + mm
    let k = sel[which]
    if (mm > 0) while (k < vs.length - 1 && vs[k].d < target) k++
    else while (k > 0 && vs[k].d > target) k--
    set(which, clampTo(k, which, Math.sign(mm)))
  }
  const byLine = (which: 'a' | 'b', dir: number) => {
    const cur = vs[sel[which]]
    let s = cur.s + dir
    // ◆ goes to line starts, ■ to line ends; stepping back from the middle of a line goes to its own start/end
    if (dir < 0 && which === 'a' && cur.i > 0) s = cur.s
    if (dir > 0 && which === 'b' && cur.i < job.strokes[cur.s].pts.length - 1) s = cur.s
    s = Math.max(0, Math.min(lines - 1, s))
    let k = vs.findIndex((v) => v.s === s)
    if (which === 'b') while (k + 1 < vs.length && vs[k + 1].s === s) k++
    set(which, clampTo(k, which, dir))
  }

  const length = b && a ? Math.max(0, b.d - a.d) : 0
  const ok = a && b && a.from >= 0 && b.end > a.from
  const pastPause = paused && sel.b > pausedAt

  const run = async () => {
    setError(null)
    setDone(null)
    try {
      if (paused) {
        await uploadFile(MACRO_FILE, partGCode(job, a, b, 'macro', parkY))
        await send(`M98 P"${MACRO_FILE}"`, `draw part ${a.s + 1}.${a.i} to ${b.s + 1}.${b.i}`)
        setDone(`Drawn ${length.toFixed(1)} mm – add another stretch or Resume`)
      } else {
        await uploadFile(PART_FILE, partGCode(job, a, b, 'job', parkY))
        await send(`M32 "${PART_FILE}"`, `print part ${a.s + 1}.${a.i} to ${b.s + 1}.${b.i}`)
      }
    } catch (e) {
      setError(String(e))
    }
  }

  return (
    <div className="small">
      {(['a', 'b'] as const).map((which) => (
        <MarkerRow key={which} sym={which === 'a' ? '◆' : '■'} name={which === 'a' ? 'Start' : 'End'} v={vs[sel[which]]}
          active={sel.active === which} lines={lines} value={sel[which]} max={vs.length - 1}
          onActivate={() => setSel({ ...sel, active: which })} onLine={(d) => byLine(which, d)} onMm={(d) => byMm(which, d)}
          onSlide={(k) => set(which, clampTo(k, which, 1))} />
      ))}
      <div className="text-muted mb-2">
        Move with the buttons or slider, or click the mug to move the highlighted marker. The stretch between them
        is shown in orange: {length.toFixed(1)} mm of line.
      </div>
      {pastPause && <div className="alert alert-warning py-1 mb-2">■ is after the pause point – that part will be drawn again when you Resume.</div>}
      <button className="btn btn-sm btn-warning" disabled={!ok || status?.status === 'P'} onClick={run}>
        {paused ? 'Draw ◆ → ■ now' : 'Print ◆ → ■'}
      </button>
      {done && <span className="badge bg-success ms-2">{done}</span>}
      {error && <div className="text-danger mt-1">{error}</div>}
      {!paused && <div className="text-muted mt-1">Runs as a print of its own (it can be paused). Set the height and purge first, as for the full job.</div>}
    </div>
  )
}

export default RangePanel
