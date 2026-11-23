import { useState } from 'react'
import { type DuetStatus } from '../utils/duet'
import { mmToDeg, type MugProfile } from '../utils/mug'

// Compact jog controls: round-the-mug and along-the-mug moves in mm, Z on its own column.
const XY_STEPS = [0.5, 1, 5, 10]
const Z_STEPS = [0.01, 0.05, 0.1, 0.5, 1, 5]

interface JogPadProps {
  status: DuetStatus | null
  send: (gcode: string, label?: string) => Promise<void>
  mug: MugProfile
}

function JogPad({ status, send, mug }: JogPadProps) {
  const [xy, setXy] = useState(5)
  const [z, setZ] = useState(0.1)
  const busy = status?.status !== 'I'

  const jog = (axis: 'X' | 'Y' | 'Z', dist: number) => {
    const d = axis === 'X' ? mmToDeg(mug, dist) : dist
    const feed = axis === 'Z' ? (Math.abs(dist) <= 0.1 ? 120 : 600) : 1800
    send(`G91\nG1 ${axis}${+d.toFixed(3)} F${feed}\nG90`, 'jog')
  }
  const btn = 'btn btn-outline-secondary btn-sm'

  return (
    <div className="d-flex gap-3 align-items-start flex-wrap">
      <div>
        <div className="small text-muted mb-1">Along / round the mug (mug lies with its rim to the left)</div>
        {/* X+ turns the mug anticlockwise seen from the base (machine axis convention) */}
        <div className="jog-cross">
          <button className={btn} style={{ gridArea: 'up' }} disabled={busy} onClick={() => jog('X', -xy)}
            title="Turn the mug clockwise, looking at the base">▲ CW</button>
          <button className={btn} style={{ gridArea: 'left' }} disabled={busy} onClick={() => jog('Y', xy)} title="Towards the rim">◀ rim</button>
          <span style={{ gridArea: 'mid' }} className="small text-center align-self-center">{xy} mm</span>
          <button className={btn} style={{ gridArea: 'right' }} disabled={busy} onClick={() => jog('Y', -xy)} title="Towards the base">base ▶</button>
          <button className={btn} style={{ gridArea: 'down' }} disabled={busy} onClick={() => jog('X', xy)}
            title="Turn the mug anticlockwise, looking at the base">▼ CCW</button>
        </div>
        <div className="btn-group btn-group-sm mt-1">
          {XY_STEPS.map((s) => (
            <button key={s} className={`btn ${s === xy ? 'btn-secondary' : 'btn-outline-secondary'}`} onClick={() => setXy(s)}>{s}</button>
          ))}
        </div>
      </div>
      <div>
        <div className="small text-muted mb-1">Nozzle height</div>
        <div className="d-flex flex-column gap-1" style={{ width: 110 }}>
          <button className={btn} disabled={busy} onClick={() => jog('Z', z)}>▲ away {z}</button>
          <button className="btn btn-outline-danger btn-sm" disabled={busy} onClick={() => jog('Z', -z)}>▼ closer {z}</button>
        </div>
        <select className="form-select form-select-sm mt-1" style={{ width: 110 }} value={z}
          onChange={(e) => setZ(parseFloat(e.target.value))}>
          {Z_STEPS.map((s) => <option key={s} value={s}>{s} mm</option>)}
        </select>
      </div>
    </div>
  )
}

export default JogPad
