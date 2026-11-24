// Mug geometry and machine limits.
//
// Machine axes (Duet/sys/config.g): X = mug rotation in degrees, X0 = handle pointing straight down;
// Y = mm from the mug base; Z = 0 with the nozzle on the surface (surface map active).
// The nozzle sits at about 1 o'clock looking at the base of the mug, which puts the handle under it
// at X = HANDLE_UNDER_TOOL. Everything else follows from the mug's size.

export const HANDLE_UNDER_TOOL = 152.5 // degrees: centre of the zone the handle would hit
export const MACHINE_Y_MAX = 85 // mm: top of the Y travel set in config.g
export const NOZZLE_OFFSET = 10.19 // mm the nozzle is longer than the probe (macro G92 Z-5.19 at probe +5)

export interface MugProfile {
  name: string
  diameter: number // mm
  height: number // mm
  handleClearance: number // mm round the mug kept clear either side of the handle, in total
  baseMargin: number // mm
  rimMargin: number // mm
}

export const DEFAULT_PROFILE: MugProfile = {
  name: 'Standard 82 mm',
  diameter: 82,
  height: 100,
  handleClearance: 75,
  baseMargin: 5,
  rimMargin: 10,
}

export interface Limits { xMin: number; xMax: number; yMin: number; yMax: number }

export const mmPerDeg = (m: MugProfile) => (Math.PI * m.diameter) / 360
export const degToMm = (m: MugProfile, deg: number) => deg * mmPerDeg(m)
export const mmToDeg = (m: MugProfile, mm: number) => mm / mmPerDeg(m)

// Opposite the handle: the natural centre of the printable area
export const OPPOSITE_HANDLE = HANDLE_UNDER_TOOL - 180

export function limits(m: MugProfile): Limits {
  const half = mmToDeg(m, m.handleClearance) / 2
  return {
    xMin: +(HANDLE_UNDER_TOOL - 360 + half).toFixed(1),
    xMax: +(HANDLE_UNDER_TOOL - half).toFixed(1),
    yMin: m.baseMargin,
    yMax: Math.min(m.height - m.rimMargin, MACHINE_Y_MAX),
  }
}

// G-code that sets the machine's soft limits for this mug
// G-code that sets the machine's soft limits for this mug. Until Y has been referenced to the mug (set-up
// step b) the Y position means nothing, so Y is left unrestricted (yKnown = false).
export function limitsGCode(m: MugProfile, yKnown = true): string {
  const l = limits(m)
  const y0 = yKnown ? l.yMin : -200, y1 = yKnown ? l.yMax : 200
  return `M208 X${l.xMin} Y${y0} S1\nM208 X${l.xMax} Y${y1} S0\nM564 S1 H0`
}

export const LIMITS_OFF = 'M564 S0'

export interface Area { x0: number; x1: number; y0: number; y1: number } // degrees, mm

// Probe the surface over `area` only, so nothing outside it is touched. Mirrors macro 2: the map is made
// in the probe's own frame (G31 Z0), then converted to nozzle terms at the reference point.
export function scanMacro(area: Area): string {
  const nx = Math.max(2, Math.ceil((area.x1 - area.x0) / 30) + 1)
  const ny = Math.max(2, Math.ceil((area.y1 - area.y0) / 17.5) + 1)
  const sx = (area.x1 - area.x0) / (nx - 1)
  const sy = (area.y1 - area.y0) / (ny - 1)
  const rx = ((area.x0 + area.x1) / 2).toFixed(1)
  const ry = ((area.y0 + area.y1) / 2).toFixed(1)
  return [
    `; Surface scan of X${area.x0.toFixed(1)}..${area.x1.toFixed(1)} Y${area.y0.toFixed(1)}..${area.y1.toFixed(1)}, written by the web UI`,
    'M561',
    `M557 X${area.x0.toFixed(1)}:${area.x1.toFixed(1)} Y${area.y0.toFixed(1)}:${area.y1.toFixed(1)} S${sx.toFixed(2)}:${sy.toFixed(2)}`,
    'G31 P500 X0 Y0 Z0',
    'G91', 'G1 Z5 F600', 'G90',
    `G1 X${rx} Y${ry} F1800`,
    'G30',
    'G1 Z5 F600',
    'G29',
    'G1 Z5 F600',
    `G1 X${rx} Y${ry} F1800`,
    'M400',
    `G92 Z${(-(NOZZLE_OFFSET - 5)).toFixed(2)}`,
    'G1 Z20 F1200',
    `G1 Y${MACHINE_Y_MAX} F1500`,
    'M117 "Mug mapped. Swap probe for nozzle."',
  ].join('\n') + '\n'
}

// Grow an area by `marginMm` all round and keep it inside the limits
export function padArea(m: MugProfile, a: Area, marginMm: number): Area {
  const l = limits(m)
  const dx = mmToDeg(m, marginMm)
  return {
    x0: Math.max(l.xMin, a.x0 - dx), x1: Math.min(l.xMax, a.x1 + dx),
    y0: Math.max(10, l.yMin, a.y0 - marginMm), y1: Math.min(l.yMax, a.y1 + marginMm),
  }
}

export const contains = (outer: Area, inner: Area) =>
  inner.x0 >= outer.x0 - 0.01 && inner.x1 <= outer.x1 + 0.01 && inner.y0 >= outer.y0 - 0.01 && inner.y1 <= outer.y1 + 0.01

// Area a design item covers before any pre-distortion (degrees, mm)
export function itemArea(m: MugProfile, it: { cx: number; cy: number; height: number; aspect: number }): Area {
  const hw = mmToDeg(m, (it.height * it.aspect) / 2)
  return { x0: it.cx - hw, x1: it.cx + hw, y0: it.cy - it.height / 2, y1: it.cy + it.height / 2 }
}
