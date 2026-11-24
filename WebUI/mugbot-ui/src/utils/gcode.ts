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
  suck: number // uL pulled back as each line ends
}

// Glaze lines from a drawing file: consecutive moves that extrude at the drawing height
export function parseGCode(text: string, diameter: number): ParsedJob {
  const mmPerDeg = (Math.PI * diameter) / 360
  const strokes: Stroke[] = []
  let cur: Stroke | null = null
  let e = 0, len = 0, glaze = 0
  let x = 0, y = 0, z = 0
  let plunge: number | null = null
  let zDraw = 0, kick = 0, suck = 0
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
      if (de !== null && de < 0 && nz > zDraw) suck = -de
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
    suck,
  }
}

// Every point of every glaze line in drawing order, with what is needed to draw part of the job:
// from = byte offset of the line that draws on from this point (-1 at the end of a line);
// end = byte offset just after the line that reaches this point (-1 at the start of a line);
// d = mm of glaze line from the start of the job (travel between lines not counted)
export interface Vertex { s: number; i: number; x: number; y: number; from: number; end: number; d: number }

export function vertices(job: ParsedJob, diameter: number): Vertex[] {
  const mmPerDeg = (Math.PI * diameter) / 360
  const lineEnd = (off: number) => {
    const n = job.text.indexOf('\n', off)
    return n < 0 ? job.text.length : n + 1
  }
  const out: Vertex[] = []
  let d = 0
  job.strokes.forEach((st, si) => {
    st.pts.forEach(([x, y], i) => {
      if (i > 0) d += Math.hypot((x - st.pts[i - 1][0]) * mmPerDeg, y - st.pts[i - 1][1])
      out.push({
        s: si, i, x, y, d,
        from: i === 0 ? (st.plunge ?? st.seg[0]) : i < st.seg.length ? st.seg[i] : -1,
        end: i > 0 ? lineEnd(st.seg[i - 1]) : -1,
      })
    })
  })
  return out
}

// The index of the last point drawn before the board paused at byte `filePos`
export function pausedVertex(vs: Vertex[], filePos: number): number {
  let k = 0
  for (let j = 0; j < vs.length; j++) if (vs[j].end >= 0 && vs[j].end <= filePos) k = j
  return k
}

// G-code that draws the job from point a to point b, using the job's own lines.
//  'macro' - run while paused: travels from wherever the nozzle is, ends lifted just off the mug.
//  'job'   - a whole file for M32. Everything before a is replaced by blank comment lines of the same
//            length, so byte positions match the full job and pausing/redrawing still work.
export function partGCode(job: ParsedJob, a: Vertex, b: Vertex, mode: 'macro' | 'job', parkY: number): string {
  if (a.from < 0 || b.end < 0 || b.end <= a.from) throw new Error('Choose a start before the end')
  const raw = job.text.slice(a.from, b.end)
  const startsWithPlunge = /^G1 Z[-\d.]+ E/.test(raw)
  const lead = [
    'G90', 'M83',
    `G1 Z${(job.zDraw + 5).toFixed(2)} F1200`, // never travel low: there may be glaze in the way
    `G1 X${a.x} Y${a.y} F3000`,
    `G1 Z${(job.zDraw + 1.5).toFixed(2)} F1200`,
    ...(startsWithPlunge ? [] : [`G1 Z${job.zDraw.toFixed(2)} F600`, `G1 E${job.kick.toFixed(3)} F300`]),
  ].join('\n') + '\n'
  const tail = `G1 Z${(job.zDraw + 1.5).toFixed(2)} E${(-job.suck).toFixed(3)} F1200\nG1 Z${(job.zDraw + 5).toFixed(2)} F1200\n` +
    (mode === 'job' ? `G1 Z20 F1200\nG1 Y${parkY} F1500\n` : 'M400\n')
  if (mode === 'macro') return lead + raw + tail
  // Pad the lead-in out to exactly a.from bytes with short comment lines
  let pad = a.from - lead.length
  if (pad < 2) throw new Error('This start point is too near the beginning of the file - print the whole job instead')
  const filler: string[] = []
  while (pad > 0) {
    const n = Math.min(pad, 64)
    filler.push(n === 1 ? '\n' : ';' + ' '.repeat(n - 2) + '\n')
    pad -= n
  }
  return lead + filler.join('') + raw + tail
}

// Load and parse the job's drawing file from the SD card, retrying every 5 s if the board is unreachable
export function useJobFile(path: string | undefined, diameter: number, rev?: number) {
  // Results are tagged with the file they came from, so a new job never shows the old one's lines
  const [result, setResult] = useState<{ key: string; job: ParsedJob | null; error: string | null }>({ key: '', job: null, error: null })
  const [attempt, setAttempt] = useState(0)
  const key = `${path}|${diameter}|${rev ?? ''}` // rev changes when a job is regenerated under the same name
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
