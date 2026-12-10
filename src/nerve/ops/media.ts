// Media sources: timeline layers, standalone movie and still image.
import type { Clip, CookCtx, Doc, OpDef, ParamDef } from '../types';
import { hasMotion, motionAt } from '../motion';

const FIT: ParamDef[] = [
  { k: 'enum', name: 'fit', options: ['Fill', 'Fit', 'Stretch', 'Original size'], def: 0 },
  { k: 'float', name: 'follow', label: 'Follow subject', def: 1, min: 0, max: 1, help: 'When Fill crops the picture (vertical from landscape footage, say), slide the crop to keep the subject in frame. Needs Auto-frame (the target button beside the resolution) to have looked at the footage.' },
  { k: 'float', name: 'opacity', def: 1, min: 0, max: 1 },
  { k: 'float', name: 'gain', label: 'Exposure', def: 0, min: -4, max: 4, unit: 'ev', help: 'Exposure in stops, applied in linear light.' },
];

const PLACE = {
  inputs: ['vid'],
  fields: [['fit', 'i32'], ['opacity', 'f32'], ['gain', 'f32'], ['srcSize', 'vec2f'], ['flip', 'f32'], ['focus', 'vec2f'], ['mpos', 'vec2f'], ['mscale', 'f32'], ['mrot', 'f32']] as [string, 'i32' | 'f32' | 'vec2f'][],
  body: /* wgsl */`
fn place_at(uv: vec2f) -> vec4f {
  let sa = u.srcSize.x / max(u.srcSize.y, 1.0);
  var s = vec2f(1.0);
  if (u.fit == 0) { s = select(vec2f(1.0, sa / g.aspect), vec2f(g.aspect / sa, 1.0), sa > g.aspect); }
  else if (u.fit == 1) { s = select(vec2f(g.aspect / sa, 1.0), vec2f(1.0, sa / g.aspect), sa > g.aspect); }
  else if (u.fit == 3) { s = g.res / u.srcSize; }
  // the crop window (s < 1 on an axis) slides toward the subject without leaving the picture
  let fc = clamp(u.focus, s * 0.5, vec2f(1.0) - s * 0.5);
  let ctr = select(vec2f(0.5), fc, s < vec2f(1.0));
  // clip motion: undo the move, rotation (in square pixels) and scale before looking up the picture
  var m = uv - 0.5 - u.mpos;
  m.x = m.x * g.aspect;
  let cr = cos(u.mrot); let sr = sin(u.mrot);
  m = vec2f(m.x * cr + m.y * sr, -m.x * sr + m.y * cr);
  m.x = m.x / g.aspect;
  m = m / max(u.mscale, 0.001);
  var q = m * s + ctr;
  if (u.flip > 0.5) { q.x = 1.0 - q.x; }
  if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) { return vec4f(0.0); }
  let c = textureSampleLevel(vid, smp, q, 0.0);
  let a = c.a * u.opacity;
  return vec4f(c.rgb * exp2(u.gain) * a, a);
}
fn op(uv: vec2f) -> vec4f { return place_at(uv); }`,
};

type Motion = { x: number; y: number; s: number; r: number };

// ---- transitions: the outgoing clip's last picture carried into the new clip ----
// They work like a datamosh: the old picture is kept in a feedback buffer and, frame by frame, pushed around by the
// new clip's own motion (estimated from its last two frames), smeared, dripped or torn, while the new clip eats through it.
// One step per frame; p runs 0 → 1 across the transition.
const TR_STEP = {
  inputs: ['fb', 'cur', 'prv'], fields: [['p', 'f32'], ['mode', 'i32'], ['t', 'f32']] as [string, 'f32' | 'i32'][],
  body: /* wgsl */`
fn lc(q: vec2f) -> f32 { return luma(textureSampleLevel(cur, smp, q, 0.0).rgb); }
fn lp(q: vec2f) -> f32 { return luma(textureSampleLevel(prv, smp, q, 0.0).rgb); }
fn fbs(q: vec2f) -> vec3f { return textureSampleLevel(fb, smp, q, 0.0).rgb; }
// how the new clip moved since its last frame, in uv (Lucas-Kanade over a 5 x 5 window, stp pixels apart)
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
  if (l > 3.0) { v = v * (3.0 / l); }
  return v * d;
}
fn curl(uv: vec2f, tt: f32) -> vec2f {
  let q = uv * vec2f(g.aspect, 1.0) * 2.2;
  let e = 0.02;
  let vx = (snoise(vec3f(q + vec2f(0.0, e), tt)) - snoise(vec3f(q - vec2f(0.0, e), tt))) / (2.0 * e);
  let vy = -(snoise(vec3f(q + vec2f(e, 0.0), tt)) - snoise(vec3f(q - vec2f(e, 0.0), tt))) / (2.0 * e);
  return vec2f(vx, vy);
}
fn op(uv: vec2f) -> vec4f {
  let c = textureSampleLevel(cur, smp, uv, 0.0);
  let px = vec2f(1.0) / g.res;
  let p = u.p;
  let n = fbm(vec3f(uv * vec2f(g.aspect, 1.0) * 2.6, u.t * 0.5), 4, 2.0, 0.5) * 0.5 + 0.5;
  // what changed in the new clip this frame: added onto the carried picture, like a P-frame landing on the wrong I-frame
  let dlt = c.rgb - textureSampleLevel(prv, smp, uv, 0.0).rgb;
  var o = fbs(uv);   // the carried picture after this step
  var m = 0.0;       // how much of the new clip shows
  var tear = 0.0;    // a raw channel tear along the edge where new meets old
  if (u.mode == 0) {
    // block mosh: macroblocks of the old picture dragged by the new clip's motion, refreshing block by block
    let bs = vec2f(16.0) * px;
    let cell = floor(uv / bs);
    let v = flow((cell + 0.5) * bs, 5.0) * 1.8;
    o = fbs(uv - v) + dlt * 0.85;
    m = step(hash21(cell * 1.37), p * p * 1.25 - 0.08);
  } else if (u.mode == 1) {
    // flow mosh: the old picture flows with every pixel of the new clip's motion
    let v = flow(uv, 3.0) * 1.4;
    o = fbs(uv - v) + dlt * 0.6;
    let e = p * 1.25 - 0.12;
    m = 1.0 - smoothstep(e - 0.1, e + 0.1, n);
    tear = 1.0 - smoothstep(0.0, 0.05, abs(n - e));
  } else if (u.mode == 2) {
    // echo smear: the new clip lands on a decaying, drifting trail of everything before it
    let v = flow(uv, 4.0) * 2.5;
    let q = uv - v - (uv - 0.5) * 0.012 * (1.0 - p);
    let sh = vec2f(2.0 * px.x * (1.0 + 3.0 * (1.0 - p)), 0.0);
    let f = vec3f(fbs(q + sh).r, fbs(q).g, fbs(q - sh).b);
    o = mix(c.rgb, f, 0.88 * (1.0 - p * p));
  } else if (u.mode == 3) {
    // liquid warp: the old picture is pushed along the shapes of the new one until it pours away
    let d = 8.0 * px;
    let gr = vec2f(lc(uv + vec2f(d.x, 0.0)) - lc(uv - vec2f(d.x, 0.0)), lc(uv + vec2f(0.0, d.y)) - lc(uv - vec2f(0.0, d.y)));
    let q = uv - gr * 0.014 * (1.0 + 3.0 * p);
    let sh = gr * 0.006;
    o = vec3f(fbs(q + sh).r, fbs(q).g, fbs(q - sh).b);
    m = 1.0 - smoothstep(p * 1.3 - 0.25, p * 1.3 + 0.05, n);
  } else if (u.mode == 4) {
    // drip sort: bright pixels of the old picture run down in streaks while the new clip fills in from its shadows
    let thr = 0.8 - 0.55 * p;
    let up = fbs(uv - vec2f(0.0, (3.0 + 14.0 * p) * px.y));
    if (luma(up) > thr && luma(up) > luma(o)) { o = up; }
    let k = p * 1.4 - 0.2;
    m = 1.0 - smoothstep(k - 0.08, k + 0.08, luma(c.rgb) + (n - 0.5) * 0.3);
  } else if (u.mode == 5) {
    // burn: the new clip burns through from its highlights, a hard digital front with an inverted fringe
    o = fbs(uv + (vec2f(n, fract(n * 7.3)) - 0.5) * 0.004 * p);
    let k = 1.15 - p * 1.35;
    let v = luma(c.rgb) * 0.7 + n * 0.5;
    m = step(k, v);
    let e = 1.0 - smoothstep(0.0, 0.012, abs(v - k));
    o = mix(o, vec3f(1.0) - clamp(o, vec3f(0.0), vec3f(1.0)), e);
    tear = e * 0.5;
  } else if (u.mode == 6) {
    // fluid mosh: the old picture swirls on curl noise and the new clip's motion, dissolving in pools
    let v = curl(uv, u.t * 0.7) * (0.4 + p * 2.0) * 0.0035 + flow(uv, 4.0) * 1.2 + vec2f(0.0, 0.0015 * p);
    o = fbs(uv - v) + dlt * 0.4;
    let e = p * 1.25 - 0.12;
    m = 1.0 - smoothstep(e - 0.09, e + 0.09, n);
    tear = 1.0 - smoothstep(0.0, 0.05, abs(n - e));
  } else if (u.mode == 7) {
    // luma bleed: the old picture's light runs downward while the new clip seeps in brightest first
    o = fbs(uv - vec2f(0.0, (2.0 + 12.0 * p) * px.y * luma(o)));
    let k = 1.0 - p * 1.3;
    m = smoothstep(k - 0.1, k + 0.1, luma(c.rgb) + (n - 0.5) * 0.2);
  } else if (u.mode == 8) {
    // melt: the old picture slumps down at uneven speeds and wobbles, the new clip showing from the top
    let sp = 0.3 + 0.7 * (fbm(vec3f(uv.x * 9.0, 0.0, u.t * 0.2), 3, 2.0, 0.5) * 0.5 + 0.5);
    let wob = snoise(vec3f(uv * 6.0, u.t * 2.0)) * 1.5 * px.x;
    o = fbs(uv - vec2f(wob, sp * (2.0 + 22.0 * p) * px.y));
    let front = p * p * 1.4 * (0.6 + 0.8 * sp);
    m = 1.0 - smoothstep(front - 0.01, front + 0.01, uv.y);
  } else {
    // slice: bands of the old picture jolt sideways with torn channels and drop out band by band
    let rows = 18.0 + floor(30.0 * hash11(floor(u.t * 12.0)));
    let band = floor(uv.y * rows);
    let sd = hash21(vec2f(band, floor(u.t * 24.0)));
    let shift = (sd - 0.5) * 0.08 * step(0.55, hash21(vec2f(band * 3.1, floor(u.t * 24.0) + 7.0)));
    let q = vec2f(fract(uv.x - shift), uv.y);
    let sh = vec2f(0.006 * (1.0 - p * 0.5), 0.0);
    o = vec3f(fbs(q + sh).r, fbs(q).g, fbs(q - sh).b);
    m = step(hash11(floor(uv.y * 22.0) * 7.1), p * 1.2 - 0.05);
  }
  var col = mix(o, c.rgb, m);
  col = mix(col, vec3f(o.r, c.g, o.b), clamp(tear, 0.0, 1.0));
  return vec4f(max(col, vec3f(0.0)), 1.0);
}`,
};
/** Transition id → TR_STEP mode. */
const FRAME_TRANS: Record<number, number> = { 6: 0, 7: 1, 8: 2, 9: 3, 10: 4, 11: 5, 12: 6, 13: 7, 14: 8, 15: 9 };
function place(c: CookCtx, f: { view: GPUTextureView; w: number; h: number } | null, focus: [number, number] | null = null, mo: Motion | null = null, target?: GPUTextureView) {
  if (!f) { c.clear(target ?? c.out); return; }
  const k = focus ? (c.p.follow ?? 1) : 0, fx = 0.5 + ((focus?.[0] ?? 0.5) - 0.5) * k, fy = 0.5 + ((focus?.[1] ?? 0.5) - 0.5) * k;
  c.run('main', target ?? c.out, [f.view], { fit: c.p.fit, opacity: c.p.opacity, gain: c.p.gain, srcSize: [f.w, f.h], flip: c.p.mirror ? 1 : 0, focus: [c.p.mirror ? 1 - fx : fx, fy],
    mpos: mo ? [mo.x / c.w, mo.y / c.h] : [0, 0], mscale: mo ? mo.s / 100 : 1, mrot: mo ? (mo.r * Math.PI) / 180 : 0 });
}

/** The subject's place in a piece of footage at a source time, from Auto-frame. */
export function focusAt(doc: Doc, path: string, t: number): [number, number] | null {
  if (doc.autoFrameEnabled === false) return null;
  const f = doc.focus?.[path];
  if (!f || f.xy.length < 2) return null;
  const n = f.xy.length / 2;
  if (n === 1) return [f.xy[0], f.xy[1]];
  const x = Math.max(0, Math.min(n - 1, t * f.rate)), i = Math.min(n - 2, Math.floor(x)), a = x - i;
  return [f.xy[i * 2] * (1 - a) + f.xy[i * 2 + 2] * a, f.xy[i * 2 + 1] * (1 - a) + f.xy[i * 2 + 3] * a];
}

/** The clip under the playhead on a track (later clips win on overlap). */
export function clipAt(doc: Doc, track: number, t: number): Clip | null {
  const tr = doc.tracks[track - 1];
  if (!tr || tr.mute) return null;
  let hit: Clip | null = null;
  for (const cl of tr.clips) if (t >= cl.start && t < cl.start + cl.dur) hit = cl;
  if (hit) return hit;
  // a hair between two clips (rounding when clips are cut or snapped) belongs to the clip just before it
  for (const cl of tr.clips) if (t >= cl.start && t < cl.start + cl.dur + 0.004) hit = cl;
  return hit;
}

const layer: OpDef = {
  type: 'layer', label: 'Layer', category: 'IO', inputs: [], output: 'tex',
  help: 'Brings a timeline video track into the graph. Whatever clip is under the playhead on that track comes out here.',
  params: [{ k: 'int', name: 'track', def: 1, min: 1, max: 16, help: 'Timeline video track number (V1 is the bottom layer).' }, ...FIT],
  passes: { main: PLACE, tr_step: TR_STEP },
  hashExtra(doc, time, p) { const cl = clipAt(doc, p.track, time); return cl && hasMotion(cl) ? JSON.stringify(motionAt(cl, time)) : ''; },
  prep(c) {
    const cl = clipAt(c.doc, c.p.track, c.time);
    if (cl && cl.kind === 'video') {
      let st = cl.in + (c.time - cl.start) * cl.speed;
      // a looping clip wraps back to the start of its footage, staying clear of the last frame so seeks never overrun
      if (cl.loop && cl.srcDur > 0.2) st %= cl.srcDur - 0.05;
      c.media.drive(cl.id, cl.path, st, c.playing, cl.speed);
    }
    // the clip that starts next on this layer gets its player seeked and decoded about a second early,
    // so cuts show its first frame straight away instead of an empty frame while it loads
    const tr = c.doc.tracks[c.p.track - 1];
    if (tr && !tr.mute) {
      let next: Clip | null = null;
      for (const q of tr.clips) if (q.kind === 'video' && q.start > c.time && q.start - c.time < 1.2 && (!next || q.start < next.start)) next = q;
      if (next) c.media.drive(next.id, next.path, next.in, false, next.speed);
    }
  },
  cook(c) {
    const cl = clipAt(c.doc, c.p.track, c.time);
    if (!cl) { c.clear(c.out); c.state.shown = false; return; }
    if (cl.kind === 'image') {
      const f = c.media.image(c.gpu, cl.path);
      const e = c.media.imageError(cl.path);
      if (e) throw new Error(`${cl.name}: ${e}`);
      return place(c, f, null, hasMotion(cl) ? motionAt(cl, c.time) : null);
    }
    const e = c.media.videoError(cl.id);
    if (e) throw new Error(`${cl.name}: ${e}`);
    let st = cl.in + (c.time - cl.start) * cl.speed;
    if (cl.loop && cl.srcDur > 0.2) st %= cl.srcDur - 0.05;
    const fr = c.media.videoFrame(c.gpu, cl.id);
    const S = c.state as { shown?: boolean; lastClip?: string; hasPrev?: boolean; flip?: boolean; stepAt?: number };
    const mode = FRAME_TRANS[cl.trans ?? 0];
    // at a cut, keep the outgoing clip's last picture: the transition carries it into the new clip
    if (S.lastClip !== cl.id) {
      S.hasPrev = false;
      if (mode !== undefined && S.shown && c.time - cl.start < 0.25) {
        c.copy(c.outTex, c.tex('fbA').tex);
        S.flip = false; S.hasPrev = true; S.stepAt = -1;
      }
      S.lastClip = cl.id;
    }
    if (!fr && S.shown) return;   // hold what this layer last showed until the new clip has a frame
    const L = Math.max(0.05, cl.transLen ?? 0.6), cin = c.time - cl.start;
    const mo = hasMotion(cl) ? motionAt(cl, c.time) : null;
    if (fr && mode !== undefined && S.hasPrev && cin >= 0 && cin < L) {
      const fresh = c.tex('tnew'), last = c.tex('tlast'), a = c.tex('fbA'), b = c.tex('fbB');
      place(c, fr, focusAt(c.doc, cl.path, st), mo, fresh.view);
      if (S.stepAt === -1) c.copy(fresh.tex, last.tex);   // first frame: no motion yet
      // one feedback step per new frame; cooking the same frame again just shows the current state
      if (S.stepAt !== c.frame) {
        const [src, dst] = S.flip ? [b, a] : [a, b];
        c.run('tr_step', dst.view, [src.view, fresh.view, last.view], { p: Math.min(1, cin / L), mode, t: c.time });
        c.copy(fresh.tex, last.tex);
        S.flip = !S.flip; S.stepAt = c.frame;
      }
      c.copy((S.flip ? b : a).tex, c.outTex);
    } else {
      place(c, fr, focusAt(c.doc, cl.path, st), mo);
    }
    S.shown = !!fr;
  },
};

const movie: OpDef = {
  type: 'movie', label: 'Movie', category: 'IO', inputs: [], output: 'tex',
  help: 'Plays a video file directly, independent of the timeline tracks. Loops by default.',
  params: [
    { k: 'file', name: 'file', def: '', accept: '.mp4,.mov,.webm,.m4v,.mkv' },
    { k: 'float', name: 'speed', def: 1, min: 0, max: 4 },
    { k: 'float', name: 'offset', def: 0, min: 0, max: 600, unit: 's' },
    { k: 'bool', name: 'loop', def: true },
    ...FIT,
  ],
  passes: { main: PLACE },
  prep(c) {
    if (!c.p.file) return;
    const dur = c.media.videoDuration(c.nodeId);
    let t = c.p.offset + c.time * c.p.speed;
    if (dur > 0) t = c.p.loop ? t - Math.floor(t / dur) * dur : Math.min(t, dur - 0.02);
    c.media.drive(c.nodeId, c.p.file, t, c.playing, c.p.speed);
  },
  cook(c) {
    if (!c.p.file) { c.clear(c.out); return; }
    const e = c.media.videoError(c.nodeId);
    if (e) throw new Error(e);
    place(c, c.media.videoFrame(c.gpu, c.nodeId));
  },
};

const image: OpDef = {
  type: 'image', label: 'Image', category: 'IO', inputs: [], output: 'tex', animated: true,
  help: 'A still image file.',
  params: [{ k: 'file', name: 'file', def: '', accept: '.png,.jpg,.jpeg,.webp,.gif,.avif' }, ...FIT],
  passes: { main: PLACE },
  cook(c) {
    if (!c.p.file) { c.clear(c.out); return; }
    const e = c.media.imageError(c.p.file);
    if (e) throw new Error(e);
    place(c, c.media.image(c.gpu, c.p.file));
  },
};

const camera: OpDef = {
  type: 'camera', label: 'Camera', category: 'IO', inputs: [], output: 'tex',
  help: 'Live camera or capture-card input. Turn the feed into anything: run it through Optical Flow, Datamosh, Relief or Time Warp.',
  params: [
    { k: 'int', name: 'device', def: 0, min: 0, max: 8, help: 'Index of the video input (0 is usually the built-in camera).' },
    { k: 'bool', name: 'mirror', def: true },
    ...FIT,
  ],
  passes: { main: PLACE },
  prep(c) { c.media.camera(c.nodeId, c.p.device); },
  cook(c) {
    const e = c.media.videoError(c.nodeId);
    if (e) throw new Error(e);
    place(c, c.media.videoFrame(c.gpu, c.nodeId));
  },
};

export const ops: OpDef[] = [layer, movie, image, camera];
