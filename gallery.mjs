import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { PNG } from 'pngjs'
import { WIDTH, HEIGHT, TILE, COLS, SAMPLES } from './shared.mjs'

mkdirSync('.data',{recursive:true})
export const db = new DatabaseSync('.data/gallery.db')
db.exec(`PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS current (number INTEGER PRIMARY KEY, seed INTEGER);
  CREATE TABLE IF NOT EXISTS tiles (id INTEGER PRIMARY KEY, guest TEXT NOT NULL, rgb BLOB NOT NULL);
  CREATE TABLE IF NOT EXISTS gallery (number INTEGER PRIMARY KEY, title TEXT, finished INTEGER, contributors INTEGER, samples INTEGER, image BLOB)`)

function png(tiles) {
  const image = new PNG({width:WIDTH,height:HEIGHT})
  for (const {id,rgb} of tiles) {
    const offset = id%COLS*TILE + Math.floor(id/COLS)*TILE*WIDTH
    for(let i=0; i<TILE*TILE; i++) {
      const p = (offset+i%TILE+Math.floor(i/TILE)*WIDTH)*4
      image.data[p] = rgb[3*i]
      image.data[p+1] = rgb[3*i+1]
      image.data[p+2] = rgb[3*i+2]
      image.data[p+3] = 255
    }
  }
  return PNG.sync.write(image,{deflateLevel:3})
}

export function archive(number,title,tiles) {
  const finished = Date.now()
  const contributors = new Set(tiles.map(t=>t.guest)).size
  db.prepare('INSERT INTO gallery VALUES(?,?,?,?,?,?)').run(number,title,finished,contributors,SAMPLES,png(tiles))
}

export function gallery(req,res,next) {
  if (req.url === '/api/gallery') {
    const works = db.prepare('SELECT number,title,finished,contributors,samples FROM gallery ORDER BY number DESC').all()
    res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'})
    return res.end(JSON.stringify(works))
  }
  const match = req.url.match(/^\/api\/gallery\/(\d{1,9})\.png$/)
  if (!match) return next()
  const work = db.prepare('SELECT image FROM gallery WHERE number=?').get(Number(match[1]))
  if (!work) { res.writeHead(404); return res.end() }
  res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'private, max-age=86400'})
  res.end(work.image)
}
