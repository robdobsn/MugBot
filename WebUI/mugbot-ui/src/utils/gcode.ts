import { useEffect, useState } from 'react'
import { downloadFile } from './duet'
import type { Area } from './mug'

export interface Stroke { pts: [number, number][]; flow: number } // machine X deg / Y mm; uL per mm
export interface ParsedJob { strokes: Stroke[]; start: { x: number; y: number } | null; bounds: Area | null; glaze: number }

// Glaze lines from a drawing file: consecutive moves that extrude at the drawing height
export function parseGCode(text: string, diameter: number): ParsedJob {
  const mmPerDeg = (Math.PI * diameter) / 360
  const strokes: Stroke[] = []
  let cur: Stroke | null = null
  let e = 0, len = 0, glaze = 0
  let x = 0, y = 0, z = 0
  for (const raw of text.split('\n')) {
    const line = raw.split(';')[0].trim()
    if (!/^G0?[01]\b/.test(line)) continue
    const val = (axis: string) => {
      const m = line.match(new RegExp(`${axis}(-?[\\d.]+)`))
      return m ? parseFloat(m[1]) : null
    }
    const nx = val('X') ?? x, ny = val('Y') ?? y, nz = val('Z') ?? z, de = val('E')
    if (de !== null && de > 0 && nz <= 1 && (nx !== x || ny !== y)) {
      if (!cur) {
        cur = { pts: [[x, y]], flow: 0 }
        strokes.push(cur)
        e = 0
        len = 0
      }
      cur.pts.push([nx, ny])
      e += de
      len += Math.hypot((nx - x) * mmPerDeg, ny - y)
      cur.flow = len ? e / len : 0
      glaze += de
    } else {
      cur = null
    }
    x = nx; y = ny; z = nz
  }
  const xs = strokes.flatMap((s) => s.pts.map((p) => p[0]))
  const ys = strokes.flatMap((s) => s.pts.map((p) => p[1]))
  return {
    strokes,
    start: strokes.length ? { x: strokes[0].pts[0][0], y: strokes[0].pts[0][1] } : null,
    bounds: strokes.length ? { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) } : null,
    glaze,
  }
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
