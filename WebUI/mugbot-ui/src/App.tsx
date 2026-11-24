import { useEffect, useMemo, useRef, useState } from 'react'
import './App.css'
import { useDuet } from './utils/useDuet'
import { pausedVertex, useJobFile, vertices } from './utils/gcode'
import { DEFAULT_PROFILE, itemArea, mmPerDeg } from './utils/mug'
import { fetchSession, logEvent, patchSession, type DesignItem, type Session } from './types/session'
import StatusBar from './components/StatusBar'
import MugStep from './components/MugStep'
import SetupStep from './components/SetupStep'
import JobStep from './components/JobStep'
import PrintStep from './components/PrintStep'
import type { RangeSel } from './components/RangePanel'
import MugView from './components/MugView'

type StepId = 'mug' | 'setup' | 'job' | 'print'

function App() {
  const duet = useDuet()
  const [session, setSession] = useState<Session>({})
  const [step, setStep] = useState<StepId>(() => (localStorage.getItem('mugbot.step') as StepId) || 'setup')
  const [selected, setSelected] = useState<string | null>(null)
  const [design, setDesign] = useState<DesignItem[]>([])
  const [rangeSel, setRangeSel] = useState<RangeSel | null>(null)
  const lastEdit = useRef(0)
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined)

  // The shared session (mug, set-up, design, job, messages from Claude) is polled from the dev server
  useEffect(() => {
    let stop = false
    const poll = async () => {
      try {
        const s = await fetchSession()
        setSession(s)
        if (Date.now() - lastEdit.current > 2000) setDesign(s.design ?? []) // don't fight an edit in progress
      } catch { /* dev server restarting */ }
      if (!stop) setTimeout(poll, 1000)
    }
    poll()
    return () => { stop = true }
  }, [])

  useEffect(() => { try { localStorage.setItem('mugbot.step', step) } catch { /* private window */ } }, [step])

  const editDesign = (next: DesignItem[]) => {
    lastEdit.current = Date.now()
    setDesign(next)
    clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => patchSession({ design: next }), 400)
  }

  // A board reset (emergency stop, power cut) loses the positions, so the set-up has to be redone.
  // The board's uptime gives the time it started; if that moves, it was reset.
  const status = duet.status
  useEffect(() => {
    if (!status || !session.updated) return
    const boot = Date.now() - status.uptime * 1000
    const known = session.setup?.boot
    if (known === undefined) {
      patchSession({ setup: { ...session.setup, boot } })
    } else if (Math.abs(boot - known) > 60000) {
      patchSession({ setup: { boot }, limitsOff: false, message: 'The MugBot was reset (emergency stop or power cut), so the mug positions are lost. Do the set-up (step 2) again.' })
      logEvent('board reset detected – set-up cleared')
    }
  }, [status?.uptime, session.updated]) // eslint-disable-line react-hooks/exhaustive-deps

  const mug = session.mug ?? session.profiles?.[0] ?? DEFAULT_PROFILE
  const setup = session.setup ?? {}
  const { job: parsed, error: loadError } = useJobFile(session.job?.drawFile, mug.diameter, session.job?.rev)

  // Part of the job between ◆ and ■: fresh for each pause (starting at the pause point) or each job when idle
  const vs = useMemo(() => (parsed ? vertices(parsed, mug.diameter) : []), [parsed, mug.diameter])
  const paused = duet.status?.status === 'S'
  const pausedAt = paused && vs.length ? pausedVertex(vs, duet.status!.filePosition) : 0
  const rangeKey = paused ? `p${duet.status!.filePosition}` : `i${session.job?.drawFile}`
  const range = rangeSel?.key === rangeKey && rangeSel.a < vs.length && rangeSel.b < vs.length
    ? rangeSel
    : paused
      ? { key: rangeKey, a: Math.max(0, pausedAt - 1), b: pausedAt, active: 'a' as const }
      : { key: rangeKey, a: 0, b: Math.max(0, vs.length - 1), active: 'a' as const }
  const setRange = (r: { a: number; b: number; active: 'a' | 'b' }) => setRangeSel({ ...r, key: rangeKey })
  const showRange = step === 'print' && vs.length > 1 && (paused || rangeSel?.key === rangeKey)
  const rangeView = showRange ? {
    a: vs[range.a], b: vs[range.b], active: range.active,
    lines: vs.slice(range.a, range.b + 1).reduce<[number, number][][]>((ls, v, k, arr) => {
      if (k === 0 || v.s !== arr[k - 1].s) ls.push([])
      ls[ls.length - 1].push([v.x, v.y])
      return ls
    }, []),
  } : null
  // Clicking the mug moves the active marker to the nearest point of the job
  const pick = (x: number, y: number) => {
    const k = mmPerDeg(mug)
    let best = 0, bestD = Infinity
    vs.forEach((v, i) => {
      const ok = range.active === 'a' ? v.from >= 0 : v.end >= 0
      const d = Math.hypot((v.x - x) * k, v.y - y)
      if (ok && d < bestD) { best = i; bestD = d }
    })
    if (bestD < 8) setRange({ ...range, [range.active]: best })
  }
  const setupDone = ['xZero', 'yRef', 'probeOk', 'scan', 'nozzle'].filter((k) => (setup as Record<string, unknown>)[k]).length
  const jobArea = session.job?.bounds ?? parsed?.bounds
    ?? (design.length ? design.map((d) => itemArea(mug, d)).reduce((a, b) => ({
      x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1), y0: Math.min(a.y0, b.y0), y1: Math.max(a.y1, b.y1) })) : null)

  const steps: { id: StepId; label: string; state: string }[] = [
    { id: 'mug', label: '1 Mug', state: mug.name },
    { id: 'setup', label: '2 Set up', state: `${setupDone}/5` },
    { id: 'job', label: '3 Job', state: session.job?.name ?? 'none' },
    { id: 'print', label: '4 Print', state: duet.status?.status === 'P' ? 'printing' : '' },
  ]

  return (
    <div className="app">
      <StatusBar status={duet.status} error={duet.error} host={session.duetHost} send={duet.send} limitsOff={session.limitsOff} />
      {session.message && (
        <div className="alert alert-primary rounded-0 py-2 small mb-0 d-flex" style={{ whiteSpace: 'pre-wrap' }}>
          <div className="flex-grow-1">{session.message}</div>
          <button className="btn-close btn-sm" onClick={() => patchSession({ message: '' })} title="Dismiss" />
        </div>
      )}
      <nav className="step-tabs d-flex">
        {steps.map((s) => (
          <button key={s.id} className={`step-tab ${step === s.id ? 'active' : ''}`} onClick={() => setStep(s.id)}>
            <span className="fw-semibold">{s.label}</span>
            {s.state && <span className="small text-muted ms-2">{s.state}</span>}
          </button>
        ))}
      </nav>

      <div className="container-fluid py-3">
        <div className="row g-3">
          <div className="col-lg-5">
            <div className="card"><div className="card-body">
              {step === 'mug' && <MugStep key={mug.name} session={session} send={duet.send} />}
              {step === 'setup' && <SetupStep session={session} status={duet.status} send={duet.send} mug={mug} jobArea={jobArea} />}
              {step === 'job' && <JobStep session={session} mug={mug} items={design} onItems={editDesign} selected={selected} onSelect={setSelected} />}
              {step === 'print' && <PrintStep session={session} status={duet.status} send={duet.send} mug={mug} parsed={parsed} loadError={loadError}
                vs={vs} range={range} setRange={setRange} pausedAt={pausedAt} />}
            </div></div>
          </div>
          <div className="col-lg-7">
            <div className="card"><div className="card-body p-2">
              <MugView mug={mug} scanArea={setup.scan?.area} printed={session.printed}
                strokes={parsed?.strokes} start={step === 'print' ? parsed?.start ?? null : null} nozzle={duet.status?.xyz}
                range={rangeView} onPick={showRange ? pick : undefined}
                items={step === 'job' ? design : undefined} selected={selected} onSelect={setSelected}
                onItemChange={step === 'job' ? (it) => editDesign(design.map((d) => (d.id === it.id ? it : d))) : undefined} />
              <div className="small text-muted px-1">
                Unrolled mug, cut at the handle (pink). Up = towards the rim. Blue = scanned area, grey = already printed,
                black = the job's glaze lines at their real width{step === 'job' && ', outlines = design items (drag to move)'}, red dot = nozzle.
              </div>
            </div></div>
          </div>
        </div>
      </div>
    </div>
  )
}

export default App
