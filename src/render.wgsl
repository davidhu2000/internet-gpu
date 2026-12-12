// Coordinates are in metres, +Y is up, +Z points into the valley.
struct Batch {
  origin: vec2u,
  size: vec2u,
  resolution: vec2u,
  seed: u32,
  samples: u32,
  sourceSize: vec2u,
  ink: array<vec4u,100>,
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
fn variant() -> u32 { return batch.seed%3u; }
fn parameter(i: u32) -> f32 {
  return f32(hash(batch.seed+i)>>8u)/16777216.;
}
fn hue(h: f32) -> vec3f {
  return .53+.47*cos(TAU*(vec3f(h)+vec3f(0.,.66,.33)));
}
fn sky(ray: vec3f) -> vec3f {
  let uv = ray.xy / max(.001,ray.z);
  let h = max(0.,ray.y);
  let k = parameter(1u);
  let m = parameter(2u);
  let f = fbm(uv*vec2f(3.,8.)+m*31.);
  let cloud = fbm(uv*vec2f(5.,36.)+f*2.);
  let field = stars(uv*115.)*.95+stars(uv*55.)*1.65;
  if(variant()==0u) {
    let glow = hue(.33+.24*k);
    let band = h-.32-.13*sin(uv.x*3.+m*5.)-.05*sin(uv.x*7.+k*6.);
    let curtain = exp(-abs(band-.09*f)*7.)*smoothstep(-.09,.025,band);
    let folds = fbm(vec2f(uv.x*18.-h*5.+f, h*2.)+k*10.);
    var c = vec3f(.001,.004,.018)+glow*.07*exp(-7.*h)+field*.68;
    c += curtain*(glow*mix(.04,.95,folds*folds) + vec3f(.14,.012,.19)*smoothstep(.04,.33,band));
    c += vec3f(.025,.017,.093)*cloud*cloud;
    if(ray.z<.25) { return c; }
    let off = uv - vec2f((m-.5)*.52,.32+.065*k);
    let r = length(off);
    let a = .2+k*.45;
    let q = vec2f(cos(a)*off.x-sin(a)*off.y,sin(a)*off.x+cos(a)*off.y);
    let ring = length(q*vec2f(1.,4.1));
    let radius = .115+.06*parameter(3u);
    if (r < radius) {
      let n = normalize(vec3f(off,sqrt(max(0.,radius*radius-r*r))));
      let light = max(0.,dot(n,normalize(vec3f(-.85,.48,-.19))));
      let gas = .24+fbm(vec2f(q.x*6.,q.y*120.+f*2.));
      c = vec3f(.003,.006,.019)+vec3f(.96,.63,.39)*gas*light;
      c += glow*.24*pow(1.-n.z,4.);
    }
    if ((r>radius || q.y<0.) && ring>radius*1.42 && ring<radius*2.6) {
      let stripe = noise(vec2f(ring*380.,k));
      c = mix(c,vec3f(.78,.53,.32)*(.2+stripe),select(.56,.08,abs(ring-radius*2.2)<.008));
    }
    return c;
  }
  let off = uv-vec2f((m-.5)*.62,.175);
  let r = length(off);
  let warm = hue(.025+.095*k);
  var c = mix(warm*.43,vec3f(.007,.012,.052),smoothstep(.0,.52,h));
  c += warm*.54*cloud*cloud + field*smoothstep(.25,.48,h);
  if (ray.z>.25) {
    c += warm*.8*exp(-r*6.) + vec3f(4.,1.8,.75)*(1.-smoothstep(.135,.136,r));
    if (r<.135 && fract(uv.y*37.)<.45-.95*uv.y) { c = c*.18; }
  }
  return c;
}

// Eroded ridges with a channel through the middle. Low ground is underwater.
fn height(p: vec2f) -> f32 {
  let valley = abs(p.x+.88*sin(p.y*.37+parameter(6u)*6.))-.14*p.y;
  let hills = smoothstep(-.4, 3.85 + .36*p.y, valley);
  let q = p * vec2f(.255,.19)+vec2f(parameter(5u),parameter(4u))*27.;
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
fn landscape(direction: vec3f) -> vec3f {
  var ro = vec3f(0.,1.12,0.);
  var rd = direction;
  var power = vec3f(1.);
  var rgb = vec3f(0.);
  for (var bounce=0; bounce<4; bounce++) {
    let t = hit(ro,rd);
    if (t==0.) { return rgb + power*sky(rd); }
    let p = ro+abs(t)*rd;
    let fog = 1.-exp(-.023*max(0.,abs(t)-3.));
    let haze = select(vec3f(.053,.041,.099)+vec3f(.58,.133,.04)*pow(max(0.,dot(rd,LIGHT)),14.),
                      vec3f(.017,.056,.11),variant()==0u);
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
        rgb += power*stone*select(vec3f(1.,.34,.09),vec3f(.07,.34,.48),variant()==0u)*cosine*1.7;
      }
      power *= stone;
      rd = hemisphere(n);
    }
  }
  return rgb;
}

// An orbital sculpture of mirror spheres and luminous satellites.
fn sculpture(direction: vec3f) -> vec3f {
  var ro = vec3f(0.,1.68,-4.5);
  var rd = direction;
  rd.y -= .15;
  rd = normalize(rd);
  var power = vec3f(1.);
  let phase = parameter(3u)*TAU;
  let tint = hue(parameter(2u));
  for (var bounce=0; bounce<7; bounce++) {
    var t = 200.;
    var surface = -1;
    var center = vec3f(0.);
    if(rd.y < -.001) { t = -ro.y/rd.y; surface=0; }
    for(var i=1; i<22; i++) {
      let j = f32(i);
      let a = phase+j*2.4;
      let orbital = 1.65+.16*j;
      var sphere = vec3f(cos(a)*orbital, .55+1.4*parameter(u32(i+5)), sin(a)*orbital*.65+2.);
      var radius = .16+parameter(u32(i+44))*.48;
      if(i==1){ sphere=vec3f(0.,1.69,1.45); radius=1.38; }
      let v = ro-sphere;
      let b = dot(v,rd);
      let det = b*b-dot(v,v)+radius*radius;
      if(det>0.) {
        let dist = -b-sqrt(det);
        if(dist>.001 && dist<t){ t=dist; surface=i; center=sphere; }
      }
    }
    if(surface<0) {
      let energy = pow(1.-abs(rd.y),9.);
      let panel = (1.-smoothstep(.012,.018,abs(rd.y-.42)))*3.;
      return power*(vec3f(.007,.009,.025)+tint*(.09+.66*energy)+panel+
        (1.-tint)*pow(max(0.,dot(rd,normalize(vec3f(-.55,.42,.75)))),24.)*2.);
    }
    if(surface>1 && surface%3==0) {return power*(1.1-tint)*3.;}
    let p = ro+t*rd;
    var n = normalize(p-center);
    if(surface==0) {
      n = vec3f(0.,1.,0.);
      power *= .38;
    } else {
      power *= select(vec3f(.95),mix(vec3f(.23),tint, .81),surface%2==0);
    }
    ro = p+n*.002;
    rd = normalize(reflect(rd,n)+hemisphere(n)*select(.016,.19,surface==0));
  }
  return vec3f(.005);
}
// Orthographic camera looking at a matte print. Integrate the ink coverage
// over each pixel and bounce off the paper into a two-tone studio sky.
fn poster(pixel: vec2u, jitter: vec2f) -> vec3f {
  let scale = vec2f(batch.sourceSize)/vec2f(batch.resolution);
  let p = (vec2f(pixel)+jitter)*scale;
  let texel = min(vec2u(p),batch.sourceSize-1u)-batch.origin*batch.sourceSize/batch.resolution;
  let i = texel.y*20u+texel.x;
  let ink = batch.ink[i/4u][i%4u];
  let color = vec3f(vec3u(ink,ink>>8u,ink>>16u)&vec3u(255u))/255.;
  let bounce = hemisphere(vec3f(0.,0.,1.));
  let light = mix(vec3f(.86,.91,1.),vec3f(1.14,1.09,1.),.5+.5*bounce.y);
  return pow(color,vec3f(2.2))*light;
}

fn trace(direction: vec3f) -> vec3f {
  if (variant()==1u) {return sculpture(direction);}
  return landscape(direction);
}

@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if(any(id.xy>=batch.size)) { return; }
  let pixel = batch.origin+id.xy;
  let index = pixel.x+pixel.y*batch.resolution.x;
  var sum = vec3f(0.);
  for(var s=0u; s<batch.samples; s++) {
    state = hash(index ^ hash(batch.seed+s+371u));
    let jitter = vec2f(random(),random());
    if (batch.seed==0u) {
      sum += poster(pixel,jitter);
      continue;
    }
    let uv = (vec2f(pixel)+jitter-vec2f(batch.resolution)*.5)/f32(batch.resolution.y);
    let direction = normalize(vec3f(uv.x,.135-uv.y,1.));
    sum += min(trace(direction),vec3f(12.));
  }
  output[id.x+id.y*batch.size.x] = vec4f(sum/f32(batch.samples),1.);
}
