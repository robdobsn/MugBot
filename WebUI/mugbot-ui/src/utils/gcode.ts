import { useEffect, useState } from 'react'
import { downloadFile } from './duet'
import type { Area } from './mug'

// A glaze line: machine X deg / Y mm points, uL per mm, and where in the file it comes from -
// plunge: byte offset of the line that lowers the nozzle and starts the flow (null if none);
// seg[i]: byte offset of the line drawing from pts[i] to pts[i+1]
export interface Stroke { pts: [number, number][]; flow: number; plunge: number | null; seg: number[] }

export interface ParsedJob {
  text: string
  strokes: Stroke[]
  start: { x: number; y: number } | null
  bounds: Area | null
  glaze: number
  zDraw: number // Z of the drawing moves
  kick: number // uL pushed as each line starts
}

// Glaze lines from a drawing file: consecutive moves that extrude at the drawing height
export function parseGCode(text: string, diameter: number): ParsedJob {
  const mmPerDeg = (Math.PI * diameter) / 360
  const strokes: Stroke[] = []
  let cur: Stroke | null = null
  let e = 0, len = 0, glaze = 0
  let x = 0, y = 0, z = 0
  let plunge: number | null = null
  let zDraw = 0, kick = 0
  let off = 0
  for (const raw of text.split('\n')) {
    const lineOff = off
    off += raw.length + 1
    const line = raw.split(';')[0].trim()
    if (!/^G0?[01]\b/.test(line)) continue
    const val = (axis: string) => {
      const m = line.match(new RegExp(`${axis}(-?[\\d.]+)`))
      return m ? parseFloat(m[1]) : null
    }
    const nx = val('X') ?? x, ny = val('Y') ?? y, nz = val('Z') ?? z, de = val('E')
    if (de !== null && de > 0 && nz <= 1 && (nx !== x || ny !== y)) {
      if (!cur) {
        cur = { pts: [[x, y]], flow: 0, plunge, seg: [] }
        strokes.push(cur)
        e = 0
        len = 0
      }
      cur.seg.push(lineOff)
      cur.pts.push([nx, ny])
      e += de
      len += Math.hypot((nx - x) * mmPerDeg, ny - y)
      cur.flow = len ? e / len : 0
      glaze += de
      plunge = null
    } else {
      cur = null
      // Lowering onto the mug while pushing glaze: the start of the next line
      const isPlunge = de !== null && de > 0 && nz <= 1 && nx === x && ny === y
      plunge = isPlunge ? lineOff : null
      if (isPlunge) { zDraw = nz; kick = de! }
    }
    x = nx; y = ny; z = nz
  }
  const xs = strokes.flatMap((s) => s.pts.map((p) => p[0]))
  const ys = strokes.flatMap((s) => s.pts.map((p) => p[1]))
  return {
    text,
    strokes,
    start: strokes.length ? { x: strokes[0].pts[0][0], y: strokes[0].pts[0][1] } : null,
    bounds: strokes.length ? { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) } : null,
    glaze,
    zDraw,
    kick,
  }
}

export interface RedrawPoint { x: number; y: number; back: number; from: number }

// Points on the path drawn before the pause, newest first: each with the distance back from the pause
// point (mm along glaze lines, not travel) and the byte offset of the line that draws onwards from it
export function drawnPoints(job: ParsedJob, filePos: number, diameter: number): RedrawPoint[] {
  const mmPerDeg = (Math.PI * diameter) / 360
  const pts: { x: number; y: number; from: number; stroke: number }[] = []
  job.strokes.forEach((s, si) => {
    for (let i = 0; i < s.pts.length; i++) {
      // vertex i has been drawn once the line ending at it has run (vertex 0 once the first line has)
      if (s.seg[Math.max(0, i - 1)] >= filePos) break
      const from = i === 0 ? (s.plunge ?? s.seg[0]) : i < s.seg.length ? s.seg[i] : -1
      pts.push({ x: s.pts[i][0], y: s.pts[i][1], from, stroke: si })
    }
  })
  const out: RedrawPoint[] = []
  let back = 0
  for (let k = pts.length - 1; k >= 0; k--) {
    if (k < pts.length - 1 && pts[k].stroke === pts[k + 1].stroke) {
      back += Math.hypot((pts[k + 1].x - pts[k].x) * mmPerDeg, pts[k + 1].y - pts[k].y)
    }
    if (pts[k].from >= 0) out.push({ x: pts[k].x, y: pts[k].y, back, from: pts[k].from })
  }
  return out
}

// Macro that redraws from `p` up to the pause point: travel at the paused height, lower, push, then the
// job's own lines. It ends at the pause point at drawing height, so Resume carries on as normal.
export function redrawMacro(job: ParsedJob, p: RedrawPoint, filePos: number): string {
  const raw = job.text.slice(p.from, filePos)
  const startsWithPlunge = /^G1 Z[-\d.]+ E/.test(raw)
  return [
    `; Redraw from X${p.x} Y${p.y} (${p.back.toFixed(1)} mm back) to the pause point - written by the web UI`,
    'G90', 'M83',
    `G1 X${p.x} Y${p.y} F3000`,
    `G1 Z${(job.zDraw + 1.5).toFixed(2)} F1200`,
    ...(startsWithPlunge ? [] : [`G1 Z${job.zDraw.toFixed(2)} F600`, `G1 E${job.kick.toFixed(3)} F300`]),
    raw.trimEnd(),
    'M400',
    '',
  ].join('\n')
}

// Load and parse the job's drawing file from the SD card, retrying every 5 s if the board is unreachable
export function useJobFile(path: string | undefined, diameter: number) {
  // Results are tagged with the file they came from, so a new job never shows the old one's lines
  const [result, setResult] = useState<{ key: string; job: ParsedJob | null; error: string | null }>({ key: '', job: null, error: null })
  const [attempt, setAttempt] = useState(0)
  const key = `${path}|${diameter}`
  useEffect(() => {
    if (!path) return
    let retry: ReturnType<typeof setTimeout> | undefined
    downloadFile(path)
      .then((text) => setResult({ key, job: parseGCode(text, diameter), error: null }))
      .catch((e) => {
        setResult({ key, job: null, error: `Could not load ${path}: ${e} – retrying` })
        retry = setTimeout(() => setAttempt((n) => n + 1), 5000)
      })
    return () => clearTimeout(retry)
  }, [path, diameter, key, attempt])
  return result.key === key ? { job: result.job, error: result.error } : { job: null, error: null }
}
