import { useRef, useState } from 'react'
import { OPPOSITE_HANDLE, degToMm, itemArea, limits, mmToDeg, type Area, type MugProfile } from '../utils/mug'
import { logEvent, patchSession, type DesignItem, type Session } from '../types/session'

interface JobStepProps {
  session: Session
  mug: MugProfile
  items: DesignItem[]
  onItems: (items: DesignItem[]) => void
  selected: string | null
  onSelect: (id: string | null) => void
}

const overlaps = (a: Area, b: Area) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1

// Step 3: choose and place artwork on the mug, then turn it into a drawing job
function JobStep({ session, mug, items, onItems, selected, onSelect }: JobStepProps) {
  const [qrText, setQrText] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [name, setName] = useState(session.job?.name ?? 'Design')
  const fileRef = useRef<HTMLInputElement>(null)
  const l = limits(mug)
  const sel = items.find((i) => i.id === selected) ?? null

  const save = onItems
  const update = (it: DesignItem) => save(items.map((i) => (i.id === it.id ? it : i)))
  const add = (it: Omit<DesignItem, 'id' | 'cx' | 'cy' | 'height'>) => {
    const height = Math.min(60, l.yMax - l.yMin)
    const item: DesignItem = { id: Math.random().toString(36).slice(2, 8), cx: OPPOSITE_HANDLE, cy: (l.yMin + l.yMax) / 2, height, ...it }
    save([...items, item])
    onSelect(item.id)
  }

  const upload = async (f: File) => {
    setError(null)
    setBusy('Uploading…')
    try {
      const res = await fetch(`/api/upload?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f })
      const j = await res.json()
      if (j.error) throw new Error(j.error)
      const kind = f.name.toLowerCase().endsWith('.svg') ? 'svg' : 'png'
      add({ kind, name: f.name.replace(/\.\w+$/, ''), file: j.file, aspect: j.aspect,
        ...(kind === 'svg' ? { spacing: 1.6, flow: 0.26 } : {}) })
    } catch (e) {
      setError(String(e))
    }
    setBusy(null)
  }

  const prepare = async () => {
    setError(null)
    setBusy('Generating glaze paths and uploading to the MugBot…')
    try {
      const res = await fetch('/api/generate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, items, diameter: mug.diameter, parkY: l.yMax }),
      })
      const j = await res.json()
      if (j.error) throw new Error(j.error)
      await patchSession({
        job: { name, description: items.map((i) => i.name).join(' + '), drawFile: j.drawFile, glaze: j.glaze, rev: Date.now(),
          zDraw: 0, touchGap: 0.3, purgeAmount: 3 },
      })
      logEvent('job prepared', { name, drawFile: j.drawFile, glaze: j.glaze })
    } catch (e) {
      setError(String(e))
    }
    setBusy(null)
  }

  // Problems with the layout
  const problems: string[] = []
  for (const it of items) {
    const a = itemArea(mug, it)
    if (a.x0 < l.xMin || a.x1 > l.xMax || a.y0 < l.yMin || a.y1 > l.yMax) problems.push(`${it.name} goes outside the printable area.`)
    for (const p of session.printed ?? []) if (overlaps(a, p.bounds)) problems.push(`${it.name} overlaps ${p.name}, already on the mug.`)
  }

  const round = (it: DesignItem) => degToMm(mug, it.cx - OPPOSITE_HANDLE)
  const num = (v: number, set: (n: number) => void, step = 1, unit = 'mm', w = 80) => (
    <div className="input-group input-group-sm" style={{ width: w + 40 }}>
      <input type="number" className="form-control" step={step} value={+v.toFixed(2)} onChange={(e) => set(parseFloat(e.target.value) || 0)} />
      <span className="input-group-text">{unit}</span>
    </div>
  )

  return (
    <div>
      <div className="d-flex flex-wrap gap-2 mb-2">
        <button className="btn btn-sm btn-outline-primary" onClick={() => fileRef.current?.click()}>Add drawing (SVG / PNG)…</button>
        <input ref={fileRef} type="file" accept=".svg,.png" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = '' }} />
        <div className="input-group input-group-sm" style={{ maxWidth: 330 }}>
          <input className="form-control" placeholder="QR code text or link" value={qrText} onChange={(e) => setQrText(e.target.value)} />
          <button className="btn btn-outline-primary" disabled={!qrText.trim()}
            onClick={() => { add({ kind: 'qr', name: `QR ${qrText.slice(0, 24)}`, text: qrText.trim(), aspect: 1,
              qrError: 'M', qrVersion: 0, qrLines: 0, qrShrink: 0.2, flow: 0.3, viewDistance: 0 }); setQrText('') }}>
            Add QR
          </button>
        </div>
      </div>
      <div className="small text-muted mb-2">
        SVG: plotter drawings (straight-line paths). PNG: black-and-white line art. Drag items on the mug to move them;
        drag the orange corner to resize.
      </div>

      {items.length > 0 && (
        <div className="list-group list-group-flush mb-2">
          {items.map((it) => (
            <button key={it.id} className={`list-group-item list-group-item-action py-1 small ${it.id === selected ? 'active' : ''}`}
              onClick={() => onSelect(it.id)}>
              {it.kind.toUpperCase()} · {it.name} · {(it.height * it.aspect).toFixed(0)} × {it.height.toFixed(0)} mm
            </button>
          ))}
        </div>
      )}

      {sel && (
        <div className="border rounded p-2 mb-2 small">
          <div className="d-flex align-items-center gap-2 mb-2">
            <input className="form-control form-control-sm" value={sel.name} onChange={(e) => update({ ...sel, name: e.target.value })} />
            <button className="btn btn-sm btn-outline-danger" onClick={() => { save(items.filter((i) => i.id !== sel.id)); onSelect(null) }}>Remove</button>
          </div>
          <div className="d-flex flex-wrap gap-3 mb-2">
            <label>Round the mug {num(round(sel), (v) => update({ ...sel, cx: +(OPPOSITE_HANDLE + mmToDeg(mug, v)).toFixed(2) }))}
              <span className="text-muted">from opposite the handle</span></label>
            <label>Centre height {num(sel.cy, (v) => update({ ...sel, cy: v }))}<span className="text-muted">from the base</span></label>
            <label>Height {num(sel.height, (v) => update({ ...sel, height: Math.max(5, v) }))}
              <span className="text-muted">width {(sel.height * sel.aspect).toFixed(1)} mm</span></label>
          </div>
          {sel.kind === 'svg' && (
            <div className="d-flex flex-wrap gap-3">
              <label>Line spacing {num(sel.spacing ?? 1.6, (v) => update({ ...sel, spacing: v }), 0.1)}
                <span className="text-muted">smaller = more detail</span></label>
              <label>Flow {num(sel.flow ?? 0.26, (v) => update({ ...sel, flow: v }), 0.01, 'µL/mm')}
                <span className="text-muted">≈ {((sel.flow ?? 0.26) * 3.7).toFixed(1)} mm lines</span></label>
            </div>
          )}
          {sel.kind === 'png' && <div className="text-muted">Line widths follow the drawing (0.22–0.45 µL/mm); wide areas are filled.</div>}
          {sel.kind === 'qr' && (
            <div className="d-flex flex-wrap gap-3">
              <label>Text <input className="form-control form-control-sm" value={sel.text} onChange={(e) => update({ ...sel, text: e.target.value })} /></label>
              <label>Error correction
                <select className="form-select form-select-sm" value={sel.qrError} onChange={(e) => update({ ...sel, qrError: e.target.value })}>
                  {['L', 'M', 'Q', 'H'].map((x) => <option key={x}>{x}</option>)}
                </select>
              </label>
              <label>Shrink {num(sel.qrShrink ?? 0.2, (v) => update({ ...sel, qrShrink: v }), 0.05)}<span className="text-muted">allow for spread</span></label>
              <label>Phone distance {num(sel.viewDistance ?? 0, (v) => update({ ...sel, viewDistance: v }), 10)}
                <span className="text-muted">0 = plain; 200 corrects the curve for a phone at 20 cm</span></label>
            </div>
          )}
        </div>
      )}

      {problems.map((p, i) => <div key={i} className="alert alert-warning py-1 small mb-1">{p}</div>)}
      {error && <div className="alert alert-danger py-1 small">{error}</div>}

      <div className="d-flex gap-2 align-items-center mt-2">
        <input className="form-control form-control-sm" style={{ maxWidth: 220 }} value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn btn-primary btn-sm" disabled={!items.length || !!busy} onClick={prepare}>Prepare job</button>
        {busy && <span className="small text-muted">{busy}</span>}
      </div>
      {session.job && (
        <div className="small text-muted mt-2">
          Current job: <strong>{session.job.name}</strong> ({session.job.drawFile}
          {session.job.glaze ? `, ${(session.job.glaze / 1000).toFixed(2)} mL of glaze` : ''}) – its glaze lines show on the mug.
        </div>
      )}
    </div>
  )
}

export default JobStep
