// Shared session held by the Vite dev server (see vite.config.ts). Claude sets the job and message
// with curl; the page shows them, drives the machine and appends events describing what the user did.

export interface SessionJob {
  name: string
  description?: string
  drawFile: string // SD path of the drawing G-code, e.g. 0:/gcodes/joe70-B-draw.gcode
  zDraw?: number // Z the drawing runs at (default 0 = nozzle on the surface)
  purgeAmount?: number // uL pushed by each press of Purge (default 3)
  touchGap?: number // nozzle-to-surface gap when drawing, set by touching off (default 0.3 mm)
  start?: { x: number; y: number } // first drawing point; parsed from the file if missing
  notes?: string[]
}

export interface SessionEvent {
  t: string
  type: string
  detail?: unknown
}

export interface Session {
  duetHost?: string
  message?: string // note from Claude to the user
  job?: SessionJob
  events?: SessionEvent[]
  updated?: string
}

export async function fetchSession(): Promise<Session> {
  const res = await fetch('/api/session')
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
