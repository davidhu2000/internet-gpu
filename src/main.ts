import './style.css'
import { WIDTH, HEIGHT, TILE, COLS, COUNT, SAMPLES, COMPONENTS } from '../shared.mjs'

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
const dialog = el<HTMLDialogElement>('#about')
const gallery = el<HTMLDialogElement>('#collection')
const progress = el<HTMLProgressElement>('progress')
const fmt = (n:number) => n.toLocaleString('en-US')
const pad = (n:number) => String(n).padStart(2,'0')
const revealed = new Uint8Array(COUNT)
const mine = new Uint8Array(COUNT)
const block = ctx.createImageData(TILE,TILE)
const browser = browserID()
const recent: number[] = []
let socket: WebSocket
let worker: Worker | undefined
let connected = false, complete = false
let backend = '', done = 0, personal = 0, next = 0, countdown = 0
let currentKey: number | undefined
let selected = -1, active = 0, number = 0, reconnect = 1000
progress.max = COUNT
frame.style.setProperty('--tile-w', 100/COLS+'%')
frame.style.setProperty('--tile-h', TILE/HEIGHT*100+'%')
canvas.width = mask.width = WIDTH
canvas.height = mask.height = HEIGHT

function browserID() {
  const id = crypto.randomUUID()
  try {
    const saved = localStorage.getItem('totality')
    if (saved && /^[0-9a-f-]{36}$/.test(saved)) return saved
    localStorage.setItem('totality',id)
  } catch { /* Count only this visit if storage is unavailable. */ }
  return id
}

function inspect(id:number) {
  tip.textContent = 'Tile '+(id+1)+' · '+ (mine[id] ? 'Yours' : revealed[id] ? 'Revealed' : 'Unrevealed')
}

function receive(bytes:ArrayBuffer) {
  const restoring = bytes.byteLength > COMPONENTS+3
  const data = new Uint8Array(bytes)
  const view = new DataView(bytes)
  for(let offset=0;offset<bytes.byteLength;offset+=COMPONENTS+3) {
    const id = view.getUint16(offset,true)
    if (revealed[id]) continue
    const x = id % COLS * TILE, y = Math.floor(id / COLS) * TILE
    done++
    revealed[id] = 1
    mine[id] = data[offset+2]
    if (mine[id]) {
      personal++
      overlay.clearRect(x,y,TILE,TILE)
      overlay.strokeRect(x+1,y+1,TILE-2,TILE-2)
    }
    for(let i=0,j=offset+3;i<block.data.length;i+=4,j+=3) {
      block.data[i]=data[j]
      block.data[i+1]=data[j+1]
      block.data[i+2]=data[j+2]
      block.data[i+3]=255
    }
    ctx.putImageData(block,x,y)
    if (selected === id) inspect(id)
    if (!restoring) {
      recent.push(performance.now())
      const pulse = document.createElement('div')
      pulse.className = 'pulse'
      pulse.style.left = x / WIDTH * 100 + '%'
      pulse.style.top = y / HEIGHT * 100 + '%'
      frame.append(pulse)
      setTimeout(() => pulse.remove(), 450)
    }
  }
  stats()
}

function stats() {
  const paths = done*TILE*TILE*SAMPLES
  el('#paths').textContent = paths < 1000000 ? fmt(paths) : (paths/1e6).toFixed(2)+'M'
  el('#paths').title = fmt(paths)+' light paths'
  el('#tiles').textContent = fmt(personal)
  el('#percent').textContent = !done ? '0%' : done===COUNT ? '100%' : (done/COUNT*100).toFixed(2)+'%'
  el('#passes').textContent = fmt(done)+' / '+fmt(COUNT)+' tiles'
  progress.value = done
  el('#stage').textContent = !connected ? 'Offline' : complete ? 'Complete' : active ? 'Rendering' : done ? 'Paused' : 'Waiting'
  el('#empty').hidden = !connected || complete || (mask.hidden ? !!done : !!personal)
  el('#prompt').textContent = worker ? 'Tracing light…' : mask.hidden ? 'Reveal the first tile.' : 'No tiles yet.'
  el('#hint').textContent = worker ? 'Your first piece will appear here.' : mask.hidden ? 'Each device uncovers a piece of the mystery.' : 'Start rendering to light up your pieces.'
  if (worker && backend) note.textContent = backend+' · '+fmt(personal)+(personal===1?' tile':' tiles')+' contributed'
  if (!worker && !complete) el('#start span').textContent = personal ? 'Resume rendering' : 'Start rendering'
  el<HTMLButtonElement>('#save').disabled = !done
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
  stats()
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
  stats()
}

function reset() {
  clearInterval(countdown)
  done = personal = 0
  selected = -1
  tip.hidden = true
  recent.length = 0
  mine.fill(0)
  revealed.fill(0)
  ctx.fillStyle = 'black'
  ctx.fillRect(0,0,WIDTH,HEIGHT)
  overlay.fillStyle = '#090913de'
  overlay.fillRect(0,0,WIDTH,HEIGHT)
  overlay.strokeStyle = '#ffba8dc9'
  overlay.lineWidth = 2
  mask.hidden = true
  el('#mine').setAttribute('aria-pressed','false')
  frame.querySelectorAll('.pulse').forEach(p=>p.remove())
}
function round(n:number) {
  reset()
  number = n
  complete = false
  el('#label').textContent = 'Mystery series'
  el('#name').textContent = 'Mystery #'+pad(n)
  canvas.setAttribute('aria-label','Mystery image '+n+' in progress')
  el('#mine').hidden = false
  stop('Help uncover the mystery.')
}
function finish(work:{number:number,title:string,until:number}) {
  const restored = done!==COUNT || number!==work.number
  if (restored) reset()
  number = work.number
  complete = true
  done = COUNT
  mask.hidden = true
  el('#mine').hidden = restored
  el('#label').textContent = 'Revealed · #'+pad(number)
  el('#name').textContent = work.title
  canvas.setAttribute('aria-label',work.title)
  stop('Saved to the gallery.')
  if (restored) {
    const image = new Image()
    image.onload = () => { if (complete && number===work.number) ctx.drawImage(image,0,0) }
    image.src = '/api/gallery/'+number+'.png'
  }
  if (gallery.open) void showGallery()
  const tick = () => { note.textContent = 'Next mystery in '+Math.max(0,Math.ceil((work.until-Date.now())/1000))+'s' }
  tick()
  countdown = window.setInterval(tick,500)
}
function connect() {
  socket = new WebSocket(new URL('/render',location.href).href.replace(/^http/,'ws'))
  socket.binaryType = 'arraybuffer'
  socket.onopen = () => socket.send(browser)
  socket.onmessage = ({data}) => {
    if (typeof data !== 'string') return receive(data)
    const msg = JSON.parse(data)
    if (msg.type==='round' || msg.type==='complete') {
      connected = true
      reconnect = 1000
      document.body.classList.add('online')
      if (msg.type==='round') round(msg.number)
      else finish(msg)
    } else if (msg.type==='presence') {
      active = msg.active
      el('#active').textContent = fmt(active)
      el('#connection').textContent = msg.online+' online'
      stats()
    } else if (worker && msg.type==='job') {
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
    active = 0
    clearInterval(countdown)
    document.body.classList.remove('online')
    el('#connection').textContent = 'Reconnecting'
    el('#active').textContent = '—'
    stop('Waiting for the shared render.')
    setTimeout(connect,reconnect)
    reconnect = Math.min(reconnect*2,15000)
  }
}

type Work = {number:number,title:string,contributors:number,finished:number,samples:number}
async function showGallery() {
  const works = el('#works')
  if (!gallery.open) gallery.showModal()
  works.textContent = 'Loading…'
  try {
    const response = await fetch('/api/gallery')
    if (!response.ok) throw Error()
    const list:Work[] = await response.json()
    works.textContent = list.length ? '' : 'The first finished image will appear here.'
    for (const work of list) {
      const card = document.createElement('section')
      const src = '/api/gallery/'+work.number+'.png'
      const img = new Image()
      img.alt = work.title
      img.loading = 'lazy'
      img.src = src
      const full = document.createElement('a')
      full.href = src
      full.target = '_blank'
      full.rel = 'noopener'
      full.append(img)
      const heading = document.createElement('h3')
      heading.textContent = (work.number ? '#'+pad(work.number) : 'Pilot')+' · '+work.title
      const sub = document.createElement('small')
      const date = new Date(work.finished).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'})
      sub.textContent = date+' · '+work.contributors+(work.contributors===1?' contributor':' contributors')+' · '+work.samples+' samples/pixel'
      const save = document.createElement('a')
      save.href = src
      save.download = 'mystery-'+work.number+'.png'
      save.textContent = 'Save PNG'
      card.append(full,save,heading,sub)
      works.append(card)
    }
  } catch { works.textContent = 'Gallery unavailable. Try again when connected.' }
}
el('#gallery').onclick = showGallery
el('#dismiss').onclick = () => gallery.close()
gallery.onclick = event => { if (event.target===gallery) gallery.close() }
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
el('#mine').onclick = () => {
  mask.hidden = !mask.hidden
  el('#mine').setAttribute('aria-pressed',String(!mask.hidden))
  stats()
}
el('#save').onclick = () => {
  const link = document.createElement('a')
  link.download = 'mystery-'+number+'-'+done+'.png'
  link.href = complete ? '/api/gallery/'+number+'.png' : canvas.toDataURL()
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
