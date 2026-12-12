import { createServer } from 'node:http'
import { randomBytes, createHash } from 'node:crypto'
import { readFileSync, mkdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { WebSocketServer, WebSocket } from 'ws'
import { createServer as viteServer } from 'vite'
import { COUNT, PASSES, COMPONENTS, QUANT, TOTAL, tone } from './shared.mjs'

const port = Number(process.env.PORT || 8794)
const http = createServer()
const vite = await viteServer({ server: { middlewareMode: true, hmr: false, fs: {deny: ['.env', '.env.*', '**/.git/**', '**/.data/**', '**/*.{crt,pem}']} }, appType: 'spa' })
http.on('request', vite.middlewares)
const hub = new WebSocketServer({ noServer: true, maxPayload: COMPONENTS*2 + 4 })
http.on('upgrade', (req, socket, head) => {
  const origin = 'http://' + req.headers.host
  if (req.url !== '/render' || req.headers.origin !== origin ||
    !['http://localhost:'+port, 'http://127.0.0.1:'+port].includes(origin)) return socket.destroy()
  hub.handleUpgrade(req, socket, head, ws => hub.emit('connection', ws))
})

// Each shader revision has its own accumulation buffer. Persist linear values, never display RGB.
const version = createHash('sha256').update(readFileSync('src/totality.wgsl'))
  .update(readFileSync('shared.mjs')).digest('hex').slice(0,16)
mkdirSync('.data', {recursive:true})
const db = new DatabaseSync('.data/'+version+'.db')
db.exec(`PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  CREATE TABLE IF NOT EXISTS tiles (id INTEGER PRIMARY KEY, passes INTEGER, sum BLOB);
  CREATE TABLE IF NOT EXISTS credits (guest TEXT, tile INTEGER, passes INTEGER, PRIMARY KEY(guest,tile))`)
const save = db.prepare('INSERT OR REPLACE INTO tiles VALUES (?,?,?)')
const credit = db.prepare(`INSERT INTO credits VALUES (?,?,1)
  ON CONFLICT(guest,tile) DO UPDATE SET passes = passes + 1`)
const history = db.prepare('SELECT tile, passes FROM credits WHERE guest=?')
const tiles = Array.from({length:COUNT}, (_,id) => ({id, passes:0, sum:new Uint32Array(COMPONENTS), owner:null}))
let done = 0
for (const {id,passes,sum} of db.prepare('SELECT * FROM tiles').all()) {
  tiles[id].sum = new Uint32Array(sum.slice().buffer)
  tiles[id].passes = passes
  done += passes
}

// 12 bits of fractional precision per input sample, then one tone map after averaging.
const lut = Uint8Array.from({length:12*QUANT+1},(_,i) => tone(i/QUANT))
function encode(tile) {
  const packet = Buffer.allocUnsafe(COMPONENTS+4)
  packet.writeUInt16LE(tile.id,0)
  packet[2] = tile.passes
  for (let i=0; i<COMPONENTS; i++) packet[i+4] = lut[Math.round(tile.sum[i]/tile.passes)]
  return packet
}
function sendTile(ws, tile) {
  const packet = tile.image ??= encode(tile)
  // A peer's credit is private. Do not reuse its header for other peers.
  const data = Buffer.from(packet)
  data[3] = ws.mine[tile.id]
  ws.send(data)
}
function peers() {
  return [...hub.clients].filter(ws => ws.readyState === WebSocket.OPEN && ws.guest)
}
function presence() {
  const viewers = peers()
  const message = JSON.stringify({type:'presence', online:viewers.length, active:viewers.filter(ws=>ws.active).length})
  for (const ws of viewers) ws.send(message)
}
function free(ws) {
  if (ws.job) ws.job.tile.owner = null
  ws.job = null
}
function stop(ws) {
  free(ws)
  ws.active = false
  presence()
}
function assign(ws) {
  if (ws.job || !ws.active) return
  // Prefer the least-sampled tiles. Shuffle ties so neighbors fill in independently.
  let best, ties = 0
  for (const tile of tiles) {
    if (tile.owner || tile.passes >= PASSES) continue
    if (!best || tile.passes < best.passes) { best = tile; ties = 1 }
    else if (tile.passes === best.passes && Math.random() < 1/++ties) best = tile
  }
  if (!best) {
    ws.send(JSON.stringify({type:done === TOTAL ? 'complete' : 'retry'}))
    return
  }
  best.owner = ws
  const key = randomBytes(4).readUInt32LE()
  ws.job = {tile:best, key, expires:Date.now()+30000}
  ws.send(JSON.stringify({type:'job', id:best.id, pass:best.passes, key}))
}
function submit(ws, data) {
  if (!ws.job || data.length !== 4+COMPONENTS*2 || ws.job.key !== data.readUInt32LE(0)) return
  const {tile} = ws.job
  if (Date.now() >= ws.job.expires) {
    free(ws)
    return ws.send('{"type":"retry"}')
  }
  const input = new Uint16Array(data.buffer.slice(data.byteOffset+4,data.byteOffset+data.length))
  if (input.some(v => v>12*QUANT)) return ws.close(1008,'Invalid sample')
  free(ws)
  for (let i=0; i<COMPONENTS; i++) tile.sum[i] += input[i]
  tile.passes++
  tile.image = null
  done++
  db.exec('BEGIN')
  save.run(tile.id,tile.passes,tile.sum)
  credit.run(ws.guest,tile.id)
  db.exec('COMMIT')
  for (const peer of peers()) {
    if (peer.bufferedAmount>12e6) { peer.terminate(); continue }
    if (ws.guest === peer.guest) peer.mine[tile.id]++
    sendTile(peer,tile)
    if (done === TOTAL) peer.send('{"type":"complete"}')
  }
  if (done < TOTAL) ws.send('{"type":"accepted"}')
}
hub.on('connection', ws => {
  ws.alive = true
  ws.on('error', () => ws.terminate())
  ws.on('pong', () => { ws.alive = true })
  ws.on('close', () => stop(ws))
  ws.on('message', (data, binary) => {
    if (!ws.guest) {
      if (binary || !/^[a-f0-9-]{36}$/.test(data.toString())) return ws.close(1008)
      ws.guest = data.toString()
      ws.mine = new Uint8Array(COUNT)
      for (const row of history.all(ws.guest)) ws.mine[row.tile] = row.passes
      for (const tile of tiles) if (tile.passes) sendTile(ws,tile)
      ws.send(JSON.stringify({type: 'ready', complete:done===TOTAL}))
      presence()
      return
    }
    if (binary) return submit(ws,data)
    switch(data.toString()) {
      case 'start': ws.active = true; presence(); assign(ws); break
      case 'next': assign(ws); break
      case 'pause': stop(ws); break
    }
  })
})
setInterval(() => {
  for (const ws of hub.clients) {
    if (!ws.alive) { ws.terminate(); continue }
    ws.alive = false
    ws.ping()
    if (ws.job && ws.job.expires <= Date.now()) {
      free(ws)
      ws.send('{"type":"retry"}')
    }
  }
},15000).unref()
http.listen(port,'127.0.0.1', () => console.log('The Internet’s GPU · http://localhost:'+port))
