export async function makeTracer(device, shader, capacity) {
  const module = device.createShaderModule({code: shader})
  const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: {module, entryPoint: 'main'} })
  const params = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  const out = device.createBuffer({ size: capacity*16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC })
  const read = device.createBuffer({ size: capacity*16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [params, out].map((buffer, binding) => ({ binding, resource: { buffer } })),
  })
  return async (x, y, w, h, width, height, first, samples) => {
    const bytes = w*h*16
    device.queue.writeBuffer(params, 0, new Uint32Array([x,y,w,h,width,height,first,samples]))
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginComputePass()
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, group)
    pass.dispatchWorkgroups(Math.ceil(w/8), Math.ceil(h/8))
    pass.end()
    encoder.copyBufferToBuffer(out,0,read,0,bytes)
    device.queue.submit([encoder.finish()])
    await read.mapAsync(GPUMapMode.READ,0,bytes)
    const values = new Float32Array(new Float32Array(read.getMappedRange(0,bytes)))
    read.unmap()
    return values
  }
}
