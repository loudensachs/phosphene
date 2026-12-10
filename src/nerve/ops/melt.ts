import type { OpDef } from '../types';

// ------------------------------------------------------------------------------------------------
// Melt Out: the subject melts into black, datamoshed sludge that drips and drains away, and the background is
// painted in behind them so it looks like nobody was ever there. The clean background (the "plate") is learnt
// from the footage itself wherever the person isn't standing; holes it has never seen are filled from around them.
// A Reference input (the same footage frozen on a frame where the person is elsewhere) makes the paint-out exact.
// ------------------------------------------------------------------------------------------------

/** Lucas-Kanade motion of `cur` against `prv`, in uv. */
const FLOW = /* wgsl */`
fn lc(q: vec2f) -> f32 { return luma(textureSampleLevel(src, smp, q, 0.0).rgb); }
fn lp(q: vec2f) -> f32 { return luma(textureSampleLevel(prv, smp, q, 0.0).rgb); }
fn flow(q: vec2f, stp: f32) -> vec2f {
  let d = vec2f(stp) / g.res;
  var a = 1e-4; var b = 0.0; var cc = 1e-4; var ex = 0.0; var ey = 0.0;
  for (var j = -2; j <= 2; j++) {
    for (var i = -2; i <= 2; i++) {
      let s = q + vec2f(f32(i), f32(j)) * d;
      let ix = (lc(s + vec2f(d.x, 0.0)) - lc(s - vec2f(d.x, 0.0))) * 0.5;
      let iy = (lc(s + vec2f(0.0, d.y)) - lc(s - vec2f(0.0, d.y))) * 0.5;
      let it = lc(s) - lp(s);
      a += ix * ix; b += ix * iy; cc += iy * iy; ex += ix * it; ey += iy * it;
    }
  }
  let det = a * cc - b * b;
  if (det < 1e-7) { return vec2f(0.0); }
  var v = vec2f(-(cc * ex - b * ey), -(a * ey - b * ex)) / det;
  let l = length(v);
  if (l > 4.0) { v = v * (4.0 / l); }
  return v * d;
}
`;

/** Block size at uv: square 16px macroblocks for Block drip; for Broken stream a mix of 8–64px blocks and long
 *  flat slabs that change every few frames, like a stream decoded with half its data missing. */
const VBLOCK = /* wgsl */`
fn vblock(uv: vec2f, fr: f32, sc: f32, style: i32) -> vec2f {
  let px = vec2f(1.0) / g.res;
  if (style == 0) { return vec2f(16.0 * sc) * px; }
  let big = floor(uv / (vec2f(64.0 * sc) * px));
  let lv = floor(hash21(big + vec2f(fr * 0.37, 5.1)) * 4.0);
  let b = 64.0 * sc / exp2(lv);
  let wide = select(1.0, 4.0, hash21(big * 1.7 + vec2f(fr, 2.0)) > 0.72);
  return vec2f(b * wide, b) * px;
}
`;

const STYLES = ['Block drip', 'Broken stream', 'Symbiote', 'Liquid trail'];
const DIRS = ['Head first', 'Feet first', 'Patches', 'All at once'];
const VIEWS = ['Result', 'Clean plate', 'Sludge', 'Melt map'];

const meltout: OpDef = {
  type: 'meltout', label: 'Melt Out', category: 'Filter', output: 'tex', animated: true,
  inputs: [{ name: 'src', type: 'tex' }, { name: 'mask', type: 'tex' }, { name: 'ref', type: 'tex', optional: true }],
  keywords: 'melt sludge tar goo drip datamosh paint out remove person erase clean plate disappear vanish dissolve subject',
  help: 'Melts the masked subject into black, datamoshed sludge that drips down and drains away (or, in the Broken stream style, hangs in a weightless glitch trail behind the motion), and paints the background in behind them so nobody was ever there. Connect a Person Matte to Mask. The clean background is learnt from the footage wherever the person isn\'t; for an exact paint-out, connect Reference: the same footage frozen (speed 0) on a frame where the person is somewhere else. Works best on a locked-off camera. Plays from the start of the shot: the background is learnt as it goes.',
  params: [
    { k: 'float', name: 'start', def: 1.5, min: 0, max: 600, unit: 's', help: 'When the melt begins.' },
    { k: 'float', name: 'melt', label: 'Melt time', def: 1.8, min: 0.05, max: 20, unit: 's', help: 'How long the body takes to turn to sludge.' },
    { k: 'float', name: 'drain', label: 'Drain time', def: 2.2, min: 0.05, max: 20, unit: 's', help: 'After the melt, how long the sludge takes to run away.' },
    { k: 'enum', name: 'style', options: STYLES, def: 0, help: 'Block drip: square macroblocks that sink into ragged drips. Broken stream: torn slices and blocks of every size, floating in a weightless trail behind the motion instead of falling. Symbiote: a glossy black living liquid that crawls over the body, throws out tendrils and pulls itself into blobs. Liquid trail: the symbiote liquid with weight: it streams off behind the motion, carries its momentum, arcs down to the ground and pools, with torn broken-stream glitches through it.' },
    { k: 'float', name: 'gravity', def: 1, min: 0, max: 3, help: 'Liquid trail: how hard what streams off the body falls.' },
    { k: 'float', name: 'hang', label: 'Hang time', def: 0.35, min: 0, max: 2, unit: 's', help: 'Liquid trail: how long what streams off floats behind the motion before it starts to fall.' },
    { k: 'enum', name: 'dir', label: 'Melts', options: DIRS, def: 0 },
    { k: 'float', name: 'mosh', label: 'Datamosh', def: 1, min: 0, max: 2, help: 'How hard the body breaks up into moshed blocks along the melting edge.' },
    { k: 'float', name: 'flow', label: 'Runniness', def: 1, min: 0, max: 3, help: 'How fast the sludge falls.' },
    { k: 'float', name: 'drips', def: 0.7, min: 0, max: 1, help: 'How much the sludge breaks into separate drips and streaks.' },
    { k: 'float', name: 'gloss', def: 0.35, min: 0, max: 2, help: 'Wet highlights on the sludge.' },
    { k: 'float', name: 'smear', label: 'Colour bleed', def: 0.6, min: 0, max: 1, help: 'How much of the person\'s colour stays smeared through the sludge before it goes black.' },
    { k: 'color', name: 'tint', label: 'Sludge colour', def: [0.015, 0.012, 0.014, 1] },
    { k: 'float', name: 'floor', label: 'Ground', def: 0.97, min: 0.3, max: 1, help: 'Height (from the top) where the sludge pools instead of falling further.' },
    { k: 'float', name: 'grow', label: 'Paint-out margin', def: 0.012, min: 0, max: 0.06, help: 'How far past the matte the background is painted in, to catch hair and motion blur.' },
    { k: 'float', name: 'learn', label: 'Plate update', def: 0.35, min: 0.01, max: 1, help: 'How quickly the learnt background follows changes in light.' },
    { k: 'enum', name: 'view', label: 'Show', options: VIEWS, def: 0, help: 'Clean plate shows the painted background, to check the paint-out.' },
  ],
  passes: {
    // r = live (dilated) matte, g = how melted this part of the body is, b = the melting edge, a = raw matte
    map: {
      inputs: ['mask'], fields: [['k', 'f32'], ['dir', 'i32'], ['grow', 'f32'], ['t', 'f32']],
      body: /* wgsl */`
fn mk(q: vec2f) -> f32 { let m = textureSampleLevel(mask, smp, q, 0.0); return sat(luma(m.rgb) * m.a); }
fn op(uv: vec2f) -> vec4f {
  let raw = mk(uv);
  var m = raw;
  let r = u.grow * vec2f(1.0 / g.aspect, 1.0);
  for (var i = 0; i < 16; i++) {
    let a = f32(i) * 0.3926991;
    m = max(m, mk(uv + vec2f(cos(a), sin(a)) * r));
    m = max(m, mk(uv + vec2f(cos(a), sin(a)) * r * 0.5));
  }
  // where in the body (0 = top, 1 = bottom) this pixel sits, column by column
  var up = 0.0; var dn = 0.0;
  let st = 0.02;
  for (var i = 1; i <= 40; i++) { if (mk(uv - vec2f(0.0, st * f32(i))) < 0.3) { break; } up += 1.0; }
  for (var i = 1; i <= 40; i++) { if (mk(uv + vec2f(0.0, st * f32(i))) < 0.3) { break; } dn += 1.0; }
  let h = (up + 0.5) / (up + dn + 1.0);
  let n = fbm(vec3f(uv * vec2f(g.aspect, 1.0) * 5.0, u.t * 0.4), 4, 2.0, 0.5) * 0.5 + 0.5;
  var x = h;
  if (u.dir == 1) { x = 1.0 - h; }
  if (u.dir == 2) { x = n; }
  if (u.dir != 2) { x = x + (n - 0.5) * 0.35; }
  let e = u.k * 1.5 - 0.2;
  var melted = 1.0 - smoothstep(e - 0.05, e + 0.05, x);
  var edge = 1.0 - smoothstep(0.0, 0.16, abs(x - e));
  if (u.dir == 3) { melted = step(0.999, u.k); edge = sin(u.k * 3.14159); }
  if (u.k <= 0.0) { melted = 0.0; edge = 0.0; }
  if (u.k >= 1.0) { melted = 1.0; }
  return vec4f(m, melted, edge * step(0.01, u.k), raw);
}`,
    },
    // the learnt background: refreshed wherever the person isn't, kept wherever they are
    plate: {
      inputs: ['prev', 'src', 'map', 'refr'], fields: [['learn', 'f32']],
      body: /* wgsl */`
fn op(uv: vec2f) -> vec4f {
  let p = textureSampleLevel(prev, smp, uv, 0.0);
  let c = textureSampleLevel(src, smp, uv, 0.0).rgb;
  let m = textureSampleLevel(map, smp, uv, 0.0).r;
  var o = p;
  if (u.has_refr > 0.5 && p.a < 0.99) { o = vec4f(textureSampleLevel(refr, smp, uv, 0.0).rgb, 0.98); }
  if (m < 0.02) {
    let w = select(u.learn, 1.0, p.a < 0.99);
    o = vec4f(mix(o.rgb, c, w), 1.0);
  }
  return o;
}`,
    },
    // push-pull hole fill: average what is known down a pyramid, then fill each hole from the level above
    down: {
      inputs: ['hi'], fields: [],
      body: /* wgsl */`
fn op(uv: vec2f) -> vec4f {
  let d = 0.25 / g.res;
  var s = vec3f(0.0); var w = 0.0;
  for (var j = 0; j < 2; j++) { for (var i = 0; i < 2; i++) {
    let q = textureSampleLevel(hi, smp, uv + (vec2f(f32(i), f32(j)) * 2.0 - 1.0) * d, 0.0);
    let a = select(0.0, 1.0, q.a > 0.5);
    s += q.rgb * a; w += a;
  } }
  if (w < 0.5) { return vec4f(0.0); }
  return vec4f(s / w, 1.0);
}`,
    },
    up: {
      inputs: ['fine', 'coarse'], fields: [],
      body: /* wgsl */`
fn op(uv: vec2f) -> vec4f {
  let f = textureSampleLevel(fine, smp, uv, 0.0);
  let c = textureSampleLevel(coarse, smp, uv, 0.0);
  if (f.a > 0.5) { return vec4f(f.rgb, 1.0); }
  return vec4f(c.rgb, 1.0);
}`,
    },
    // Liquid trail physics: each pixel's velocity (px per frame at 720p) and age since it left the body.
    // On the body it moves with the body (a little slower, so it trails); once off it keeps its momentum,
    // floats for the hang time, then gravity takes it in an arc down to the ground, where it slides to a stop.
    vel: {
      inputs: ['vp', 'src', 'prv', 'map'], fields: [['grav', 'f32'], ['hang', 'f32'], ['floor', 'f32'], ['t', 'f32'], ['dr', 'f32']],
      body: FLOW + /* wgsl */`
fn op(uv: vec2f) -> vec4f {
  let px = vec2f(1.0) / g.res;
  let sc = g.res.y / 720.0;
  let here = textureSampleLevel(vp, smp, uv, 0.0);
  var v = textureSampleLevel(vp, smp, uv - here.xy * sc * px, 0.0);   // velocity carries itself along
  let mp = textureSampleLevel(map, smp, uv, 0.0);
  if (mp.a > 0.5) {
    let f = flow(uv, 4.0 * sc) / (px * sc);
    v = vec4f(f * 0.7, 0.0, 1.0);
  } else {
    v.z += 1.0 / 25.0;
    // parts let go at different moments, so it drops in strands, not one sheet
    let stagger = (snoise(vec3f(uv * vec2f(g.aspect, 1.0) * 7.0, 3.1)) * 0.5 + 0.5) * (0.25 + u.hang * 0.6);
    let fallOn = smoothstep(u.hang * 0.4, u.hang + 0.15, v.z - stagger);
    v.y += 0.55 * u.grav * fallOn * (1.0 + u.dr);
    v = vec4f(v.xy * 0.985, v.z, 1.0);
    // a little turbulence, so streams don't fall dead straight
    let q = uv * vec2f(g.aspect, 1.0) * 4.0;
    v.x += snoise(vec3f(q, u.t * 0.8)) * 0.12;
    if (uv.y >= u.floor) { v = vec4f(v.x * 0.88, min(v.y, 0.0), v.z, 1.0); }
  }
  let l = length(v.xy);
  if (l > 40.0) { v = vec4f(v.xy * (40.0 / l), v.z, 1.0); }
  return v;
}`,
    },
    // the sludge: falls in streaks, pools on the ground, carries smeared, moshed colour that goes to tar
    sludge: {
      inputs: ['fb', 'src', 'prv', 'map', 'vel'],
      fields: [['k', 'f32'], ['dr', 'f32'], ['flow', 'f32'], ['drips', 'f32'], ['smear', 'f32'], ['tint', 'vec4f'], ['floor', 'f32'], ['t', 'f32'], ['mosh', 'f32'], ['style', 'i32']],
      body: FLOW + VBLOCK + /* wgsl */`
fn curl2(q: vec2f, tt: f32) -> vec2f {
  let e = 0.02;
  return vec2f(snoise(vec3f(q + vec2f(0.0, e), tt)) - snoise(vec3f(q - vec2f(0.0, e), tt)),
              -(snoise(vec3f(q + vec2f(e, 0.0), tt)) - snoise(vec3f(q - vec2f(e, 0.0), tt)))) / (2.0 * e);
}
// a living liquid: follows the body, slithers on curl noise, holds together by surface tension, reaches out in tendrils
fn symbiote(uv: vec2f, mp: vec4f) -> vec4f {
  let px = vec2f(1.0) / g.res;
  let sc = g.res.y / 720.0;
  let q = uv * vec2f(g.aspect, 1.0);
  var v = flow(uv, 4.0 * sc) * 0.95;
  v += (curl2(q * 3.5, u.t * 0.45) + curl2(q * 10.0, u.t * 1.2) * 0.45) * (0.7 + 2.2 * u.dr) * u.flow * px.y * sc * 1.6;
  v.y += 0.5 * u.flow * px.y * sc;   // a little weight, so it sags
  let p0 = uv - v;
  let d = 1.5 * sc * px;
  let c0 = textureSampleLevel(fb, smp, p0, 0.0).a;
  let nb = textureSampleLevel(fb, smp, p0 + vec2f(d.x, 0.0), 0.0).a + textureSampleLevel(fb, smp, p0 - vec2f(d.x, 0.0), 0.0).a
         + textureSampleLevel(fb, smp, p0 + vec2f(0.0, d.y), 0.0).a + textureSampleLevel(fb, smp, p0 - vec2f(0.0, d.y), 0.0).a;
  var a = mix(c0, (c0 * 4.0 + nb) / 8.0, 0.6);
  // surface tension: thin film pulls back, thick liquid fills in, so it beads into blobs that merge and pinch off
  a = a + (smoothstep(0.3, 0.7, a) - a) * 0.22;
  // tendrils: spikes reach out from the body's outline and the melting edge along the flow
  let n = snoise(vec3f(q * 26.0 + v * 400.0, u.t * 1.6)) * 0.5 + 0.5;
  let rim = mp.r * (1.0 - mp.a);
  let reach = sat(rim * 1.6 + mp.b * mp.a) * sat(u.k * 2.5) * (1.0 - u.dr);
  a = max(a, smoothstep(0.62, 0.78, n) * reach * u.drips * 1.2);
  // the body is swallowed where it has melted
  let inj = mp.a * mp.g * (1.0 - smoothstep(0.0, 0.35, u.dr));
  a = max(a, inj);
  // what's left behind thins and beads up; once it drains, the blobs shrink away
  a = a * mix(0.993 - 0.045 * u.dr, 1.0, mp.a * (1.0 - u.dr)) - 0.003 * u.dr;
  return vec4f(u.tint.rgb, clamp(a, 0.0, 1.0));
}
// the symbiote liquid carried by the velocity field: streams off, arcs down, pools
fn liquidTrail(uv: vec2f, mp: vec4f) -> vec4f {
  let px = vec2f(1.0) / g.res;
  let sc = g.res.y / 720.0;
  let q = uv * vec2f(g.aspect, 1.0);
  let vl = textureSampleLevel(vel, smp, uv, 0.0);
  var v = vl.xy * sc * px;
  v += curl2(q * 6.0, u.t * 0.9) * 0.25 * u.flow * px.y * sc;
  let p0 = uv - v;
  let d = 1.5 * sc * px;
  let c0 = textureSampleLevel(fb, smp, p0, 0.0).a;
  let nb = textureSampleLevel(fb, smp, p0 + vec2f(d.x, 0.0), 0.0).a + textureSampleLevel(fb, smp, p0 - vec2f(d.x, 0.0), 0.0).a
         + textureSampleLevel(fb, smp, p0 + vec2f(0.0, d.y), 0.0).a + textureSampleLevel(fb, smp, p0 - vec2f(0.0, d.y), 0.0).a;
  var a = mix(c0, (c0 * 4.0 + nb) / 8.0, 0.5);
  if (uv.y >= u.floor) {
    // on the ground: what lands from above piles up into a puddle and spreads along the floor
    let fall = max(vl.y, 3.0) * sc * px.y;
    let above = textureSampleLevel(fb, smp, uv - vec2f(v.x, fall), 0.0).a;
    let side = max(textureSampleLevel(fb, smp, uv + vec2f(2.0 * d.x, 0.0), 0.0).a, textureSampleLevel(fb, smp, uv - vec2f(2.0 * d.x, 0.0), 0.0).a);
    a = max(max(a, above), side * 0.93);
  }
  a = a + (smoothstep(0.3, 0.7, a) - a) * 0.22;
  let n = snoise(vec3f(q * 26.0 + v * 400.0, u.t * 1.6)) * 0.5 + 0.5;
  let rim = mp.r * (1.0 - mp.a);
  let reach = sat(rim * 1.6 + mp.b * mp.a) * sat(u.k * 2.5) * (1.0 - u.dr);
  a = max(a, smoothstep(0.64, 0.8, n) * reach * u.drips);
  let inj = mp.a * mp.g * (1.0 - smoothstep(0.0, 0.35, u.dr));
  a = max(a, inj);
  // what the body has just left behind tears into streaks along the direction it was moving
  let off = (1.0 - mp.a) * step(vl.z, 0.05) * step(0.01, u.k);   // the first frame after the body moves on
  if (off > 0.0) {
    let dir = normalize(vl.xy + vec2f(1e-3, 0.0));
    let perp = vec2f(-dir.y, dir.x);
    let sn = snoise(vec3f(dot(q, perp) * 13.0, dot(q, dir) * 1.2, 0.0)) * 0.5 + 0.5;
    a *= mix(1.0, smoothstep(0.44, 0.56, sn), off);
  }
  // streams thin as they stretch; puddles dry slowly; once it drains, everything shrinks away
  let onFloor = select(0.0, 1.0, uv.y >= u.floor);
  a = a * mix(mix(0.992, 0.998, onFloor) - 0.05 * u.dr, 1.0, mp.a * (1.0 - u.dr)) - 0.003 * u.dr;
  return vec4f(u.tint.rgb, clamp(a, 0.0, 1.0));
}
fn op(uv: vec2f) -> vec4f {
  let px = vec2f(1.0) / g.res;
  let mp = textureSampleLevel(map, smp, uv, 0.0);
  if (u.style == 2) { return symbiote(uv, mp); }
  if (u.style == 3) { return liquidTrail(uv, mp); }
  let sc = g.res.y / 720.0;
  let fr = floor(u.t * 25.0 / 4.0);   // glitched vectors hold for a few frames, so blocks smear into streaks
  // P-frame macroblocks: every 16px block gets one motion vector, so everything moves in square chunks
  let bs = vblock(uv, fr, sc, u.style);
  let cell = floor(uv / bs);
  let cc = (cell + 0.5) * bs;
  let stream = u.style == 1;
  // the footage's own motion drags the sludge along with the body, the way stale pixels follow a datamosh;
  // a broken stream drags it less, so it lags behind the body as a trail
  var v = flow(cc, 5.0 * sc) * select(1.2 + 1.4 * u.mosh, 0.55 + 0.35 * u.mosh, stream);
  // block columns sink at different, stepped speeds, so it tears into ragged block drips
  let colr = hash21(vec2f(cell.x, 17.0));
  let fall = (2.0 + 5.0 * u.k + 12.0 * u.dr) * u.flow * sc * px.y;
  if (!stream) { v.y += fall * mix(1.0, 0.15 + 2.2 * colr * colr, u.drips) * select(1.0, 0.0, uv.y >= u.floor); }
  else {
    // weightless: the trail drifts and curls slowly where it was left, a little faster once it drains
    let q = uv * vec2f(g.aspect, 1.0) * 3.0;
    let e = 0.03;
    let cv = vec2f(snoise(vec3f(q + vec2f(0.0, e), u.t * 0.3)) - snoise(vec3f(q - vec2f(0.0, e), u.t * 0.3)),
                   -(snoise(vec3f(q + vec2f(e, 0.0), u.t * 0.3)) - snoise(vec3f(q - vec2f(e, 0.0), u.t * 0.3)))) / (2.0 * e);
    v += cv * (0.6 + 2.5 * u.dr) * u.flow * px.y * sc;
  }
  // broken vectors: some blocks freeze, some jump to a random nearby block, some smear sideways
  let r1 = hash21(cell + vec2f(fr * 1.37, fr * 0.71));
  let r2 = hash21(cell * 1.91 + vec2f(fr * 0.53, 3.3));
  if (r1 < 0.1 * u.mosh) { v = vec2f(0.0); }
  else if (r1 > 1.0 - 0.07 * u.mosh) { v += (vec2f(r2, hash21(cell.yx + fr)) - 0.5) * bs * 3.0; }
  else if (r1 > 1.0 - 0.16 * u.mosh) { v.x += (r2 - 0.5) * bs.x * 1.5; }
  var o = textureSampleLevel(fb, smp, uv - v, 0.0);
  if (stream) {
    // torn slices: bands of rows jump sideways, or smear the last good pixel across the rest of the row
    let bh = (4.0 + 36.0 * hash11(floor(uv.y * 23.0) + fr * 3.7)) * sc * px.y;
    let band = floor(uv.y / bh);
    let rb = hash21(vec2f(band, fr * 1.9));
    if (rb > 1.0 - 0.09 * u.mosh) { o = textureSampleLevel(fb, smp, uv - v + vec2f((hash11(band + fr) - 0.5) * 0.05, 0.0), 0.0); }
    else if (rb < 0.05 * u.mosh) {
      // smear the last good pixel along the row, but only so far
      let cut = hash11(band * 7.1 + fr);
      let len = 0.02 + 0.07 * hash11(band * 3.3 + fr);
      let x = select(uv.x, cut, uv.x > cut && uv.x < cut + len);
      o = textureSampleLevel(fb, smp, vec2f(x, uv.y) - v, 0.0);
    }
  }
  if (!stream && uv.y >= u.floor) {
    // on the ground: what lands piles up and spreads sideways a little
    let here = textureSampleLevel(fb, smp, uv, 0.0);
    let side = max(textureSampleLevel(fb, smp, uv + vec2f(bs.x * 0.25, 0.0), 0.0), textureSampleLevel(fb, smp, uv - vec2f(bs.x * 0.25, 0.0), 0.0));
    o = max(max(o, here), side * 0.9);
  }
  // the P-frame residue: this frame's change painted onto the wrong pixels, so colour bleeds through the sludge
  let dlt = textureSampleLevel(src, smp, uv - v, 0.0).rgb - textureSampleLevel(prv, smp, uv - v, 0.0).rgb;
  o = vec4f(o.rgb + dlt * (0.35 + 0.45 * u.mosh) * sat(o.a), o.a);
  // stale blocks: chroma creeps, values crush a step toward tar, never smoothly
  let crush = select(0.03, 0.1 + 0.15 * (1.0 - u.smear) + 0.1 * u.dr, r2 < 0.4);
  o = vec4f(mix(o.rgb, u.tint.rgb, crush), o.a * (0.993 - 0.05 * u.dr * u.dr) - 0.002 * u.dr);
  // what the body leaves behind thins block by block, so the trail breaks up instead of fading evenly
  if (stream) {
    // the trail hangs in the air and breaks apart block by block, faster as it drains
    o = vec4f(o.rgb, o.a * mix(select(0.996, 0.82, r2 < 0.05 + 0.25 * u.dr), 1.0, mp.a));
  } else if (uv.y < u.floor) { o = vec4f(o.rgb, o.a * mix(select(0.992, 0.93, r2 < 0.1), 1.0, mp.a)); }
  // fresh sludge where the body has melted (stops once it drains): the body's own colour, crushed dark
  let inj = mp.a * mp.g * (1.0 - smoothstep(0.0, 0.35, u.dr));
  if (inj > 0.001) {
    let c = textureSampleLevel(src, smp, uv, 0.0).rgb;
    let fresh = mix(u.tint.rgb, c * vec3f(0.42, 0.34, 0.4), u.smear * (1.0 - u.k * 0.6));
    // blocks refresh unevenly: some take the new picture, most keep their stale one
    let take = select(0.18, 1.0, o.a < 0.4 || r2 > 0.82);
    o = vec4f(mix(o.rgb, fresh, inj * take), max(o.a, inj));
  }
  return vec4f(clamp(o.rgb, vec3f(0.0), vec3f(1.5)), clamp(o.a, 0.0, 1.2));
}`,
    },
    // Liquid trail: the liquid run through a bad encoder. Blocks carry last frame's picture by this frame's motion
    // and some never refresh (P-frame mosh), then 8px blocks flatten to their mean with coarse detail and
    // half-res colour (I-frame compression), so it reads as compressed video, not a clean render.
    crush: {
      inputs: ['litT', 'po', 'sl', 'src', 'prv'], fields: [['mosh', 'f32']],
      body: FLOW + /* wgsl */`
fn op(uv: vec2f) -> vec4f {
  let px = vec2f(1.0) / g.res;
  let sc = g.res.y / 720.0;
  let lit = textureSampleLevel(litT, smp, uv, 0.0).rgb;
  // the area the encoder chews on: the liquid and a little around it, so artifacts bleed past the edge
  let o = 10.0 * sc * px;
  var dm = textureSampleLevel(sl, smp, uv, 0.0).a;
  dm = max(dm, max(textureSampleLevel(sl, smp, uv + vec2f(o.x, 0.0), 0.0).a, textureSampleLevel(sl, smp, uv - vec2f(o.x, 0.0), 0.0).a));
  dm = max(dm, max(textureSampleLevel(sl, smp, uv + vec2f(0.0, o.y), 0.0).a, textureSampleLevel(sl, smp, uv - vec2f(0.0, o.y), 0.0).a));
  let m = smoothstep(0.12, 0.35, dm) * sat(u.mosh * 1.2);
  if (m < 0.001) { return vec4f(lit, 1.0); }
  let fr = floor(g.time * 25.0);
  let bs = vec2f(16.0 * sc) * px;
  let cell = floor(uv / bs);
  let v = flow((cell + 0.5) * bs, 5.0 * sc) * 1.6;
  let skip = hash21(cell + vec2f(floor(fr / 2.0) * 0.71, floor(fr / 2.0) * 1.33));
  let w = select(0.15, 0.6, skip > 0.72) * min(u.mosh, 1.5);
  let res = (textureSampleLevel(src, smp, uv, 0.0).rgb - textureSampleLevel(prv, smp, uv, 0.0).rgb) * 0.25;
  // the moshed picture at any point inside this block
  let b8 = vec2f(8.0 * sc) * px;
  let bc = (floor(uv / b8) + 0.5) * b8;
  var mean = vec3f(0.0);
  for (var j = 0; j < 2; j++) { for (var i = 0; i < 2; i++) {
    let q = bc + (vec2f(f32(i), f32(j)) - 0.5) * b8 * 0.5;
    mean += mix(textureSampleLevel(litT, smp, q, 0.0).rgb, textureSampleLevel(po, smp, q - v, 0.0).rgb, w);
  } }
  mean *= 0.25;
  var col = mix(lit, textureSampleLevel(po, smp, uv - v, 0.0).rgb, w) + res;
  // coarse detail on a flat block, and colour from a block twice the size
  col = mix(col, mean + floor((col - mean) * 7.0 + 0.5) / 7.0, 0.5);
  let b16 = (floor(uv / (b8 * 2.0)) + 0.5) * b8 * 2.0;
  let ch = mix(textureSampleLevel(litT, smp, b16, 0.0).rgb, textureSampleLevel(po, smp, b16 - v, 0.0).rgb, w);
  col = max(mix(col, vec3f(luma(col)) + (ch - vec3f(luma(ch))), 0.5), vec3f(0.0));
  return vec4f(mix(lit, col, m), 1.0);
}`,
    },
    comp: {
      inputs: ['src', 'plate', 'sl', 'map', 'po', 'prv'],
      fields: [['gloss', 'f32'], ['mosh', 'f32'], ['view', 'i32'], ['k', 'f32'], ['dr', 'f32'], ['style', 'i32'], ['tint', 'vec4f']],
      body: FLOW + VBLOCK + /* wgsl */`
fn dens(q: vec2f) -> f32 { return textureSampleLevel(sl, smp, q, 0.0).a; }
// smooth height of the liquid surface
fn hgt(q: vec2f, r: vec2f) -> f32 {
  return (dens(q) * 2.0 + dens(q + vec2f(r.x, 0.0)) + dens(q - vec2f(r.x, 0.0)) + dens(q + vec2f(0.0, r.y)) + dens(q - vec2f(0.0, r.y))
    + dens(q + r * 0.7) + dens(q - r * 0.7) + dens(q + vec2f(r.x, -r.y) * 0.7) + dens(q + vec2f(-r.x, r.y) * 0.7)) / 10.0;
}
// glossy black liquid: mirror-like reflections of the room bent by the surface, sharp highlights, a cold sheen at the edges
fn symb(uv: vec2f, under: vec3f, sc: f32) -> vec3f {
  let px = vec2f(1.0) / g.res;
  let r = 2.5 * sc * px;
  let h = hgt(uv, r);
  let a = smoothstep(0.4, 0.5, h);
  if (u.view == 2) { return mix(vec3f(0.5), vec3f(0.0), a); }
  let e = 2.0 * sc * px;
  // the surface swells and crawls with slow ripples where it's thick
  let qq = uv * vec2f(g.aspect, 1.0);
  let rip = vec2f(snoise(vec3f(qq * 5.0, g.time * 0.7)), snoise(vec3f(qq * 5.0 + 7.3, g.time * 0.7)));
  let gx = hgt(uv + vec2f(e.x, 0.0), r) - hgt(uv - vec2f(e.x, 0.0), r) + rip.x * 0.012 * a;
  let gy = hgt(uv + vec2f(0.0, e.y), r) - hgt(uv - vec2f(0.0, e.y), r) + rip.y * 0.012 * a;
  let nrm = normalize(vec3f(-gx * 7.0, -gy * 7.0, 1.0));
  let fres = 0.05 + 0.95 * pow(1.0 - nrm.z, 3.0);
  // reflect the room from above and mirrored, so the flat middle never reads as see-through
  let env = textureSampleLevel(plate, smp, clamp(vec2f(1.0 - uv.x, uv.y * 0.35) + nrm.xy * 0.25, vec2f(0.0), vec2f(1.0)), 0.0).rgb;
  let gl = 1.0 + u.gloss * 2.0;
  let L1 = normalize(vec3f(-0.4, -0.75, 0.55));
  let L2 = normalize(vec3f(0.6, -0.2, 0.75));
  let s1 = pow(max(dot(nrm, normalize(L1 + vec3f(0.0, 0.0, 1.0))), 0.0), 160.0) * 1.3;
  let s2 = pow(max(dot(nrm, normalize(L2 + vec3f(0.0, 0.0, 1.0))), 0.0), 40.0) * 0.18;
  let sheen = vec3f(0.3, 0.4, 0.65) * pow(1.0 - nrm.z, 2.0) * 0.3;
  let liquid = u.tint.rgb + env * env * (fres - 0.05) * gl * 0.5 + vec3f(s1 + s2) * gl * 0.6 + sheen;
  // a soft contact shadow where it sits on things
  let sh = smoothstep(0.05, 0.45, hgt(uv - vec2f(0.0, 5.0 * sc * px.y), r * 2.0));
  return mix(under * (1.0 - 0.45 * sh), liquid, a);
}
// coiled rope-like strands writhing over the liquid's surface, like a pile of black worms
fn worms(uv: vec2f) -> f32 {
  let q = uv * vec2f(g.aspect, 1.0);
  let w = vec2f(snoise(vec3f(q * 3.0, g.time * 0.35)), snoise(vec3f(q * 3.0 + 4.7, g.time * 0.35)));
  let p = q * 9.0 + w * 1.6;
  let r1 = 1.0 - abs(snoise(vec3f(p, g.time * 0.55)));
  let r2 = 1.0 - abs(snoise(vec3f(p * 2.1 + 3.3, g.time * 0.8)));
  return pow(r1, 3.0) * 0.72 + pow(r2, 3.0) * 0.28;
}
// the surface height: a rounded mass with the strands raised on it
fn rh(uv: vec2f, r: vec2f) -> vec2f {
  let d = hgt(uv, r);
  let body = smoothstep(0.38, 0.98, d);
  let wv = worms(uv);
  return vec2f(body * (0.45 + 0.55 * wv), wv);
}
// lit like a real thick black liquid: a key light, sharp wet highlights, dark crevices between strands,
// faint reflections at grazing angles, and a shadow cast onto what's behind it
fn rope(uv: vec2f, under: vec3f, sc: f32) -> vec3f {
  let px = vec2f(1.0) / g.res;
  let r = 2.5 * sc * px;
  let dd = hgt(uv, r);
  let a = smoothstep(0.38, 0.48, dd);
  let L = normalize(vec3f(-0.45, -0.65, 0.6));
  // the cast shadow: liquid between this pixel and the light
  let sdir = normalize(L.xy) * 14.0 * sc * px;
  let sh = smoothstep(0.3, 0.6, hgt(uv + sdir, r * 2.0)) * 0.55 + smoothstep(0.3, 0.6, hgt(uv + sdir * 0.4, r)) * 0.2;
  let bg = under * (1.0 - sh);
  if (u.view == 2) { return mix(vec3f(0.5), vec3f(0.0), a); }
  if (a <= 0.0) { return bg; }
  let e = 1.5 * sc * px;
  let h0 = rh(uv, r);
  let hx = rh(uv + vec2f(e.x, 0.0), r).x - rh(uv - vec2f(e.x, 0.0), r).x;
  let hy = rh(uv + vec2f(0.0, e.y), r).x - rh(uv - vec2f(0.0, e.y), r).x;
  let nrm = normalize(vec3f(-hx * 9.0, -hy * 9.0, 1.0));
  let ao = mix(0.18, 1.0, smoothstep(0.0, 0.55, h0.y)) * mix(0.5, 1.0, smoothstep(0.3, 0.8, h0.x));
  let dif = max(dot(nrm, L), 0.0);
  let Hv = normalize(L + vec3f(0.0, 0.0, 1.0));
  let gl = 0.6 + u.gloss * 1.4;
  let sp = (pow(max(dot(nrm, Hv), 0.0), 90.0) * 0.9 + pow(max(dot(nrm, Hv), 0.0), 16.0) * 0.03) * gl;
  let fres = pow(1.0 - nrm.z, 3.0);
  let env = textureSampleLevel(plate, smp, clamp(vec2f(1.0 - uv.x, uv.y * 0.35) + nrm.xy * 0.3, vec2f(0.0), vec2f(1.0)), 0.0).rgb;
  let lit = (u.tint.rgb + vec3f(dif * 0.05) + min(env * env, vec3f(0.6)) * fres * 0.22 * gl) * ao + vec3f(sp) * ao;
  return mix(bg, lit, a);
}
fn op(uv: vec2f) -> vec4f {
  let px = vec2f(1.0) / g.res;
  let c = textureSampleLevel(src, smp, uv, 0.0);
  let pl = textureSampleLevel(plate, smp, uv, 0.0).rgb;
  let mp = textureSampleLevel(map, smp, uv, 0.0);
  if (u.view == 1) { return vec4f(pl, 1.0); }
  if (u.view == 3) { return vec4f(mp.r * 0.35 + mp.b * 0.65, mp.g, mp.a * 0.5, 1.0); }
  // paint the background in wherever the body has melted
  let gone = sat(mp.r * max(mp.g, select(0.0, 1.0, u.k >= 1.0)));
  var col = mix(c.rgb, pl, gone);
  let sc = g.res.y / 720.0;
  let fr = floor(g.time * 25.0);
  // the body itself moshes as it melts: last frame's picture dragged block by block by this frame's motion,
  // the whole figure by the end, with the melting edge hit hardest
  let zone = sat(mp.a * (mp.b * 1.4 + u.k * 1.1)) * (1.0 - gone * 0.6) * select(1.0, 0.0, u.style >= 2);
  if (zone > 0.01 && u.mosh > 0.0) {
    let bs = vblock(uv, floor(fr / 4.0), sc, u.style);
    let cell = floor(uv / bs);
    var v = flow((cell + 0.5) * bs, 5.0 * sc) * 2.4;
    let r = hash21(cell + vec2f(fr * 0.91, fr * 1.13));
    if (r > 0.8) { v += (vec2f(hash21(cell * 2.3 + fr), r) - 0.5) * bs * 2.5; }
    let old = textureSampleLevel(po, smp, uv - v, 0.0).rgb;
    let dlt = c.rgb - textureSampleLevel(prv, smp, uv, 0.0).rgb;
    let on = select(0.0, 1.0, r > 0.22 - 0.2 * u.k);
    col = mix(col, old + dlt * 1.1, sat(zone * u.mosh * on * 1.3));
  }
  if (u.style == 2) { return vec4f(symb(uv, col, sc), c.a); }
  if (u.style == 3) { return vec4f(rope(uv, col, sc), c.a); }
  // the sludge, cut into blocks: its edge follows 8px blocks like a broken I-frame
  let eb = select(vec2f(8.0 * sc) * px, vblock(uv, floor(fr / 4.0), sc, u.style) * 0.5, u.style == 1);
  let q8 = (floor(uv / eb) + 0.5) * eb;
  let d = mix(dens(uv), dens(q8), 0.75);
  let a = smoothstep(0.24, 0.32, d);
  if (u.view == 2) { return vec4f(textureSampleLevel(sl, smp, uv, 0.0).rgb * a + vec3f(1.0 - a) * 0.5, 1.0); }
  let e = 2.5 * px;
  let nx = dens(uv + vec2f(e.x, 0.0)) - dens(uv - vec2f(e.x, 0.0));
  let ny = dens(uv + vec2f(0.0, e.y)) - dens(uv - vec2f(0.0, e.y));
  let nrm = normalize(vec3f(-nx * 3.0, -ny * 3.0, 1.0));
  let L = normalize(vec3f(-0.35, -0.7, 0.62));
  let H = normalize(L + vec3f(0.0, 0.0, 1.0));
  let spec = pow(max(dot(nrm, H), 0.0), 60.0) * u.gloss;
  let rim = pow(1.0 - nrm.z, 2.0) * 0.6 * u.gloss;
  let b8 = vec2f(8.0 * sc) * px;
  let bc = (floor(uv / b8) + 0.5) * b8;
  let mean = (textureSampleLevel(sl, smp, bc + b8 * vec2f(-0.25, -0.25), 0.0).rgb + textureSampleLevel(sl, smp, bc + b8 * vec2f(0.25, -0.25), 0.0).rgb
    + textureSampleLevel(sl, smp, bc + b8 * vec2f(-0.25, 0.25), 0.0).rgb + textureSampleLevel(sl, smp, bc + b8 * vec2f(0.25, 0.25), 0.0).rgb) * 0.25;
  let raw = textureSampleLevel(sl, smp, uv, 0.0).rgb;
  let det = floor((raw - mean) * 5.0 + 0.5) / 5.0;
  var s = mean + det;
  let lum = luma(s);
  let ch = textureSampleLevel(sl, smp, (floor(uv / (b8 * 2.0)) + 0.5) * b8 * 2.0, 0.0).rgb;
  s = max(vec3f(lum) + (ch - vec3f(luma(ch))) * 1.05, vec3f(0.0));
  if (u.style == 1) {
    // a stream with data missing: rows whose colour planes slipped apart, and blocks the decoder never got
    let row = floor(uv.y * g.res.y / (6.0 * sc));
    if (hash21(vec2f(row, floor(fr / 2.0) * 1.3)) > 0.86) {
      let o = (hash11(row + fr) - 0.5) * 0.03;
      s = vec3f(textureSampleLevel(sl, smp, uv + vec2f(o, 0.0), 0.0).r, s.g, textureSampleLevel(sl, smp, uv - vec2f(o, 0.0), 0.0).b);
    }
    let vb = vblock(uv, floor(fr / 4.0), sc, 1);
    if (hash21(floor(uv / vb) + vec2f(floor(fr / 4.0) * 1.1, 9.0)) > 0.965) { s = vec3f(0.27, 0.33, 0.26) * (0.5 + luma(mean)); }
  }
  let gl = s * (0.55 + 0.45 * max(dot(nrm, L), 0.0)) + vec3f(spec * 0.9 + rim * 0.12);
  // a soft contact shadow just outside the sludge
  let sh = smoothstep(0.02, 0.3, dens(uv - vec2f(0.0, 4.0 * px.y)));
  col = col * (1.0 - select(0.35, 0.0, u.style == 1) * sh * (1.0 - a));
  col = mix(col, gl, a);
  return vec4f(max(col, vec3f(0.0)), c.a);
}`,
    },
  },
  cook(c) {
    const p = c.p, src = c.ins[0], st = c.inTex[0];
    if (!src || !st) { c.clear(c.out); return; }
    const S = (c.state.melt ??= { last: -1, flip: false }) as { last: number; flip: boolean };
    const step = c.frame !== S.last;
    const plA = c.tex('plA'), plB = c.tex('plB'), slA = c.tex('slA'), slB = c.tex('slB'), vA = c.tex('vA'), vB = c.tex('vB'), prv = c.tex('prv'), po = c.tex('po'), map = c.tex('map');
    if (c.reset || c.frame < S.last || plA.fresh) {
      for (const t of [plA, plB, slA, slB, vA, vB]) c.clear(t.view);
      c.copy(st, prv.tex); c.copy(st, po.tex);
      S.flip = false;
    }
    const tt = c.time - p.start;
    const k = Math.min(1, Math.max(0, tt / p.melt));
    const dr = Math.min(1, Math.max(0, (tt - p.melt) / p.drain));
    c.run('map', map.view, [c.ins[1]], { k, dir: p.dir, grow: p.grow, t: c.time });
    const [plPrev, plNext, slPrev, slNext, vPrev, vNext] = S.flip ? [plB, plA, slB, slA, vB, vA] : [plA, plB, slA, slB, vA, vB];
    if (step) {
      c.run('plate', plNext.view, [plPrev.view, src, map.view, c.ins[2] ?? null], { learn: p.learn });
      if (p.style === 3) c.run('vel', vNext.view, [vPrev.view, src, prv.view, map.view], { grav: p.gravity, hang: p.hang, floor: p.floor, t: c.time, dr });
      c.run('sludge', slNext.view, [slPrev.view, src, prv.view, map.view, vNext.view], {
        k, dr, flow: p.flow, drips: p.drips, smear: p.smear, tint: p.tint, floor: p.floor, t: c.time, mosh: p.mosh, style: p.style,
      });
    }
    const plCur = step ? plNext : plPrev, slCur = step ? slNext : slPrev;
    // fill the plate's never-seen holes
    const levels: { view: GPUTextureView; w: number; h: number }[] = [{ view: plCur.view, w: c.w, h: c.h }];
    let w = c.w, h = c.h;
    while (Math.max(w, h) > 6 && levels.length < 12) {
      w = Math.max(1, Math.ceil(w / 2)); h = Math.max(1, Math.ceil(h / 2));
      const t = c.tex('pd' + levels.length, w, h);
      c.run('down', t.view, [levels[levels.length - 1].view], {}, [w, h]);
      levels.push({ view: t.view, w, h });
    }
    let coarse = levels[levels.length - 1].view;
    for (let i = levels.length - 2; i >= 0; i--) {
      const t = c.tex('pu' + i, levels[i].w, levels[i].h);
      c.run('up', t.view, [levels[i].view, coarse], {}, [levels[i].w, levels[i].h]);
      coarse = t.view;
    }
    const crush = p.style === 3 && p.view === 0 && p.mosh > 0;
    const lit = crush ? c.tex('lit') : null;
    c.run('comp', lit ? lit.view : c.out, [src, coarse, slCur.view, map.view, po.view, prv.view], { gloss: p.gloss, mosh: p.mosh, view: p.view, k, dr, style: p.style, tint: p.tint });
    if (lit) c.run('crush', c.out, [lit.view, po.view, slCur.view, src, prv.view], { mosh: p.mosh });
    if (step) {
      c.copy(st, prv.tex);
      c.copy(c.outTex, po.tex);
      S.flip = !S.flip;
      S.last = c.frame;
    }
  },
};

export const ops = [meltout];
