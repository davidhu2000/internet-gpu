import { BATCH_WORDS, COLS, COMPONENTS, HEIGHT, QUANT, SAMPLES, TILE, WIDTH } from '../shared.mjs'
import { makeTracer } from './kernel.mjs'
import wgsl from './render.wgsl?raw'
import glsl from './render.glsl?raw'

type Trace = (batch:Uint32Array) => Promise<Float32Array>
let run: Trace
let backend: string

// Offscreen fragment fallback. readPixels starts at the origin, so the first row
// maps to the first row in the tile just like the compute shader's dispatch.
function webGL(): Trace {
  const gl = new OffscreenCanvas(TILE,TILE).getContext('webgl2')
  if (!gl || !gl.getExtension('EXT_color_buffer_float')) throw Error('No compatible graphics adapter')
  const program = gl.createProgram()!
  for (const [type,source] of [
    [gl.VERTEX_SHADER, `#version 300 es
    void main() {
      vec2 v = vec2(float((gl_VertexID << 1) & 2),float(gl_VertexID & 2));
      gl_Position = vec4(v * 2.0 - 1.0,0.0,1.0);
    }`],
    [gl.FRAGMENT_SHADER,glsl]
  ] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader,source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader)!)
    gl.attachShader(program,shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program)!)
  gl.useProgram(program)
  gl.bindFramebuffer(gl.FRAMEBUFFER,gl.createFramebuffer())
  const target = gl.createRenderbuffer()
  gl.bindRenderbuffer(gl.RENDERBUFFER,target)
  gl.renderbufferStorage(gl.RENDERBUFFER,gl.RGBA32F,TILE,TILE)
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.RENDERBUFFER,target)
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE) throw Error('Missing float framebuffer')
  gl.bindBufferBase(gl.UNIFORM_BUFFER,0,gl.createBuffer())
  gl.uniformBlockBinding(program,0,0)
  return async batch => {
    gl.bufferData(gl.UNIFORM_BUFFER,batch,gl.DYNAMIC_DRAW)
    gl.drawArrays(gl.TRIANGLES,0,3)
    const pixels = new Float32Array(TILE*TILE*4)
    gl.readPixels(0,0,TILE,TILE,gl.RGBA,gl.FLOAT,pixels)
    if (gl.isContextLost() || gl.getError()!==gl.NO_ERROR) throw Error('WebGL read failed')
    return pixels
  }
}

async function initialize() {
  try {
    const adapter = await navigator.gpu?.requestAdapter()
    if (adapter) {
      const device = await adapter.requestDevice()
      run = await makeTracer(device,wgsl,TILE*TILE)
      backend = 'WebGPU'
      return
    }
  } catch (error) { console.warn(error) }
  run = webGL()
  backend = 'WebGL 2'
}

self.onmessage = async ({data}) => {
  try {
    if (data === 'init') {
      await initialize()
      return postMessage({type:'ready', backend})
    }
    const {id,key,seed,print} = data
    const batch = new Uint32Array(BATCH_WORDS)
    batch.set([id%COLS*TILE, Math.floor(id/COLS)*TILE,TILE,TILE,WIDTH,HEIGHT,seed,SAMPLES])
    if (print) {
      batch.set([print.width,print.height],8)
      new Uint8Array(batch.buffer,48).set(Uint8Array.from(atob(print.rgba), c=>c.charCodeAt(0)))
    }
    const result = await run(batch)
    const payload = new ArrayBuffer(4 + COMPONENTS*2)
    new DataView(payload).setUint32(0,key,true)
    const rgb = new Uint16Array(payload,4)
    for (let i=0; i<TILE*TILE; i++) {
      if (result[i*4+3] !== 1) throw Error('GPU returned an incomplete tile')
      for (let c=0; c<3; c++) {
        const v = result[i*4+c]
        if (!Number.isFinite(v)) throw Error('GPU returned a nonfinite sample')
        rgb[i*3+c] = Math.round(Math.min(12,Math.max(0,v))*QUANT)
      }
    }
    postMessage({type:'result',payload},{transfer:[payload]})
  } catch (error) {
    console.error(error)
    postMessage({type:'error'})
  }
}
