import './style.css'
import { WIDTH, HEIGHT, TILE, COLS, COUNT, SAMPLES, TOTAL } from '../shared.mjs'

const el = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const frame = el('#frame')
const viewer = el('#viewer')
const canvas = el<HTMLCanvasElement>('#scene')
const ctx = canvas.getContext('2d')!
const mask = el<HTMLCanvasElement>('#mask')
const overlay = mask.getContext('2d')!
const cursor = el('#cursor')
const tip = el('#tooltip')
const start = el<HTMLButtonElement>('#start')
const note = el('#note')
const dialog = el<HTMLDialogElement>('dialog')
const progress = el<HTMLProgressElement>('progress')
const fmt = (n:number) => n.toLocaleString('en-US')
const passes = new Uint8Array(COUNT)
const mine = new Uint8Array(COUNT)
const block = ctx.createImageData(TILE,TILE)
const base = new Image()
base.src = '/preview.png'
const browser = browserID()
let socket: WebSocket
let worker: Worker | undefined
let complete = false, connected = false
let backend = '', done = 0, distinct = 0, personal = 0, next = 0
let currentKey: number | undefined
const recent: number[] = []
let selected = -1, active = 0
let reconnect = 1000
progress.max = TOTAL

function browserID() {
  const id = crypto.randomUUID()
  try {
    const saved = localStorage.getItem('totality')
    if (saved && /^[0-9a-f-]{36}$/.test(saved)) return saved
    localStorage.setItem('totality',id)
  } catch { /* Count only this visit if storage is unavailable. */ }
  return id
}

function highlight(id:number) {
  const x = id % COLS * TILE, y = Math.floor(id / COLS) * TILE
  overlay.clearRect(x,y,TILE,TILE)
  if (mine[id]) {
    overlay.strokeStyle = '#ffba8dc9'
    overlay.lineWidth = 2
    overlay.strokeRect(x+1,y+1,TILE-2,TILE-2)
  } else {
    overlay.fillStyle = '#090913ce'
    overlay.fillRect(x,y,TILE,TILE)
  }
}
function inspect(id:number) {
  const count = passes[id]
  tip.textContent = 'Tile '+(id+1)+' · '+ (count ? count*SAMPLES+' samples/pixel · '+mine[id]*SAMPLES+' yours' : 'Preview')
}

function receive(bytes: ArrayBuffer) {
  const data = new Uint8Array(bytes)
  const id = new DataView(bytes).getUint16(0,true)
  const x = id % COLS * TILE, y = Math.floor(id / COLS) * TILE
  done += data[2] - passes[id]
  personal += data[3] - mine[id]
  if (data[3] && !mine[id]) distinct++
  passes[id] = data[2]
  mine[id] = data[3]
  for(let i=0,j=4;i<block.data.length;i+=4,j+=3) {
    block.data[i]=data[j]
    block.data[i+1]=data[j+1]
    block.data[i+2]=data[j+2]
    block.data[i+3]=255
  }
  ctx.putImageData(block,x,y)
  highlight(id)
  if (selected === id) inspect(id)
  if (connected) {
    const now = performance.now()
    recent.push(now)
    const pulse = document.createElement('div')
    pulse.className = 'pulse'
    pulse.style.left = x / WIDTH * 100 + '%'
    pulse.style.top = y / HEIGHT * 100 + '%'
    frame.append(pulse)
    setTimeout(() => pulse.remove(), 450)
    stats()
  }
}

function stats() {
  const paths = done*TILE*TILE*SAMPLES
  el('#paths').textContent = paths < 1000000 ? fmt(paths) : (paths/1e6).toFixed(2)+'M'
  el('#paths').title = fmt(paths)+' light paths'
  el('#tiles').textContent = String(distinct)
  el('#tiles').title = fmt(personal)+' tile passes across '+distinct+' unique tiles'
  el('#percent').textContent = done === 0 ? '0%' : done===TOTAL ? '100%' : (done/TOTAL*100).toFixed(2)+'%'
  el('#passes').textContent = fmt(done)+' / '+fmt(TOTAL)+' tile passes'
  progress.value = done
  el('#stage').textContent = !connected ? 'Offline' : done===TOTAL ? 'Complete' : active ? 'Rendering' : done ? 'Paused' : 'Preview'
  el('#empty').textContent = !mask.hidden && !distinct ? 'Start rendering to light up your tiles.' : 'Waiting for the first live tile.'
  el('#empty').hidden = (mask.hidden || !!distinct) && (!frame.classList.contains('live') || !!done)
  if (worker && backend) note.textContent = backend+' · '+fmt(personal)+' passes contributed'
}

function stop(message:string) {
  clearTimeout(next)
  if (worker && socket.readyState === WebSocket.OPEN) socket.send('pause')
  worker?.terminate()
  worker = undefined
  currentKey = undefined
  backend = ''
  cursor.hidden = true
  start.classList.remove('running')
  start.disabled = !connected || complete
  el('#start span').textContent = complete ? 'Render complete' : personal ? 'Resume rendering' : 'Start rendering'
  note.textContent = message
}
function begin() {
  if (!connected || worker || complete) return
  worker = new Worker(new URL('./render.worker.ts', import.meta.url),{type:'module'})
  start.classList.add('running')
  el('#start span').textContent = 'Pause rendering'
  note.textContent = 'Setting up graphics…'
  worker.onerror = () => stop('Renderer unavailable. Try another browser.')
  worker.onmessage = ({data}) => {
    if (!connected || !worker) return
    if (data.type === 'error') return stop('Graphics unavailable. You can still watch.')
    if (data.type === 'ready') {
      backend = data.backend
      socket.send('start')
      stats()
    } else if (data.type === 'result' && new DataView(data.payload).getUint32(0,true) === currentKey) {
      socket.send(data.payload)
    }
  }
  worker.postMessage('init')
}
function finish() {
  complete = true
  stop('All 256 samples per pixel are in.')
}
function connect() {
  socket = new WebSocket(new URL('/render',location.href).href.replace(/^http/,'ws'))
  socket.binaryType = 'arraybuffer'
  socket.onopen = () => {
    done = distinct = personal = 0
    mine.fill(0)
    passes.fill(0)
    ctx.clearRect(0,0,WIDTH,HEIGHT)
    for (let id=0;id<COUNT;id++) highlight(id)
    socket.send(browser)
  }
  socket.onmessage = ({data}) => {
    if (typeof data !== 'string') return receive(data)
    const msg = JSON.parse(data)
    if (msg.type === 'ready') {
      connected = true
      reconnect = 1000
      document.body.classList.add('online')
      complete = msg.complete
      stats()
      if (complete) return finish()
      stop(personal ? 'Your contribution is saved.' : 'Lend your GPU to the shared render.')
    } else if (msg.type === 'presence') {
      active = msg.active
      el('#active').textContent = fmt(active)
      el('#connection').textContent = msg.online+' online'
      stats()
    } else if (msg.type === 'complete') finish()
    else if (worker && msg.type === 'job') {
      cursor.hidden = false
      cursor.style.left = msg.id%COLS*TILE/WIDTH*100+'%'
      cursor.style.top = Math.floor(msg.id/COLS)*TILE/HEIGHT*100+'%'
      currentKey = msg.key
      worker.postMessage(msg)
    } else if (worker && (msg.type==='accepted'||msg.type==='retry')) {
      currentKey = undefined
      next = window.setTimeout(() => { if (worker && connected) socket.send('next') }, msg.type==='retry'?500:65)
    }
  }
  socket.onclose = () => {
    connected = false
    document.body.classList.remove('online')
    el('#connection').textContent = 'Reconnecting'
    el('#active').textContent = '—'
    el('#stage').textContent = 'Offline'
    stop('Waiting for the shared render.')
    setTimeout(connect,reconnect)
    reconnect = Math.min(reconnect*2,15000)
  }
}

function explain(consent:boolean) {
  el('#title').textContent = consent ? 'Use this device?' : 'One image, many GPUs.'
  el('#explanation').hidden = consent
  el('#consent').hidden = !consent
  el('#confirm').textContent = consent ? 'Contribute now' : 'Got it'
  dialog.showModal()
}
el('#info').onclick = () => explain(false)
el('#close').onclick = () => dialog.close()
el('#confirm').onclick = () => {
  dialog.close()
  if (!el('#consent').hidden) begin()
}
dialog.onclick = event => { if (event.target===dialog) dialog.close() }
start.onclick = () => worker ? stop('Paused. Your contribution is saved.') : explain(true)
document.addEventListener('visibilitychange', () => {
  if (document.hidden && worker) stop('Paused while you were away.')
})
el('#live').onclick = () => {
  const live = frame.classList.toggle('live')
  el('#live').setAttribute('aria-pressed',String(live))
  stats()
}
el('#mine').onclick = () => {
  mask.hidden = !mask.hidden
  el('#mine').setAttribute('aria-pressed',String(!mask.hidden))
  stats()
}
el('#save').onclick = async () => {
  const copy = document.createElement('canvas')
  copy.width = WIDTH
  copy.height = HEIGHT
  const c = copy.getContext('2d')!
  await base.decode()
  if (!frame.classList.contains('live')) c.drawImage(base,0,0)
  c.drawImage(canvas,0,0)
  const link = document.createElement('a')
  link.download = 'totality-'+done+'.png'
  link.href = copy.toDataURL()
  link.click()
}
el('#expand').hidden = !document.fullscreenEnabled
el('#expand').onclick = () => document.fullscreenElement ? document.exitFullscreen() : viewer.requestFullscreen()
document.onfullscreenchange = () => {
  const label = document.fullscreenElement ? 'Exit full screen' : 'Full screen'
  el('#expand').title = label
  el('#expand').setAttribute('aria-label',label)
}
frame.onpointermove = frame.onpointerdown = event => {
  if (!el('#empty').hidden) return
  const rect = frame.getBoundingClientRect()
  const x = (event.clientX-rect.left)/rect.width, y = (event.clientY-rect.top)/rect.height
  if (x < 0 || y < 0 || x >= 1 || y >= 1) return
  selected = Math.floor(y*HEIGHT/TILE)*COLS + Math.floor(x*COLS)
  inspect(selected)
  tip.hidden = false
  tip.style.left = Math.max(4,Math.min(viewer.clientWidth-tip.offsetWidth-4,frame.offsetLeft+x*rect.width+12))+'px'
  tip.style.top = Math.max(4,frame.offsetTop+y*rect.height-tip.offsetHeight-12)+'px'
}
frame.onpointerleave = e => {
  if (e.pointerType === 'touch') return
  tip.hidden = true
  selected = -1
}
frame.ontouchend = () => setTimeout(() => { tip.hidden = true; selected = -1 }, 2000)
setInterval(() => {
  const since = performance.now()-3000
  while (recent.length && recent[0] < since) recent.shift()
  const speed = Math.round(recent.length * TILE*TILE*SAMPLES / 3)
  el('#speed').textContent = connected && active && speed ? fmt(speed)+' paths/s' : ''
},500)
connect()
