# The Internet’s GPU

A collaborative mystery gallery. The canvas starts black. Each finished tile
reveals a little more of the picture, and the last one unlocks its title.

## Local preview

Use Node.js 24. Run `npm ci`, then `npm run dev` and open
[localhost:8794](http://localhost:8794/). Use two browser profiles side by
side for independent contributions. Wrangler runs the same Worker locally
with an isolated database under `.wrangler/state/`. Restart the command
after editing the frontend to rebuild the static assets.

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

One Cloudflare Durable Object coordinates the shared canvas over WebSockets.
SQLite stores the active round and completed tiles in groups of up to 16.
The server flushes partial groups after one second. A sudden restart may
discard the last unflushed group. The PNG archive and removal of the active
round commit together. Clients must hold a valid lease and submit samples
within range. The server cannot prove the pixels were computed honestly.

## Deployment

The frontend lives at [davidhu.io/internet-gpu/](https://davidhu.io/internet-gpu/).
GitHub Pages publishes the client from `main`. The Pages workflow builds
with the project base path and sets `VITE_API_ORIGIN` to the Worker origin.
Only the built client goes to Pages. The opening illustration is bundled
with the Worker and is also visible to anyone browsing this repository.

To publish the backend, run **Actions → Cloudflare Worker → Run workflow**
on `main` with **Publish the Worker to Cloudflare** checked. Leaving it
unchecked runs a dry run. Only the publish step reads the repository
secrets `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`. The Worker uses
one SQLite-backed Durable Object. No separate database or bucket is required.
