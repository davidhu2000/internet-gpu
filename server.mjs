import { DurableObject } from 'cloudflare:workers'
import { COUNT, COMPONENTS, QUANT, tone } from './shared.mjs'
import { gallery, archive, poster } from './gallery.mjs'

const origins = ['https://davidhu.io','https://www.davidhu.io']
export default {
  fetch(request,env) {
    const url = new URL(request.url)
    const origin = request.headers.get('Origin')
    if (request.method!=='GET') return new Response(null,{status:405})
    if (url.pathname==='/render') {
      if (request.headers.get('Upgrade')?.toLowerCase()!=='websocket') return new Response(null,{status:426})
      if (!origins.includes(origin) && origin!==url.origin) return new Response(null,{status:403})
    } else if (!/^\/api\/gallery(?:\/[1-9]\d{0,8}\.png)?$/.test(url.pathname)) {
      return new Response('Not found',{status:404})
    }
    return env.CANVAS.getByName('global').fetch(request)
  }
}

const intermission = 15000
const lut = Uint8Array.from({length:12*QUANT+1},(_,i)=>tone(i/QUANT))
const paper = Uint8Array.from(lut,(_,i)=>Math.round(255*Math.min(1,i/QUANT)**(1/2.2)))
const stride = COMPONENTS+3
const random = n=>Math.floor(crypto.getRandomValues(new Uint32Array(1))[0]*n/2**32)

function packet({id,rgb},mine=false) {
  const data = new Uint8Array(stride)
  new DataView(data.buffer).setUint16(0,id,true)
  data[2] = Number(mine)
  data.set(rgb,3)
  return data
}

export class Canvas extends DurableObject {
  sql = this.ctx.storage.sql
  peers = new Map()
  tiles = new Map()
  waiting = []
  pending = new Set()

  constructor(ctx,env) {
    super(ctx,env)
    this.sql.exec(`CREATE TABLE IF NOT EXISTS current (number INTEGER PRIMARY KEY, seed INTEGER);
      CREATE TABLE IF NOT EXISTS chunks (guests TEXT, pixels BLOB);
      CREATE TABLE IF NOT EXISTS gallery (number INTEGER PRIMARY KEY, title TEXT, finished INTEGER, contributors INTEGER, samples INTEGER, image BLOB)`)
    // Only idle sockets can hibernate. Active leases have a live timeout.
    for (const socket of ctx.getWebSockets()) {
      const guest = socket.deserializeAttachment()
      if (guest) this.peers.set(socket,{guest})
      else socket.close(1008,'Missing browser ID')
    }
    this.open()
  }

  open() {
    const [last] = this.sql.exec('SELECT number,title,finished FROM gallery ORDER BY number DESC LIMIT 1').toArray()
    if (last && last.finished+intermission>Date.now()) return this.reveal(last)
    this.complete = null
    const [saved] = this.sql.exec('SELECT * FROM current').toArray()
    this.round = saved
    if (!saved) {
      const number = (last?.number ?? 0)+1
      const seed = number===1 ? 0 : 3*(1+random(999999999))+(number-2)%3
      this.sql.exec('INSERT INTO current VALUES(?,?)',number,seed)
      this.round = {number,seed}
    }
    this.tiles.clear()
    for (const {guests,pixels} of this.sql.exec('SELECT * FROM chunks')) {
      const view = new DataView(pixels)
      JSON.parse(guests).forEach((guest,i)=>{
        const id = view.getUint16(i*stride,true)
        this.tiles.set(id,{id,guest,rgb:new Uint8Array(pixels,i*stride+3,COMPONENTS)})
      })
    }
    this.pending = new Set(Array.from({length:COUNT},(_,i)=>i).filter(id=>!this.tiles.has(id)))
    this.broadcast({type:'round',number:this.round.number})
  }

  fetch(request) {
    const path = new URL(request.url).pathname
    if (path!=='/render') {
      const origin = request.headers.get('Origin')
      return gallery(this.sql,new URL(request.url),origins.includes(origin) ? origin : origins[0])
    }
    if (this.peers.size>=256) return new Response('Canvas full',{status:503})
    const [client,socket] = Object.values(new WebSocketPair())
    this.ctx.acceptWebSocket(socket)
    const peer = {timer:setTimeout(()=>socket.close(1008,'Missing browser ID'),10000)}
    this.peers.set(socket,peer)
    return new Response(null,{status:101,webSocket:client})
  }

  broadcast(message) {
    const text = JSON.stringify(message)
    for (const [ws,p] of this.peers) if (p.guest) ws.send(text)
  }

  presence() {
    let online = 0, active = 0
    for (const p of this.peers.values()) {
      if (p.guest) online++
      if (p.active) active++
    }
    this.broadcast({type:'presence',online,active})
  }

  webSocketMessage(ws,data) {
    const p = this.peers.get(ws)
    if (!p) return
    if (!p.guest) {
      if (typeof data!=='string' || !/^[a-f0-9-]{36}$/.test(data)) return ws.close(1008,'Invalid browser ID')
      clearTimeout(p.timer)
      ws.serializeAttachment(data)
      p.guest = data
      ws.send(JSON.stringify(this.complete ?? {type:'round',number:this.round.number,restoring:this.tiles.size}))
      if (!this.complete && this.tiles.size) {
        const snapshot = new Uint8Array(this.tiles.size*stride)
        let offset = 0
        for (const tile of this.tiles.values()) {
          snapshot.set(packet(tile,tile.guest===p.guest),offset)
          offset += stride
        }
        ws.send(snapshot)
      }
      return this.presence()
    }
    if (this.complete) return
    if (typeof data!=='string') return this.submit(ws,p,data)
    if (Date.now()-(p.lastControl ?? 0)<100) {
      if (++p.burst>8) return ws.close(1008,'Too many requests')
    } else p.burst = 0
    p.lastControl = Date.now()
    if (data==='start' && !p.active) {
      p.active = true
      this.assign(ws,p)
      this.presence()
    } else if (data==='pause' && p.active) {
      this.free(p)
      this.presence()
    }
  }

  free(p) {
    clearTimeout(p.timer)
    if (p.job) this.pending.add(p.job.id)
    p.job = null
    p.active = false
  }

  webSocketClose(ws,code) {
    if (code!==1006) ws.close(1000)
    const p = this.peers.get(ws)
    if (!p) return
    this.free(p)
    this.peers.delete(ws)
    this.presence()
  }

  webSocketError(ws) { this.webSocketClose(ws) }

  assign(ws,p) {
    if (!p.active || this.complete) return
    if (!this.pending.size) {
      p.timer = setTimeout(()=>this.assign(ws,p),500)
      return
    }
    let index = random(this.pending.size)
    let id
    for (id of this.pending) if (index--===0) break
    this.pending.delete(id)
    const key = random(2**32)
    const seed = this.round.seed
    const print = seed===0 ? poster(id) : undefined
    p.job = {id,key,expires:Date.now()+30000}
    p.timer = setTimeout(()=>{
      this.pending.add(id)
      p.job = null
      this.assign(ws,p)
    },30000)
    ws.send(JSON.stringify({type:'job',id,key,seed,print}))
  }

  // One SQL row for up to 16 tiles. Flush partial batches when rendering slows.
  flush() {
    clearTimeout(this.flushTimer)
    if (!this.waiting.length) return
    const pixels = new Uint8Array(this.waiting.length*stride)
    this.waiting.forEach((tile,i)=>pixels.set(packet(tile),i*stride))
    this.sql.exec('INSERT INTO chunks VALUES(?,?)',JSON.stringify(this.waiting.map(t=>t.guest)),pixels)
    this.waiting = []
  }

  submit(ws,p,data) {
    if (!(data instanceof ArrayBuffer) || data.byteLength!==4+COMPONENTS*2) return ws.close(1008,'Invalid tile size')
    if (!p.job || p.job.key!==new DataView(data).getUint32(0,true) || Date.now()>=p.job.expires) return
    const colors = this.round.seed===0 ? paper : lut
    const samples = new Uint16Array(data,4)
    const rgb = new Uint8Array(COMPONENTS)
    for (let i=0; i<COMPONENTS; i++) {
      if (samples[i]>=colors.length) return ws.close(1008,'Invalid sample')
      rgb[i] = colors[samples[i]]
    }
    clearTimeout(p.timer)
    const tile = {id:p.job.id,guest:p.guest,rgb}
    p.job = null
    this.tiles.set(tile.id,tile)
    let work
    if (this.tiles.size===COUNT) {
      clearTimeout(this.flushTimer)
      work = this.ctx.storage.transactionSync(()=>archive(this.sql,this.round,this.tiles))
      this.waiting = []
    } else {
      this.waiting.push(tile)
      if (this.waiting.length===1) this.flushTimer = setTimeout(()=>this.flush(),1000)
      if (this.waiting.length===16) this.flush()
      p.timer = setTimeout(()=>this.assign(ws,p),65)
    }
    const others = packet(tile), own = packet(tile,true)
    for (const [peer,session] of this.peers) {
      if (session.guest) peer.send(session.guest===tile.guest ? own : others)
    }
    if (work) this.reveal(work)
  }

  reveal({number,title,finished}) {
    const until = finished+intermission
    this.complete = {type:'complete',number,title,until}
    for (const p of this.peers.values()) if (p.active) this.free(p)
    this.broadcast(this.complete)
    this.presence()
    setTimeout(()=>this.open(),Math.max(0,until-Date.now()))
  }
}
