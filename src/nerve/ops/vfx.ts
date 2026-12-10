// Edit-room effects: the things a fast, chaotic music-video edit leans on. Timed lyric captions, a live chat feed,
// pictures inset in a border card, choppy frame holds and stutters, handheld shake with impacts, 8-bit palettes,
// beat strobes and a rainbow zoom burst.
import type { CookCtx, OpDef } from '../types';

const FACES = ['Instrument Sans', 'Instrument Serif', 'Michroma', 'Fragment Mono', 'Bodoni Moda'];

// ------------------------------------------------------------------------------------------------
// Shared: draw on a canvas the size of the frame, upload only when the drawing changes, composite over the input.
// ------------------------------------------------------------------------------------------------
interface CanvasState { cv?: HTMLCanvasElement; key?: string; loading?: Set<string> }
function canvasLayer(c: CookCtx, key: string, fonts: string[], draw: (g2: CanvasRenderingContext2D, w: number, h: number) => void): GPUTextureView {
  const st = (c.state.canvas ??= {}) as CanvasState, w = c.w, h = c.h, layer = c.tex('canvas');
  if (st.key !== key || layer.fresh) {
    let ready = true;
    for (const f of fonts) if (!document.fonts.check(f)) {
      ready = false;
      // draw with the fallback now and again once the face arrives
      const l = (st.loading ??= new Set());
      if (!l.has(f)) { l.add(f); void document.fonts.load(f).then(() => { l.delete(f); st.key = undefined; }); }
    }
    const cv = (st.cv ??= document.createElement('canvas'));
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    const g2 = cv.getContext('2d')!;
    g2.clearRect(0, 0, w, h);
    draw(g2, w, h);
    c.gpu.device.queue.copyExternalImageToTexture({ source: cv }, { texture: layer.tex }, [w, h]);
    st.key = ready ? key : undefined;
  }
  return layer.view;
}
const OVER = {
  inputs: ['src', 'layer'], fields: [['opacity', 'f32']] as [string, 'f32'][],
  body: /* wgsl */`fn op(uv: vec2f) -> vec4f {
  let b = textureSampleLevel(src, smp, uv, 0.0);
  let l = textureSampleLevel(layer, smp, uv, 0.0);
  let a = l.a * u.opacity;
  return vec4f(mix(b.rgb, l.rgb, a), max(b.a, a));
}`,
};
const fontOf = (face: number, weight: number, italic: boolean, px: number) => `${italic ? 'italic ' : ''}${weight} ${px.toFixed(1)}px "${FACES[face] ?? FACES[0]}"`;
const css = (c: number[], a = 1) => `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${((c[3] ?? 1) * a).toFixed(3)})`;
/** "1:02.5 words" or "62.5 words" → seconds and text. */
function parseTimed(script: string): { t: number; text: string }[] {
  const out: { t: number; text: string }[] = [];
  for (const line of String(script ?? '').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:(\d+):)?(\d+(?:\.\d+)?)\s+(.*)$/);
    if (m) out.push({ t: (m[1] ? +m[1] * 60 : 0) + +m[2], text: m[3].trim() });
  }
  return out.sort((a, b) => a.t - b.t);
}

const CAP_LOOKS = ['Plain', 'Knockout', 'Window', 'Burn-in', 'Glass', 'Glitch', 'Smear', 'Bleed', 'Mosh'];
const CAP_BLENDS = ['Normal', 'Add', 'Screen', 'Multiply', 'Difference', 'Overlay'];
const CAP_INTROS = ['None', 'Type on', 'Scramble', 'Flicker', 'Slam'];
/** Letters that trail: the words feed a buffer that smears, drips or swirls a little further each frame. */
const CAP_TRAIL = {
  inputs: ['prev', 'layer'], fields: [['look', 'i32'], ['amount', 'f32'], ['t', 'f32']] as [string, 'f32' | 'i32'][],
  body: /* wgsl */`fn op(uv: vec2f) -> vec4f {
  let px = vec2f(1.0) / g.res;
  var q = uv;
  var decay = 0.9;
  if (u.look == 6) {
    // smear: dragged sideways, wavering a little per row
    q = uv - vec2f((2.0 + 1.5 * snoise(vec3f(uv.y * 30.0, 0.0, u.t))) * px.x * u.amount, 0.0);
    decay = 0.78 + 0.1 * clamp(u.amount * 0.5, 0.0, 1.0);
  } else if (u.look == 7) {
    // bleed: drips down, each column at its own speed
    let sp = 0.3 + 0.7 * (snoise(vec3f(uv.x * 60.0, 0.0, 0.0)) * 0.5 + 0.5);
    q = uv - vec2f(0.0, sp * 5.0 * px.y * u.amount);
    decay = 0.88 + 0.06 * clamp(u.amount * 0.5, 0.0, 1.0);
  } else {
    // mosh: carried off on a swirling flow
    let p = uv * vec2f(g.aspect, 1.0) * 3.0;
    let e = 0.02;
    let vx = snoise(vec3f(p + vec2f(0.0, e), u.t * 0.6)) - snoise(vec3f(p - vec2f(0.0, e), u.t * 0.6));
    let vy = -(snoise(vec3f(p + vec2f(e, 0.0), u.t * 0.6)) - snoise(vec3f(p - vec2f(e, 0.0), u.t * 0.6)));
    q = uv - vec2f(vx, vy) / (2.0 * e) * 0.0025 * u.amount;
    decay = 0.82 + 0.08 * clamp(u.amount * 0.5, 0.0, 1.0);
  }
  let o = textureSampleLevel(prev, smp, q, 0.0);
  let l = textureSampleLevel(layer, smp, uv, 0.0);
  let a = o.a * decay;
  return vec4f(mix(o.rgb, l.rgb, l.a), max(l.a, a));
}`,
};
/** Puts the words on the footage: by blend mode, or by changing the footage itself where the letters are. */
const CAP_FX = {
  inputs: ['src', 'layer', 'trail'], fields: [['opacity', 'f32'], ['look', 'i32'], ['blend', 'i32'], ['amount', 'f32'], ['t', 'f32'], ['color', 'vec4f']] as [string, 'f32' | 'i32' | 'vec4f'][],
  body: /* wgsl */`
fn cap_blend(b: vec3f, c: vec3f) -> vec3f {
  if (u.blend == 1) { return b + c; }
  if (u.blend == 2) { return vec3f(1.0) - (vec3f(1.0) - clamp(b, vec3f(0.0), vec3f(1.0))) * (vec3f(1.0) - c); }
  if (u.blend == 3) { return b * c; }
  if (u.blend == 4) { return abs(b - c); }
  if (u.blend == 5) { return select(vec3f(1.0) - 2.0 * (vec3f(1.0) - b) * (vec3f(1.0) - c), 2.0 * b * c, b < vec3f(0.5)); }
  return c;
}
fn la(q: vec2f) -> f32 { return textureSampleLevel(layer, smp, q, 0.0).a; }
fn sb(q: vec2f) -> vec3f { return textureSampleLevel(src, smp, q, 0.0).rgb; }
fn op(uv: vec2f) -> vec4f {
  let b = textureSampleLevel(src, smp, uv, 0.0);
  let l = textureSampleLevel(layer, smp, uv, 0.0);
  let px = vec2f(1.0) / g.res;
  let k = u.opacity;
  let a = l.a * k;
  var col = b.rgb;
  if (u.look == 1) {
    // knockout: the footage turns negative inside the letters
    col = mix(b.rgb, vec3f(1.0) - clamp(b.rgb, vec3f(0.0), vec3f(1.0)), a);
  } else if (u.look == 2) {
    // window: the footage only shows through the letters
    col = mix(b.rgb * (1.0 - clamp(u.amount, 0.0, 1.0) * k), b.rgb * 1.15, a);
  } else if (u.look == 3) {
    // burn-in: the letters overexpose the footage and bloom into it
    var gl = 0.0;
    for (var i = 0; i < 16; i++) {
      let an = f32(i) * 2.39996;
      let r = sqrt((f32(i) + 0.5) / 16.0) * 0.03 * u.amount;
      gl += la(uv + vec2f(cos(an), sin(an)) * vec2f(r / g.aspect, r));
    }
    gl = gl / 16.0 * k;
    col = b.rgb * (1.0 + 4.0 * gl + 3.0 * a) + cap_blend(b.rgb, l.rgb) * a * 0.4;
  } else if (u.look == 4) {
    // glass: the letters bend the footage behind them, splitting its colour
    let d = 3.0 * px;
    let n = vec2f(la(uv + vec2f(d.x, 0.0)) - la(uv - vec2f(d.x, 0.0)), la(uv + vec2f(0.0, d.y)) - la(uv - vec2f(0.0, d.y)));
    let off = n * 0.03 * u.amount * k + (uv - vec2f(0.5)) * -0.06 * a * u.amount;
    col = vec3f(sb(uv + off * 1.3).r, sb(uv + off).g, sb(uv + off * 0.7).b) * (1.0 + 0.2 * a) + vec3f(length(n) * 0.35 * k);
  } else if (u.look == 5) {
    // glitch: bands of the words, and the footage under them, jump sideways with torn channels
    let fr = floor(u.t * 15.0);
    let band = floor(uv.y * 48.0);
    let j = (hash21(vec2f(band, fr)) - 0.5) * 0.05 * u.amount * step(0.55, hash21(vec2f(band * 1.7, fr + 3.0)));
    let s = 0.004 * u.amount;
    let tc = vec3f(la(uv + vec2f(j + s, 0.0)), la(uv + vec2f(j, 0.0)), la(uv + vec2f(j - s, 0.0))) * k;
    let m = max(tc.r, max(tc.g, tc.b));
    let moved = sb(uv + vec2f(j * 2.0, 0.0));
    col = mix(b.rgb, moved, m);
    col = col * (vec3f(1.0) - tc) + cap_blend(col, u.color.rgb) * tc;
  } else if (u.look >= 6) {
    // smear, bleed, mosh: the trail carries the words off into the footage
    let tr = textureSampleLevel(trail, smp, uv, 0.0);
    let ta = tr.a * k;
    var under = b.rgb;
    if (u.look == 8) { under = sb(uv + vec2f(snoise(vec3f(uv * 8.0, u.t)), snoise(vec3f(uv * 8.0 + 9.0, u.t))) * 0.01 * u.amount * ta); }
    col = mix(b.rgb, cap_blend(under, tr.rgb), ta);
  } else {
    col = mix(b.rgb, cap_blend(b.rgb, l.rgb), a);
  }
  return vec4f(max(col, vec3f(0.0)), max(b.a, a));
}`,
};
const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#$%&@*+=?/<>';

// ------------------------------------------------------------------------------------------------
// Captions: lyric lines on cue, with looks that work the words into the footage.
// ------------------------------------------------------------------------------------------------
const captions: OpDef = {
  type: 'captions', label: 'Captions', category: 'Generate', output: 'tex',
  inputs: [{ name: 'src', type: 'tex', optional: true }],
  keywords: 'subtitles lyrics lyric captions srt lower third words text timed karaoke knockout burn glass glitch smear bleed mosh blend type on',
  help: 'Shows one line at a time from a timed script, like lyric subtitles. Write one line per cue: a time (seconds, or minutes:seconds) and the words, e.g. "0:12.4 all my friends are dead". A cue holds until the next one; a cue of just "-" clears the screen. Look changes how the words sit in the footage: Knockout inverts it, Window shows it only through the letters, Burn-in overexposes it, Glass bends it, Glitch tears it, and Smear, Bleed and Mosh leave trails.',
  params: [
    { k: 'code', name: 'script', label: 'Script', def: '0:00.0 all my friends are dead\n0:03.0 do u wanna be like the rest\n0:06.0 -' },
    { k: 'float', name: 'offset', label: 'Shift', def: 0, min: -30, max: 30, unit: 's', help: 'Moves every cue earlier (negative) or later.' },
    { k: 'enum', name: 'look', options: CAP_LOOKS, def: 0, help: 'How the words sit in the footage.' },
    { k: 'enum', name: 'blend', options: CAP_BLENDS, def: 0, help: 'How the letter colour mixes with the footage (Plain, Glitch, Smear, Bleed and Mosh looks).' },
    { k: 'float', name: 'amount', label: 'Strength', def: 0.7, min: 0, max: 3, help: 'How hard the look works: darkness for Window, glow for Burn-in, bend for Glass, tear for Glitch, trail length for Smear, Bleed and Mosh.' },
    { k: 'enum', name: 'intro', options: CAP_INTROS, def: 0, help: 'How each line arrives.' },
    { k: 'float', name: 'introLen', label: 'Intro length', def: 0.35, min: 0.02, max: 3, unit: 's' },
    { k: 'bool', name: 'brackets', def: true, help: 'Wraps each line in [ square brackets ].' },
    { k: 'enum', name: 'case', options: ['As written', 'lower case', 'UPPER CASE'], def: 1 },
    { k: 'enum', name: 'face', label: 'Typeface', options: FACES, def: 0 },
    { k: 'enum', name: 'weight', options: ['Regular', 'Medium', 'Bold'], def: 1 },
    { k: 'float', name: 'size', def: 0.022, min: 0.008, max: 0.4, step: 0.001, help: 'Letter height as a fraction of the frame height.' },
    { k: 'vec2', name: 'pos', label: 'Position', def: [0.5, 0.94], min: 0, max: 1, step: 0.001, gizmo: 'uv' },
    { k: 'color', name: 'color', label: 'Colour', def: [1, 1, 1, 1] },
    { k: 'enum', name: 'box', options: ['None', 'Outline', 'Filled'], def: 0, group: 'Box' },
    { k: 'color', name: 'boxColor', label: 'Box colour', def: [0.95, 0.85, 0.55, 1], group: 'Box' },
    { k: 'float', name: 'pad', label: 'Padding', def: 0.6, min: 0, max: 3, group: 'Box', help: 'Space around the words, in letter heights.' },
    { k: 'float', name: 'fade', def: 0.06, min: 0, max: 1, unit: 's', help: 'Fade in and out at each cue.' },
    { k: 'float', name: 'shadow', def: 0.5, min: 0, max: 1 },
  ],
  passes: { fx: CAP_FX, trail: CAP_TRAIL },
  animated: true,
  cook(c) {
    const p = c.p, cues = parseTimed(p.script), t = c.time - p.offset;
    let i = -1;
    for (let k = 0; k < cues.length; k++) if (cues[k].t <= t + 1e-4) i = k;
    let text = i >= 0 ? cues[i].text : '';
    if (text === '-') text = '';
    const since = i >= 0 ? (t - cues[i].t) : 0, next = i + 1 < cues.length ? cues[i + 1].t - t : 1e9;
    let a = !text ? 0 : p.fade > 0 ? Math.min(1, since / p.fade, next / p.fade) : 1;
    if (p.case === 1) text = text.toLowerCase(); else if (p.case === 2) text = text.toUpperCase();
    if (text && p.brackets) text = `[ ${text} ]`;
    // intros: how the line arrives
    const ip = Math.min(1, since / Math.max(0.02, p.introLen));
    let scale = 1;
    if (text && ip < 1) {
      if (p.intro === 1) text = text.slice(0, Math.ceil(text.length * ip));
      else if (p.intro === 2) {
        const f = Math.floor(c.time * 30), done = Math.floor(text.length * ip);
        text = [...text].map((ch, k) => (k < done || ch === ' ' ? ch : GLYPHS[(k * 7 + f * 13) % GLYPHS.length])).join('');
      } else if (p.intro === 3) a *= [1, 0, 1, 1, 0, 1, 0, 0, 1][Math.floor(since * 30) % 9] ?? 1;
      else if (p.intro === 4) { const e = 1 - ip; scale = 1 + 0.7 * e * e * e; }
    }
    const px = Math.max(4, p.size * c.h * 1.35 * scale), font = fontOf(p.face, [400, 500, 700][p.weight] ?? 500, false, px);
    const knock = p.look >= 1 && p.look <= 4;   // looks that work from the letter shapes alone draw no shadow or box
    const key = [c.w, c.h, text, font, p.pos, p.color, p.box, p.boxColor, p.pad, p.shadow, knock].join('|');
    const layer = canvasLayer(c, key, [font], (g2, w, h) => {
      if (!text) return;
      g2.font = font; g2.textAlign = 'center'; g2.textBaseline = 'middle';
      // long lines wrap onto more lines, balanced, so nothing runs off the frame
      const maxW = w * 0.88;
      let lines = [text];
      if (g2.measureText(text).width > maxW) {
        const words = text.split(' ');
        const n = Math.ceil(g2.measureText(text).width / maxW), target = g2.measureText(text).width / n;
        lines = []; let cur = '';
        for (const wd of words) {
          const tryL = cur ? cur + ' ' + wd : wd;
          if (cur && (g2.measureText(tryL).width > maxW || (g2.measureText(cur).width >= target && lines.length < n - 1))) { lines.push(cur); cur = wd; } else cur = tryL;
        }
        if (cur) lines.push(cur);
      }
      const lh = px * 1.12, x = p.pos[0] * w, y0 = p.pos[1] * h - ((lines.length - 1) * lh) / 2, pad = p.pad * px * 0.7;
      lines.forEach((ln, k) => {
        const y = y0 + k * lh, tw = g2.measureText(ln).width;
        g2.shadowColor = 'transparent'; g2.shadowBlur = 0;
        if (p.box && !knock) {
          g2.lineWidth = Math.max(1, px * 0.07);
          if (p.box === 2) { g2.fillStyle = css(p.boxColor); g2.fillRect(x - tw / 2 - pad, y - px * 0.62 - pad * 0.5, tw + pad * 2, px * 1.24 + pad); }
          else { g2.strokeStyle = css(p.boxColor); g2.strokeRect(x - tw / 2 - pad, y - px * 0.62 - pad * 0.5, tw + pad * 2, px * 1.24 + pad); }
        }
        if (p.shadow > 0 && !knock) { g2.shadowColor = `rgba(0,0,0,${p.shadow})`; g2.shadowBlur = px * 0.35; }
        g2.fillStyle = knock ? '#fff' : css(p.color); g2.fillText(ln, x, y);
      });
    });
    let trail = layer;
    if (p.look >= 6) {
      const s = (c.state.trail ??= { flip: false, at: -1 }) as { flip: boolean; at: number };
      const ta = c.tex('trA'), tb = c.tex('trB');
      if (c.reset || ta.fresh || tb.fresh) { c.clear(ta.view); c.clear(tb.view); s.flip = false; }
      if (s.at !== c.frame) {
        const [from, to] = s.flip ? [tb, ta] : [ta, tb];
        c.run('trail', to.view, [from.view, layer], { look: p.look, amount: p.amount, t: c.time });
        s.flip = !s.flip; s.at = c.frame;
      }
      trail = (s.flip ? tb : ta).view;
    }
    c.run('fx', c.out, [c.ins[0] ?? null, layer, trail], { opacity: a, look: p.look, blend: p.blend, amount: p.amount, t: c.time, color: p.color });
  },
};

// ------------------------------------------------------------------------------------------------
// Live Chat: a stream chat scrolling up beside the picture.
// ------------------------------------------------------------------------------------------------
const NAME_COLS = ['#ff6b6b', '#7bd88f', '#5ab0ff', '#ffb454', '#c792ea', '#ff9cd6', '#5ee7df', '#f2e85e'];
const chat: OpDef = {
  type: 'chat', label: 'Live Chat', category: 'Generate', output: 'tex',
  inputs: [{ name: 'src', type: 'tex', optional: true }],
  keywords: 'stream chat twitch comments messages overlay feed live',
  help: 'A live-stream chat scrolling over the picture. Write one message per line as "name: message". Messages arrive at the rate you set, or on the beat.',
  params: [
    { k: 'code', name: 'script', label: 'Messages', def: 'king_pat: WATCH HOW I FLEX UP\nyyrsci: prod me\nnightbot: 3 minutes watching\nkendandmd: no way\nbleoodfan: ts crazy\nking_pat: run it back\nyyrsci: 🔥🔥🔥\nanon: who made this beat' },
    { k: 'float', name: 'rate', def: 2.5, min: 0.1, max: 20, unit: '/s', help: 'Messages per second (per beat with Beat sync).' },
    { k: 'bool', name: 'beatSync', label: 'Beat sync', def: false },
    { k: 'float', name: 'start', def: 0, min: 0, max: 600, unit: 's', help: 'When the first message arrives.' },
    { k: 'bool', name: 'loop', def: true, help: 'Start the messages over when they run out.' },
    { k: 'int', name: 'lines', label: 'Visible lines', def: 9, min: 1, max: 40 },
    { k: 'vec2', name: 'pos', label: 'Position', def: [0.04, 0.42], min: 0, max: 1, step: 0.001, gizmo: 'uv', help: 'Top-left corner of the chat.' },
    { k: 'float', name: 'width', def: 0.32, min: 0.05, max: 1 },
    { k: 'float', name: 'size', def: 0.024, min: 0.008, max: 0.1, step: 0.001 },
    { k: 'float', name: 'panel', label: 'Panel', def: 0.45, min: 0, max: 1, help: 'Darkness of the panel behind the chat.' },
  ],
  passes: { over: OVER },
  animated: true,
  cook(c) {
    const p = c.p, msgs = String(p.script ?? '').split(/\r?\n/).map(l => { const m = l.match(/^\s*([^:]{1,32}):\s*(.*)$/); return m ? { u: m[1].trim(), t: m[2] } : null; }).filter(Boolean) as { u: string; t: string }[];
    const x = p.beatSync ? (c.beat - (p.start * c.bpm) / 60) * p.rate : (c.time - p.start) * p.rate;
    const total = Math.floor(x), frac = x - total, n = msgs.length;
    const px = Math.max(4, p.size * c.h * 1.3), font = `500 ${px.toFixed(1)}px "Instrument Sans"`, bold = `700 ${px.toFixed(1)}px "Instrument Sans"`;
    const slide = Math.min(1, frac * 6);   // the newest line slides in during the first part of its slot
    const key = [c.w, c.h, total, Math.round(slide * 8), p.lines, p.pos, p.width, p.size, p.panel, n, p.loop, String(p.script).length].join('|');
    const layer = canvasLayer(c, key, [font, bold], (g2, w, h) => {
      if (total < 0 || !n) return;
      const lh = px * 1.45, x0 = p.pos[0] * w, y0 = p.pos[1] * h, pw = p.width * w, ph = lh * p.lines + px * 0.6;
      if (p.panel > 0) { g2.fillStyle = `rgba(8,8,10,${p.panel})`; g2.fillRect(x0, y0, pw, ph); }
      g2.save(); g2.beginPath(); g2.rect(x0, y0, pw, ph); g2.clip();
      g2.textBaseline = 'alphabetic';
      for (let r = 0; r < p.lines + 1; r++) {
        const idx = total - r;
        if (idx < 0 || (!p.loop && idx >= n)) continue;
        const m = msgs[((idx % n) + n) % n];
        const y = y0 + ph - px * 0.45 - r * lh + (1 - slide) * lh;
        let hsh = 0; for (const ch of m.u) hsh = (hsh * 31 + ch.charCodeAt(0)) | 0;
        g2.font = bold; g2.fillStyle = NAME_COLS[Math.abs(hsh) % NAME_COLS.length];
        const nm = m.u + ': ';
        g2.fillText(nm, x0 + px * 0.5, y);
        const nw = g2.measureText(nm).width;
        g2.font = font; g2.fillStyle = r === 0 ? `rgba(255,255,255,${0.4 + 0.6 * slide})` : '#f1f1f1';
        g2.fillText(m.t, x0 + px * 0.5 + nw, y, pw - px - nw);
      }
      g2.restore();
    });
    c.run('over', c.out, [c.ins[0] ?? layer, layer], { opacity: 1 });
  },
};

// ------------------------------------------------------------------------------------------------
// Inset Frame: the picture shrunk into a window over another picture or its own smeared footage.
// ------------------------------------------------------------------------------------------------
const inset: OpDef = {
  type: 'inset', label: 'Inset Frame', category: 'Composite', output: 'tex',
  inputs: [{ name: 'src', type: 'tex' }, { name: 'bg', type: 'tex', optional: true }],
  keywords: 'picture in picture border frame card window inset torn split',
  help: 'Shrinks the picture into a window over a second picture, or over its own footage blurred or smeared out to the edges. The edge can be clean, torn or split into colour.',
  params: [
    { k: 'float', name: 'scale', def: 0.72, min: 0.05, max: 1.2 },
    { k: 'vec2', name: 'pos', label: 'Position', def: [0.5, 0.5], min: 0, max: 1, step: 0.001, gizmo: 'uv' },
    { k: 'float', name: 'rotate', def: 0, min: -45, max: 45, unit: '°' },
    { k: 'enum', name: 'page', label: 'Behind', options: ['Colour', 'Footage, blurred', 'Footage, smeared'], def: 2, help: 'What fills the frame around the window when nothing is connected to Bg.' },
    { k: 'float', name: 'dim', label: 'Dim behind', def: 0.55, min: 0, max: 1 },
    { k: 'enum', name: 'edge', options: ['Clean', 'Torn', 'Split'], def: 1 },
    { k: 'float', name: 'border', def: 0.004, min: 0, max: 0.2, step: 0.001, help: 'Border width as a fraction of the frame height.' },
    { k: 'color', name: 'borderColor', label: 'Border colour', def: [1, 1, 1, 1] },
    { k: 'float', name: 'radius', label: 'Corner radius', def: 0, min: 0, max: 0.1, step: 0.001 },
    { k: 'color', name: 'pageColor', label: 'Page colour', def: [0.02, 0.02, 0.02, 1], help: 'Behind the window when Behind is Colour.' },
    { k: 'float', name: 'shadow', def: 0, min: 0, max: 1 },
  ],
  body: /* wgsl */`
fn inset_box(p: vec2f, b: vec2f, r: f32) -> f32 { let q = abs(p) - b + r; return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - r; }
fn op(uv: vec2f) -> vec4f {
  let ar = vec2f(g.aspect, 1.0);
  var p = (uv - u.pos) * ar;
  let a = -u.rotate * 0.0174533;
  p = vec2f(p.x * cos(a) - p.y * sin(a), p.x * sin(a) + p.y * cos(a));
  let half = vec2f(g.aspect, 1.0) * u.scale * 0.5;
  var col = u.pageColor.rgb;
  if (u.has_bg > 0.5) { col = textureSampleLevel(bg, smp, uv, 0.0).rgb; }
  else if (u.page == 1) {
    var acc = vec3f(0.0);
    for (var i = 0; i < 24; i++) {
      let an = f32(i) * 2.39996;
      let r = sqrt((f32(i) + 0.5) / 24.0) * 0.06;
      acc += textureSampleLevel(src, smp, (uv - 0.5) * 0.9 + 0.5 + vec2f(cos(an), sin(an)) * vec2f(r / g.aspect, r), 0.0).rgb;
    }
    col = acc / 24.0;
  } else if (u.page == 2) {
    // the footage's middle column stretched out sideways into streaks
    col = textureSampleLevel(src, smp, vec2f(0.5 + (uv.x - 0.5) * 0.04, uv.y), 0.0).rgb;
  }
  if (u.has_bg < 0.5 && u.page > 0) { col *= 1.0 - u.dim; }
  // the edge: torn adds a ragged noise line, split pulls the colours apart around it
  var rag = 0.0;
  if (u.edge == 1) { rag = snoise(vec3f(p * 38.0, 0.0)) * 0.004 + snoise(vec3f(p * 7.0, 3.0)) * 0.006; }
  let ds = inset_box(p - vec2f(0.012, 0.018), half + u.border, u.radius) + rag;
  col *= 1.0 - u.shadow * 0.7 * (1.0 - smoothstep(-0.01, 0.05, ds));
  let px = 1.5 / g.res.y;
  let outer = inset_box(p, half + u.border, u.radius) + rag;
  col = mix(col, u.borderColor.rgb, 1.0 - smoothstep(-px, px, outer));
  let inner = inset_box(p, half, max(u.radius - u.border, 0.0)) + rag;
  let q = clamp(p / (half * 2.0) + 0.5, vec2f(0.0), vec2f(1.0));
  var pic = textureSampleLevel(src, smp, q, 0.0).rgb;
  var m = 1.0 - smoothstep(-px, px, inner);
  if (u.edge == 2) {
    let s = vec2f(0.006, 0.0);
    let mr = 1.0 - smoothstep(-px, px, inset_box(p - s, half, u.radius));
    let mb = 1.0 - smoothstep(-px, px, inset_box(p + s, half, u.radius));
    pic = vec3f(textureSampleLevel(src, smp, clamp(q - s, vec2f(0.0), vec2f(1.0)), 0.0).r, pic.g, textureSampleLevel(src, smp, clamp(q + s, vec2f(0.0), vec2f(1.0)), 0.0).b);
    col = vec3f(mix(col.r, pic.r, mr), mix(col.g, pic.g, m), mix(col.b, pic.b, mb));
    return vec4f(col, 1.0);
  }
  col = mix(col, pic, m);
  return vec4f(col, 1.0);
}`,
};

// ------------------------------------------------------------------------------------------------
// Frame Hold: choppy low frame rate, stutter loops and freezes.
// ------------------------------------------------------------------------------------------------
const RING = 8;
interface HoldState { last: number; sample: number; trig: boolean; loopAt: number; slots: number[]; held: boolean; frozen: boolean }
const framehold: OpDef = {
  type: 'framehold', label: 'Frame Hold', category: 'Time', output: 'tex', animated: true,
  inputs: [{ name: 'src', type: 'tex' }],
  keywords: 'stutter freeze frame hold choppy low fps step print posterize time repeat loop judder',
  help: 'Plays with time the way an editor does. Hold drops the frame rate for a choppy, stepped look. Stutter grabs the last few frames and loops them while Trigger is up. Freeze holds the frame Trigger lands on.',
  params: [
    { k: 'enum', name: 'mode', options: ['Hold', 'Stutter', 'Freeze'], def: 0 },
    { k: 'float', name: 'fps', label: 'Hold rate', def: 8, min: 1, max: 60, unit: 'fps', help: 'Hold: how many new pictures a second.' },
    { k: 'float', name: 'trigger', def: 0, min: 0, max: 1, help: 'Stutter and Freeze run while this is above 0.5. Try kick, or pulse(beat, 0.5).' },
    { k: 'enum', name: 'auto', label: 'On the beat', options: ['Off', 'Every beat', 'Every other beat', 'Last beat of the bar'], def: 0, help: 'Fires Stutter or Freeze for the first half of these beats without an expression.' },
    { k: 'int', name: 'loop', label: 'Stutter length', def: 3, min: 1, max: RING, help: 'How many frames the stutter repeats.' },
    { k: 'float', name: 'mix', def: 1, min: 0, max: 1 },
  ],
  passes: {
    mixp: { inputs: ['live', 'held'], fields: [['mix', 'f32']], body: /* wgsl */`fn op(uv: vec2f) -> vec4f { return mix(textureSampleLevel(live, smp, uv, 0.0), textureSampleLevel(held, smp, uv, 0.0), u.mix); }` },
  },
  cook(c) {
    const src = c.ins[0], st0 = c.inTex[0];
    if (!src || !st0) { c.clear(c.out); return; }
    const p = c.p, f = c.frame;
    const s = (c.state.hold ??= { last: -1e9, sample: -1, trig: false, loopAt: 0, slots: new Array(RING).fill(-1e9), held: false, frozen: false }) as HoldState;
    if (c.reset || f < s.last) { s.sample = -1; s.slots.fill(-1e9); s.trig = false; s.held = false; }
    const fresh = f !== s.last;
    s.last = f;
    const b = c.beat, ph = b - Math.floor(b), bi = Math.floor(b);
    const auto = p.auto === 1 ? ph < 0.5 : p.auto === 2 ? ph < 0.5 && bi % 2 === 0 : p.auto === 3 ? ph < 0.5 && ((bi % 4) + 4) % 4 === 3 : false;
    const on = p.trigger > 0.5 || auto;
    let shown: GPUTexture | null = null;
    if (p.mode === 0) {
      const idx = Math.floor(c.time * Math.max(1, p.fps) + 1e-6), held = c.tex('held');
      if (idx !== s.sample || held.fresh || !s.held) { c.copy(st0, held.tex); s.sample = idx; s.held = true; }
      shown = held.tex;
    } else if (p.mode === 1) {
      const n = Math.max(1, Math.min(RING, p.loop | 0));
      if (!on || !s.trig) {
        // record into the ring while playing live (and on the frame the stutter starts)
        if (fresh) { const k = ((f % RING) + RING) % RING; c.copy(st0, c.tex('ring' + k).tex); s.slots[k] = f; }
        if (on) s.loopAt = f;
      }
      if (on) {
        const step = ((f - s.loopAt) % n + n) % n, want = s.loopAt - (n - 1) + step;
        const k = ((want % RING) + RING) % RING;
        shown = s.slots[k] === want ? c.tex('ring' + k).tex : null;
      }
    } else {
      const fr = c.tex('freeze');
      if (on && (!s.trig || fr.fresh)) c.copy(st0, fr.tex);
      if (on) shown = fr.tex;
    }
    s.trig = on;
    if (!shown || p.mix <= 0.001) { c.copy(st0, c.outTex); return; }
    if (p.mix >= 0.999) { c.copy(shown, c.outTex); return; }
    c.run('mixp', c.out, [src, shown.createView()], { mix: p.mix });
  },
};

// ------------------------------------------------------------------------------------------------
// Camera Shake: handheld wobble plus impacts, blurred along the movement.
// ------------------------------------------------------------------------------------------------
const shake: OpDef = {
  type: 'shake', label: 'Camera Shake', category: 'Distort', output: 'tex',
  inputs: [{ name: 'src', type: 'tex' }],
  keywords: 'handheld shake camera wobble impact jolt earthquake rumble whip motion blur',
  help: 'Moves the picture like a handheld camera, with sharper jolts when Impact fires (drive it with kick). Zoom hides the edges; Blur smears the picture along the movement.',
  params: [
    { k: 'float', name: 'amount', label: 'Handheld', def: 0.012, min: 0, max: 0.15, step: 0.0005 },
    { k: 'float', name: 'speed', def: 1.6, min: 0.05, max: 12 },
    { k: 'float', name: 'rotate', label: 'Roll', def: 1.2, min: 0, max: 20, unit: '°' },
    { k: 'float', name: 'impact', def: 0, min: 0, max: 1, help: 'Jolt strength right now. Try min(kick, 1).' },
    { k: 'float', name: 'impactAmount', label: 'Impact size', def: 0.05, min: 0, max: 0.3, step: 0.001 },
    { k: 'float', name: 'zoom', def: 0.06, min: 0, max: 0.6, help: 'Extra scale so the frame edges stay hidden.' },
    { k: 'float', name: 'blur', def: 0.6, min: 0, max: 1, help: 'Smears the picture along the shake.' },
    { k: 'float', name: 'seed', def: 1, min: 0, max: 100 },
  ],
  body: /* wgsl */`
fn shk_xf(uv: vec2f, t: f32, imp: f32) -> vec2f {
  let s = u.seed * 3.1;
  let n = vec2f(snoise(vec3f(t * u.speed, 1.3, s)), snoise(vec3f(t * u.speed, 7.1, s)));
  let jolt = vec2f(snoise(vec3f(t * 38.0, 9.2, s)), snoise(vec3f(t * 38.0, 4.4, s))) * imp;
  let off = n * u.amount + jolt * u.impactAmount;
  let ang = (snoise(vec3f(t * u.speed * 0.8, 3.7, s)) + jolt.x * 1.5) * u.rotate * 0.0174533;
  var p = (uv - 0.5) * vec2f(g.aspect, 1.0);
  p = vec2f(p.x * cos(ang) - p.y * sin(ang), p.x * sin(ang) + p.y * cos(ang));
  p = p / (1.0 + u.zoom + imp * u.impactAmount * 1.5);
  return p / vec2f(g.aspect, 1.0) + 0.5 + off;
}
fn op(uv: vec2f) -> vec4f {
  let a = shk_xf(uv, g.time, u.impact);
  let b = shk_xf(uv, g.time - max(g.dt, 1.0 / 60.0), u.impact);
  var col = vec4f(0.0);
  let n = 9;
  for (var i = 0; i < n; i++) {
    let t = (f32(i) / f32(n - 1) - 0.5) * u.blur;
    col += textureSampleLevel(src, smp, mix(a, b, t + 0.5 * u.blur), 0.0);
  }
  return col / f32(n);
}`,
};

// ------------------------------------------------------------------------------------------------
// Palette: snap colours to a small palette, like 8-bit hardware, with optional ordered dither and big pixels.
// ------------------------------------------------------------------------------------------------
const palette: OpDef = {
  type: 'palette', label: 'Palette', category: 'Color', output: 'tex',
  inputs: [{ name: 'src', type: 'tex' }],
  keywords: '8bit 8-bit pixel art retro game boy pico nes cga quantize limited colors sprite',
  help: 'Redraws the picture with only a handful of colours, like old consoles: Game Boy greens, PICO-8, CGA and more. Pixel size makes it chunky; dither mixes neighbouring colours in a checker pattern.',
  params: [
    { k: 'enum', name: 'pal', label: 'Palette', options: ['Game Boy', 'PICO-8', 'CGA', 'Blood', 'Thermal', 'Gold', 'Ice', 'Custom'], def: 1 },
    { k: 'float', name: 'pixel', label: 'Pixel size', def: 0.008, min: 0, max: 0.08, step: 0.0005, help: 'Fraction of the frame height; 0 keeps full resolution.' },
    { k: 'float', name: 'dither', def: 0.5, min: 0, max: 1 },
    { k: 'float', name: 'contrast', def: 1.1, min: 0.3, max: 3 },
    { k: 'float', name: 'mix', def: 1, min: 0, max: 1 },
    { k: 'color', name: 'c1', label: 'Custom 1', def: [0.05, 0.02, 0.03, 1], group: 'Custom' },
    { k: 'color', name: 'c2', label: 'Custom 2', def: [0.55, 0.08, 0.1, 1], group: 'Custom' },
    { k: 'color', name: 'c3', label: 'Custom 3', def: [0.95, 0.55, 0.35, 1], group: 'Custom' },
    { k: 'color', name: 'c4', label: 'Custom 4', def: [1, 0.96, 0.9, 1], group: 'Custom' },
  ],
  body: /* wgsl */`
fn pal_hex(h: u32) -> vec3f { return pow(vec3f(f32((h >> 16u) & 255u), f32((h >> 8u) & 255u), f32(h & 255u)) / 255.0, vec3f(2.2)); }
fn op(uv: vec2f) -> vec4f {
  var q = uv;
  if (u.pixel > 0.0) { let cell = vec2f(u.pixel / g.aspect, u.pixel); q = (floor(uv / cell) + 0.5) * cell; }
  let src0 = textureSampleLevel(src, smp, q, 0.0);
  var c = clamp((src0.rgb - 0.18) * u.contrast + 0.18, vec3f(0.0), vec3f(1.0));
  // ordered (Bayer 4x4) dither, in the pixel grid
  let cellPx = select(vec2f(1.0), vec2f(u.pixel / g.aspect, u.pixel) * g.res, u.pixel > 0.0);
  let ip = vec2u(floor(uv * g.res / cellPx)) % 4u;
  let bayer = array<f32, 16>(0., 8., 2., 10., 12., 4., 14., 6., 3., 11., 1., 9., 15., 7., 13., 5.);
  let d = (bayer[ip.y * 4u + ip.x] / 16.0 - 0.5) * u.dither * 0.25;
  c = sqrt(c) + d;    // match in a perceptual-ish space
  var pal: array<vec3f, 16>;
  var n = 4;
  switch (u.pal) {
    case 0: { pal[0] = pal_hex(0x0f380fu); pal[1] = pal_hex(0x306230u); pal[2] = pal_hex(0x8bac0fu); pal[3] = pal_hex(0x9bbc0fu); }
    case 1: {
      n = 16;
      pal[0] = pal_hex(0x000000u); pal[1] = pal_hex(0x1d2b53u); pal[2] = pal_hex(0x7e2553u); pal[3] = pal_hex(0x008751u);
      pal[4] = pal_hex(0xab5236u); pal[5] = pal_hex(0x5f574fu); pal[6] = pal_hex(0xc2c3c7u); pal[7] = pal_hex(0xfff1e8u);
      pal[8] = pal_hex(0xff004du); pal[9] = pal_hex(0xffa300u); pal[10] = pal_hex(0xffec27u); pal[11] = pal_hex(0x00e436u);
      pal[12] = pal_hex(0x29adffu); pal[13] = pal_hex(0x83769cu); pal[14] = pal_hex(0xff77a8u); pal[15] = pal_hex(0xffccaau);
    }
    case 2: { pal[0] = pal_hex(0x000000u); pal[1] = pal_hex(0x55ffffu); pal[2] = pal_hex(0xff55ffu); pal[3] = pal_hex(0xffffffu); }
    case 3: { n = 5; pal[0] = pal_hex(0x0a0204u); pal[1] = pal_hex(0x5c0a0eu); pal[2] = pal_hex(0xb3121bu); pal[3] = pal_hex(0xf0b090u); pal[4] = pal_hex(0xfff6ecu); }
    case 4: { n = 6; pal[0] = pal_hex(0x12001cu); pal[1] = pal_hex(0x5b0f6eu); pal[2] = pal_hex(0xc0283au); pal[3] = pal_hex(0xf26b1du); pal[4] = pal_hex(0xffd166u); pal[5] = pal_hex(0xfffbe6u); }
    case 5: { n = 5; pal[0] = pal_hex(0x0b0805u); pal[1] = pal_hex(0x4a3410u); pal[2] = pal_hex(0xa8741cu); pal[3] = pal_hex(0xf2b84bu); pal[4] = pal_hex(0xfff0cfu); }
    case 6: { n = 5; pal[0] = pal_hex(0x050a14u); pal[1] = pal_hex(0x1c3d6eu); pal[2] = pal_hex(0x4f8fc9u); pal[3] = pal_hex(0xa9dcf2u); pal[4] = pal_hex(0xf4fbffu); }
    default: { pal[0] = u.c1.rgb; pal[1] = u.c2.rgb; pal[2] = u.c3.rgb; pal[3] = u.c4.rgb; }
  }
  var best = pal[0];
  var bd = 1e9;
  for (var i = 0; i < n; i++) {
    let e = sqrt(max(pal[i], vec3f(0.0))) - c;
    let dd = dot(e * e, vec3f(0.30, 0.59, 0.11));
    if (dd < bd) { bd = dd; best = pal[i]; }
  }
  return vec4f(mix(textureSampleLevel(src, smp, uv, 0.0).rgb, best, u.mix), src0.a);
}`,
};

// ------------------------------------------------------------------------------------------------
// Strobe: flashes on the beat.
// ------------------------------------------------------------------------------------------------
const strobe: OpDef = {
  type: 'strobe', label: 'Strobe', category: 'Color', output: 'tex',
  inputs: [{ name: 'src', type: 'tex' }],
  keywords: 'strobe flash flicker blink white black invert beat rave epilepsy',
  help: 'Flashes the picture on the beat: white, black, inverted, or alternating. Active switches it on and off (drive it with a section, a keyframe or an expression).',
  params: [
    { k: 'enum', name: 'mode', options: ['White', 'Black', 'Invert', 'White / black', 'Invert / normal', 'Colour'], def: 3 },
    { k: 'float', name: 'rate', label: 'Flashes per beat', def: 2, min: 0.25, max: 16, step: 0.25 },
    { k: 'float', name: 'duty', label: 'Flash length', def: 0.35, min: 0.02, max: 1, help: 'Share of each flash period the flash stays on.' },
    { k: 'float', name: 'enabled', label: 'Active', def: 1, min: 0, max: 1 },
    { k: 'color', name: 'color', label: 'Colour', def: [1, 0.15, 0.1, 1] },
  ],
  body: /* wgsl */`fn op(uv: vec2f) -> vec4f {
  let s = textureSampleLevel(src, smp, uv, 0.0);
  let x = g.beat * u.rate;
  let on = fract(x) < u.duty && u.enabled > 0.5;
  if (!on) { return s; }
  let odd = (i32(floor(x)) & 1) == 1;
  var c = s.rgb;
  switch (u.mode) {
    case 0: { c = vec3f(1.0); }
    case 1: { c = vec3f(0.0); }
    case 2: { c = 1.0 - clamp(s.rgb, vec3f(0.0), vec3f(1.0)); }
    case 3: { c = select(vec3f(1.0), vec3f(0.0), odd); }
    case 4: { c = select(1.0 - clamp(s.rgb, vec3f(0.0), vec3f(1.0)), s.rgb, odd); }
    default: { c = u.color.rgb; }
  }
  return vec4f(c, 1.0);
}`,
};

// ------------------------------------------------------------------------------------------------
// Prism Zoom: a zoom burst whose streaks split into a rainbow.
// ------------------------------------------------------------------------------------------------
const prismzoom: OpDef = {
  type: 'prismzoom', label: 'Prism Zoom', category: 'Filter', output: 'tex',
  inputs: [{ name: 'src', type: 'tex' }],
  keywords: 'zoom blur burst radial rainbow chromatic prism spectral speed rush warp punch',
  help: 'Blasts the picture outward from a point, with the streaks split into a rainbow like light through a prism. Drive Amount with kick for punches on the beat.',
  params: [
    { k: 'float', name: 'amount', def: 0.18, min: 0, max: 0.8 },
    { k: 'vec2', name: 'center', def: [0.5, 0.5], min: 0, max: 1, step: 0.001, gizmo: 'uv' },
    { k: 'float', name: 'chroma', label: 'Rainbow', def: 0.7, min: 0, max: 1 },
    { k: 'float', name: 'glow', def: 0.2, min: 0, max: 1, help: 'Brightens the streaks.' },
    { k: 'int', name: 'samples', def: 28, min: 6, max: 64 },
  ],
  body: /* wgsl */`fn op(uv: vec2f) -> vec4f {
  let n = max(u.samples, 2);
  var acc = vec3f(0.0);
  var wsum = vec3f(0.0);
  let jit = hash21(uv * g.res + g.time) / f32(n);
  for (var i = 0; i < n; i++) {
    let t = f32(i) / f32(n - 1) + jit;
    let sc = 1.0 - u.amount * t;
    let s = textureSampleLevel(src, smp, (uv - u.center) * sc + u.center, 0.0).rgb;
    // spectral weight: red at the near end of each streak, violet at the far end
    let hue = vec3f(sat(1.0 - abs(t * 2.0 - 0.0) * 1.2), sat(1.0 - abs(t * 2.0 - 1.0) * 1.2), sat(1.0 - abs(t * 2.0 - 2.0) * 1.2));
    let w = mix(vec3f(1.0), hue * 1.6 + 0.05, u.chroma);
    acc += s * w;
    wsum += w;
  }
  let c = acc / max(wsum, vec3f(1e-4));
  return vec4f(c * (1.0 + u.glow * luma(c)), 1.0);
}`,
};

// ------------------------------------------------------------------------------------------------
// Fluid Mosh: a liquid datamosh. The picture is carried along a swirling flow and pushed along its own edges; the
// live picture only seeps back in where it differs, so a cut pours the old shot into the new one.
// ------------------------------------------------------------------------------------------------
interface FluidState { flip: boolean; at: number; fresh: boolean }
const fluidmosh: OpDef = {
  type: 'fluidmosh', label: 'Fluid Mosh', category: 'Glitch', output: 'tex', animated: true,
  inputs: [{ name: 'src', type: 'tex' }],
  keywords: 'fluid mosh liquid datamosh melt pour swirl bleed transition ink smear psychedelic',
  help: 'A liquid datamosh: the picture flows along a swirling current and along its own edges, and the live picture only seeps back in where it changes, so cuts pour one shot into the next. Keyframe above 0.5 resets to a clean frame (try cutpulse > 0.9 for heal-on-cut, or leave it 0 for endless flow).',
  params: [
    { k: 'float', name: 'swirl', def: 0.6, min: 0, max: 4, help: 'Strength of the swirling current.' },
    { k: 'float', name: 'scale', def: 2.2, min: 0.3, max: 10, help: 'Size of the eddies: higher is smaller.' },
    { k: 'float', name: 'speed', def: 0.5, min: 0, max: 4 },
    { k: 'float', name: 'push', label: 'Edge push', def: 0.4, min: 0, max: 4, help: 'How much the picture slides along its own contours.' },
    { k: 'float', name: 'bleed', def: 0.12, min: 0, max: 1, step: 0.001, help: 'How fast the live picture seeps back in. 0 never heals; 1 is no mosh.' },
    { k: 'float', name: 'chroma', label: 'Colour drift', def: 0.4, min: 0, max: 2, help: 'Red and blue flow at slightly different speeds.' },
    { k: 'float', name: 'keyframe', def: 0, min: 0, max: 1, help: 'Above 0.5 resets to the live picture.' },
  ],
  passes: {
    fm_step: {
      inputs: ['carried', 'src'], fields: [['swirl', 'f32'], ['scale', 'f32'], ['speed', 'f32'], ['push', 'f32'], ['bleed', 'f32'], ['chroma', 'f32']],
      body: /* wgsl */`fn op(uv: vec2f) -> vec4f {
  let p = uv * vec2f(g.aspect, 1.0) * u.scale;
  let tt = g.time * u.speed;
  let e = 0.02;
  let curl = vec2f(snoise(vec3f(p + vec2f(0.0, e), tt)) - snoise(vec3f(p - vec2f(0.0, e), tt)),
                  -(snoise(vec3f(p + vec2f(e, 0.0), tt)) - snoise(vec3f(p - vec2f(e, 0.0), tt)))) / (2.0 * e);
  let px = 1.5 / g.res;
  let lx = luma(textureSampleLevel(src, smp, uv + vec2f(px.x, 0.0), 0.0).rgb) - luma(textureSampleLevel(src, smp, uv - vec2f(px.x, 0.0), 0.0).rgb);
  let ly = luma(textureSampleLevel(src, smp, uv + vec2f(0.0, px.y), 0.0).rgb) - luma(textureSampleLevel(src, smp, uv - vec2f(0.0, px.y), 0.0).rgb);
  // slide along contours (perpendicular to the brightness gradient)
  let v = curl * u.swirl * 0.0009 + vec2f(-ly, lx) * u.push * 0.012;
  let ch = v * u.chroma * 0.6;
  let adv = vec3f(textureSampleLevel(carried, smp, uv - v - ch, 0.0).r, textureSampleLevel(carried, smp, uv - v, 0.0).g, textureSampleLevel(carried, smp, uv - v + ch, 0.0).b);
  let live = textureSampleLevel(src, smp, uv, 0.0);
  let diff = length(live.rgb - adv);
  let seep = sat(u.bleed * (0.4 + diff * 2.5));
  return vec4f(mix(adv, live.rgb, seep), 1.0);
}`,
    },
  },
  cook(c) {
    const src = c.ins[0], st0 = c.inTex[0];
    if (!src || !st0) { c.clear(c.out); return; }
    const s = (c.state.fluid ??= { flip: false, at: -1, fresh: true }) as FluidState;
    const a = c.tex('fmA'), b = c.tex('fmB');
    if (c.reset || c.p.keyframe > 0.5 || a.fresh || b.fresh || s.fresh) { c.copy(st0, a.tex); c.copy(st0, b.tex); s.fresh = false; s.flip = false; }
    if (s.at !== c.frame) {
      const [from, to] = s.flip ? [b, a] : [a, b];
      c.run('fm_step', to.view, [from.view, src], { swirl: c.p.swirl, scale: c.p.scale, speed: c.p.speed, push: c.p.push, bleed: c.p.bleed, chroma: c.p.chroma });
      s.flip = !s.flip; s.at = c.frame;
    }
    c.copy((s.flip ? b : a).tex, c.outTex);
  },
};

// ------------------------------------------------------------------------------------------------
// Chroma Delay: each colour channel comes from a different moment, so motion and cuts smear into colour trails.
// ------------------------------------------------------------------------------------------------
const CRING = 12;
interface ChromaState { slots: number[]; last: number }
const chromadelay: OpDef = {
  type: 'chromadelay', label: 'Chroma Delay', category: 'Time', output: 'tex', animated: true,
  inputs: [{ name: 'src', type: 'tex' }],
  keywords: 'rgb delay channel split time echo colour trails bleed ghost anaglyph',
  help: 'Red is now, green a few frames ago, blue a few more: anything that moves, and every cut, smears into colour trails.',
  params: [
    { k: 'int', name: 'delay', label: 'Frames apart', def: 3, min: 1, max: 5 },
    { k: 'enum', name: 'order', options: ['Red → green → blue', 'Blue → green → red', 'Green first'], def: 0 },
    { k: 'float', name: 'mix', def: 1, min: 0, max: 1 },
  ],
  passes: {
    cd_merge: {
      inputs: ['n0', 'n1', 'n2', 'live'], fields: [['order', 'i32'], ['mix', 'f32']],
      body: /* wgsl */`fn op(uv: vec2f) -> vec4f {
  let a = textureSampleLevel(n0, smp, uv, 0.0).rgb;
  let b = textureSampleLevel(n1, smp, uv, 0.0).rgb;
  let c = textureSampleLevel(n2, smp, uv, 0.0).rgb;
  var o = vec3f(a.r, b.g, c.b);
  if (u.order == 1) { o = vec3f(c.r, b.g, a.b); }
  else if (u.order == 2) { o = vec3f(b.r, a.g, c.b); }
  let l = textureSampleLevel(live, smp, uv, 0.0);
  return vec4f(mix(l.rgb, o, u.mix), l.a);
}`,
    },
  },
  cook(c) {
    const src = c.ins[0], st0 = c.inTex[0];
    if (!src || !st0) { c.clear(c.out); return; }
    const s = (c.state.cd ??= { slots: new Array(CRING).fill(-1e9), last: -1e9 }) as ChromaState;
    const f = c.frame;
    if (c.reset || f < s.last) s.slots.fill(-1e9);
    if (f !== s.last) { const k = ((f % CRING) + CRING) % CRING; c.copy(st0, c.tex('cd' + k).tex); s.slots[k] = f; s.last = f; }
    const d = Math.max(1, Math.min(5, c.p.delay | 0));
    const pick = (back: number) => { for (let q = back; q >= 0; q--) { const k = (((f - q) % CRING) + CRING) % CRING; if (s.slots[k] === f - q) return c.tex('cd' + k).view; } return src; };
    c.run('cd_merge', c.out, [pick(0), pick(d), pick(d * 2), src], { order: c.p.order, mix: c.p.mix });
  },
};

// ------------------------------------------------------------------------------------------------
// Word Hits: aggressive edit typography. Single words or short bursts slammed on cue: filling the frame, tiled into
// walls, repeated in outline, jittering and flickering on the beat, torn or inverted into the footage, or tucked
// behind the person when a Person Matte is connected. Each cue keeps one size for as long as it shows.
// ------------------------------------------------------------------------------------------------
const WH_LAYOUTS = ['Fill', 'Tile', 'Repeat', 'Corner'];
const WH_LOOKS = ['Plain', 'Knockout', 'Window', 'Burn-in', 'Glass', 'Glitch'];
const WH_FX = {
  inputs: ['src', 'layer', 'matte'], fields: [['opacity', 'f32'], ['look', 'i32'], ['blend', 'i32'], ['amount', 'f32'], ['t', 'f32'], ['color', 'vec4f'], ['behind', 'f32']] as [string, 'f32' | 'i32' | 'vec4f'][],
  body: CAP_FX.body
    .replace('fn la(q: vec2f) -> f32 { return textureSampleLevel(layer, smp, q, 0.0).a; }',
      'fn la(q: vec2f) -> f32 { return textureSampleLevel(layer, smp, q, 0.0).a * (1.0 - u.behind * textureSampleLevel(matte, smp, q, 0.0).r); }')
    .replace('let l = textureSampleLevel(layer, smp, uv, 0.0);',
      'var l = textureSampleLevel(layer, smp, uv, 0.0);\n  l.a = l.a * (1.0 - u.behind * textureSampleLevel(matte, smp, uv, 0.0).r);')
    .replace(/\} else if \(u\.look >= 6\) \{[\s\S]*?\n  \} else \{/, '} else {'),
};
/** "30.1 LIE | tile knockout behind" → time, words, per-cue options. */
function parseHits(script: string) {
  const out: { t: number; text: string; opt: string[] }[] = [];
  for (const line of String(script ?? '').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:(\d+):)?(\d+(?:\.\d+)?)\s+([^|]*)(?:\|(.*))?$/);
    if (m) out.push({ t: (m[1] ? +m[1] * 60 : 0) + +m[2], text: m[3].trim(), opt: (m[4] ?? '').toLowerCase().split(/\s+/).filter(Boolean) });
  }
  return out.sort((a, b) => a.t - b.t);
}
const hh = (n: number) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
const wordhits: OpDef = {
  type: 'wordhits', label: 'Word Hits', category: 'Generate', output: 'tex',
  inputs: [{ name: 'src', type: 'tex', optional: true }, { name: 'matte', type: 'tex', optional: true }],
  keywords: 'lyrics words text slam hits kinetic typography aggressive edit tile repeat outline flicker behind subject',
  help: 'Slams words onto the footage on cue, for aggressive edits. One cue per line: a time and the words, e.g. "30.1 LIE". A cue holds until the next one; "-" clears. Put "/" between words to break rows. After a "|" a cue can override the defaults: fill, tile, repeat, corner, plain, knockout, window, burn, glass, glitch, behind, front, outline, solid, flicker, steady, red, yellow, white. Connect a Person Matte to Matte to put words behind the person.',
  params: [
    { k: 'code', name: 'script', label: 'Script', def: '0:00.0 AIN\'T\n0:00.5 GON\'\n0:01.0 LIE | tile\n0:03.0 -' },
    { k: 'float', name: 'offset', label: 'Shift', def: 0, min: -30, max: 30, unit: 's' },
    { k: 'enum', name: 'layout', options: WH_LAYOUTS, def: 0, help: 'Fill: the words fill the width. Tile: a wall of the word. Repeat: the word stacked in outline around a solid one. Corner: smaller, thrown into a corner.' },
    { k: 'enum', name: 'look', options: WH_LOOKS, def: 0 },
    { k: 'enum', name: 'blend', options: CAP_BLENDS, def: 0 },
    { k: 'float', name: 'amount', label: 'Strength', def: 0.9, min: 0, max: 3 },
    { k: 'bool', name: 'behind', label: 'Behind person', def: false, help: 'Hides the words wherever the Matte input is white.' },
    { k: 'enum', name: 'face', label: 'Typeface', options: FACES, def: 0 },
    { k: 'enum', name: 'weight', options: ['Regular', 'Medium', 'Bold', 'Black'], def: 3 },
    { k: 'bool', name: 'italic', def: false },
    { k: 'enum', name: 'case', options: ['As written', 'lower case', 'UPPER CASE'], def: 2 },
    { k: 'enum', name: 'outline', options: ['Solid', 'Outline', 'Mixed'], def: 0, help: 'Mixed alternates solid and outlined rows.' },
    { k: 'float', name: 'width', def: 0.94, min: 0.1, max: 2, help: 'How much of the frame width Fill uses. Over 1 runs off the edges.' },
    { k: 'float', name: 'tracking', def: -0.03, min: -0.2, max: 1 },
    { k: 'float', name: 'jitter', def: 0.4, min: 0, max: 2, help: 'Throws the words around a little every quarter beat.' },
    { k: 'float', name: 'rotate', def: 4, min: 0, max: 45, unit: '°', help: 'Most a cue tilts.' },
    { k: 'enum', name: 'flicker', options: ['Off', 'Half beats', 'Quarter beats', 'Every frame'], def: 0 },
    { k: 'float', name: 'duty', def: 0.65, min: 0.05, max: 1, help: 'With flicker, how much of the time the words are on.' },
    { k: 'color', name: 'color', label: 'Colour', def: [1, 1, 1, 1] },
    { k: 'color', name: 'accent', label: 'Accent', def: [0.9, 0.08, 0.08, 1], help: 'Outline rows in Repeat and Mixed.' },
  ],
  passes: { fx: WH_FX },
  animated: true,
  cook(c) {
    const p = c.p, cues = parseHits(p.script), t = c.time - p.offset;
    let i = -1;
    for (let k = 0; k < cues.length; k++) if (cues[k].t <= t + 1e-4) i = k;
    const cue = i >= 0 ? cues[i] : null;
    let text = cue?.text ?? '';
    if (text === '-') text = '';
    const has = (w: string) => !!cue?.opt.includes(w);
    const layout = has('fill') ? 0 : has('tile') ? 1 : has('repeat') ? 2 : has('corner') ? 3 : p.layout;
    const look = has('plain') ? 0 : has('knockout') ? 1 : has('window') ? 2 : has('burn') ? 3 : has('glass') ? 4 : has('glitch') ? 5 : p.look;
    const behind = has('behind') ? 1 : has('front') ? 0 : p.behind ? 1 : 0;
    const outline = has('outline') ? 1 : has('solid') ? 0 : p.outline;
    const tint: number[] = has('red') ? [1, 0.08, 0.04, 1] : has('yellow') ? [1, 0.88, 0.05, 1] : has('white') ? [1, 1, 1, 1] : p.color;
    const flicker = has('flicker') ? Math.max(1, p.flicker) : has('steady') ? 0 : p.flicker;
    if (p.case === 1) text = text.toLowerCase(); else if (p.case === 2) text = text.toUpperCase();
    // quarter-beat steps drive jitter and flicker
    const q = Math.floor(c.beat * 4 + 1e-4), seed = i * 17.3;
    let on = 1;
    if (text && flicker) {
      const step = flicker === 1 ? Math.floor(c.beat * 2 + 1e-4) : flicker === 2 ? q : c.frame;
      on = t - cue!.t < 0.08 || hh(step * 3.1 + seed) < p.duty ? 1 : 0;
    }
    const jx = (hh(q * 1.7 + seed) - 0.5) * p.jitter * 0.05, jy = (hh(q * 2.9 + seed) - 0.5) * p.jitter * 0.05;
    const rot = ((hh(seed + 0.5) - 0.5) * 2 * p.rotate * Math.PI) / 180;
    const wt = [400, 500, 700, 900][p.weight] ?? 900, face = FACES[p.face] ?? FACES[0];
    const fontAt = (px: number) => `${p.italic ? 'italic ' : ''}${wt} ${px.toFixed(1)}px "${face}"`;
    const key = [c.w, c.h, text, layout, outline, p.face, wt, p.italic, p.width, p.tracking, tint, p.accent, look >= 1 && look <= 4, Math.round(jx * 400), Math.round(jy * 400), rot.toFixed(3)].join('|');
    const layer = canvasLayer(c, key, [fontAt(100)], (g2, w, h) => {
      if (!text) return;
      const g = g2 as CanvasRenderingContext2D & { letterSpacing: string };
      const mask = look >= 1 && look <= 4;
      const fill = mask ? '#fff' : css(tint), acc = mask ? '#fff' : css(p.accent);
      g.textAlign = 'center'; g.textBaseline = 'middle';
      const widthAt100 = (s: string) => { g.font = fontAt(100); g.letterSpacing = `${(p.tracking * 100).toFixed(1)}px`; return Math.max(1, g.measureText(s).width); };
      const draw = (s: string, x: number, y: number, px: number, mode: 0 | 1, col: string) => {
        g.font = fontAt(px); g.letterSpacing = `${(p.tracking * px).toFixed(1)}px`;
        if (mode === 1) { g.lineWidth = Math.max(1.5, px * 0.035); g.strokeStyle = col; g.strokeText(s, x, y); }
        else { g.fillStyle = col; g.fillText(s, x, y); }
      };
      g.save();
      g.translate(w * (0.5 + jx), h * (0.5 + jy)); g.rotate(rot);
      if (layout === 1) {
        // a wall of the word, each row slid along, alternating solid and outline
        const rows = 6, px = h / rows * 1.05, word = text.replace(/\s*\/\s*/g, ' ') + '  ';
        const ww = widthAt100(word) * px / 100;
        for (let r = 0; r < rows + 2; r++) {
          const y = (r - (rows + 1) / 2) * px * 0.92, sh = (hh(r * 4.3 + seed) - 0.5) * ww;
          for (let x = -w - ww + sh; x < w + ww; x += ww) draw(word, x, y, px, (outline === 2 ? r % 2 : outline) as 0 | 1, r % 2 && outline === 2 ? acc : fill);
        }
      } else if (layout === 2) {
        // the word stacked: outline copies above and below a solid one
        const word = text.replace(/\s*\/\s*/g, ' ');
        const px = Math.min(h * 0.3, (w * p.width * 100) / widthAt100(word));
        for (let r = -3; r <= 3; r++) draw(word, 0, r * px * 0.82, px, r === 0 ? 0 : 1, r === 0 ? fill : acc);
      } else {
        // fill: rows of the cue fit to the width; corner: the same, smaller, thrown off centre
        let rows = text.split('/').map(s => s.trim()).filter(Boolean);
        if (rows.length === 1 && rows[0].length > 9 && rows[0].includes(' ')) {
          const ws = rows[0].split(' '), half = Math.ceil(ws.length / 2);
          rows = [ws.slice(0, half).join(' '), ws.slice(half).join(' ')];
        }
        const wid = layout === 3 ? Math.min(p.width, 0.42) : p.width;
        let sizes = rows.map(r => (w * wid * 100) / widthAt100(r));
        const tot = sizes.reduce((a, b) => a + b * 0.86, 0), lim = h * (layout === 3 ? 0.4 : 0.92);
        if (tot > lim) sizes = sizes.map(s => s * (lim / tot));
        let y = -sizes.reduce((a, b) => a + b * 0.86, 0) / 2;
        const ox = layout === 3 ? (hh(seed + 1.1) < 0.5 ? -1 : 1) * w * 0.26 : 0, oy = layout === 3 ? (hh(seed + 2.3) < 0.5 ? -1 : 1) * h * 0.27 : 0;
        rows.forEach((r, k) => { const s = sizes[k]; y += s * 0.43; draw(r, ox, oy + y, s, (outline === 2 ? k % 2 : outline) as 0 | 1, outline === 2 && k % 2 ? acc : fill); y += s * 0.43; });
      }
      g.restore();
    });
    c.run('fx', c.out, [c.ins[0] ?? null, layer, c.ins[1] ?? null], { opacity: text ? on : 0, look, blend: p.blend, amount: p.amount, t: c.time, color: tint, behind: c.ins[1] ? behind : 0 });
  },
};

// ------------------------------------------------------------------------------------------------
// Deep Fry: the picture saved as a bad JPEG a hundred times. Blown-out colour, crushed contrast, haloed
// oversharpening, 8-pixel blocks with smeared chroma, banding and coloured noise. Put it after text to fry that too.
// ------------------------------------------------------------------------------------------------
const deepfry: OpDef = {
  type: 'deepfry', label: 'Deep Fry', category: 'Glitch', output: 'tex',
  inputs: [{ name: 'src', type: 'tex' }],
  keywords: 'deep fried deepfry meme jpeg compression crunchy oversaturated oversharpen crushed blown out nuked artifacts',
  help: 'Deep-fries the picture: blown-out colour, crushed contrast, haloed sharpening, JPEG blocks, banding and noise. Fry is the master amount, so animate or beat-pulse that one. Put it after text operators to fry the words into the picture.',
  params: [
    { k: 'float', name: 'fry', def: 1, min: 0, max: 2, help: 'Master amount. Over 1 goes nuclear.' },
    { k: 'float', name: 'saturation', def: 2.4, min: 0, max: 6 },
    { k: 'float', name: 'contrast', def: 1.8, min: 0.5, max: 5 },
    { k: 'float', name: 'sharpen', def: 3, min: 0, max: 12, help: 'Oversharpening, with the bright and dark halos that come with it.' },
    { k: 'float', name: 'radius', label: 'Halo size', def: 0.004, min: 0.0005, max: 0.03, step: 0.0005 },
    { k: 'float', name: 'crunch', label: 'JPEG crunch', def: 0.7, min: 0, max: 1, help: 'Blocks, smeared colour and coarse detail.' },
    { k: 'float', name: 'block', label: 'Block size', def: 0.011, min: 0.003, max: 0.08, step: 0.001, help: 'As a fraction of the frame height. 0.011 is an 8-pixel block at 720p.' },
    { k: 'float', name: 'bands', label: 'Banding', def: 0.35, min: 0, max: 1 },
    { k: 'float', name: 'heat', def: 0.5, min: -1, max: 1, help: 'Pushes the picture toward fried red and yellow. Negative goes cold.' },
    { k: 'float', name: 'noise', def: 0.18, min: 0, max: 1 },
    { k: 'float', name: 'bulge', def: 0, min: -1, max: 1, help: 'Swells the middle of the frame.' },
  ],
  body: /* wgsl */`
fn df_enc(c: vec3f) -> vec3f { return pow(max(c, vec3f(0.0)), vec3f(0.4545)); }
fn df_s(q: vec2f) -> vec3f { return df_enc(textureSampleLevel(src, smp, clamp(q, vec2f(0.0), vec2f(1.0)), 0.0).rgb); }
fn op(uv: vec2f) -> vec4f {
  let a = textureSampleLevel(src, smp, uv, 0.0).a;
  let f = u.fry;
  if (f <= 0.001) { return textureSampleLevel(src, smp, uv, 0.0); }
  var q = uv;
  if (abs(u.bulge) > 0.001) {
    let d = (uv - 0.5) * vec2f(g.aspect, 1.0);
    q = 0.5 + (uv - 0.5) * (1.0 - u.bulge * min(f, 1.5) * 0.55 * exp(-dot(d, d) * 5.0));
  }
  let c = df_s(q);
  // JPEG: each block keeps its average colour and a coarse, quantised version of its detail
  let bs = vec2f(max(u.block * g.res.y, 2.0)) / g.res;
  let cell = floor(q / bs);
  let o = (cell + 0.5) * bs;
  let mean = (df_s(o + bs * vec2f(-0.25, -0.25)) + df_s(o + bs * vec2f(0.25, -0.25)) + df_s(o + bs * vec2f(-0.25, 0.25)) + df_s(o + bs * vec2f(0.25, 0.25))) * 0.25;
  // chroma is kept at half the resolution again
  let o2 = (floor(q / (bs * 2.0)) + 0.5) * bs * 2.0;
  let mean2 = (df_s(o2 + bs * vec2f(-0.5, -0.5)) + df_s(o2 + bs * vec2f(0.5, -0.5)) + df_s(o2 + bs * vec2f(-0.5, 0.5)) + df_s(o2 + bs * vec2f(0.5, 0.5))) * 0.25;
  let cr = clamp(u.crunch * f, 0.0, 1.0);
  let lv = mix(48.0, 4.0, cr);
  let det = round((luma(c) - luma(mean)) * lv) / lv;
  // ringing: detail echoes faintly across its block
  let ring = sin((q.x / bs.x + q.y / bs.y) * 6.2832 * 2.0) * abs(det) * 0.35;
  let jl = luma(mean) + det + ring * cr;
  let jc = mix(c - luma(c), mean2 - luma(mean2), cr);
  var col = mix(c, vec3f(jl) + jc, cr);
  // oversharpen with halos
  let r = u.radius * vec2f(1.0 / g.aspect, 1.0);
  let blur = (df_s(q + vec2f(r.x, 0.0)) + df_s(q - vec2f(r.x, 0.0)) + df_s(q + vec2f(0.0, r.y)) + df_s(q - vec2f(0.0, r.y))
    + df_s(q + r * 0.7) + df_s(q - r * 0.7) + df_s(q + vec2f(r.x, -r.y) * 0.7) + df_s(q + vec2f(-r.x, r.y) * 0.7)) * 0.125;
  col += (c - blur) * u.sharpen * f;
  // blown-out contrast and colour
  col = (col - 0.4) * mix(1.0, u.contrast, min(f, 1.0)) * max(1.0, f) + 0.44;
  let l = luma(col);
  col = vec3f(l) + (col - l) * mix(1.0, u.saturation, min(f, 1.0)) * max(1.0, f);
  let h = u.heat * min(f, 1.0);
  col = col * mix(vec3f(1.0), select(vec3f(0.75, 1.0, 1.3), vec3f(1.3, 1.02, 0.6), h > 0.0), abs(h)) + vec3f(0.09, 0.0, -0.05) * h * (1.0 - clamp(l, 0.0, 1.0));
  // banding and noise
  let nb = mix(40.0, 5.0, clamp(u.bands * f, 0.0, 1.0));
  if (u.bands > 0.001) { col = round(col * nb) / nb; }
  let nz = hash33(vec3f(floor(uv * g.res / max(1.0, g.res.y / 360.0)), g.frame)) - 0.5;
  col += nz * u.noise * f * 0.6;
  col = clamp(col, vec3f(0.0), vec3f(1.0));
  return vec4f(pow(col, vec3f(2.2)), a);
}`,
};

export const ops: OpDef[] = [captions, chat, inset, framehold, shake, palette, strobe, prismzoom, fluidmosh, chromadelay, wordhits, deepfry];
