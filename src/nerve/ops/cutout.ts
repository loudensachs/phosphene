import type { OpDef } from '../types';

export const CUTOUT_STYLES = ['Contour Shear', 'Edge Mosh', 'Exposure Echo', 'Peeling Matte', 'Motion Drag'] as const;
export const DEFAULT_CUTOUT_STYLE = CUTOUT_STYLES.indexOf('Exposure Echo');

export const cutoutEdge: OpDef = {
  type: 'cutoutEdge', label: 'Cutout Edge', category: 'Filter', output: 'tex', animated: true,
  inputs: [{ name: 'src', type: 'tex' }, { name: 'mask', type: 'tex' }],
  help: 'Distorts the subject boundary using live and delayed footage. Connect a Person Matte or depth mask. Delay is in rendered frames. Drive Clear history at cuts to keep echoes inside each shot.',
  params: [
    { k: 'enum', name: 'mode', label: 'Style', options: [...CUTOUT_STYLES], def: DEFAULT_CUTOUT_STYLE },
    { k: 'float', name: 'amount', def: 0.85, min: 0, max: 1.5, step: 0.01 },
    { k: 'float', name: 'width', label: 'Reach', def: 0.047, min: 0.005, max: 0.16, step: 0.001 },
    { k: 'int', name: 'delay', label: 'Delay (frames)', def: 4, min: 0, max: 12 },
    { k: 'float', name: 'fragment', label: 'Fragmentation', def: 0.67, min: 0, max: 1, step: 0.01 },
    { k: 'float', name: 'restart', label: 'Clear history', def: 0, min: 0, max: 1, step: 1 },
  ],
  passes: {
    capture: {
      inputs: ['src', 'mask'], fields: [],
      body: /* wgsl */`
fn op(uv: vec2f) -> vec4f {
  let c = textureSampleLevel(src, smp, uv, 0.0);
  let m = textureSampleLevel(mask, smp, uv, 0.0);
  return vec4f(c.rgb, sat(luma(m.rgb) * m.a));
}`,
    },
    render: {
      inputs: ['src', 'mask', 'history'],
      fields: [['mode','i32'], ['amount','f32'], ['width','f32'], ['fragment','f32']],
      body: /* wgsl */`
fn matte(uv: vec2f) -> f32 {
  let m = textureSampleLevel(mask, smp, uv, 0.0);
  return sat(luma(m.rgb) * m.a);
}
fn op(uv: vec2f) -> vec4f {
  let live = textureSampleLevel(src, smp, uv, 0.0);
  if (u.amount <= 0.0 || u.has_mask < 0.5) { return live; }

  let ar = vec2f(g.aspect, 1.0);
  let p = uv * ar;
  let old = textureSampleLevel(history, smp, uv, 0.0);
  let current = matte(uv);
  let reach = u.width * vec2f(0.72, 0.0);
  let dx = matte(uv + reach / ar) - matte(uv - reach / ar);
  let dy = matte(uv + reach.yx / ar) - matte(uv - reach.yx / ar);
  let gradient = vec2f(dx, dy);
  let normal = gradient / max(length(gradient), 0.15);
  let tangent = vec2f(-normal.y, normal.x);
  let contour = smoothstep(0.025, 0.55, length(gradient));
  let lag = abs(current - old.a);
  let noise = vnoise(p * vec2f(22.0, 37.0) + vec2f(4.1, g.time * 0.95));
  let detail = vnoise(p * vec2f(105.0, 69.0) + 3.7);
  let patches = mix(1.0, smoothstep(0.27, 0.68, noise * 0.76 + detail * 0.24), u.fragment);
  let pull = u.width * (0.58 + noise * 1.38);
  let peel = (normal + tangent * (detail - 0.5)) * pull * patches / ar;
  var rgb = live.rgb;
  var weight = max(contour * patches, lag);

  if (u.mode == 0) {
    let smear = textureSampleLevel(src, smp, uv + peel, 0.0).rgb;
    let delayed = textureSampleLevel(history, smp, uv - peel * 0.8, 0.0).rgb;
    rgb = mix(smear, delayed, 0.25 + lag * 0.45);
    rgb.r = mix(rgb.r, live.r, 0.30);
    rgb.b = mix(rgb.b, smear.b, 0.35);
  } else if (u.mode == 1) {
    let cell = max(0.003, u.width * 0.58);
    let row = floor(p.y / cell);
    let blockShift = hash21(vec2f(row, floor(g.time * 9.0)));
    let broken = vec2f((blockShift - 0.57) * u.width * 6.0, (detail - 0.5) * cell);
    let displaced = textureSampleLevel(history, smp, uv + (broken - normal * pull * 0.30) / ar, 0.0);
    let residual = (live.rgb - old.rgb) * (0.22 + 0.36 * blockShift);
    rgb = displaced.rgb + residual;
    weight = max(contour * 1.16, lag * 1.2);
    weight *= mix(1.0, smoothstep(0.16, 0.56, blockShift), u.fragment * 0.88);
  } else if (u.mode == 2) {
    let ghost = textureSampleLevel(history, smp, uv - peel * 0.90, 0.0);
    let moving = smoothstep(0.025, 0.45, abs(current - ghost.a));
    let contrast = clamp(live.rgb + (ghost.rgb - live.rgb) * (1.37 + noise * 0.62), vec3f(0.0), max(live.rgb, ghost.rgb) + 0.32);
    rgb = mix(ghost.rgb, contrast, 0.67);
    weight = max(moving * (0.25 + patches * 0.75), weight * 0.40);
  } else if (u.mode == 3) {
    let bend = peel * (0.65 + noise) + tangent * pull * (noise - 0.22) / ar;
    let folded = matte(uv - bend * 1.25);
    let flap = textureSampleLevel(history, smp, uv + bend, 0.0);
    let ripped = smoothstep(0.07, 0.42, abs(folded - current));
    let under = textureSampleLevel(src, smp, uv - peel * 0.85, 0.0).rgb;
    let crease = smoothstep(0.10, 0.70, current - folded) * (0.24 + 0.40 * patches);
    rgb = mix(under * (1.0 - crease), flap.rgb * (0.62 + noise * 0.28), smoothstep(0.12, 0.76, flap.a));
    weight = max(ripped * (0.4 + patches * 0.6) * 1.15, lag * 0.78);
  } else {
    let streak = (vec2f(-pull * (1.5 + detail), pull * 0.16) - tangent * pull * 0.44) / ar;
    let first = textureSampleLevel(history, smp, uv + streak * 0.32, 0.0);
    let second = textureSampleLevel(history, smp, uv + streak * 0.73, 0.0);
    let last = textureSampleLevel(history, smp, uv + streak * 1.4, 0.0);
    let dragged = first.rgb * 0.32 + second.rgb * 0.44 + last.rgb * 0.24;
    rgb = mix(dragged, last.rgb, detail * u.fragment * 0.62);
    let draggedMatte = first.a * 0.32 + second.a * 0.44 + last.a * 0.24;
    weight = max(weight * 0.74, abs(current - draggedMatte) * (0.54 + patches * 0.46));
  }
  return vec4f(mix(live.rgb, max(rgb, vec3f(0.0)), sat(weight * u.amount)), live.a);
}`,
    },
  },
  cook(c) {
    const { delay, restart, mode, amount, width, fragment } = c.p;
    const state = c.state as { delay?: number; head?: number; filled?: number };
    const w = Math.max(1, Math.ceil(c.w / 2));
    const h = Math.max(1, Math.ceil(c.h / 2));
    if (state.delay !== delay || c.reset || restart >= 0.5) {
      state.delay = delay;
      state.head = 0;
      state.filled = 0;
    }
    const head = state.head ?? 0;
    const filled = state.filled ?? 0;
    const slot = c.tex('history' + head, w, h);
    const useHistory = delay > 0 && filled >= delay && !slot.fresh;
    if (!useHistory) c.run('capture', slot.view, c.ins, {}, [w, h]);
    c.run('render', c.out, [...c.ins, slot.view], { mode, amount, width, fragment });
    if (useHistory) c.run('capture', slot.view, c.ins, {}, [w, h]);
    state.head = (head + 1) % Math.max(1, delay);
    state.filled = Math.min(filled + 1, delay);
  },
};
