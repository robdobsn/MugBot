import { useEffect, useMemo, useState } from 'react'
import { downloadFile, type DuetStatus } from '../utils/duet'
import { logEvent, type Session } from '../types/session'

// Machine limits (Duet/sys/config.g + mug profile): X rotation in degrees, Y mm from the mug base.
// Outside the X limits the handle would hit the tool.
const LIMITS = { xMin: -155, xMax: 100, yMin: 5, yMax: 85 }
const HOVER_Z = 5

interface Stroke { x0: number; y0: number; x1: number; y1: number }

// Pull the extruding moves out of the G-code for the preview, and the first drawing point
function parseGCode(text: string): { strokes: Stroke[]; start: { x: number; y: number } | null } {
  const strokes: Stroke[] = []
  let x = 0, y = 0, z = 0
  let start: { x: number; y: number } | null = null
  for (const raw of text.split('\n')) {
    const line = raw.split(';')[0].trim()
    if (!/^G0?[01]\b/.test(line)) continue
    const val = (axis: string) => {
      const m = line.match(new RegExp(`${axis}(-?[\\d.]+)`))
      return m ? parseFloat(m[1]) : null
    }
    const nx = val('X') ?? x, ny = val('Y') ?? y, nz = val('Z') ?? z, e = val('E')
    if (e !== null && e > 0 && nz <= 1 && (nx !== x || ny !== y)) {
      strokes.push({ x0: x, y0: y, x1: nx, y1: ny })
      if (!start) start = { x, y }
    }
    x = nx; y = ny; z = nz
  }
  return { strokes, start }
}

interface JobPanelProps {
  session: Session
  status: DuetStatus | null
  send: (gcode: string, label?: string) => Promise<void>
}

function JobPanel({ session, status, send }: JobPanelProps) {
  const job = session.job
  const [gcode, setGcode] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [heightSet, setHeightSet] = useState(false)
  const [loadTry, setLoadTry] = useState(0)

  // A new job means the drawing height has to be set again
  useEffect(() => setHeightSet(false), [job?.drawFile])

  // Load the drawing file from the Duet SD card whenever the job changes; if the Duet can't be
  // reached, keep retrying every 5 s
  useEffect(() => {
    setGcode(null)
    setLoadError(null)
    if (!job?.drawFile) return
    let retry: ReturnType<typeof setTimeout> | undefined
    downloadFile(job.drawFile)
      .then(setGcode)
      .catch((e) => {
        setLoadError(`Could not load ${job.drawFile}: ${e} – retrying`)
        retry = setTimeout(() => setLoadTry((n) => n + 1), 5000)
      })
    return () => clearTimeout(retry)
  }, [job?.drawFile, loadTry])

  const parsed = useMemo(() => (gcode ? parseGCode(gcode) : null), [gcode])
  const start = job?.start ?? parsed?.start ?? null

  // Outline of everything the job draws, for the preview and the Frame button
  const bounds = useMemo(() => {
    if (!parsed?.strokes.length) return null
    const xs = parsed.strokes.flatMap((s) => [s.x0, s.x1])
    const ys = parsed.strokes.flatMap((s) => [s.y0, s.y1])
    return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }
  }, [parsed])
  const frameInLimits = !!bounds && bounds.x0 >= LIMITS.xMin && bounds.x1 <= LIMITS.xMax
    && bounds.y0 >= LIMITS.yMin && bounds.y1 <= LIMITS.yMax
  const zDraw = job?.zDraw ?? 0
  const purge = job?.purgeAmount ?? 3
  const gap = job?.touchGap ?? 0.3

  const st = status?.status ?? '?'
  const idle = st === 'I'
  const printing = st === 'P' || st === 'R' || st === 'D'
  const paused = st === 'S'

  // Preview: unwrapped mug, X degrees across (handle zones shaded), Y up (rim at the top)
  const vb = { x0: -180, x1: 180, y0: 0, y1: 90 }
  const sx = (x: number) => x - vb.x0
  const sy = (y: number) => vb.y1 - y
  const nozzle = status?.xyz

  return (
    <div>
      {session.message && <div className="alert alert-primary py-2 small" style={{ whiteSpace: 'pre-wrap' }}>{session.message}</div>}

      {!job ? (
        <p className="text-muted small mb-0">No job loaded. Ask Claude to prepare one.</p>
      ) : (
        <>
          <div className="mb-2">
            <strong>{job.name}</strong>
            {job.description && <div className="small text-muted">{job.description}</div>}
            <div className="small text-muted font-monospace">{job.drawFile}</div>
            {job.notes?.map((n, i) => <div key={i} className="small">• {n}</div>)}
          </div>
          {loadError && <div className="alert alert-danger py-1 small">{loadError}</div>}

          <svg viewBox={`0 0 ${vb.x1 - vb.x0} ${vb.y1 - vb.y0}`} className="w-100 border rounded mb-2" style={{ background: '#f8f9fa', maxHeight: 260 }}>
            {/* Handle zones and the glazeable band */}
            <rect x={0} y={0} width={sx(LIMITS.xMin)} height={90} fill="#f5c2c7" />
            <rect x={sx(LIMITS.xMax)} y={0} width={vb.x1 - LIMITS.xMax} height={90} fill="#f5c2c7" />
            <text x={2} y={6} fontSize={4} fill="#842029">handle</text>
            <text x={sx(LIMITS.xMax) + 2} y={6} fontSize={4} fill="#842029">handle</text>
            <rect x={sx(LIMITS.xMin)} y={sy(LIMITS.yMax)} width={LIMITS.xMax - LIMITS.xMin} height={LIMITS.yMax - LIMITS.yMin}
              fill="none" stroke="#adb5bd" strokeDasharray="2 2" strokeWidth={0.4} />
            <line x1={sx(0)} y1={0} x2={sx(0)} y2={90} stroke="#ced4da" strokeWidth={0.3} />
            <text x={sx(0) + 1} y={88} fontSize={3} fill="#6c757d">X0</text>
            {parsed?.strokes.map((s, i) => (
              <line key={i} x1={sx(s.x0)} y1={sy(s.y0)} x2={sx(s.x1)} y2={sy(s.y1)} stroke="#212529" strokeWidth={0.7} strokeLinecap="round" />
            ))}
            {bounds && <rect x={sx(bounds.x0)} y={sy(bounds.y1)} width={bounds.x1 - bounds.x0} height={bounds.y1 - bounds.y0}
              fill="none" stroke="#0d6efd" strokeDasharray="1.5 1" strokeWidth={0.4} />}
            {start && <circle cx={sx(start.x)} cy={sy(start.y)} r={1.5} fill="none" stroke="#198754" strokeWidth={0.6} />}
            {nozzle && <circle cx={sx(nozzle[0])} cy={sy(nozzle[1])} r={1.2} fill="#dc3545" />}
          </svg>
          <div className="small text-muted mb-3">
            Unwrapped mug: across = rotation (degrees), up = towards the rim. Green ring = start, red dot = nozzle,
            blue dashes = outline.
          </div>

          {!printing && !paused && bounds && start && (
            <div className="small mb-3">
              <button className="btn btn-sm btn-outline-info" disabled={!idle || !frameInLimits}
                onClick={() => send([
                  'G90', `G1 Z${HOVER_Z} F1200`,
                  `G1 X${bounds.x0.toFixed(3)} Y${bounds.y1.toFixed(3)} F3000`,
                  `G1 X${bounds.x1.toFixed(3)}`, `G1 Y${bounds.y0.toFixed(3)}`,
                  `G1 X${bounds.x0.toFixed(3)}`, `G1 Y${bounds.y1.toFixed(3)}`,
                  `G1 X${start.x} Y${start.y}`,
                ].join('\n'), 'frame')}>
                Frame
              </button>{' '}
              traces the outline {HOVER_Z} mm off the mug, no glaze, then waits at the start
              (X {bounds.x0.toFixed(0)}…{bounds.x1.toFixed(0)}°, Y {bounds.y0.toFixed(0)}…{bounds.y1.toFixed(0)} mm)
              {!frameInLimits && <span className="text-danger"> – outside the machine limits</span>}
            </div>
          )}

          {!printing && !paused && (
            <>
              <h6>Get ready</h6>
              <ol className="small ps-3">
                <li className="mb-2">
                  <button className="btn btn-sm btn-outline-primary" disabled={!idle || !start}
                    onClick={() => start && send(`G90\nG1 Z${HOVER_Z} F1200\nM290 R0 S0\nG1 X${start.x} Y${start.y} F3000`, 'move to start')}>
                    Move to start
                  </button>{' '}
                  (Z{HOVER_Z} above the first line; clears any babystep left from the last job
                  {status && status.babystep !== 0 && <> – currently <strong>{status.babystep.toFixed(2)} mm</strong></>})
                </li>
                <li className="mb-2">
                  Jog Z down with the Machine panel until the nozzle <em>just touches</em> the mug, then{' '}
                  <button className="btn btn-sm btn-warning" disabled={!idle}
                    onClick={async () => {
                      logEvent('drawing height set', { xyzBefore: status?.xyz, zDraw, gap })
                      // Touching = drawing height minus the gap, so the job's Z draws `gap` above the surface
                      await send(`G92 Z${(zDraw - gap).toFixed(3)}\nG91\nG1 Z${HOVER_Z} F600\nG90`, 'set drawing height')
                      setHeightSet(true)
                    }}>
                    Touching – draw {gap} mm above here
                  </button>{' '}
                  {heightSet ? <span className="badge bg-success">set</span> : <span className="text-muted">(then lifts {HOVER_Z} mm)</span>}
                </li>
                <li className="mb-2">
                  <button className="btn btn-sm btn-outline-secondary" disabled={!idle}
                    onClick={() => send(`M83\nG1 E${purge} F300`, `purge ${purge}uL`)}>
                    Purge {purge} µL
                  </button>{' '}
                  repeat until glaze flows
                </li>
                <li>
                  <button className="btn btn-success fw-bold px-4" disabled={!idle || !job.drawFile}
                    onClick={() => send(`M32 "${job.drawFile}"`, 'GO')}>
                    GO
                  </button>
                  {!heightSet && <span className="text-muted ms-2">(drawing height not set on this page)</span>}
                </li>
              </ol>
            </>
          )}

          {(printing || paused) && (
            <>
              <div className="progress mb-2" style={{ height: 20 }}>
                <div className="progress-bar" style={{ width: `${(status!.fractionPrinted * 100).toFixed(0)}%` }}>
                  {(status!.fractionPrinted * 100).toFixed(0)}%
                </div>
              </div>
              <h6>Nozzle height while drawing <span className="small text-muted">(babystep {status!.babystep.toFixed(2)} mm)</span></h6>
              <div className="d-flex flex-wrap gap-1 mb-3">
                {[-0.05, -0.02, 0.02, 0.05].map((d) => (
                  <button key={d} className={`btn btn-sm ${d < 0 ? 'btn-outline-danger' : 'btn-outline-secondary'}`}
                    onClick={() => send(`M290 S${d}`, `babystep ${d}`)}>
                    {d > 0 ? `+${d} away` : `${d} closer`}
                  </button>
                ))}
              </div>
              <div className="d-flex flex-wrap gap-1">
                {printing && <button className="btn btn-sm btn-warning" onClick={() => send('M25', 'pause')}>Pause (lifts 5 mm)</button>}
                {paused && <button className="btn btn-sm btn-success" onClick={() => send('M24', 'resume')}>Resume</button>}
                {paused && <button className="btn btn-sm btn-danger" onClick={() => send('M0', 'cancel')}>Cancel job</button>}
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}

export default JobPanel
