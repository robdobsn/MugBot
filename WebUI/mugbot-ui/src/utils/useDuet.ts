import { useCallback, useEffect, useRef, useState } from 'react'
import { connect, getStatus, sendGCode, type DuetStatus } from './duet'
import { logEvent } from '../types/session'

// Polls the Duet once a second (which also keeps the HTTP session alive) and provides send()
export function useDuet() {
  const [status, setStatus] = useState<DuetStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const connected = useRef(false)

  useEffect(() => {
    let stop = false
    const poll = async () => {
      try {
        if (!connected.current) {
          await connect()
          connected.current = true
        }
        setStatus(await getStatus())
        setError(null)
      } catch (e) {
        connected.current = false
        setError(e instanceof Error ? e.message : String(e))
      }
      if (!stop) setTimeout(poll, 1000)
    }
    poll()
    return () => { stop = true }
  }, [])

  // Send G-code and log it to the shared session so Claude can see what happened
  const send = useCallback(async (gcode: string, label?: string) => {
    try {
      await sendGCode(gcode)
      logEvent(label ?? 'gcode', { gcode })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [])

  return { status, error, send }
}
