import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import type { IncomingMessage, ServerResponse } from 'node:http'

// The dev server is the page's back end:
//   GET   /api/session        -> current session JSON
//   PATCH /api/session        -> shallow-merge the JSON body into the session
//   PUT   /api/session        -> replace the session
//   POST  /api/session/event  -> append {type, detail} to session.events (the page logs what the user does)
//   POST  /api/upload?name=   -> save artwork (SVG/PNG) to ../DesignsAndMedia/Drawings/uploads; returns its shape
//   GET   /api/files/<name>   -> serve uploaded artwork (SVGs cropped to their drawing)
//   POST  /api/generate       -> run the Python generators for a design, combine, upload to the Duet
//   /duet/*                   -> forwarded to the Duet (RRF 2.x sends no CORS headers)
// The session is saved to session.json so it survives restarts. See src/types/session.ts for the shape.
const ROOT = path.resolve(__dirname, '../..')
const SESSION_FILE = path.resolve(__dirname, 'session.json')
const DRAWINGS = path.resolve(ROOT, '..', 'DesignsAndMedia', 'Drawings')
const UPLOADS = path.join(DRAWINGS, 'uploads')
const JOBS = path.join(DRAWINGS, 'jobs')
const GENERATORS = path.join(ROOT, 'Software', 'QR')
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

const duetHost = () => (readSession().duetHost as string) || DEFAULT_DUET

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
  })
}

function json(res: ServerResponse, body: unknown, status = 200) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(body))
}

const safeName = (n: string) => path.basename(n).replace(/[^\w.\- ]/g, '_')

// Bounding box of the straight-line paths in a plotter SVG
function svgBounds(text: string) {
  const nums = [...text.matchAll(/\sd="([^"]*)"/g)].flatMap((m) =>
    [...m[1].matchAll(/(-?[\d.]+)[ ,](-?[\d.]+)/g)].map((p) => [parseFloat(p[1]), parseFloat(p[2])]))
  if (!nums.length) return null
  const xs = nums.map((p) => p[0]), ys = nums.map((p) => p[1])
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }
}

function run(script: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('python', [script, ...args], { cwd: GENERATORS, timeout: 120000 }, (err, stdout, stderr) =>
      err ? reject(new Error(`${script}: ${stderr || err.message}`)) : resolve(stdout))
  })
}

async function uploadToDuet(sdPath: string, content: string) {
  const host = duetHost()
  await fetch(`${host}/rr_connect?password=`, { signal: AbortSignal.timeout(10000) })
  const r = await fetch(`${host}/rr_upload?name=${encodeURIComponent(sdPath)}`,
    { method: 'POST', body: content, signal: AbortSignal.timeout(60000) })
  const j = (await r.json()) as { err: number }
  if (j.err !== 0) throw new Error(`Duet rejected the upload of ${sdPath}`)
}

interface Item {
  id: string; kind: 'qr' | 'svg' | 'png'; name: string; file?: string; text?: string
  cx: number; cy: number; height: number
  spacing?: number; flow?: number; qrError?: string; qrVersion?: number; qrLines?: number; qrShrink?: number; viewDistance?: number
}

// Generate each design item with its generator, then join them into one drawing job
async function generate(body: { name: string; items: Item[]; diameter: number; parkY: number }) {
  const out = path.join(JOBS, 'ui')
  fs.mkdirSync(out, { recursive: true })
  const base = safeName(body.name).replace(/ /g, '_') || 'design'
  const parts: { lines: string[]; head: string[] }[] = []
  for (const [i, it] of body.items.entries()) {
    const nm = `${base}-${i + 1}`
    const common = ['--name', nm, '--diameter', String(body.diameter), `--cx=${it.cx}`, '--cy', String(it.cy)]
    if (it.kind === 'qr') {
      await run('qr_mug_gcode.py', [it.text ?? '', out, ...common, '--version', String(it.qrVersion ?? 0),
        '--error', it.qrError ?? 'M', '--size', String(it.height), '--lines', String(it.qrLines ?? 0),
        '--shrink', String(it.qrShrink ?? 0.2), '--flow', String(it.flow ?? 0.3), '--kick', '0.15', '--suck', '0.15',
        '--min-hrun', '1', '--view-distance', String(it.viewDistance ?? 0)])
    } else if (it.kind === 'svg') {
      await run('svg_mug_gcode.py', [path.join(UPLOADS, safeName(it.file!)), out, ...common, '--height', String(it.height),
        '--spacing', String(it.spacing ?? 1.6), '--flow', String(it.flow ?? 0.26)])
    } else {
      await run('img_mug_gcode.py', [path.join(UPLOADS, safeName(it.file!)), out, ...common, '--height', String(it.height)])
    }
    const text = fs.readFileSync(path.join(out, `${nm}-B-draw.gcode`), 'utf8').split('\n')
    const head = text.filter((l) => l.startsWith(';'))
    const m83 = text.indexOf('M83')
    const end = text.lastIndexOf('G1 Z20 F1200')
    parts.push({ head, lines: text.slice(m83 + 1, end) })
  }
  const glaze = parts.reduce((s, p) => s + parseFloat(p.head.join(' ').match(/([\d.]+)uL of glaze/)?.[1] ?? '0'), 0)
  const head = [`; ${body.name}: ${body.items.length} item(s) from the MugBot web UI, about ${glaze.toFixed(0)}uL of glaze`,
    ...parts.flatMap((p) => p.head)]
  const draw = [...head, 'G90', 'M83', ...parts.flatMap((p, i) => (i ? ['G1 Z5 F1200', ...p.lines] : p.lines)),
    'G1 Z20 F1200', `G1 Y${body.parkY} F1500`, ''].join('\n')
  const file = `${base}-B-draw.gcode`
  fs.writeFileSync(path.join(JOBS, file), draw)
  await uploadToDuet(`0:/gcodes/${file}`, draw)
  return { drawFile: `0:/gcodes/${file}`, glaze, summary: head }
}

function sessionPlugin(): Plugin {
  return {
    name: 'mugbot-session',
    configureServer(server) {
      server.middlewares.use('/api/session', async (req, res) => {
        const body = (await readBody(req)).toString()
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
          json(res, session)
        } catch (e) {
          json(res, { error: String(e) }, 400)
        }
      })

      server.middlewares.use('/api/upload', async (req, res) => {
        try {
          const name = safeName(new URL(req.url ?? '', 'http://x').searchParams.get('name') ?? 'upload')
          const data = await readBody(req)
          let aspect = 1
          if (/\.png$/i.test(name)) {
            aspect = data.readUInt32BE(16) / data.readUInt32BE(20) // IHDR width / height
          } else if (/\.svg$/i.test(name)) {
            const b = svgBounds(data.toString())
            if (!b) throw new Error('No straight-line paths found - export the SVG from a plotter tool')
            aspect = (b.x1 - b.x0) / (b.y1 - b.y0)
          } else {
            throw new Error('Only .svg (plotter paths) and .png (black and white) are supported')
          }
          fs.mkdirSync(UPLOADS, { recursive: true })
          fs.writeFileSync(path.join(UPLOADS, name), data)
          json(res, { file: name, aspect })
        } catch (e) {
          json(res, { error: String(e) }, 400)
        }
      })

      server.middlewares.use('/api/files', (req, res) => {
        const name = safeName(decodeURIComponent((req.url ?? '').slice(1)))
        const file = path.join(UPLOADS, name)
        if (!fs.existsSync(file)) return json(res, { error: 'not found' }, 404)
        if (/\.svg$/i.test(name)) {
          // Crop to the drawing so the preview lines up with what the generator draws
          const text = fs.readFileSync(file, 'utf8')
          const b = svgBounds(text)
          const cropped = b ? text.replace(/viewBox="[^"]*"/, `viewBox="${b.x0} ${b.y0} ${b.x1 - b.x0} ${b.y1 - b.y0}"`)
            .replace(/(<svg[^>]*?)\swidth="[^"]*"/, '$1').replace(/(<svg[^>]*?)\sheight="[^"]*"/, '$1') : text
          res.setHeader('Content-Type', 'image/svg+xml')
          return res.end(cropped.replace(/<svg/, '<svg preserveAspectRatio="none"'))
        }
        res.setHeader('Content-Type', 'image/png')
        res.end(fs.readFileSync(file))
      })

      server.middlewares.use('/api/generate', async (req, res) => {
        try {
          json(res, await generate(JSON.parse((await readBody(req)).toString())))
        } catch (e) {
          json(res, { error: e instanceof Error ? e.message : String(e) }, 400)
        }
      })

      server.middlewares.use('/duet', async (req, res) => {
        const body = await readBody(req)
        const host = duetHost()
        try {
          const upstream = await fetch(`${host}${req.url}`, {
            method: req.method,
            body: req.method === 'POST' ? body : undefined,
            signal: AbortSignal.timeout(30000),
          })
          res.statusCode = upstream.status
          const type = upstream.headers.get('content-type')
          if (type) res.setHeader('Content-Type', type)
          res.end(Buffer.from(await upstream.arrayBuffer()))
        } catch (e) {
          json(res, { error: `Duet at ${host} not reachable: ${e}` }, 502)
        }
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), sessionPlugin()],
})
