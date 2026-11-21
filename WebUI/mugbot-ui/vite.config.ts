import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'node:path'

// Shared session between the web page and Claude (or any script):
//   GET   /api/session        -> current session JSON
//   PATCH /api/session        -> shallow-merge the JSON body into the session
//   PUT   /api/session        -> replace the session
//   POST  /api/session/event  -> append {type, detail} to session.events (the page logs what the user does)
// Saved to session.json so it survives restarts. See src/types/session.ts for the shape.
const SESSION_FILE = path.resolve(__dirname, 'session.json')
const DEFAULT_DUET = process.env.DUET_HOST || 'http://192.168.86.231'
const MAX_EVENTS = 200

function readSession(): Record<string, unknown> {
  try {
    return JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'))
  } catch {
    return {}
  }
}

function writeSession(s: Record<string, unknown>) {
  fs.writeFileSync(SESSION_FILE, JSON.stringify(s, null, 2))
}

function sessionPlugin(): Plugin {
  return {
    name: 'mugbot-session',
    configureServer(server) {
      server.middlewares.use('/api/session', (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        req.on('end', () => {
          try {
            let session = readSession()
            if (req.url === '/event' && req.method === 'POST') {
              const ev = { t: new Date().toISOString(), ...JSON.parse(body || '{}') }
              const events = [...((session.events as unknown[]) ?? []), ev].slice(-MAX_EVENTS)
              session = { ...session, events }
              writeSession(session)
            } else if (req.method === 'PATCH') {
              session = { ...session, ...JSON.parse(body || '{}'), updated: new Date().toISOString() }
              writeSession(session)
            } else if (req.method === 'PUT') {
              session = { ...JSON.parse(body || '{}'), updated: new Date().toISOString() }
              writeSession(session)
            }
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify(session))
          } catch (e) {
            res.statusCode = 400
            res.end(JSON.stringify({ error: String(e) }))
          }
        })
      })

      // Duet RRF 2.x doesn't send CORS headers, so the browser talks to the Duet through here:
      // /duet/rr_status -> http://<duet>/rr_status. The address comes from session.duetHost, else DUET_HOST.
      server.middlewares.use('/duet', (req, res) => {
        const chunks: Buffer[] = []
        req.on('data', (c: Buffer) => chunks.push(c))
        req.on('end', async () => {
          const host = (readSession().duetHost as string) || DEFAULT_DUET
          try {
            const upstream = await fetch(`${host}${req.url}`, {
              method: req.method,
              body: req.method === 'POST' ? Buffer.concat(chunks) : undefined,
              signal: AbortSignal.timeout(30000),
            })
            res.statusCode = upstream.status
            const type = upstream.headers.get('content-type')
            if (type) res.setHeader('Content-Type', type)
            res.end(Buffer.from(await upstream.arrayBuffer()))
          } catch (e) {
            res.statusCode = 502
            res.end(JSON.stringify({ error: `Duet at ${host} not reachable: ${e}` }))
          }
        })
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), sessionPlugin()],
})
