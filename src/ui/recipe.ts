// Style Lab recipes: everything Auto Edit decides, as plain numbers you can see and change. A recipe says how often
// each effect, transition, blend and colour hit turns up, how the cut moves with the song, where titles land, and
// the look laid over the whole edit. The older style mixes convert to recipes, so nothing saved is lost.
import { CLIP_BLENDS, CLIP_EFFECTS, CLIP_HITS, TRANSITIONS } from '../nerve/clipfx';
import { PROFILES, resolveStyle, type EditOptions } from './editStyles';

export interface RecipeTitle {
  text: string;
  /** 0 off (titles on the timeline are still drawn), 1 on every loud section, 2 every `every` bars. */
  when: number;
  every: number;
  /** Length in beats. */
  beats: number;
  face: number; style: number; size: number; y: number;
}
export interface RecipeLook { warmth: number; saturation: number; contrast: number; glow: number; tape: number; grain: number; split: number; punch: number; leak: number; vignette: number; /** -1 paper shadow, else a Cutout Edge style. */ cutout: number }
export interface Recipe {
  name: string;
  /** 'auto' cuts the footage to the song; 'keep' leaves the cut on the timeline alone and dresses it. */
  cut: 'auto' | 'keep';
  /** Keep mode: nudge cuts that sit near a beat onto it. */
  snap: boolean;
  /** Keep mode: find a second picture for blends where the track above is empty. */
  secondFill: boolean;
  /** Weight per id (index = id in clipfx.ts); 0 = never. */
  fx: number[]; tr: number[]; bl: number[]; hit: number[];
  /** Share of shots that get one, 0..1. */
  fxRate: number; trRate: number; blRate: number; hitRate: number;
  /** Beats per shot in the quiet, medium and loud parts of the song. */
  len: [number, number, number];
  /** How much shot lengths stray from those, 0..1. */
  vary: number;
  /** Share of loud bars that become a burst of flash cuts. */
  burst: number;
  /** Length of each cut in a burst, in beats. */
  burstStep: number;
  /** Bursts ping-pong between two scenes instead of showing a new one each cut. */
  intercut: boolean;
  /** Share of loud shots that open with a stutter. */
  stutter: number;
  /** How long a mosh lasts, as a share of its shot: 0 a quick transition, 1 the whole shot. */
  hold: number;
  /** Transitions are favoured where the song changes section. */
  accents: boolean;
  title: RecipeTitle;
  look: RecipeLook;
  seed: number;
  regionOnly: boolean;
}

const zeros = (n: number) => new Array<number>(n).fill(0);
export const N_FX = 8, N_TR = TRANSITIONS.length, N_BL = CLIP_BLENDS.length, N_HIT = CLIP_HITS.length;
void CLIP_EFFECTS;

export const BLANK: Recipe = {
  name: 'Untitled', cut: 'auto', snap: true, secondFill: true,
  fx: zeros(N_FX), tr: zeros(N_TR), bl: zeros(N_BL), hit: zeros(N_HIT),
  fxRate: 0.5, trRate: 0.5, blRate: 0.25, hitRate: 0,
  len: [16, 8, 4], vary: 0.5, burst: 0, burstStep: 0.5, intercut: true, stutter: 0, hold: 0.15, accents: true,
  title: { text: '', when: 0, every: 8, beats: 4, face: 4, style: 0, size: 0.07, y: 0.5 },
  look: { warmth: 0.06, saturation: 1.05, contrast: 1.07, glow: 0.18, tape: 0.45, grain: 0.065, split: 1, punch: 1, leak: 1, vignette: 0.36, cutout: -1 },
  seed: 1, regionOnly: false,
};
export const cloneRecipe = (r: Recipe): Recipe => JSON.parse(JSON.stringify(r));
/** Fills anything a saved recipe is missing, so recipes from older builds keep loading. */
export function normalize(r: Partial<Recipe>): Recipe {
  const b = cloneRecipe(BLANK), o = { ...b, ...r, title: { ...b.title, ...(r.title ?? {}) }, look: { ...b.look, ...(r.look ?? {}) } } as Recipe;
  const fit = (a: number[] | undefined, n: number) => { const v = zeros(n); (a ?? []).slice(0, n).forEach((x, i) => { v[i] = Math.max(0, +x || 0); }); v[0] = 0; return v; };
  o.fx = fit(r.fx, N_FX); o.tr = fit(r.tr, N_TR); o.bl = fit(r.bl, N_BL); o.hit = fit(r.hit, N_HIT);
  o.len = [0, 1, 2].map(i => Math.max(0.5, +(r.len?.[i] ?? b.len[i]) || b.len[i])) as [number, number, number];
  return o;
}

const pow2 = (b: number) => Math.max(1, 2 ** Math.round(Math.log2(Math.max(0.5, b))));
/** Converts one of the older style mixes (a base style, weighted layers, per-lane overrides, sliders) to a recipe. */
export function fromOptions(o: EditOptions, name = o.style): Recipe {
  const s = resolveStyle(o), r = cloneRecipe(BLANK);
  r.name = name;
  const spread = (odds: [number, number][], n: number) => { const v = zeros(n); let top = 0; for (const [id, w] of odds) if (id > 0 && id < n) { v[id] += w; top = Math.max(top, v[id]); } return top > 0 ? v.map(x => +(x / top).toFixed(3)) : v; };
  r.fx = spread(s.fx, N_FX); r.tr = spread(s.tr, N_TR); r.bl = spread(s.bl, N_BL);
  r.fxRate = Math.min(1, [0.35, 0.6, 0.85, 0][o.effects] * s.fxMul);
  r.trRate = Math.min(1, [0.3, 0.55, 0.8, 0][o.transitions] * s.trMul);
  r.blRate = o.blends ? Math.min(1, s.blendRate * o.density) : 0;
  const pm = [1.5, 1, 0.65][o.pace] * s.length;
  r.len = [pow2(5.5 * pm * 2), pow2(3.2 * pm * 2), pow2(2.2 * pm * 2)];
  r.hold = Math.min(1, 0.12 * o.duration);
  r.accents = o.accents;
  r.look = { warmth: +(s.warmth + o.warmth).toFixed(3), saturation: +(s.saturation * o.saturation).toFixed(3), contrast: +s.contrast.toFixed(3), glow: +(s.glow * o.glow).toFixed(3), tape: +(s.tape * o.tape).toFixed(3), grain: 0.065, split: o.split, punch: o.punch, leak: +(1 - s.clean).toFixed(2), vignette: 0.36, cutout: o.cutoutMode ?? ((o.overrides.fx || o.style) === 'Glitch' ? 0 : -1) };
  r.seed = o.seed; r.regionOnly = o.regionOnly;
  return r;
}

const base = (style: string): EditOptions => ({ style, layers: [], overrides: {}, tape: 1, glow: 1, punch: 1, split: 1, warmth: 0, saturation: 1, duration: 1, density: 1, accents: true, pace: 1, effects: 1, transitions: 1, blends: true, seed: 1, regionOnly: false });
const w = (n: number, on: Record<number, number>) => { const v = zeros(n); for (const k in on) v[+k] = on[k]; return v; };
const make = (name: string, from: string, p: Partial<Recipe> & { lookP?: Partial<RecipeLook>; titleP?: Partial<RecipeTitle> }): Recipe => {
  const r = fromOptions(base(from), name), { lookP, titleP, ...rest } = p;
  return normalize({ ...r, ...rest, look: { ...r.look, ...(lookP ?? {}) }, title: { ...r.title, ...(titleP ?? {}) } });
};

/** Presets built for the lab: these use what the older styles could not (bursts, held moshes, colour hits, titles). */
const LAB: Recipe[] = [
  make('Overly Yes', 'Glitch', {
    fx: w(N_FX, { 4: 0.5, 7: 0.35, 1: 0.3 }), fxRate: 0.22,
    tr: w(N_TR, { 6: 1, 12: 0.9, 14: 0.7, 1: 0.6, 2: 0.45, 5: 0.5, 13: 0.5 }), trRate: 0.7,
    bl: w(N_BL, { 5: 1, 3: 0.5 }), blRate: 0.12,
    hit: w(N_HIT, { 1: 1, 5: 0.8, 2: 0.7, 3: 0.4 }), hitRate: 0.34,
    len: [8, 4, 2], vary: 0.7, burst: 0.55, burstStep: 0.5, intercut: true, stutter: 0.15, hold: 0.6,
    titleP: { text: '', when: 1, beats: 4, face: 4, style: 0, size: 0.062, y: 0.5 },
    lookP: { saturation: 1.3, contrast: 1.12, glow: 0.14, tape: 0.2, split: 1.2, punch: 1.2, leak: 0.4, warmth: 0 },
  }),
  make('Flash Intercut', 'Clean', {
    fx: w(N_FX, { 6: 1 }), fxRate: 0.1, tr: w(N_TR, { 5: 1 }), trRate: 0.5, bl: zeros(N_BL), blRate: 0,
    len: [8, 4, 2], vary: 0.4, burst: 0.8, burstStep: 0.5, intercut: true, hold: 0.1,
    lookP: { contrast: 1.2, tape: 0.05, glow: 0.1, leak: 0.2 },
  }),
  make('Mosh Flood', 'Glitch', {
    tr: w(N_TR, { 2: 1, 12: 1, 14: 0.8, 6: 0.8, 7: 0.6, 9: 0.5 }), trRate: 0.95, hold: 1, fxRate: 0.15,
    len: [16, 8, 4], burst: 0.15, hit: w(N_HIT, { 1: 1, 5: 0.5 }), hitRate: 0.15,
  }),
  make('Solar Flare', 'Psychedelic', {
    hit: w(N_HIT, { 2: 1, 1: 0.8, 4: 0.4 }), hitRate: 0.5, burst: 0.3, burstStep: 1, hold: 0.4,
    lookP: { saturation: 1.45, glow: 0.3, warmth: 0.2 },
  }),
  make('Poster Print', 'Clean', {
    hit: w(N_HIT, { 3: 1 }), hitRate: 0.7, fx: w(N_FX, { 6: 1, 7: 0.5 }), fxRate: 0.4, tr: w(N_TR, { 5: 1, 15: 0.8 }), trRate: 0.5,
    len: [8, 4, 4], lookP: { contrast: 1.3, saturation: 1.3, tape: 0, cutout: 0 },
  }),
  make('Negative Space', 'Chrome Noir', {
    hit: w(N_HIT, { 4: 1 }), hitRate: 0.3, burst: 0.4, burstStep: 0.25, intercut: true, stutter: 0.3, len: [8, 4, 2],
  }),
  make('Stutter Step', 'Strobe Cuts', {
    stutter: 0.7, burst: 0.35, burstStep: 0.25, intercut: false, len: [4, 2, 2], hit: w(N_HIT, { 1: 1 }), hitRate: 0.12,
  }),
  make('Title Card', 'Amber Film', {
    titleP: { text: 'YOUR TITLE', when: 2, every: 8, beats: 8, face: 0, style: 1, size: 0.09 }, len: [16, 8, 8], hold: 0.3,
  }),
];

export const PRESETS: Recipe[] = [...LAB, ...Object.keys(PROFILES).map(k => fromOptions(base(k), k))];

// ---- the user's own recipes ----
const KEY = 'phosphene.recipes.v1', OLD = 'phosphene.editMixes.v1';
export function loadMine(): Recipe[] {
  let mine: Recipe[] = [];
  try { mine = (JSON.parse(localStorage.getItem(KEY) || '[]') as Partial<Recipe>[]).map(normalize); } catch { /* unreadable: start empty */ }
  // style mixes saved by the older dialog come across once, under their own names
  try {
    const old = JSON.parse(localStorage.getItem(OLD) || '{}') as Record<string, EditOptions>;
    for (const k of Object.keys(old)) if (!mine.some(m => m.name === k)) { try { mine.push(fromOptions({ ...base('Psychedelic'), ...old[k] }, k)); } catch { /* a mix from a build with other styles */ } }
  } catch { /* none */ }
  return mine;
}
export function saveMine(list: Recipe[]) { try { localStorage.setItem(KEY, JSON.stringify(list)); return true; } catch { return false; } }
