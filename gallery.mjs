import { decode, encode } from 'fast-png'
import source from './art/01.png'
import { WIDTH, HEIGHT, TILE, COLS, SAMPLES, PATCH } from './shared.mjs'

let print
export function poster(id) {
  print ??= decode(source)
  const {width,height,data,channels} = print
  const x = Math.floor(id%COLS*TILE*width/WIDTH)
  const y = Math.floor(Math.floor(id/COLS)*TILE*height/HEIGHT)
  const patch = new Uint8Array(PATCH*PATCH*4)
  for (let row=0; row<PATCH && y+row<height; row++) {
    for (let col=0; col<PATCH && x+col<width; col++) {
      const start = ((y+row)*width+x+col)*channels
      patch.set(data.subarray(start,start+3),(row*PATCH+col)*4)
    }
  }
  return {width,height,rgba:btoa(String.fromCharCode(...patch))}
}

export function archive(sql,round,tiles) {
  const data = new Uint8Array(WIDTH*HEIGHT*3)
  const guests = new Set()
  for (const {id,rgb,guest} of tiles.values()) {
    guests.add(guest)
    const offset = id%COLS*TILE + Math.floor(id/COLS)*TILE*WIDTH
    for(let y=0; y<TILE; y++) {
      data.set(rgb.subarray(y*TILE*3,(y+1)*TILE*3),(offset+y*WIDTH)*3)
    }
  }
  const image = encode({width:WIDTH,height:HEIGHT,channels:3,data})
  const title = round.seed===0 ? 'Never Gonna Give You Up' : ['Borealis','Perihelion','Low Tide'][round.seed%3]
  const finished = Date.now()
  sql.exec('INSERT INTO gallery VALUES(?,?,?,?,?,?)',round.number,title,finished,guests.size,SAMPLES,image)
  sql.exec('DELETE FROM chunks; DELETE FROM current')
  return {number:round.number,title,finished}
}

export function gallery(sql,url,origin) {
  const path = url.pathname
  const headers = {'Access-Control-Allow-Origin':origin, 'Vary':'Origin'}
  if (path==='/api/gallery') {
    const works = sql.exec('SELECT number,title,finished,contributors,samples FROM gallery ORDER BY number DESC').toArray()
    return Response.json(works,{headers:{...headers,'Cache-Control':'no-store'}})
  }
  const number = Number(path.split('/').pop().split('.')[0])
  const [work] = sql.exec('SELECT image FROM gallery WHERE number=?',number).toArray()
  if (!work) return new Response('Not found',{status:404,headers})
  return new Response(work.image,{headers:{...headers,'Content-Type':'image/png',
    'Content-Disposition':(url.searchParams.has('download') ? 'attachment' : 'inline')+'; filename="mystery-'+number+'.png"', 'Cache-Control':'public, max-age=86400'}})
}
