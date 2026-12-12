import { createServer } from 'node:http'
import { randomInt } from 'node:crypto'
import { WebSocketServer, WebSocket } from 'ws'
import { createServer as viteServer } from 'vite'
import { COUNT, COMPONENTS, QUANT, tone } from './shared.mjs'
import { db, gallery, archive } from './gallery.mjs'

const port = Number(process.env.PORT || 8794)
const http = createServer()
const vite = await viteServer({ server: { middlewareMode:true, hmr:false,
  fs: { deny:['.env','.env.*','**/.git/**','**/.data/**','**/*.{crt,pem}'] }
}, appType:'spa' })
http.on('request',(req,res)=>gallery(req,res,()=>vite.middlewares(req,res)))
const hub = new WebSocketServer({ noServer:true, maxPayload:COMPONENTS*2+4 })
http.on('upgrade', (req,socket,head) => {
  const origin = 'http://' + req.headers.host
  if (req.url !== '/render' || req.headers.origin !== origin ||
    !['http://localhost:'+port, 'http://127.0.0.1:'+port].includes(origin)) return socket.destroy()
  hub.handleUpgrade(req,socket,head,ws=>hub.emit('connection',ws))
})

const save = db.prepare('INSERT INTO tiles VALUES (?,?,?)')
const latest = db.prepare('SELECT number, title, finished FROM gallery WHERE number>0 ORDER BY number DESC LIMIT 1')
const names = ['Borealis', 'Perihelion', 'Low Tide']
const intermission = 15000
let round, tiles, pending, reveal

function peers() {
  return [...hub.clients].filter(ws=>ws.readyState===WebSocket.OPEN && ws.guest)
}
function broadcast(event) {
  const message = JSON.stringify(event)
  for (const ws of peers()) ws.send(message)
}
function presence() {
  const viewers = peers()
  broadcast({type:'presence',online:viewers.length,active:viewers.filter(ws=>ws.active).length})
}
function openRound() {
  const prior = latest.get()
  round = db.prepare('SELECT * FROM current').get()
  reveal = null
  if (!round) {
    const number = (prior?.number ?? 0)+1
    const seed = 3*randomInt(1,1000000000)+(number-1)%3
    db.prepare('INSERT INTO current VALUES(?,?)').run(number,seed)
    round = {number,seed}
  }
  tiles = new Map(db.prepare('SELECT * FROM tiles').all().map(row=>[row.id,row]))
  pending = new Set(Array.from({length:COUNT},(_,id)=>id).filter(id=>!tiles.has(id)))
  broadcast({type:'round',number:round.number})
}
function pauseForReveal(work) {
  reveal = {type:'complete',number:work.number,title:work.title,until:work.finished+intermission}
  for (const ws of peers()) { ws.active=false; free(ws) }
  broadcast(reveal)
  presence()
  setTimeout(openRound,Math.max(0,reveal.until-Date.now()))
}
const last = latest.get()
if (last && last.finished+intermission>Date.now()) pauseForReveal(last)
else openRound()

// Pace work here so throttled browser timers cannot stall a background tab.
function schedule(ws,delay=65) {
  ws.timer = setTimeout(()=>assign(ws),delay)
}
function free(ws) {
  clearTimeout(ws.timer)
  if (ws.job) pending.add(ws.job.id)
  ws.job = null
}
function stop(ws) {
  free(ws)
  ws.active = false
  presence()
}
function assign(ws) {
  if (!ws.active || ws.job || reveal || ws.readyState !== WebSocket.OPEN) return
  if (!pending.size) return schedule(ws,500)
  let index = randomInt(pending.size)
  let id
  for (id of pending) if (index--===0) break
  pending.delete(id)
  const key = randomInt(2**32)
  ws.job = {id,key,expires:Date.now()+30000}
  ws.send(JSON.stringify({type:'job',id,key,seed:round.seed}))
}
function packet({id,guest,rgb},ws) {
  const data = Buffer.allocUnsafe(COMPONENTS+3)
  data.writeUInt16LE(id)
  data[2] = Number(ws.guest===guest)
  data.set(rgb,3)
  return data
}
const lut = Uint8Array.from({length:12*QUANT+1},(_,i)=>tone(i/QUANT))
function submit(ws,data) {
  if (!ws.job || data.length!==4+COMPONENTS*2 || ws.job.key!==data.readUInt32LE(0)) return
  if (Date.now() >= ws.job.expires) {
    free(ws)
    return schedule(ws)
  }
  const rgb = Buffer.allocUnsafe(COMPONENTS)
  for (let i=0; i<COMPONENTS; i++) {
    const value = data.readUInt16LE(4+i*2)
    if (value>=lut.length) return ws.close(1008,'Invalid sample')
    rgb[i] = lut[value]
  }
  const tile = {id:ws.job.id,guest:ws.guest,rgb}
  ws.job = null
  tiles.set(tile.id,tile)
  const complete = tiles.size === COUNT
  if (complete) db.exec('BEGIN')
  save.run(tile.id,tile.guest,rgb)
  if (complete) {
    archive(round.number,names[round.seed%3],Array.from(tiles.values()))
    db.exec('DELETE FROM tiles; DELETE FROM current; COMMIT')
  }
  for (const peer of peers()) {
    if (peer.bufferedAmount>12e6) peer.terminate()
    else peer.send(packet(tile,peer))
  }
  if (complete) pauseForReveal(latest.get())
  else schedule(ws)
}

hub.on('connection',ws=>{
  ws.alive = true
  ws.on('error',()=>ws.terminate())
  ws.on('pong',()=>{ ws.alive=true })
  ws.on('close',()=>stop(ws))
  ws.on('message',(data,binary)=>{
    if (!ws.guest) {
      if (binary || !/^[a-f0-9-]{36}$/.test(data.toString())) return ws.close(1008)
      ws.guest = data.toString()
      if (reveal) ws.send(JSON.stringify(reveal))
      else {
        ws.send(JSON.stringify({type:'round', number:round.number, restoring:tiles.size}))
        // Send existing tiles together to avoid thousands of tiny frames.
        if (tiles.size) ws.send(Buffer.concat(Array.from(tiles.values(),tile=>packet(tile,ws))))
      }
      presence()
      return
    }
    if (reveal) return
    if (binary) return submit(ws,data)
    switch(data.toString()) {
      case 'start':
        if (!ws.active) { ws.active=true; presence(); assign(ws) }
        break
      case 'pause': stop(ws); break
    }
  })
})
setInterval(()=>{
  for (const ws of hub.clients) {
    if (!ws.alive) { ws.terminate(); continue }
    ws.alive=false
    ws.ping()
    if (ws.job && ws.job.expires<=Date.now()) {
      free(ws)
      schedule(ws)
    }
  }
},15000).unref()
http.listen(port,'127.0.0.1',()=>console.log('The Internet’s GPU · http://localhost:'+port))
