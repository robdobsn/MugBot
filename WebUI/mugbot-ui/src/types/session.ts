// Shared session held by the Vite dev server (see vite.config.ts). The page and Claude both read and
// write it: Claude sets jobs and messages with curl; the page saves the mug, set-up state and design,
// and appends events describing what the user did.
import type { Area, MugProfile } from '../utils/mug'

export interface SessionJob {
  name: string
  description?: string
  drawFile: string // SD path of the drawing G-code, e.g. 0:/gcodes/joe70-B-draw.gcode
  zDraw?: number // Z the drawing runs at (default 0 = nozzle on the surface)
  purgeAmount?: number // uL pushed by each press of Purge (default 3)
  touchGap?: number // nozzle-to-surface gap when drawing, set by touching off (default 0.3 mm)
  start?: { x: number; y: number } // first drawing point; parsed from the file if missing
  bounds?: Area // area the job draws over; parsed from the file if missing
  glaze?: number // uL
  rev?: number // set when the file is (re)written, so the page reloads a regenerated job with the same name
  notes?: string[]
}

export interface SessionEvent {
  t: string
  type: string
  detail?: unknown
}

// Set-up steps for the mug currently on the machine. Each holds when it was done; redoing a step
// clears the ones after it, and a board reset clears them all.
export interface SetupState {
  boot?: number // ms timestamp the board started, from its uptime; a change means it was reset
  xZero?: string
  yRef?: string
  probeOk?: string
  scan?: { t: string; area: Area }
  nozzle?: string
}

export interface PrintedItem { name: string; bounds: Area; t: string }

export interface DesignItem {
  id: string
  kind: 'qr' | 'svg' | 'png'
  name: string
  file?: string // uploaded file name (svg/png)
  text?: string // QR contents
  aspect: number // width / height of the artwork
  cx: number // centre X, degrees
  cy: number // centre Y, mm
  height: number // mm
  // generator settings
  spacing?: number // svg: minimum line spacing mm
  flow?: number // uL/mm
  qrError?: string
  qrVersion?: number // 0 = smallest that fits
  qrLines?: number
  qrShrink?: number
  viewDistance?: number // mm, 0 = plain wrap
}

export interface Session {
  duetHost?: string
  message?: string // note from Claude to the user
  profiles?: MugProfile[]
  mug?: MugProfile // profile of the mug on the machine
  setup?: SetupState
  limitsOff?: boolean // soft limits switched off from the status bar (M564 S0)
  printed?: PrintedItem[] // artwork already on this mug
  design?: DesignItem[]
  job?: SessionJob
  events?: SessionEvent[]
  updated?: string
}

export async function fetchSession(): Promise<Session> {
  const res = await fetch('/api/session')
  return res.json()
}

// Shallow-merge fields into the session (nested objects are replaced whole)
export async function patchSession(fields: Partial<Session>): Promise<Session> {
  const res = await fetch('/api/session', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields),
  })
  return res.json()
}

export async function logEvent(type: string, detail?: unknown): Promise<void> {
  try {
    await fetch('/api/session/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, detail }),
    })
  } catch {
    // Logging is best effort
  }
}
