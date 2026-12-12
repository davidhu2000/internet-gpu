# The Internet’s GPU

A collaborative mystery gallery. The canvas starts black. Each finished tile
reveals a little more of the picture, and the last one unlocks its title.

## Local preview

Use Node.js 24. Run `npm ci`, then `npm run dev` and open
[localhost:8794](http://localhost:8794/). Use two browser profiles side by
side for independent contributions. The server listens only on loopback.

- **Start rendering** and **Resume rendering** run the graphics worker in one click.
  The server paces tiles while the tab is in the background. The browser may
  throttle or suspend hidden tabs. Pause, close the tab or disconnect to stop.
  Spectators can watch without contributing.
- **My tiles** highlights tiles credited to this browser in the current round.
  The browser ID is random and stored locally. Tabs in one profile share credit.
- **Save image** downloads the current reveal, with missing tiles left black.
- **Gallery** contains only completed work. Select an image for a full-size
  view or choose **Save PNG**. A round stays visible for 15 seconds after
  completion, then the next mystery opens. Rendering requires a new opt-in.

## Rendering

The server leases a random unclaimed tile to each active worker. A lease
expires after 30 seconds or returns to the pool on pause or disconnect. Each
16 × 16 tile is rendered once with 256 paths per pixel. There are 5,184 tiles
and 339,738,624 paths per 1,536 × 864 image. The shader runs through WebGPU
or a WebGL 2 fragment shader generated from the same source using Naga.

The opening mystery uses a printed illustration. The server sends only the
source pixels for each leased tile. The GPU samples ink coverage and diffuse
lighting. Subsequent rounds rotate through three procedural scene families,
using a seed to vary each composition. The browser never loads a finished
image behind the canvas.

SQLite stores the active seed and all completed tiles under `.data/`. The
last tile, PNG archive, and removal of the completed round from the live queue
commit together. Keep this directory across restarts. New
installations start with an empty gallery.

## Scope

Run `npm run build` for type checking and a production client bundle. The
live app also needs the Node WebSocket server. This is a local prototype for
trusted contributors. It checks leases, sizes and ranges but cannot prove
submitted pixels are correct. Public hosting would need result verification,
rate limits and a bandwidth budget. No public deployment is configured.
