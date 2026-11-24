// Minimal client for the Duet RRF 2.x HTTP API (rr_* endpoints), via the Vite /duet proxy

const BASE = '/duet'

export interface DuetStatus {
  status: string // I=idle, P=printing, B=busy, S=paused, ...
  xyz: number[]
  extr: number[]
  message?: string
  fractionPrinted: number // 0-1 while printing from SD
  babystep: number // Z babystep offset in mm (M290)
  probeValue: number // Z probe reading: 0 = not triggered, 1000 = triggered (P5 digital probe)
  uptime: number // seconds since the board started
  speedFactor: number // % (M220)
  flowFactor: number // % (M221)
  filePosition: number // byte offset in the job file; while paused, the first line not yet run
}

async function get(path: string): Promise<Response> {
  const res = await fetch(`${BASE}${path}`)
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`)
  return res
}

export async function connect(): Promise<void> {
  const res = await get('/rr_connect?password=')
  const json = await res.json()
  if (json.err !== 0) throw new Error(`rr_connect failed (err ${json.err})`)
}

export async function getStatus(): Promise<DuetStatus> {
  const json = await (await get('/rr_status?type=3')).json()
  return {
    status: json.status,
    xyz: json.coords.xyz,
    extr: json.coords.extr,
    message: json.output?.message,
    fractionPrinted: json.fractionPrinted ?? 0,
    babystep: json.params?.babystep ?? 0,
    probeValue: json.sensors?.probeValue ?? -1,
    uptime: json.time ?? 0,
    speedFactor: json.params?.speedFactor ?? 100,
    flowFactor: json.params?.extrFactors?.[0] ?? 100,
    filePosition: json.filePosition ?? 0,
  }
}

// Several commands can be sent at once separated by newlines
export async function sendGCode(gcode: string): Promise<void> {
  await get(`/rr_gcode?gcode=${encodeURIComponent(gcode)}`)
}

export async function getReply(): Promise<string> {
  return (await get('/rr_reply')).text()
}

// Send M114 and pull the height-map correction out of the reply
export async function getBedComp(): Promise<number | null> {
  await sendGCode('M114')
  await new Promise((r) => setTimeout(r, 300))
  const reply = await getReply()
  const m = reply.match(/Bed comp (-?[\d.]+)/)
  return m ? parseFloat(m[1]) : null
}

export async function downloadFile(path: string): Promise<string> {
  return (await get(`/rr_download?name=${encodeURIComponent(path)}`)).text()
}

// Upload a file to the SD card (RRF expects the raw file as the body)
export async function uploadFile(path: string, content: string): Promise<void> {
  await connect() // RRF only accepts uploads straight after rr_connect
  const res = await fetch(`${BASE}/rr_upload?name=${encodeURIComponent(path)}`, { method: 'POST', body: content })
  const json = await res.json()
  if (json.err !== 0) throw new Error(`Upload of ${path} failed (err ${json.err})`)
}
