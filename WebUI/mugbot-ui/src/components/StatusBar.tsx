import { useState } from 'react'
import { type DuetStatus } from '../utils/duet'
import { logEvent, patchSession } from '../types/session'
import { LIMITS_OFF } from '../utils/mug'

const STATUS_NAMES: Record<string, string> = {
  I: 'Idle', P: 'Printing', B: 'Busy', S: 'Paused', D: 'Pausing', R: 'Resuming', H: 'Halted', C: 'Config', F: 'Flashing',
}

interface StatusBarProps {
  status: DuetStatus | null
  error: string | null
  host?: string
  send: (gcode: string, label?: string) => Promise<void>
  limitsOff?: boolean
}

// Always-visible strip: connection, machine state, position, probe reading and the stop button
function StatusBar({ status, error, host, send, limitsOff }: StatusBarProps) {
  const [editing, setEditing] = useState(false)
  const [addr, setAddr] = useState(host ?? '')
  const xyz = status?.xyz ?? [NaN, NaN, NaN]
  const probe = status?.probeValue ?? -1

  return (
    <div className="status-bar d-flex flex-wrap align-items-center gap-3 px-3 py-2">
      <strong>MugBot</strong>
      {error
        ? <span className="badge bg-danger" title={error}>Not connected</span>
        : <span className={`badge ${status?.status === 'I' ? 'bg-success' : 'bg-warning text-dark'}`}>
            {status ? STATUS_NAMES[status.status] ?? status.status : '…'}
          </span>}
      {editing ? (
        <span className="d-flex gap-1">
          <input className="form-control form-control-sm" style={{ width: 200 }} value={addr}
            placeholder="http://192.168.86.191" onChange={(e) => setAddr(e.target.value)} />
          <button className="btn btn-sm btn-light" onClick={() => { patchSession({ duetHost: addr }); setEditing(false) }}>Set</button>
        </span>
      ) : (
        <button className="btn btn-sm btn-link text-white p-0 small" onClick={() => { setAddr(host ?? ''); setEditing(true) }}
          title="Change the board's address">{host ?? 'board address'}</button>
      )}
      <span className="font-monospace small">
        X {xyz[0].toFixed(1)}° &nbsp; Y {xyz[1].toFixed(1)} &nbsp; Z {xyz[2].toFixed(2)}
        {status && status.babystep !== 0 && <> &nbsp; babystep {status.babystep.toFixed(2)}</>}
      </span>
      <span className="small">
        Probe: {probe < 0 ? '–' : probe >= 500 ? <span className="badge bg-danger">TRIGGERED</span> : 'open'}
      </span>
      <button className={`btn btn-sm ms-auto ${limitsOff ? 'btn-warning fw-bold' : 'btn-outline-light'}`}
        title={limitsOff
          ? 'Soft limits are OFF: nothing stops the handle being turned into the tool. Click to turn them back on.'
          : 'Turn the soft limits off, e.g. to jog after a restart when the board does not know where the nozzle is'}
        onClick={() => {
          if (limitsOff) {
            send('M564 S1 H0', 'limits on')
          } else {
            if (!window.confirm('Turn the soft limits off? Nothing will then stop the handle being turned into the tool.')) return
            send(LIMITS_OFF, 'limits off')
          }
          patchSession({ limitsOff: !limitsOff })
          logEvent(limitsOff ? 'soft limits on' : 'soft limits off')
        }}>
        {limitsOff ? '⚠ Limits OFF' : 'Limits on'}
      </button>
      <button className="btn btn-danger btn-sm fw-bold" onClick={() => send('M112', 'EMERGENCY STOP')}
        title="Emergency stop: the board resets and the mug set-up must be done again">
        ■ STOP
      </button>
    </div>
  )
}

export default StatusBar
