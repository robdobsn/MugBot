import { useState } from 'react'
import { getBedComp, type DuetStatus } from '../utils/duet'
import { logEvent } from '../types/session'

// Machine conventions (Duet/sys/config.g): X = mug rotation in degrees (X0 = handle down),
// Y = mm from the mug base, Z = 0 when the glaze nozzle touches the mug (surface map active).

// Nozzle length relative to the probe used by macro "2 - Probe mug" (G92 Z-5.19 at probe +5mm)
const NOZZLE_OFFSET = 10.19

const SAFE_Z = 5

const CHECK_POINTS = [
  { name: 'Reference', x: 0, y: 45 },
  { name: 'Joe centre', x: 45, y: 45 },
  { name: 'Joe low', x: 45, y: 12 },
  { name: 'Joe high', x: 45, y: 78 },
  { name: 'Side 2 centre', x: -100, y: 45 },
  { name: 'Side 2 low', x: -100, y: 12 },
  { name: 'Side 2 high', x: -100, y: 78 },
]

const Z_STEPS = [0.01, 0.05, 0.1, 0.5, 1, 5]
const X_STEPS = [1, 5, 15]
const Y_STEPS = [1, 5, 10]

interface Touch {
  name: string
  x: number
  y: number
  z: number
}

const STATUS_NAMES: Record<string, string> = {
  I: 'Idle', P: 'Printing', B: 'Busy', S: 'Paused', D: 'Pausing', R: 'Resuming', H: 'Halted', C: 'Config', F: 'Flashing',
}

interface MachinePanelProps {
  status: DuetStatus | null
  error: string | null
  send: (gcode: string, label?: string) => Promise<void>
}

function MachinePanel({ status, error, send: sendRaw }: MachinePanelProps) {
  const [bedComp, setBedComp] = useState<number | null>(null)
  const [touches, setTouches] = useState<Touch[]>([])
  const [pointName, setPointName] = useState('Reference')
  const [custom, setCustom] = useState({ x: 0, y: 45 })

  const send = async (gcode: string, label?: string) => {
    await sendRaw(gcode, label)
    // Refresh the height correction shown for the new position once the move has finished
    setTimeout(async () => {
      try { setBedComp(await getBedComp()) } catch { /* shown by the status poll */ }
    }, 800)
  }

  const jog = (axis: string, dist: number) => {
    const feed = axis === 'Z' ? (Math.abs(dist) <= 0.1 ? 120 : 600) : 1800
    send(`G91\nG1 ${axis}${dist} F${feed}\nG90`, 'jog')
  }

  const goTo = (name: string, x: number, y: number) => {
    setPointName(name)
    send(`G90\nG1 Z${SAFE_Z} F1200\nG1 X${x} Y${y} F3000`, `go to ${name}`)
  }

  const recordTouch = () => {
    if (!status) return
    const [x, y, z] = status.xyz
    setTouches((t) => [...t, { name: pointName, x, y, z }])
    logEvent('touch recorded', { name: pointName, x, y, z })
  }

  const xyz = status?.xyz ?? [NaN, NaN, NaN]
  const busy = status ? status.status !== 'I' : true
  const meanZ = touches.length ? touches.reduce((s, t) => s + t.z, 0) / touches.length : null
  const spread = touches.length ? Math.max(...touches.map((t) => t.z)) - Math.min(...touches.map((t) => t.z)) : null

  return (
    <div>
      <div className="d-flex justify-content-between align-items-center mb-2">
        <span>
          {error
            ? <span className="badge bg-danger">Not connected</span>
            : <span className={`badge ${busy ? 'bg-warning text-dark' : 'bg-success'}`}>{status ? STATUS_NAMES[status.status] ?? status.status : '...'}</span>}
        </span>
        <span className="font-monospace small">
          X {xyz[0].toFixed(2)}° &nbsp; Y {xyz[1].toFixed(2)} &nbsp; <strong>Z {xyz[2].toFixed(3)}</strong>
        </span>
      </div>
      {error && <div className="alert alert-danger py-1 small">{error}</div>}
      {status?.message && <div className="small text-muted mb-2">Duet: {status.message}</div>}
      <div className="small text-muted mb-3">
        Height map correction here: {bedComp === null ? '–' : `${bedComp.toFixed(3)} mm`}
      </div>

      <h6>Z (nozzle height)</h6>
      <div className="d-flex flex-wrap gap-1 mb-1">
        {[...Z_STEPS].reverse().map((s) => (
          <button key={`zu${s}`} className="btn btn-sm btn-outline-secondary" onClick={() => jog('Z', s)}>+{s}</button>
        ))}
        <span className="small align-self-center ms-1">away from mug</span>
      </div>
      <div className="d-flex flex-wrap gap-1 mb-3">
        {[...Z_STEPS].reverse().map((s) => (
          <button key={`zd${s}`} className="btn btn-sm btn-outline-danger" onClick={() => jog('Z', -s)}>−{s}</button>
        ))}
        <span className="small align-self-center ms-1">towards mug</span>
      </div>

      <h6>X (rotation, degrees) and Y (along mug, mm)</h6>
      <div className="d-flex flex-wrap gap-1 mb-1">
        {[...X_STEPS].reverse().map((s) => (
          <button key={`xm${s}`} className="btn btn-sm btn-outline-secondary" onClick={() => jog('X', -s)}>X−{s}</button>
        ))}
        {X_STEPS.map((s) => (
          <button key={`xp${s}`} className="btn btn-sm btn-outline-secondary" onClick={() => jog('X', s)}>X+{s}</button>
        ))}
      </div>
      <div className="d-flex flex-wrap gap-1 mb-3">
        {[...Y_STEPS].reverse().map((s) => (
          <button key={`ym${s}`} className="btn btn-sm btn-outline-secondary" onClick={() => jog('Y', -s)}>Y−{s}</button>
        ))}
        {Y_STEPS.map((s) => (
          <button key={`yp${s}`} className="btn btn-sm btn-outline-secondary" onClick={() => jog('Y', s)}>Y+{s}</button>
        ))}
      </div>

      <h6>Height check points <span className="small text-muted">(lifts to Z{SAFE_Z} first)</span></h6>
      <div className="d-flex flex-wrap gap-1 mb-2">
        {CHECK_POINTS.map((p) => (
          <button key={p.name} className={`btn btn-sm ${pointName === p.name ? 'btn-primary' : 'btn-outline-primary'}`}
            onClick={() => goTo(p.name, p.x, p.y)} title={`X${p.x} Y${p.y}`}>
            {p.name}
          </button>
        ))}
      </div>
      <div className="input-group input-group-sm mb-3">
        <span className="input-group-text">X</span>
        <input type="number" className="form-control" value={custom.x}
          onChange={(e) => setCustom({ ...custom, x: parseFloat(e.target.value) })} />
        <span className="input-group-text">Y</span>
        <input type="number" className="form-control" value={custom.y}
          onChange={(e) => setCustom({ ...custom, y: parseFloat(e.target.value) })} />
        <button className="btn btn-outline-primary" onClick={() => goTo(`X${custom.x} Y${custom.y}`, custom.x, custom.y)}>Go</button>
      </div>

      <h6>Touch-off</h6>
      <p className="small text-muted mb-2">
        Jog the nozzle down until it just touches the mug (or just grips a sheet of paper),
        then record. Repeat at a few points.
      </p>
      <div className="d-flex flex-wrap gap-1 mb-2">
        <button className="btn btn-sm btn-success" onClick={recordTouch} disabled={!status}>
          Record touch at "{pointName}"
        </button>
        <button className="btn btn-sm btn-outline-secondary" onClick={() => setTouches([])} disabled={!touches.length}>Clear</button>
      </div>
      {touches.length > 0 && (
        <table className="table table-sm small mb-2">
          <thead><tr><th>Point</th><th>X</th><th>Y</th><th>Z at touch</th></tr></thead>
          <tbody>
            {touches.map((t, i) => (
              <tr key={i}><td>{t.name}</td><td>{t.x.toFixed(1)}</td><td>{t.y.toFixed(1)}</td><td>{t.z.toFixed(3)}</td></tr>
            ))}
          </tbody>
        </table>
      )}
      {meanZ !== null && (
        <div className="alert alert-info py-2 small">
          Mean touch Z {meanZ.toFixed(3)} mm (spread {spread!.toFixed(3)} mm).<br />
          Nozzle is <strong>{(NOZZLE_OFFSET + meanZ).toFixed(2)} mm</strong> longer than the probe
          (macro currently assumes {NOZZLE_OFFSET}).
          {spread! > 0.15 && <><br />Spread is large – the surface map may not be following the mug well.</>}
        </div>
      )}
      <div className="d-flex flex-wrap gap-1 mb-3">
        <button className="btn btn-sm btn-warning" onClick={() => send('G92 Z0', 'set Z0 (nozzle touching)')} disabled={busy}>
          Nozzle is touching here – set Z0
        </button>
      </div>

      <h6>Mug rotation</h6>
      <p className="small text-muted mb-2">
        Turn the mug until the handle points straight down, then set X0. Only Y and Z stay as they are.
        If the mug has slipped on its mount since the surface scan, scan it again.
      </p>
      <div className="d-flex flex-wrap gap-1 mb-3">
        <button className="btn btn-sm btn-warning" onClick={() => send('G92 X0', 'set X0 (handle down)')} disabled={busy}>
          Handle is pointing down – set X0
        </button>
      </div>

      <div className="d-flex flex-wrap gap-1">
        <button className="btn btn-sm btn-outline-dark" onClick={() => send('G90\nG1 Z20 F1200\nG1 Y85 F1500', 'park')}>
          Lift &amp; park at top
        </button>
        <button className="btn btn-sm btn-danger" onClick={() => send('M112', 'EMERGENCY STOP')}
          title="Emergency stop – the board resets and all positions are lost">
          Emergency stop
        </button>
      </div>
    </div>
  )
}

export default MachinePanel
