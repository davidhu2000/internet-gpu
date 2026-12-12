export const WIDTH = 1536, HEIGHT = 864, TILE = 16, SAMPLES = 256
export const COLS = WIDTH/TILE, COUNT = COLS*HEIGHT/TILE
export const COMPONENTS = TILE*TILE*3
export const QUANT = 4096
export function tone(x) {
  const y = x*1.07
  return Math.round(255*Math.pow(Math.min(1,(y*(2.51*y+.03))/(y*(2.43*y+.59)+.14)),1/2.2))
}
