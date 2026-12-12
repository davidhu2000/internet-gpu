// Offline seed image. Never counted toward the distributed render.
import { create, globals } from 'webgpu'
import { readFileSync, writeFileSync } from 'node:fs'
import { PNG } from 'pngjs'
import { makeTracer } from '../src/kernel.mjs'
import { WIDTH, HEIGHT, tone } from '../shared.mjs'

process.env.LP_NUM_THREADS ??= '8'
Object.assign(globalThis,globals)
const gpu = create([])
const adapter = await gpu.requestAdapter()
if (!adapter) throw Error('Preview generation needs a WebGPU adapter')
const device = await adapter.requestDevice()
const width = Number(process.argv[2] || WIDTH)
const height = width*HEIGHT/WIDTH
const samples = Number(process.argv[3] || 6)
const run = await makeTracer(device,readFileSync('src/totality.wgsl','utf8'),width*height)
const data = await run(0,0,width,height,width,height,96000,samples)
const image = new PNG({width,height})
for(let i=0; i<data.length; i++) image.data[i] = i%4===3 ? 255 : tone(data[i])
writeFileSync(process.argv[4] || 'public/preview.png', PNG.sync.write(image))
device.destroy()
