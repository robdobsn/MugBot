import { useEffect, useMemo, useState } from 'react'
import { getBedComp, uploadFile, type DuetStatus } from '../utils/duet'
import { contains, degToMm, limits, mmToDeg, type MugProfile } from '../utils/mug'
import { drawnPoints, redrawMacro, type ParsedJob } from '../utils/gcode'
import { logEvent, patchSession, type Session } from '../types/session'
import JogPad from './JogPad'

const HOVER_Z = 5

interface PrintStepProps {
  session: Session
  status: DuetStatus | null
  send: (gcode: string, label?: string) => Promise<void>
  mug: MugProfile
  parsed: ParsedJob | null
  loadError: string | null
  onMarker: (p: { x: number; y: number } | null) => void
}

const REDRAW_FILE = '0:/macros/_redraw.g'

interface Touch { name: string; x: number; y: number; z: number }

// Step 4: check heights, set the drawing height, purge, print, and control the print while it runs
function PrintStep({ session, status, send, mug, parsed, loadError, onMarker }: PrintStepProps) {
  const job = session.job
  const setup = session.setup ?? {}
  const [touches, setTouches] = useState<Touch[]>([])
  const [point, setPoint] = useState('')
  const [heightSet, setHeightSet] = useState<string | null>(null)
  const [purged, setPurged] = useState(0)
  const [bedComp, setBedComp] = useState<number | null>(null)
  const [gap, setGap] = useState<number>(job?.touchGap ?? 0.3)
  // Redraw choice, tied to the pause it was made in (the paused file position), so each pause starts afresh
  const [rd, setRd] = useState<{ at: number; back: number; redrawn: string | null }>({ at: -1, back: 0, redrawn: null })
  const [redrawError, setRedrawError] = useState<string | null>(null)

  const st = status?.status ?? '?'
  const idle = st === 'I'
  const printing = st === 'P' || st === 'R' || st === 'D'
  const paused = st === 'S'
  const start = job?.start ?? parsed?.start ?? null
  const bounds = job?.bounds ?? parsed?.bounds ?? null
  const purge = job?.purgeAmount ?? 3
  const zDraw = job?.zDraw ?? 0

  // While paused: the points already drawn, newest first, and the one `back` mm before the pause point
  const pausedAt = paused && status ? status.filePosition : 0
  const back = rd.at === pausedAt ? rd.back : 0
  const redrawn = rd.at === pausedAt ? rd.redrawn : null
  const setBack = (f: (b: number) => number) => setRd({ at: pausedAt, back: f(back), redrawn })
  const drawn = useMemo(() => (parsed && pausedAt ? drawnPoints(parsed, pausedAt, mug.diameter) : []), [parsed, pausedAt, mug.diameter])
  const maxBack = drawn.length ? Math.min(80, drawn[drawn.length - 1].back) : 0
  const redrawFrom = back > 0 ? drawn.find((p) => p.back >= back) ?? drawn[drawn.length - 1] : null
  useEffect(() => onMarker(redrawFrom ? { x: redrawFrom.x, y: redrawFrom.y } : null), [redrawFrom?.x, redrawFrom?.y]) // eslint-disable-line react-hooks/exhaustive-deps

  const redraw = async () => {
    if (!parsed || !redrawFrom) return
    setRedrawError(null)
    try {
      await uploadFile(REDRAW_FILE, redrawMacro(parsed, redrawFrom, pausedAt))
      await send(`M98 P"${REDRAW_FILE}"`, `redraw ${redrawFrom.back.toFixed(1)} mm`)
      setRd({ at: pausedAt, back: 0, redrawn: `${redrawFrom.back.toFixed(1)} mm redrawn` })
    } catch (e) {
      setRedrawError(String(e))
    }
  }

  if (!job) return <p className="text-muted">No job yet – make one in step 3, or ask Claude to load one.</p>

  // Warnings that matter before pressing GO
  const l = limits(mug)
  const warnings: string[] = []
  if (!setup.scan) warnings.push('The surface has not been scanned since the mug was set up (step 2).')
  else if (bounds && !contains(setup.scan.area, bounds)) warnings.push('Part of the job is outside the scanned area – the height there is a guess.')
  if (bounds && (bounds.x0 < l.xMin || bounds.x1 > l.xMax || bounds.y0 < l.yMin - 0.01 || bounds.y1 > l.yMax + 0.01))
    warnings.push('Part of the job is outside the printable area for this mug.')
  if (setup.scan && !setup.nozzle) warnings.push('Step 2e: confirm the nozzle is fitted.')

  // Height check points: centre and the middle of each edge, just inside the job
  const pts = bounds ? (() => {
    const ix = mmToDeg(mug, 3), cx = (bounds.x0 + bounds.x1) / 2, cy = (bounds.y0 + bounds.y1) / 2
    return [
      { name: 'Centre', x: cx, y: cy },
      { name: 'Left', x: bounds.x0 + ix, y: cy }, { name: 'Right', x: bounds.x1 - ix, y: cy },
      { name: 'Rim end', x: cx, y: bounds.y1 - 3 }, { name: 'Base end', x: cx, y: bounds.y0 + 3 },
    ]
  })() : []
  const goTo = (p: { name: string; x: number; y: number }) => {
    setPoint(p.name)
    send(`G90\nG1 Z${HOVER_Z} F1200\nG1 X${p.x.toFixed(2)} Y${p.y.toFixed(2)} F3000`, `go to ${p.name}`)
    setTimeout(async () => { try { setBedComp(await getBedComp()) } catch { /* shown by the status poll */ } }, 2500)
  }
  const zs = touches.map((t) => t.z)
  const spread = zs.length ? Math.max(...zs) - Math.min(...zs) : 0

  return (
    <div>
      <div className="mb-2">
        <strong>{job.name}</strong>
        {job.description && <div className="small text-muted">{job.description}</div>}
        <div className="small text-muted font-monospace">
          {job.drawFile}{parsed && <> · {parsed.strokes.length} lines · {(parsed.glaze / 1000).toFixed(2)} mL of glaze</>}
          {bounds && <> · {degToMm(mug, bounds.x1 - bounds.x0).toFixed(0)} × {(bounds.y1 - bounds.y0).toFixed(0)} mm</>}
        </div>
        {job.notes?.map((n, i) => <div key={i} className="small">• {n}</div>)}
      </div>
      {loadError && <div className="alert alert-danger py-1 small">{loadError}</div>}
      {warnings.map((w, i) => <div key={i} className="alert alert-warning py-1 small mb-1">{w}</div>)}

      {!printing && !paused && (
        <>
          <details className="mb-3 mt-2">
            <summary className="small fw-semibold">Height checks (optional)</summary>
            <div className="small text-muted my-1">
              Go to each point, jog down until the nozzle just touches, record. They should agree within about 0.1 mm.
            </div>
            <div className="d-flex flex-wrap gap-1 mb-2">
              {pts.map((p) => (
                <button key={p.name} className={`btn btn-sm ${point === p.name ? 'btn-primary' : 'btn-outline-primary'}`}
                  disabled={!idle} onClick={() => goTo(p)}>{p.name}</button>
              ))}
              <button className="btn btn-sm btn-success ms-2" disabled={!status || !point}
                onClick={() => {
                  const [x, y, z] = status!.xyz
                  setTouches((t) => [...t, { name: point, x, y, z }])
                  logEvent('touch recorded', { name: point, x, y, z })
                }}>
                Record touch
              </button>
              <button className="btn btn-sm btn-outline-secondary" disabled={!touches.length} onClick={() => setTouches([])}>Clear</button>
            </div>
            {bedComp !== null && <div className="small text-muted mb-1">Height-map correction here: {bedComp.toFixed(3)} mm</div>}
            {touches.length > 0 && (
              <table className="table table-sm small mb-1 w-auto">
                <tbody>
                  {touches.map((t, i) => <tr key={i}><td>{t.name}</td><td className="font-monospace">Z {t.z.toFixed(2)}</td></tr>)}
                </tbody>
              </table>
            )}
            {touches.length > 1 && (
              <div className={`small ${spread > 0.15 ? 'text-danger' : 'text-success'}`}>
                Spread {spread.toFixed(2)} mm{spread > 0.15 ? ' – the scan is not following the mug well here; consider scanning again' : ' – good'}
              </div>
            )}
          </details>

          <h6>Get ready</h6>
          <ol className="small ps-3 print-list">
            <li>
              <button className="btn btn-sm btn-outline-primary" disabled={!idle || !start}
                onClick={() => { setHeightSet(null); setPurged(0); send(`G90\nG1 Z${HOVER_Z} F1200\nM290 R0 S0\nG1 X${start!.x} Y${start!.y} F3000`, 'move to start') }}>
                Move to start
              </button>{' '}
              <button className="btn btn-sm btn-outline-info" disabled={!idle || !bounds || !start}
                onClick={() => send([
                  'G90', `G1 Z${HOVER_Z} F1200`,
                  `G1 X${bounds!.x0.toFixed(3)} Y${bounds!.y1.toFixed(3)} F3000`, `G1 X${bounds!.x1.toFixed(3)}`,
                  `G1 Y${bounds!.y0.toFixed(3)}`, `G1 X${bounds!.x0.toFixed(3)}`, `G1 Y${bounds!.y1.toFixed(3)}`,
                  `G1 X${start!.x} Y${start!.y}`,
                ].join('\n'), 'frame')}>
                Frame
              </button>
              <span className="text-muted"> – lifts {HOVER_Z} mm, clears any babystep; Frame traces the outline without glaze</span>
            </li>
            <li>
              Jog down until the nozzle <em>just touches</em>, then{' '}
              <button className="btn btn-sm btn-warning" disabled={!idle}
                onClick={async () => {
                  logEvent('drawing height set', { xyzBefore: status?.xyz, zDraw, gap })
                  await send(`G92 Z${(zDraw - gap).toFixed(3)}\nG91\nG1 Z${HOVER_Z} F600\nG90`, 'set drawing height')
                  setHeightSet(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))
                }}>
                Touching – draw
              </button>
              <input type="number" step={0.05} className="form-control form-control-sm d-inline-block mx-1" style={{ width: 70 }}
                value={gap} onChange={(e) => setGap(parseFloat(e.target.value) || 0)} />
              mm above here {heightSet && <span className="badge bg-success">set {heightSet}</span>}
              <div className="mt-2"><JogPad status={status} send={send} mug={mug} /></div>
            </li>
            <li>
              Refit the wheel, then{' '}
              <button className="btn btn-sm btn-outline-secondary" disabled={!idle}
                onClick={() => { setPurged((p) => p + purge); send(`M83\nG1 E${purge} F300`, `purge ${purge}uL`) }}>
                Purge {purge} µL
              </button>{' '}
              until glaze flows {purged > 0 && <span className="text-muted">({purged} µL so far)</span>}
            </li>
            <li>
              <button className="btn btn-success fw-bold px-4" disabled={!idle} onClick={() => send(`M32 "${job.drawFile}"`, 'GO')}>GO</button>
              {!heightSet && <span className="text-muted ms-2">(drawing height not set on this page)</span>}
            </li>
          </ol>
          <div className="d-flex gap-2">
            <button className="btn btn-sm btn-outline-dark" disabled={!idle}
              onClick={() => send(`G90\nG1 Z20 F1200\nG1 Y${l.yMax} F1500`, 'park')}>Lift &amp; park</button>
            <button className="btn btn-sm btn-outline-secondary" disabled={!bounds}
              onClick={() => {
                const printed = [...(session.printed ?? []), { name: job.name, bounds: bounds!, t: new Date().toISOString() }]
                patchSession({ printed })
                logEvent('marked as printed', { name: job.name })
              }}
              title="Record this job as artwork on the mug, so new designs keep clear of it">
              Mark as printed on this mug
            </button>
          </div>
        </>
      )}

      {(printing || paused) && status && (
        <>
          <div className="progress mb-3" style={{ height: 22 }}>
            <div className="progress-bar" style={{ width: `${(status.fractionPrinted * 100).toFixed(0)}%` }}>
              {(status.fractionPrinted * 100).toFixed(0)}%
            </div>
          </div>
          <Adjust label="Nozzle height" value={`${status.babystep >= 0 ? '+' : ''}${status.babystep.toFixed(2)} mm`}
            steps={[-0.05, -0.02, 0.02, 0.05]} fmt={(d) => (d > 0 ? `+${d} away` : `${d} closer`)}
            onStep={(d) => send(`M290 S${d}`, `babystep ${d}`)} />
          <Adjust label="Glaze flow" value={`${status.flowFactor.toFixed(0)}%`} steps={[-10, -5, 5, 10]}
            fmt={(d) => `${d > 0 ? '+' : ''}${d}%`}
            onStep={(d) => send(`M221 D0 S${Math.max(10, status.flowFactor + d)}`, `flow ${status.flowFactor + d}%`)} />
          <Adjust label="Speed" value={`${status.speedFactor.toFixed(0)}%`} steps={[-10, 10]}
            fmt={(d) => `${d > 0 ? '+' : ''}${d}%`}
            onStep={(d) => send(`M220 S${Math.max(10, status.speedFactor + d)}`, `speed ${status.speedFactor + d}%`)} />
          {paused && (
            <div className="border rounded p-2 mt-3 small bg-light">
              <div className="fw-semibold mb-1">Paused – the nozzle is lifted 30 mm. Clear it, then:</div>
              <div className="mb-2">
                <button className="btn btn-sm btn-outline-secondary" onClick={() => { setPurged((p) => p + purge); send(`M83
G1 E${purge} F300`, `purge ${purge}uL (paused)`) }}>
                  Purge {purge} µL
                </button>{' '}
                until glaze flows again{purged > 0 && <span className="text-muted"> ({purged} µL so far)</span>}
              </div>
              <div className="mb-1">
                If the glaze stopped before you paused, redraw from <strong>{back.toFixed(1)} mm</strong> back
                {redrawFrom && <> (orange ◆ on the mug)</>}:
              </div>
              <div className="d-flex align-items-center gap-2 mb-2">
                <button className="btn btn-sm btn-outline-secondary" disabled={back <= 0} onClick={() => setBack((b) => Math.max(0, b - 1))}>−1</button>
                <input type="range" className="form-range" min={0} max={maxBack} step={0.5} value={back}
                  onChange={(e) => { const v = parseFloat(e.target.value); setBack(() => v) }} disabled={!drawn.length} />
                <button className="btn btn-sm btn-outline-secondary" disabled={back >= maxBack} onClick={() => setBack((b) => Math.min(maxBack, b + 1))}>+1</button>
              </div>
              <button className="btn btn-sm btn-warning" disabled={!redrawFrom} onClick={redraw}>
                Redraw {redrawFrom ? `${redrawFrom.back.toFixed(1)} mm` : ''} up to the pause point
              </button>
              {redrawn && <span className="badge bg-success ms-2">{redrawn} – now Resume</span>}
              {redrawError && <div className="text-danger">{redrawError}</div>}
              <div className="text-muted mt-1">
                Redrawing ends with the nozzle back at the pause point; Resume then carries on from there.
                {!parsed && ' (The job file has not loaded, so redrawing is not available.)'}
              </div>
            </div>
          )}
          <div className="d-flex flex-wrap gap-2 mt-3">
            {printing && <button className="btn btn-warning" onClick={() => send('M25', 'pause')}>Pause (lifts 30 mm)</button>}
            {paused && <button className="btn btn-success" onClick={() => send('M24', 'resume')}>Resume</button>}
            {paused && <button className="btn btn-danger" onClick={() => send('M0', 'cancel')}>Cancel job</button>}
          </div>
        </>
      )}
    </div>
  )
}

function Adjust({ label, value, steps, fmt, onStep }: {
  label: string; value: string; steps: number[]; fmt: (d: number) => string; onStep: (d: number) => void
}) {
  return (
    <div className="d-flex align-items-center flex-wrap gap-1 mb-2">
      <span className="small" style={{ width: 110 }}>{label}</span>
      <span className="font-monospace small" style={{ width: 75 }}>{value}</span>
      {steps.map((d) => (
        <button key={d} className={`btn btn-sm ${d < 0 ? 'btn-outline-danger' : 'btn-outline-secondary'}`} onClick={() => onStep(d)}>
          {fmt(d)}
        </button>
      ))}
    </div>
  )
}

export default PrintStep
