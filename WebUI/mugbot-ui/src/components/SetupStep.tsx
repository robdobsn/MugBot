import { useEffect, useState, type ReactNode } from 'react'
import { downloadFile, uploadFile, type DuetStatus } from '../utils/duet'
import { degToMm, limits, limitsGCode, padArea, scanMacro, type Area, type MugProfile } from '../utils/mug'
import { logEvent, patchSession, type Session, type SetupState } from '../types/session'
import JogPad from './JogPad'

const SCAN_FILE = '0:/macros/_scan.g'
const ORDER: (keyof SetupState)[] = ['xZero', 'yRef', 'probeOk', 'scan', 'nozzle']

type ProbeCheck = 'idle' | 'wantOpen' | 'wantPress' | 'wantRelease' | 'failed'

const time = (t?: string) => (t ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '')

function Step({ setup, k, n, title, children }: { setup: SetupState; k: keyof SetupState; n: string; title: string; children: ReactNode }) {
  const prev = ORDER[ORDER.indexOf(k) - 1]
  const ready = !prev || !!setup[prev]
  const when = k === 'scan' ? setup.scan?.t : (setup[k] as string | undefined)
  return (
    <li className={`setup-step ${when ? 'done' : ready ? 'current' : 'later'}`}>
      <div className="d-flex align-items-center gap-2">
        <span className="step-n">{when ? '✓' : n}</span>
        <strong>{title}</strong>
        {when && <span className="small text-muted ms-auto">done {time(when)}</span>}
      </div>
      <div className="ms-4 mt-1">{children}</div>
    </li>
  )
}

interface SetupStepProps {
  session: Session
  status: DuetStatus | null
  send: (gcode: string, label?: string) => Promise<void>
  mug: MugProfile
  jobArea: Area | null
}

// Step 2: put the mug on the machine and get it ready to print, in order
function SetupStep({ session, status, send, mug, jobArea }: SetupStepProps) {
  const setup = session.setup ?? {}
  const idle = status?.status === 'I'
  const [check, setCheck] = useState<ProbeCheck>('idle')
  const [scanWhole, setScanWhole] = useState(false)
  const [knownY, setKnownY] = useState('')
  const [scanError, setScanError] = useState<string | null>(null)
  const [scanning, setScanning] = useState<{ area: Area; started: boolean; at: number } | null>(null)

  // Record a step as done now and clear everything after it
  const done = (key: keyof SetupState, value: SetupState[keyof SetupState] = new Date().toISOString()) => {
    const next: Record<string, unknown> = { boot: setup.boot }
    for (const k of ORDER) {
      if (k === key) break
      next[k] = setup[k]
    }
    next[key] = value
    // steps a and b put the limits back on
    patchSession({ setup: next as SetupState, ...(key === 'xZero' || key === 'yRef' ? { limitsOff: false } : {}) })
    logEvent(`setup: ${key}`)
  }

  // Probe check: open with nothing touching, triggered when pressed, open again when let go
  const value = status?.probeValue ?? -1
  const triggered = value >= 500
  useEffect(() => {
    if (value < 0) return
    if (check === 'wantOpen') setCheck(triggered ? 'failed' : 'wantPress')
    else if (check === 'wantPress' && triggered) setCheck('wantRelease')
    else if (check === 'wantRelease' && !triggered) {
      setCheck('idle')
      done('probeOk')
    }
  }, [value, check, triggered]) // eslint-disable-line react-hooks/exhaustive-deps

  const l = limits(mug)
  const whole: Area = { x0: l.xMin, x1: l.xMax, y0: Math.max(10, l.yMin), y1: l.yMax }
  const area = scanWhole || !jobArea ? whole : padArea(mug, jobArea, 5)

  const scan = async () => {
    setScanError(null)
    try {
      await uploadFile(SCAN_FILE, scanMacro(area))
      await send(`M98 P"${SCAN_FILE}"`, 'surface scan')
      setScanning({ area, started: false, at: Date.now() })
    } catch (e) {
      setScanError(String(e))
    }
  }

  // The scan only counts once the machine has finished and saved a height map for that area
  // (a probe that never triggers stops the macro part way)
  useEffect(() => {
    if (!scanning || !status) return
    if (!scanning.started) {
      if (status.status !== 'I') setScanning({ ...scanning, started: true })
      if (status.status !== 'I' || Date.now() - scanning.at < 5000) return
    }
    if (status.status !== 'I') return
    const a = scanning.area
    setScanning(null)
    downloadFile('0:/sys/heightmap.csv').then((csv) => {
      const g = csv.split(/\r?\n/)[2]?.split(',').map(parseFloat) ?? []
      if (Math.abs(g[0] - a.x0) < 0.2 && Math.abs(g[1] - a.x1) < 0.2 && Math.abs(g[2] - a.y0) < 0.2) {
        done('scan', { t: new Date().toISOString(), area: a })
      } else {
        setScanError('The scan did not finish (no new height map). Check the probe and scan again.')
        logEvent('scan failed')
      }
    }).catch((e) => setScanError(`Could not read the height map: ${e}`))
  }, [status, scanning]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div>
      <ol className="list-unstyled setup-list">
        <Step setup={setup} k="xZero" n="a" title="Handle straight down">
          <p className="small mb-1">Turn the mug on its holder until the handle points at the floor.</p>
          <button className="btn btn-sm btn-warning" disabled={!idle}
            onClick={() => { send(`${limitsGCode(mug, false)}\nG92 X0`, 'set X0 (handle down)'); done('xZero') }}>
            Handle is down
          </button>{' '}
          <button className="btn btn-sm btn-outline-secondary" disabled={!idle}
            onClick={() => send('G90\nG1 Z20 F1200\nG1 X0 F3000', 'turn to X0')}
            title="Lifts the tool, then turns the mug to the current X0 - to check a mug that was set up before">
            Turn to X0
          </button>
          <span className="small text-muted"> (to check a mug that's already set up)</span>
        </Step>

        <Step setup={setup} k="yRef" n="b" title="Nozzle level with the middle of the mug">
          <p className="small mb-1">
            Jog along the mug until the nozzle is level with half its height ({(mug.height / 2).toFixed(1)} mm from the base).
          </p>
          <div className="d-flex flex-wrap gap-2 align-items-center">
            <button className="btn btn-sm btn-warning" disabled={!idle || !setup.xZero}
              onClick={() => { send(`G92 Y${(mug.height / 2).toFixed(2)}\n${limitsGCode(mug)}`, 'set Y (half height)'); done('yRef') }}>
              Nozzle at half height
            </button>
            <span className="small text-muted">or, lined up with a known edge, Y =</span>
            <input className="form-control form-control-sm" style={{ width: 70 }} value={knownY} onChange={(e) => setKnownY(e.target.value)} />
            <button className="btn btn-sm btn-outline-warning" disabled={!idle || !setup.xZero || !(parseFloat(knownY) > 0)}
              onClick={() => { send(`G92 Y${parseFloat(knownY)}\n${limitsGCode(mug)}`, `set Y${knownY} (known edge)`); done('yRef') }}>
              Set
            </button>
          </div>
        </Step>

        <Step setup={setup} k="probeOk" n="c" title="Probe fitted and working">
          <p className="small mb-1">
            {check === 'idle' && 'Fit the probe, press Check, then press the probe tip in and let go.'}
            {check === 'wantOpen' && 'Leave the tip free…'}
            {check === 'wantPress' && 'Press the tip in and hold it for 2 seconds.'}
            {check === 'wantRelease' && 'Good – now let go.'}
            {check === 'failed' && <span className="text-danger">Reads triggered with nothing touching it – reseat it on the pogo pins and check again.</span>}
          </p>
          <button className="btn btn-sm btn-outline-primary" disabled={!setup.yRef}
            onClick={() => { setCheck('wantOpen'); logEvent('probe check started') }}>
            Check probe
          </button>
          <span className={`badge ms-2 ${value < 0 ? 'bg-secondary' : triggered ? 'bg-danger' : 'bg-success'}`}>
            {value < 0 ? 'no reading' : triggered ? 'TRIGGERED' : 'open'}
          </span>
        </Step>

        <Step setup={setup} k="scan" n="d" title="Scan the surface">
          <div className="small mb-1">
            <label className="me-3">
              <input type="radio" className="form-check-input me-1" checked={!scanWhole && !!jobArea} disabled={!jobArea}
                onChange={() => setScanWhole(false)} />
              Job area only{jobArea ? '' : ' (no job loaded)'}
            </label>
            <label>
              <input type="radio" className="form-check-input me-1" checked={scanWhole || !jobArea}
                onChange={() => setScanWhole(true)} />
              Whole printable area
            </label>
          </div>
          <div className="small text-muted mb-1">
            Probes X {area.x0.toFixed(0)}° to {area.x1.toFixed(0)}° ({degToMm(mug, area.x1 - area.x0).toFixed(0)} mm),
            Y {area.y0.toFixed(0)}–{area.y1.toFixed(0)} mm. Nothing outside this is touched.
          </div>
          <button className="btn btn-sm btn-primary" disabled={!idle || !setup.probeOk || !!scanning} onClick={scan}>
            {scanning ? 'Scanning…' : 'Scan'}
          </button>
          {scanError && <div className="text-danger small">{scanError}</div>}
        </Step>

        <Step setup={setup} k="nozzle" n="e" title="Nozzle fitted">
          <p className="small mb-1">The scan ends with the tool lifted. Swap the probe for the nozzle (the wheel can stay off until printing).</p>
          <button className="btn btn-sm btn-outline-success" disabled={!setup.scan || !idle} onClick={() => done('nozzle')}>
            Nozzle is fitted
          </button>
        </Step>
      </ol>

      <div className="border-top pt-2">
        <JogPad status={status} send={send} mug={mug} />
        <button className="btn btn-sm btn-outline-dark mt-2" disabled={!idle}
          onClick={() => send(`G90\nG1 Z20 F1200\nG1 Y${l.yMax} F1500`, 'park')}>
          Lift &amp; park at the rim
        </button>
      </div>
    </div>
  )
}

export default SetupStep
