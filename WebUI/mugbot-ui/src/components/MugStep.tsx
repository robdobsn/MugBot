import { useState } from 'react'
import { DEFAULT_PROFILE, degToMm, limits, limitsGCode, type MugProfile } from '../utils/mug'
import { patchSession, type Session } from '../types/session'

interface MugStepProps {
  session: Session
  send: (gcode: string, label?: string) => Promise<void>
}

const FIELDS: { key: keyof MugProfile; label: string; help: string }[] = [
  { key: 'diameter', label: 'Diameter', help: 'across the body where you will print' },
  { key: 'height', label: 'Height', help: 'base to rim' },
  { key: 'handleClearance', label: 'Handle clearance', help: 'round the mug, the width kept clear for the handle' },
  { key: 'baseMargin', label: 'Base margin', help: 'no glaze this close to the base' },
  { key: 'rimMargin', label: 'Rim margin', help: 'no glaze this close to the rim' },
]

// Step 1: the size of the mug, saved as named profiles
function MugStep({ session, send }: MugStepProps) {
  const profiles = session.profiles?.length ? session.profiles : [DEFAULT_PROFILE]
  const current = session.mug ?? profiles[0]
  const [draft, setDraft] = useState<MugProfile>(current)

  const l = limits(draft)
  const changed = JSON.stringify(draft) !== JSON.stringify(current)
  const circumference = Math.PI * draft.diameter

  const use = async (p: MugProfile) => {
    const others = profiles.filter((q) => q.name !== p.name)
    await patchSession({ mug: p, profiles: [...others, p].sort((a, b) => a.name.localeCompare(b.name)) })
    // The limits only matter once the mug is set up; keep the machine in step if it is
    if (session.setup?.xZero) {
      send(limitsGCode(p, !!session.setup.yRef), 'mug limits')
      patchSession({ limitsOff: false })
    }
  }

  return (
    <div>
      <div className="d-flex gap-2 mb-3 align-items-center">
        <select className="form-select form-select-sm" style={{ maxWidth: 260 }} value={current.name}
          onChange={(e) => use(profiles.find((p) => p.name === e.target.value)!)}>
          {profiles.map((p) => <option key={p.name}>{p.name}</option>)}
        </select>
        <span className="small text-muted">mug on the machine</span>
      </div>

      <div className="mb-2">
        <label className="form-label small mb-0">Name</label>
        <input className="form-control form-control-sm" value={draft.name}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
      </div>
      {FIELDS.map((f) => (
        <div key={f.key} className="row g-2 align-items-center mb-1">
          <label className="col-5 col-form-label col-form-label-sm">{f.label}</label>
          <div className="col-3">
            <div className="input-group input-group-sm">
              <input type="number" className="form-control" value={draft[f.key] as number}
                onChange={(e) => setDraft({ ...draft, [f.key]: parseFloat(e.target.value) || 0 })} />
              <span className="input-group-text">mm</span>
            </div>
          </div>
          <div className="col-4 small text-muted">{f.help}</div>
        </div>
      ))}

      <div className="alert alert-light border small mt-3 mb-3">
        Printable area: <strong>{degToMm(draft, l.xMax - l.xMin).toFixed(0)} mm</strong> round the mug
        (of {circumference.toFixed(0)} mm) × <strong>{(l.yMax - l.yMin).toFixed(0)} mm</strong> along it
        (Y {l.yMin}–{l.yMax}).<br />
        <span className="text-muted">Machine limits X {l.xMin}° to {l.xMax}°. The nozzle sits at 1 o'clock looking at the
        base, so the handle passes under it at X {152.5}°.</span>
        {draft.height - draft.rimMargin > 85 && <><br />Y is capped at 85 mm by the machine's travel.</>}
      </div>

      <div className="d-flex gap-2">
        <button className="btn btn-primary btn-sm" disabled={!changed} onClick={() => use(draft)}>
          {profiles.some((p) => p.name === draft.name) ? 'Save' : 'Save as new mug'}
        </button>
        <button className="btn btn-outline-secondary btn-sm" disabled={!changed} onClick={() => setDraft(current)}>Undo changes</button>
        <button className="btn btn-outline-danger btn-sm ms-auto" disabled={profiles.length < 2}
          onClick={() => {
            const rest = profiles.filter((p) => p.name !== current.name)
            patchSession({ profiles: rest, mug: rest[0] })
          }}>
          Delete this mug
        </button>
      </div>
    </div>
  )
}

export default MugStep
