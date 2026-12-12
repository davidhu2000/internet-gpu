// Use the same tracer in a fragment shader on browsers without WebGPU.
import { translate } from 'naga-wasm'
import { readFileSync, writeFileSync } from 'node:fs'
const tracer = readFileSync('src/totality.wgsl','utf8')
  .replace(/^@group\(0\) @binding\(1\).*$/m, '')
  .replace(/@compute[^]*?let pixel =/, `@fragment
fn main(@builtin(position) frag: vec4f) -> @location(0) vec4f {
  let id = vec2u(frag.xy);
  let pixel =`)
  .replace(/output\[.*?\] =/, 'return')
const {code} = translate({ from:'wgsl', to:'glsl', source:tracer,
  writeOptions: {version:'300 es', stage:'fragment', entryPoint:'main'} })
writeFileSync('src/totality.glsl', code)
