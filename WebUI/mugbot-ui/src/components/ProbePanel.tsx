import { useEffect, useState } from 'react'
import { type DuetStatus } from '../utils/duet'
import { logEvent } from '../types/session'

// The Voltera probe connects through pogo pins that don't always make contact, so before a scan
// the probe has to be seen reading "open" in free air, "triggered" when its tip is pressed, then
// "open" again. Only then does the scan button work.

const SCAN_MACRO = '0:/macros/2 - Probe mug (probe fitted)'
const SIDE2_MACRO = '0:/macros/4 - Probe side 2 only (probe fitted)'
const TRIGGERED = 500 // probeValue is 0 (open) or 1000 (triggered) for a P5 digital probe

type Step = 'idle' | 'wantOpen' | 'wantPress' | 'wantRelease' | 'passed' | 'failed'

const PROMPTS: Record<Step, string> = {
  idle: 'Fit the probe, then start the check.',
  wantOpen: 'Leave the probe tip free…',
  wantPress: 'Now press the probe tip in gently and hold it for 2 seconds.',
  wantRelease: 'Good – now let go of the tip.',
  passed: 'Probe connected and working.',
  failed: 'The probe reads triggered with nothing touching it. Reseat it on the pogo pins and check again.',
}

interface ProbePanelProps {
  status: DuetStatus | null
  send: (gcode: string, label?: string) => Promise<void>
}

function ProbePanel({ status, send }: ProbePanelProps) {
  const [step, setStep] = useState<Step>('idle')
  const value = status?.probeValue ?? -1
  const triggered = value >= TRIGGERED

  // Walk through the check as the polled reading changes
  useEffect(() => {
    if (value < 0) return
    if (step === 'wantOpen') setStep(triggered ? 'failed' : 'wantPress')
    else if (step === 'wantPress' && triggered) setStep('wantRelease')
    else if (step === 'wantRelease' && !triggered) {
      setStep('passed')
      logEvent('probe check passed')
    }
  }, [value, step, triggered])

  // A reading that goes triggered on its own after the check means the contact has gone again
  useEffect(() => {
    if (step === 'passed' && triggered && status?.status === 'I') {
      setStep('failed')
      logEvent('probe check failed', { probeValue: value })
    }
  }, [step, triggered, status?.status, value])

  const idle = status?.status === 'I'

  return (
    <div>
      <div className="d-flex align-items-center gap-2 mb-2">
        <span>Probe reading:</span>
        {value < 0
          ? <span className="badge bg-secondary">unknown</span>
          : <span className={`badge ${triggered ? 'bg-danger' : 'bg-success'}`}>
              {triggered ? 'TRIGGERED' : 'open'} ({value})
            </span>}
      </div>
      <div className={`small mb-2 ${step === 'failed' ? 'text-danger' : step === 'passed' ? 'text-success' : ''}`}>
        {PROMPTS[step]}
      </div>
      <div className="small text-muted mb-2">
        The reading only proves the wiring when it changes: "open" alone can also mean a bad contact.
      </div>
      <div className="d-flex flex-wrap gap-1">
        <button className="btn btn-sm btn-outline-primary" onClick={() => { setStep('wantOpen'); logEvent('probe check started') }}>
          {step === 'idle' ? 'Check probe' : 'Check again'}
        </button>
        <button className="btn btn-sm btn-primary" disabled={step !== 'passed' || !idle}
          onClick={() => { send(`M98 P"${SCAN_MACRO}"`, 'surface scan'); setStep('idle') }}
          title="Probes the mug at X0 Y45, maps 45 points, then parks at Z20 Y85">
          Scan mug surface
        </button>
        <button className="btn btn-sm btn-outline-primary" disabled={step !== 'passed' || !idle}
          onClick={() => { send(`M98 P"${SIDE2_MACRO}"`, 'surface scan side 2'); setStep('idle') }}
          title="Probes only X -150 to -30 (reference X-100 Y45), so artwork on side 1 is not touched">
          Scan side 2 only
        </button>
      </div>
      <div className="small text-muted mt-2">
        Use "Scan side 2 only" when side 1 (X −4 to 94) already has glaze on it.
      </div>
    </div>
  )
}

export default ProbePanel
