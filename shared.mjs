export const WIDTH = 1536, HEIGHT = 864, TILE = 16, SAMPLES = 256
export const COLS = WIDTH/TILE, COUNT = COLS*HEIGHT/TILE
export const COMPONENTS = TILE*TILE*3
// Batch uniform has a 3 × vec4 header followed by one RGBA8 patch.
export const PATCH = 20, BATCH_WORDS = 12+PATCH*PATCH
export const QUANT = 4096
export function tone(x) {
  const y = x*1.07
  return Math.round(255*Math.pow(Math.min(1,(y*(2.51*y+.03))/(y*(2.43*y+.59)+.14)),1/2.2))
}
