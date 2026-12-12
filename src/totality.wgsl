// Totality. Coordinates are in metres, +Y is up, +Z points into the valley.
struct Batch {
  origin: vec2u,
  size: vec2u,
  resolution: vec2u,
  first: u32,
  samples: u32,
}
@group(0) @binding(0) var<uniform> batch: Batch;
@group(0) @binding(1) var<storage, read_write> output: array<vec4f>;
var<private> state: u32;
const TAU = 6.283185307;
const LIGHT = vec3f(0.0, 0.282, 0.9594);

fn hash(v: u32) -> u32 {
  var x = (v ^ (v >> 16u)) * 0x7feb352du;
  x = (x ^ (x >> 15u)) * 0x846ca68bu;
  return x ^ (x >> 16u);
}
fn random() -> f32 {
  state = state * 1664525u + 1013904223u;
  return f32(hash(state) >> 8u) * (1.0 / 16777216.0);
}
fn lattice(p: vec2i) -> f32 {
  return f32(hash(u32(p.x) * 0x1f123bb5u + u32(p.y) * 0x5f356495u) >> 8u) * (1.0 / 16777216.0);
}
fn noise(p: vec2f) -> f32 {
  let i = vec2i(floor(p));
  let f = fract(p);
  let s = f*f*(3.0-2.0*f);
  return mix(mix(lattice(i), lattice(i+vec2i(1,0)), s.x),
             mix(lattice(i+vec2i(0,1)), lattice(i+vec2i(1,1)), s.x), s.y);
}
fn fbm(q: vec2f) -> f32 {
  var p = q;
  var n = 0.0;
  var a = 0.5;
  for(var i=0; i<6; i++) {
    n += a*noise(p);
    p = vec2f(p.x*1.66+p.y*1.23, p.y*1.66-p.x*1.23)+8.3;
    a *= 0.5;
  }
  return n;
}
fn stars(p: vec2f) -> f32 {
  let cell = vec2i(floor(p));
  let r = lattice(cell);
  let center = vec2f(lattice(cell+22), lattice(cell-51))*.8+.1;
  let d = length(fract(p)-center);
  return pow(r, 33.0) * (1.0-smoothstep(0.0, .085, d));
}
fn sky(ray: vec3f) -> vec3f {
  let uv = ray.xy / max(.001,ray.z);
  let h = max(0.0, ray.y);
  let off = uv - vec2f(0,.294);
  let r = length(off);
  let dir = off/max(.0001,r);
  let pole = fbm(uv*vec2f(2.7,5.2)+5.7);
  let mist = fbm(uv*vec2f(6.,33.)+pole*2.);
  var col = mix(vec3f(.082,.04,.157), vec3f(.001,.008,.031), smoothstep(.06,.47,h));
  col += vec3f(.95,.17,.045)*exp(-h*10.)*(.32+.68*exp(-abs(ray.x)*3.));
  col += vec3f(.016,.014,.064)*pole*pole;
  col += vec3f(.32,.085,.054) * smoothstep(.47,.80,mist)*exp(-h*5.);
  col += vec3f(.78,.84,1.) * (stars(uv*95.)*.85+stars(uv*52.)*1.5)*smoothstep(.06,.42,h);
  if(ray.z<.25) { return col; }
  let rim = r-.183;
  if (rim<0.) {
    let glow = pow(r/.183, 4.);
    return vec3f(.0016,.001,.005)+glow*vec3f(.009,.0018,.006);
  }
  let rays = fbm(dir*9.+r*6.) + .33*fbm(dir*50.);
  let fire = fbm(dir*40.+r*98.);
  let spread = .045+.13*rays*rays;
  let streak = .6 + .6*dir.x*dir.x;
  col += vec3f(1.,.19,.04)*exp(-rim/spread)*(.1+.42*rays)*streak;
  col += vec3f(1.,.115,.013)*exp(-rim*44.)*(.6+fire*1.8);
  col += vec3f(1.,.43,.1)*exp(-rim*210.)*(1.+fire*4.);
  col += vec3f(1.,.84,.52)*(1.-smoothstep(.003,.005+fire*.003,rim))*4.;
  let flare = length(off-vec2f(-.132,-.132));
  col += vec3f(1.,.51,.16)*.001/(.00004+flare*flare);
  return col;
}

// Eroded ridges with a channel through the middle. Low ground is underwater.
fn height(p: vec2f) -> f32 {
  let valley = abs(p.x+.88*sin(p.y*.37))-.14*p.y;
  let hills = smoothstep(-.4, 3.85 + .36*p.y, valley);
  let q = p * vec2f(.255,.19);
  let fold = fbm(q*.42+19.1);
  let ridge = .58 - abs(fbm(q+fold*1.6)-.45);
  let rock = (.13 + fold * .56)*ridge*ridge*(2.2+p.y*1.96);
  return hills*rock + (.47-noise(q*1.65))*.87 - .84 + .019*p.y;
}
fn normal(p: vec2f) -> vec3f {
  let e = vec2f(.012,0.);
  return normalize(vec3f(height(p-e)-height(p+e),2.*e.x,height(p-e.yx)-height(p+e.yx)));
}
// The lake is a plane with a multiscale ripple normal field.
fn water(p: vec2f) -> vec3f {
  let w = p*vec2f(1.2,7.);
  let swell = fbm(w*.6);
  let micro = vec2f(random(),random())-.5;
  let d = vec2f(noise(w+13.),noise(w*2.4+swell))-.5;
  let slope = d*vec2f(.077,.077) + micro*.014 + vec2f(.0,(swell-.5)*.078);
  return normalize(vec3f(slope.x,1.,slope.y));
}
fn hit(ro: vec3f, rd: vec3f) -> f32 {
  var t = .035;
  var limit = 65.;
  if (rd.y<0.) { limit = min(limit, -ro.y/rd.y); }
  for(var i=0; i<155; i++) {
    if (t>=limit) { break; }
    let p = ro+t*rd;
    if (p.y>22. || p.z<0. || p.z>48. || abs(p.x)>45.) { break; }
    let d = p.y-height(p.xz);
    if (d<.002) { return t; }
    t += clamp(d*.41, .014+t*.0027, 2.4);
  }
  if (limit<65.) { return -limit; }
  return 0.;
}
fn hemisphere(n: vec3f) -> vec3f {
  let a = random()*TAU;
  let z = random()*2.-1.;
  let xy = sqrt(1.-z*z);
  return normalize(n+vec3f(cos(a)*xy,z,sin(a)*xy));
}
fn trace(direction: vec3f) -> vec3f {
  var ro = vec3f(0.,1.12,0.);
  var rd = direction;
  var power = vec3f(1.);
  var rgb = vec3f(0.);
  for (var bounce=0; bounce<4; bounce++) {
    let t = hit(ro,rd);
    if (t==0.) { return rgb + power*sky(rd); }
    let p = ro+abs(t)*rd;
    let fog = 1.-exp(-.023*max(0.,abs(t)-3.));
    let haze = vec3f(.053,.041,.099)+vec3f(.58,.133,.04)*pow(max(0.,dot(rd,LIGHT)),14.);
    rgb += power*fog*haze;
    power *= 1.-fog;
    if(t<0.) {
      let n = water(p.xz);
      let fresnel = .17+.83*pow(1.-clamp(-dot(rd,n),0.,1.),5.);
      power *= vec3f(.91,.94,1.)*fresnel;
      rd = reflect(rd,n);
      rd.y = max(.001,rd.y);
      ro = vec3f(p.x,.009,p.z);
    } else {
      let n = normal(p.xz);
      let stone = vec3f(.098,.103,.143)*(.36+fbm(p.xz*3.));
      ro = p + n*.023;
      let angle = random()*TAU;
      let sun = normalize(LIGHT + .18*vec3f(cos(angle),sin(angle),0.));
      let cosine = max(dot(n,sun),0.);
      if (cosine>.0 && hit(ro,sun)==0.) {
        rgb += power*stone*vec3f(1.,.34,.09)*cosine*1.7;
      }
      power *= stone;
      rd = hemisphere(n);
    }
  }
  return rgb;
}

@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if(any(id.xy>=batch.size)) { return; }
  let pixel = batch.origin+id.xy;
  let index = pixel.x+pixel.y*batch.resolution.x;
  var sum = vec3f(0.);
  for(var s=0u; s<batch.samples; s++) {
    state = hash(index ^ hash(batch.first+s+371u));
    let jitter = vec2f(random(),random());
    let uv = (vec2f(pixel)+jitter-vec2f(batch.resolution)*.5)/f32(batch.resolution.y);
    let direction = normalize(vec3f(uv.x,.135-uv.y,1.));
    sum += min(trace(direction),vec3f(12.));
  }
  output[id.x+id.y*batch.size.x] = vec4f(sum/f32(batch.samples),1.);
}
