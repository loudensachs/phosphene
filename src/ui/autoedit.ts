// Auto Edit: cuts the project's footage to the song (or dresses the cut already on the timeline), from a Style Lab recipe. Every cut lands on the beat; shot length follows the song's
// energy; clips are picked for variety and for movement that suits the moment; each clip gets an effect, a
// transition and sometimes a blend; and a grouped effects network is built to play those choices. One undo step.
import type { Clip, Doc, NodeData } from '../nerve/types';
import { DEFAULT_CUTOUT_STYLE } from '../nerve/ops/cutout';
import { uid } from '../nerve/project';
import { engine, project, ui } from './state';
import { host } from './host';
import { analyzeSong, musicTrack } from './actions';
import { makeGroup, tidy } from './graphView';

import type { Project } from '../nerve/project';
import type { Title } from '../nerve/types';
import type { Recipe } from './recipe';

interface Stats { dur: number; rate: number; motion: number[]; luma: number[] }
export interface Source { path: string; name: string; dur: number; stats: Stats | null; cuts?: number[] }
/** A stretch of one file the planner can draw from: one shot of an edited video, or a chunk of a long take. */
interface Seg extends Source { key: string; a: number; b: number }

// ---------------- footage ----------------
const statCache = new Map<string, Stats>();
function cached(path: string): Stats | null {
  if (statCache.has(path)) return statCache.get(path)!;
  try { const s = localStorage.getItem('phos.stats:' + path); if (s) { const v = JSON.parse(s) as Stats; statCache.set(path, v); return v; } } catch { /* storage unavailable */ }
  return null;
}
/** Every distinct piece of footage in the project: remembered in `doc.pool` so re-rolls keep drawing from all of it. */
export function footagePool(doc: Doc): { path: string; name: string; dur: number }[] {
  const seen = new Map<string, { path: string; name: string; dur: number }>();
  for (const p of doc.pool ?? []) seen.set(p.path, p);
  for (const t of doc.tracks) for (const c of t.clips) if (c.kind === 'video' && !seen.has(c.path)) seen.set(c.path, { path: c.path, name: c.name, dur: c.srcDur || c.in + c.dur });
  return [...seen.values()];
}
export async function measure(pool: { path: string; name: string; dur: number }[], onStage: (s: string) => void): Promise<Source[]> {
  const out: Source[] = [];
  let done = 0;
  const todo = pool.filter(p => !cached(p.path));
  const run = async (p: { path: string; name: string; dur: number }) => {
    const r = await host.footageStats(p.path, p.dur) as { rate?: number; motion?: number[]; luma?: number[] };
    if (r.motion && r.luma) {
      const st: Stats = { dur: p.dur, rate: r.rate ?? 2, motion: r.motion.map((v: number) => +v.toFixed(4)), luma: r.luma.map((v: number) => +v.toFixed(3)) };
      statCache.set(p.path, st);
      try { localStorage.setItem('phos.stats:' + p.path, JSON.stringify(st)); } catch { /* full or unavailable */ }
    }
    done++; onStage(`Measuring motion in your footage: ${done} of ${todo.length}`);
  };
  // two at a time: the work is mostly reading the files
  const queue = [...todo];
  await Promise.all([0, 1].map(async () => { while (queue.length) await run(queue.shift()!); }));
  // shot changes inside each file, so one long edited video gives many shots to choose from
  let sd = 0;
  for (const p of pool) {
    let cuts: number[] | undefined;
    try { const c = localStorage.getItem('phos.cuts:' + p.path); if (c) cuts = JSON.parse(c); } catch { /* storage unavailable */ }
    if (!cuts && p.dur > 6) {
      onStage(`Finding the shots in ${p.name}${pool.length > 1 ? ` (${++sd} of ${pool.length})` : ''}…`);
      const r = await host.footageScenes(p.path) as { cuts?: number[] };
      cuts = r.cuts ?? [];
      try { localStorage.setItem('phos.cuts:' + p.path, JSON.stringify(cuts)); } catch { /* full */ }
    }
    out.push({ ...p, stats: cached(p.path), cuts: cuts ?? [] });
  }
  return out;
}

// ---------------- planning ----------------
function rng(seed: number) { let a = seed >>> 0 || 1; return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const pickW = <T,>(r: () => number, items: [T, number][]) => { const tot = items.reduce((a, b) => a + b[1], 0); let x = r() * tot; for (const [v, w] of items) { x -= w; if (x <= 0) return v; } return items[items.length - 1][0]; };
const odds = (w: number[]): [number, number][] => w.map((x, i) => [i, x] as [number, number]).filter(([i, x]) => i > 0 && x > 0);

/** Splits footage into shots at its cuts; long unbroken stretches become ~8 s chunks so even one take can be cut up. */
function segments(sources: Source[]): Seg[] {
  const out: Seg[] = [];
  for (const s of sources) {
    const edges = [0, ...(s.cuts ?? []).filter(t => t > 0.4 && t < s.dur - 0.4), s.dur];
    // fold slivers (flash frames, dissolves) into the shot before them
    const kept: number[] = [edges[0]];
    for (let i = 1; i < edges.length; i++) if (edges[i] - kept[kept.length - 1] >= 1.2 || i === edges.length - 1) kept.push(edges[i]);
    for (let i = 0; i < kept.length - 1; i++) {
      const a = kept[i], b = kept[i + 1], n = Math.max(1, Math.round((b - a) / 8));
      for (let j = 0; j < n; j++) out.push({ ...s, key: `${s.path}#${i}.${j}`, a: a + ((b - a) * j) / n, b: a + ((b - a) * (j + 1)) / n });
    }
  }
  return out;
}

export interface Plan { main: Clip[]; second: Clip[]; titles: Title[]; start: number; end: number; rises: [number, number][] }
const MOSH = (tr: number) => (tr >= 1 && tr <= 4) || tr >= 6;

/** Shared by both ways of cutting: the song's grid and energy, footage picking, and the per-shot choices of a recipe. */
function tools(doc: Doc, files: Source[], R: Recipe) {
  const sources = segments(files), nFiles = files.length;
  const r = rng(R.seed * 7919 + 13);
  const bpm = doc.settings.bpm, beat = 60 / bpm, off = doc.settings.offset ?? 0;
  const secs = doc.sections.length ? doc.sections : [{ t: 0, level: 0.7, name: 'Main' }];
  const energyAt = (t: number) => { let s = secs[0]; for (const q of secs) if (q.t <= t + 1e-3) s = q; return s; };
  const nextSection = (t: number) => secs.find(q => q.t > t + 0.05)?.t ?? Infinity;
  const grid = (t: number, step = 1) => off + Math.round((t - off) / (beat * step)) * beat * step;
  // where the song hits, per sixteenth (from the song analysis); empty when the song has not been analysed for it
  const AM = (doc as any).accents as { t0: number; bpm: number; v: number[] } | undefined;
  const hasAcc = !!AM && Math.abs(AM.bpm - bpm) < 0.01 && AM.v.length > 16;
  const acc = (t: number) => (hasAcc ? AM!.v[Math.round((t - AM!.t0) / (beat / 4))] ?? 0 : 0);
  /** How busy a stretch is between the beats: fills, rolls and syncopation score high. */
  const busy = (a: number, b: number) => { let s = 0, n = 0; for (let i = 0; a + (i * beat) / 4 < b - 1e-3; i++) if (i % 4) { s += acc(a + (i * beat) / 4); n++; } return n ? s / n : 0; };
  // all footage motion, ranked, so "high motion" means high for this footage
  const all = sources.flatMap(s => s.stats?.motion ?? []).sort((a, b) => a - b);
  const rank = (m: number) => { let lo = 0, hi = all.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (all[mid] < m) lo = mid + 1; else hi = mid; } return all.length ? lo / all.length : 0.5; };
  const used = new Map<string, [number, number][]>(), count = new Map<string, number>();
  const spots: { path: string; t: number }[] = [];
  const lumaOf = (s: Seg, inn: number, d: number) => { const st = s.stats; if (!st?.luma.length) return 0.3; const a = Math.floor(inn * st.rate), ls = st.luma.slice(a, Math.max(a + 1, Math.ceil((inn + d) * st.rate))); return ls.length ? ls.reduce((x, y) => x + y, 0) / ls.length : 0.3; };
  const window = (s: Seg, d: number, want: number, avoidDark: boolean, reuse = false) => {
    const st = s.stats, lo = Math.max(0.25, s.a + 0.1), hi = Math.min(s.dur - 0.15, s.b - 0.05);
    if (hi - lo < d) return null;
    let best: { inn: number; score: number } | null = null;
    for (let inn = lo; inn + d <= hi; inn += 0.5) {
      if (!reuse && (used.get(s.path) ?? []).some(([a, b]) => inn < b + 0.4 && inn + d > a - 0.4)) continue;
      let m = 0.5, l = 0.3;
      if (st && st.motion.length) {
        const a = Math.floor(inn * st.rate), b = Math.max(a + 1, Math.ceil((inn + d) * st.rate));
        const ms = st.motion.slice(a, b), ls = st.luma.slice(a, b);
        if (ms.length) { m = rank(ms.reduce((x, y) => x + y, 0) / ms.length); l = ls.reduce((x, y) => x + y, 0) / ls.length; }
      }
      const score = -Math.abs(m - want) * 2 + r() * 0.5 - (avoidDark && l < 0.05 ? 2 : 0);
      if (!best || score > best.score) best = { inn, score };
    }
    return best;
  };
  type Pick = { s: Seg; inn: number; score: number };
  // `avoid` holds segment keys (and file paths when there are several files) used just before
  const choose = (d: number, want: number, avoid: string[], bias?: (s: Seg, inn: number) => number): Pick | null => {
    let pick = null as Pick | null;
    for (const reuse of [false, true]) {
      for (const s of sources) {
        if (avoid.includes(s.key) || avoid.includes(s.path)) continue;
        const w = window(s, d, want, true, reuse);
        if (!w) continue;
        // stay away from the part of the same file the last shots came from: undetected cuts would otherwise repeat a scene
        const near = spots.slice(-3).some(q => q.path === s.path && Math.abs(q.t - w.inn) < 30) ? 1.4 : 0;
        const score = w.score - (count.get(s.key) ?? 0) * 0.55 - (nFiles > 1 ? (count.get(s.path) ?? 0) * 0.3 : 0) - (reuse ? 1 : 0) - near + (bias ? bias(s, w.inn) : 0);
        if (!pick || score > pick.score) pick = { s, inn: w.inn, score };
      }
      if (pick) break;   // only reuse footage once nothing fresh is left
    }
    if (pick) {
      (used.get(pick.s.path) ?? used.set(pick.s.path, []).get(pick.s.path)!).push([pick.inn, pick.inn + d]);
      for (const k of [pick.s.key, pick.s.path]) count.set(k, (count.get(k) ?? 0) + 1);
    }
    return pick;
  };
  const clipOf = (p: Pick, t: number, d: number, inn = p.inn): Clip => ({ id: uid('c'), path: p.s.path, name: p.s.name, start: +t.toFixed(4), in: +inn.toFixed(3), dur: +d.toFixed(4), speed: 1, srcDur: p.s.dur, kind: 'video' });
  const FX = odds(R.fx), TR = odds(R.tr), BL = odds(R.bl), HIT = odds(R.hit);
  let lastFx = 0;
  /** The recipe's choices for one shot: its effect, colour hit and the transition into it. */
  const dress = (c: Clip, e: number, first: boolean, sectionStart: boolean, rate = 1) => {
    delete c.fx; delete c.hit; delete c.trans; delete c.transLen;
    if (FX.length && r() < R.fxRate * rate) { let fx = pickW(r, FX); if (fx === lastFx) fx = pickW(r, FX); c.fx = fx; lastFx = fx; } else lastFx = 0;
    if (HIT.length && r() < R.hitRate * rate * (e > 0.72 ? 1.3 : e < 0.4 ? 0.5 : 1)) c.hit = pickW(r, HIT);
    if (!first && TR.length) {
      const pTr = Math.min(0.97, R.trRate * (e > 0.72 ? 1.1 : 0.9));
      if ((sectionStart && R.accents && pTr > 0) || r() < pTr * rate) c.trans = pickW(r, TR);
      if (c.trans && MOSH(c.trans)) {
        // a held mosh lasts a share of the shot; otherwise it is a short carry sized to the energy
        const short = (c.trans <= 4 ? 0.38 : 0.6) * (e > 0.72 ? 0.8 : e < 0.4 ? 1.5 : 1);
        // held, but never past about a bar: a mosh left longer settles into one flat colour
        c.transLen = +Math.min(c.dur, Math.max(short * (0.5 + R.hold), Math.min(c.dur, beat * (c.trans === 2 ? 2 : 4.5)) * R.hold)).toFixed(3);   // a bloom washes out soonest
      }
    }
  };
  /** Titles from the recipe: on every loud section, or every few bars. Titles typed on the timeline are kept. */
  const titles = (start: number, end: number): Title[] => {
    const mine = (doc.titles ?? []).filter(x => !x.id.startsWith('ta'));
    const T = R.title, text = T.text.trim();
    if (!T.when || !text) return mine;
    const out: Title[] = [...mine], len = Math.max(0.2, T.beats * beat);
    const put = (t: number) => { if (t >= start - 1e-3 && t + 0.2 < end && !out.some(x => t < x.start + x.dur && t + len > x.start)) out.push({ id: uid('ta'), text, start: +t.toFixed(4), dur: +Math.min(len, end - t).toFixed(4) }); };
    if (T.when === 1) {
      const loud = secs.filter((q, i) => q.level > 0.72 && (i === 0 || secs[i - 1].level <= 0.72));
      if (!loud.length) put(grid(start)); else for (const q of loud) put(grid(Math.max(q.t, start)));
    } else for (let t = grid(start, 4); t < end; t += Math.max(1, T.every) * 4 * beat) put(t);
    return out.sort((a, b) => a.start - b.start);
  };
  return { r, beat, off, secs, hasAcc, acc, busy, energyAt, nextSection, grid, choose, clipOf, dress, titles, lumaOf, nFiles, BL, HIT };
}

/** Auto cut: shots on the beat whose length follows the song, bursts of flash cuts in the loud bars, stutters. */
export function plan(doc: Doc, files: Source[], R: Recipe, start: number, end: number): Plan {
  const k = tools(doc, files, R), { r, beat, off, secs, grid, choose, clipOf } = k;
  const main: Clip[] = [], second: Clip[] = [], rises: [number, number][] = [];
  let t = start, lastBlend = false, n = 0;
  const recent: string[] = [], recentPaths: string[] = [];
  const note = (p: { s: Seg; inn: number }) => { recent.push(p.s.key); recentPaths.push(p.s.path); };
  const beatsFor = (e: number) => {
    const b = R.len[e > 0.72 ? 2 : e < 0.4 ? 0 : 1];
    const x = r(), v = R.vary;
    return Math.max(1, x < v * 0.3 ? b / 2 : x > 1 - v * 0.2 ? b * 2 : b);
  };
  while (t < end - 0.2) {
    const e = k.energyAt(t).level;
    const sectionStart = secs.some(q => Math.abs(q.t - t) < 0.1) && t > start + 0.1;
    const onBar = Math.abs((t - off) / (beat * 4) - Math.round((t - off) / (beat * 4))) < 0.02;
    // the bar before a loud section pulls in
    if (sectionStart && e > 0.72 && main.length) rises.push([t - beat * 4, t]);

    // ---- a burst: one bar of flash cuts, usually back and forth between two scenes ----
    // with the song's hits known, the busy bars (fills, rolls) are the ones that burst, and the cuts fall on the hits
    const burstOdds = R.burst * (e > 0.72 ? 1 : 0.5) * (k.hasAcc ? Math.min(1.6, 0.3 + k.busy(t, t + beat * 4) * 2.6) : 1);
    if (R.burst > 0 && e > 0.55 && onBar && n > 0 && !sectionStart && end - t > beat * 4.5 && r() < burstOdds) {
      const span = Math.min(beat * 4, grid(k.nextSection(t)) - t), step = beat * R.burstStep;
      const at0: number[] = [0];
      if (k.hasAcc) { for (let q = beat / 4; q < span - step * 0.5; q += beat / 4) { const gap = q - at0[at0.length - 1]; if (gap >= step - 1e-3 && (k.acc(t + q) >= 0.3 || gap >= step * 2 - 1e-3)) at0.push(q); } }
      else for (let i = 1; i < Math.round(span / step); i++) at0.push(i * step);
      const cuts = at0.length;
      if (cuts >= 2 && span > beat * 1.9) {
        const A = choose(span + 0.05, 0.75, recent.slice(-2));
        // the second scene should look unlike the first: another file if there is one, and far from it in brightness
        const B = A && R.intercut ? choose(span + 0.05, 0.7, [A.s.key, ...(k.nFiles > 1 ? [A.s.path] : [])], (s, inn) => Math.min(1.5, Math.abs(k.lumaOf(s, inn, span) - k.lumaOf(A.s, A.inn, span)) * 4)) : null;
        if (A && (B || !R.intercut)) {
          for (let i = 0; i < cuts; i++) {
            const at = t + at0[i], step = (at0[i + 1] ?? span) - at0[i];
            let p = i % 2 && B ? B : A, inn = p.inn + at0[i];
            if (!R.intercut && i > 0) { const q = choose(step + 0.05, 0.8, recent.slice(-2)); if (q) { p = q; inn = q.inn; } }
            const c = clipOf(p, at, Math.min(step, t + span - at), inn);
            // inside a burst only the odd cuts are dressed, so the two scenes stay told apart
            if (i % 2) { k.dress(c, e, false, false, 0.8); delete c.fx; if (c.transLen) c.transLen = Math.min(c.transLen, c.dur); }
            else if (i === 0) k.dress(c, e, false, false, 1);
            if (i === 0) delete c.hit;
            main.push(c); note(p);
          }
          t += span; n += cuts; lastBlend = false;
          continue;
        }
      }
    }

    let beats = beatsFor(e);
    // the shot ends on the hardest hit near its length, bar lines preferred, not just wherever the count runs out
    if (k.hasAcc && beats >= 2) {
      let best = beats, top = -1;
      for (let j = Math.max(1, Math.ceil(beats * 0.5)); j <= Math.floor(beats * 1.5); j++) {
        const c = t + j * beat, bars = (c - off) / (beat * 4);
        const sc = k.acc(c) + (Math.abs(bars - Math.round(bars)) < 0.02 ? 0.3 : 0) + (j === beats ? 0.12 : 0) - (Math.abs(j - beats) / beats) * 0.25;
        if (sc > top) { top = sc; best = j; }
      }
      beats = best;
    }
    // a hard off-beat hit in a loud bar takes the cut early
    else if (k.hasAcc && beats === 1 && e > 0.72 && k.acc(t + beat / 2) > 0.75 && k.acc(t + beat / 2) > k.acc(t + beat) + 0.25) beats = 0.5;
    let e2 = Math.min(end, grid(t + beats * beat), grid(k.nextSection(t)));
    if (e2 - t < beat * 0.9) e2 = Math.min(end, grid(t + beats * beat));
    if (end - e2 < beat * 1.5) e2 = end;
    // long shots can ask for more footage than any single source segment holds
    const avoid = [...recent.slice(-2), ...(k.nFiles >= 3 ? recentPaths.slice(-1) : [])];
    const findShot = (until: number) => { const want = Math.min(1, 0.25 + e * 0.75); return choose(until - t + 0.05, want, avoid) ?? choose(until - t + 0.05, want, []); };
    let pick = findShot(e2);
    while (!pick && e2 - t > beat + 0.001) { e2 = Math.min(e2 - beat * 0.5, grid(t + (e2 - t) / 2)); if (e2 <= t) break; pick = findShot(e2); }
    if (!pick) break;
    const d = e2 - t;
    note(pick);
    // ---- a stutter: the first beat of the shot repeats its opening quarter ----
    let head = 0;
    if (R.stutter > 0 && e > 0.6 && d >= beat * 2 - 1e-3 && r() < R.stutter) {
      const q = beat / 4;
      for (let i = 0; i < 3; i++) { const c = clipOf(pick, t + i * q, q); if (i === 0) k.dress(c, e, n === 0, sectionStart); delete c.fx; delete c.hit; if (c.transLen) c.transLen = Math.min(c.transLen, q); main.push(c); }
      head = q * 3;
    }
    const c = clipOf(pick, t + head, d - head);
    k.dress(c, e, n === 0 || head > 0, sectionStart && !head);
    // blend with a second picture
    if (k.BL.length && d >= beat * 3.5 && !lastBlend && !head && r() < R.blRate) {
      const b2 = choose(d + 0.05, 0.6, [pick.s.key, ...recent.slice(-2), ...(k.nFiles > 1 ? [pick.s.path] : [])]);
      if (b2) { c.blend = pickW(r, k.BL); second.push(clipOf(b2, c.start, c.dur)); lastBlend = true; }
    } else lastBlend = false;
    // a cross mosh borrows another clip's motion for its few frames
    if (c.trans === 4) {
      const prevBlend = main.length && main[main.length - 1].blend;
      const b3 = !prevBlend && !c.blend && choose(1.1, 0.8, [pick.s.key, ...(k.nFiles > 1 ? [pick.s.path] : [])]);
      if (b3) second.push(clipOf(b3, t - 0.2, 1.1));
      else if (!c.blend) c.trans = 1;
    }
    main.push(c); t = e2; n++;
  }
  return { main, second: second.sort((a, b) => a.start - b.start), titles: k.titles(start, end), start, end, rises };
}

/** Keep my cut: the clips stay where they were put; the recipe only dresses them, joins them and blends what sits above. */
export function planKeep(doc: Doc, files: Source[], R: Recipe, start: number, end: number): Plan {
  const k = tools(doc, files, R), { r, beat, grid, choose, clipOf } = k;
  const inRange = (c: Clip) => c.start + c.dur > start + 1e-3 && c.start < end - 1e-3;
  const main = (doc.tracks[0]?.clips ?? []).map(c => ({ ...c })).sort((a, b) => a.start - b.start);
  const second = (doc.tracks[1]?.clips ?? []).map(c => ({ ...c })).sort((a, b) => a.start - b.start);
  // stitch: cuts close to a beat move onto it, and hairline gaps between clips close
  if (R.snap) for (let i = 1; i < main.length; i++) {
    const a = main[i - 1], b = main[i];
    if (!inRange(b) || Math.abs(b.start - (a.start + a.dur)) > 0.12) continue;
    const cut = b.start, g = grid(cut), to = Math.abs(g - cut) < beat * 0.3 ? g : cut;
    // only as far as both clips have footage for
    const room = b.kind === 'video' ? b.in / b.speed : Infinity, tail = a.kind === 'video' && !a.loop ? (a.srcDur - a.in) / a.speed - a.dur : Infinity;
    const move = Math.max(-Math.min(room, a.dur - 0.08), Math.min(to - cut, tail, b.dur - 0.08));
    const bEnd = b.start + b.dur;
    b.start = +(cut + move).toFixed(4); b.dur = +(bEnd - b.start).toFixed(4); if (b.kind === 'video') b.in = +Math.max(0, b.in + move * b.speed).toFixed(3);
    a.dur = +(b.start - a.start).toFixed(4);
  }
  const rises: [number, number][] = [];
  let lastBlend = false;
  main.forEach((c, i) => {
    if (!inRange(c)) return;
    const e = k.energyAt(c.start).level, prev = main[i - 1];
    const joined = !!prev && Math.abs(c.start - (prev.start + prev.dur)) < 0.15;
    const sectionStart = k.secs.some(q => Math.abs(q.t - c.start) < beat * 0.5) && i > 0;
    if (sectionStart && e > 0.72) rises.push([c.start - beat * 4, c.start]);
    // a flash-length clip is part of a burst the user cut: dress it lightly
    k.dress(c, e, !joined, sectionStart && joined, c.dur < beat * 0.9 ? 0.6 : 1);
    if (c.dur < beat * 0.9) delete c.fx;
    // whatever was placed on the track above is blended in; otherwise the recipe may find a second picture
    const over = second.find(s => Math.min(s.start + s.dur, c.start + c.dur) - Math.max(s.start, c.start) > c.dur * 0.5);
    delete c.blend;
    if (over) c.blend = k.BL.length ? pickW(r, k.BL) : 5;
    else if (R.secondFill && k.BL.length && c.kind === 'video' && c.dur >= beat * 3.5 && !lastBlend && r() < R.blRate) {
      const b2 = choose(c.dur + 0.05, 0.6, [c.path]);
      if (b2) { c.blend = pickW(r, k.BL); second.push(clipOf(b2, c.start, c.dur)); }
    }
    lastBlend = !!c.blend && !over;
    if (c.trans === 4 && !second.some(s => s.start < c.start + 0.5 && s.start + s.dur > c.start - 0.2)) c.trans = 1;
  });
  return { main, second: second.sort((a, b) => a.start - b.start), titles: k.titles(start, end), start, end, rises };
}

// ---------------- network ----------------
export function buildNetwork(project: Project, R: Recipe, rises: [number, number][], lowSections: [number, number][], extraTracks = 0, groups = true) {
  const K = R.look;
  for (const n of [...project.doc.nodes]) project.removeNodes([n.id]);
  project.tx(d => { d.groups = []; });
  const made: Record<string, string[]> = {};
  const N = (grp: string, type: string, name: string, params: Record<string, unknown> = {}, ex: Record<string, string | string[]> = {}): NodeData => {
    const n = project.addNode(type, 0, 0)!;
    project.rename(n.id, name);
    for (const k in params) project.setParam(n.id, k, params[k], false);
    for (const k in ex) project.patchParam(n.id, k, s => { s.ex = (Array.isArray(ex[k]) ? ex[k] : [ex[k]]) as string[]; });
    (made[grp] ??= []).push(n.id);
    return project.node(n.id)!;
  };
  const C = (a: NodeData, b: NodeData, i = 0) => project.connect(a.id, b.id, i);
  const gate = (grp: string, prev: NodeData, eff: NodeData, name: string, g: string) => { const m = N(grp, 'comp', name + '_mix', { mode: 0 }, { opacity: g }); C(prev, m, 0); C(eff, m, 1); return m; };
  const L1 = N('io', 'layer', 'shots', { track: 1 }), L2 = N('io', 'layer', 'second', { track: 2 });
  // depth & mattes
  const dp = N('dm', 'depth', 'depth', { temporal: 0.78 }); C(L1, dp);
  const fgRaw = N('dm', 'rangematte', 'subject_matte', { low: 0.52, feather: 0.16, grow: -0.003 }); C(dp, fgRaw);
  const en = N('dm', 'noise', 'edge_noise', { scale: 7, octaves: 2, speed: 0.6, color: true });
  const fg = N('dm', 'displace', 'subject_edge', { mode: 1, amount: 0.009, chroma: 0 }); C(fgRaw, fg, 0); C(en, fg, 1);
  const uvm = N('dm', 'uvmap', 'uv', { parallax: 0.07, look: [0.35, 0.12] }); C(dp, uvm);
  const uvT = N('dm', 'datamosh', 'uv_track', { threshold: 0, refresh: 0, block: 0, smear: 0, amount: 1 }, { keyframe: 'cutpulse > 0.6 ? 1 : 0' }); C(uvm, uvT, 0); C(L1, uvT, 1);
  const dp2 = N('dm', 'depth', 'depth_second', { temporal: 0.78 }); C(L2, dp2);
  const fg2r = N('dm', 'rangematte', 'second_matte', { low: 0.52, feather: 0.18, grow: -0.004 }); C(dp2, fg2r);
  const fg2 = N('dm', 'displace', 'second_edge', { mode: 1, amount: 0.012, chroma: 0 }); C(fg2r, fg2, 0); C(en, fg2, 1);
  // blends
  let prev = L1;
  const proj = N('bl', 'project', 'second_projected', { shade: 0.7, gain: 1.15 }); C(L2, proj, 0); C(uvT, proj, 1); C(L1, proj, 2);
  const projBg = N('bl', 'project', 'second_tracked', { shade: 0, gain: 1 }); C(L2, projBg, 0); C(uvT, projBg, 1);
  const sCut = N('bl', 'subjectfx', 'spirit_cut', { shadow: 0, bgDim: 1, taper: 0.5, lift: 1.1 }); C(L2, sCut, 0); C(fg2, sCut, 1);
  const sTrail = N('bl', 'echo', 'spirit_trail', { mode: 1, persistence: 0.82, offset: [0, -0.004], scale: 1.01, hueShift: 9, opacity: 0.9 }); C(sCut, sTrail);
  const sBig = N('bl', 'transform', 'spirit_scale', { edge: 0, scale: 1.32, translate: [0.18, 0.04] }); C(sTrail, sBig);
  const spirit = N('bl', 'comp', 'spirit', { mode: 2, opacity: 0.68 }); C(L1, spirit, 0); C(sBig, spirit, 1);
  prev = gate('bl', prev, spirit, 'spirit', 'blend(1)');
  const co0 = N('bl', 'comp', 'cutout_place', { mode: 0 }); C(projBg, co0, 0); C(L1, co0, 1); C(fgRaw, co0, 2);
  const co = N('bl', 'subjectfx', 'cutout', { shadow: 0.5, soft: 0.02, shadowOffset: [0.008, 0.012], tear: 1, tearScale: 1.1, paper: 0.007, bgDim: 0.05 }); C(co0, co, 0); C(fgRaw, co, 1);
  prev = gate('bl', prev, co, 'cutout', 'blend(2)');
  const bn = N('bl', 'noise', 'blob_noise', { scale: 1.6, octaves: 3, speed: 0.35, contrast: 1.2 });
  const bm = N('bl', 'rangematte', 'blob_matte', { low: 0.5, feather: 0.07 }); C(bn, bm);
  const bt = N('bl', 'project', 'blob_track', { shade: 0, gain: 1 }); C(bm, bt, 0); C(uvT, bt, 1);
  const mg = N('bl', 'comp', 'melt_merge', { mode: 0 }); C(L1, mg, 0); C(proj, mg, 1); C(bt, mg, 2);
  prev = gate('bl', prev, mg, 'merge', 'blend(3)');
  const w0 = N('bl', 'comp', 'window_place', { mode: 0, opacity: 0.9 }); C(L1, w0, 0); C(proj, w0, 1); C(fgRaw, w0, 2);
  const wn = N('bl', 'subjectfx', 'window', { shadow: 0.35, soft: 0.02, bgDim: 0.12, tear: 0.85, tearScale: 0.8, paper: 0.004 }); C(w0, wn, 0); C(fgRaw, wn, 1);
  prev = gate('bl', prev, wn, 'window', 'blend(4)');
  const db = N('bl', 'comp', 'double', { mode: 2, opacity: 0.62 }); C(L1, db, 0); C(L2, db, 1);
  prev = gate('bl', prev, db, 'double', 'blend(5)');
  // any further layers the user stacked sit over the blended picture
  for (let i = 0; i < extraTracks; i++) { const Lx = N('io', 'layer', 'layer' + (i + 3), { track: i + 3 }); const m = N('bl', 'comp', 'layer' + (i + 3) + '_over', { mode: 0 }); C(prev, m, 0); C(Lx, m, 1); prev = m; }
  // titles go on before the transitions, so a mosh tears the letters along with the picture
  const T = R.title;
  const ttl = N('ti', 'text', 'title', { timeline: true, content: '', face: T.face, style: T.style, size: T.size, pos: [0.5, T.y], upper: false, tracking: 0.06, shadow: 0.25 }, { opacity: 'min(1, tin / 0.04) * min(1, tout / 0.08)' }); C(prev, ttl); prev = ttl;
  const tsh = N('ti', 'rgbshift', 'title_split', { jitter: 0.002 }, { amount: 'title * (exp(-tin / 0.12) * 0.02 + groove * 0.004)', angle: 'beat * 90' }); C(prev, tsh); prev = tsh;
  // transitions
  const frame = prev, heal = 'mosh(0) > 0.5 ? 0 : 0.15';
  const K1 = N('tr', 'datamosh', 'mosh_carry', { threshold: 0, block: 0.008, smear: 0.25, chroma: 0.15, amount: 0.85 }, { refresh: heal, keyframe: '1 - bleed(1)' }); C(frame, K1);
  const K2 = N('tr', 'datamosh', 'mosh_bloom', { threshold: 0, block: 0, smear: 0.2, driftAngle: 90, amount: 1, freeze: 0.9, drift: 0.12 }, { refresh: heal, keyframe: '1 - bleed(2)' }); C(frame, K2);
  const K3 = N('tr', 'datamosh', 'mosh_ghost', { threshold: 0, block: 0, chroma: 0.3, residual: 0.75, amount: 0.7 }, { refresh: heal, keyframe: '1 - bleed(3)' }); C(frame, K3);
  const K4 = N('tr', 'datamosh', 'mosh_cross', { threshold: 0, block: 0.014, smear: 0.3, chroma: 0.25, amount: 0.95 }, { refresh: heal, keyframe: '1 - bleed(4)' }); C(frame, K4); C(L2, K4, 1);
  prev = frame;
  for (const [k, K] of [[1, K1], [2, K2], [3, K3], [4, K4]] as [number, NodeData][]) prev = gate('tr', prev, K, 'pick' + k, `bleed(${k})`);
  const mh = N('tr', 'hsv', 'mosh_hue', { speed: 0, vibrance: 0.1 }, { hue: 'mosh(3) * -12 + (mosh(0) - mosh(3)) * 6', saturation: '1.04 + mosh(0) * 0.12' }); C(prev, mh); prev = mh;
  // colour hits: a look that snaps on for one clip
  const hh = N('hi', 'hsv', 'hit_hue', { speed: 0 }, { hue: 'hit(1) * (70 + beat * 140)', saturation: '1 + hit(1) * 0.7 + hit(3) * 0.5' }); C(prev, hh); prev = hh;
  const so = N('hi', 'wgsl', 'hit_solarize', {}, { p1: 'hit(2)' }); C(prev, so); prev = so;
  project.setParam(so.id, 'code', 'fn op(uv: vec2f) -> vec4f {\n  let c = textureSampleLevel(a, smp, uv, 0.0);\n  let x = clamp(c.rgb, vec3f(0.0), vec3f(1.0));\n  let s = abs(sin(x * 4.2 + vec3f(0.0, 0.6, 1.3)));\n  return vec4f(mix(c.rgb, s * s * 1.15, u.p1), c.a);\n}', false);
  const po = N('hi', 'posterize', 'hit_poster', { steps: 4, gamma: 2.2 }); C(prev, po); prev = gate('hi', prev, po, 'hit_poster', 'hit(3)');
  const iv = N('hi', 'invert', 'hit_invert', {}, { amount: 'hit(4)' }); C(prev, iv); prev = iv;
  const ac = N('hi', 'colorama', 'hit_acid', { source: 0, frequency: 1.4, speed: 0.4 }, { amount: 'hit(5) * 0.72', phase: 'beat * 0.25' }); C(prev, ac); prev = ac;
  // subject fx
  const side = (type: string, name: string, params: Record<string, unknown>, ex: Record<string, string | string[]>, k: number, mask?: NodeData) => { const n = N('fx', type, name, params, ex); C(prev, n); if (mask) C(mask, n, 1); prev = gate('fx', prev, n, name, `clipfx(${k})`); };
  side('echo', 'twins', { delay: 0, count: 3, decay: 0.68, scale: 0.98, opacity: 0.62 }, { offset: ['groove * 0.07', 'groove * -0.008'], hueShift: 'groove * 24' }, 1, fg);
  side('echo', 'echoes', { count: 4, delay: 3, decay: 0.7, opacity: 0.7, offset: [0.004, 0], hueShift: 10 }, {}, 2, fg);
  side('echo', 'trail', { mode: 1, persistence: 0.9, offset: [0.002, -0.0015], scale: 1.008, hueShift: 7, opacity: 0.75 }, {}, 3, fg);
  const bgm = N('fx', 'datamosh', 'melt_bg', { threshold: 0, block: 0.008, smear: 0.4, chroma: 0.3, amount: 1.15 }, { keyframe: 'clipfx(4) > 0.001 ? (cutpulse > 0.6 ? 1 : 0) : 1', refresh: '0.012 + (cout < 0.45 ? (0.45 - cout) * 0.6 : 0)' }); C(prev, bgm);
  const bgc = N('fx', 'comp', 'melt_bg_subject', { mode: 0 }); C(bgm, bgc, 0); C(prev, bgc, 1); C(fg, bgc, 2);
  prev = gate('fx', prev, bgc, 'melt_bg', 'clipfx(4)');
  const bgs = N('fx', 'pixelsort', 'sort_bg', { axis: 0, steps: 90, high: 1.2, grain: 2 }, { low: '0.3 - groove * 0.15' }); C(prev, bgs);
  const bgsk = N('fx', 'comp', 'sort_bg_subject', { mode: 0 }); C(bgs, bgsk, 0); C(prev, bgsk, 1); C(fg, bgsk, 2);
  prev = gate('fx', prev, bgsk, 'sort_bg', 'clipfx(5)');
  const cutoutMode = K.cutout;
  if (cutoutMode >= 0) {
    side('cutoutEdge', 'cutout_edge', { mode: cutoutMode, delay: 4 },
      { amount: 'clipfx(6) > 0.001 ? 0.88 + groove * 0.48 : 0', restart: 'cutpulse > 0.52 ? 1 : 0' }, 6, fgRaw);
  } else {
    side('subjectfx', 'shadow', { shadow: 0.55, soft: 0.03, shadowOffset: [0.016, 0.02], tear: 0.7, paper: 0.003, bgDim: 0.25 }, { lift: '1.08 + groove * 0.1' }, 6, fgRaw);
  }
  side('echo', 'duplicates', { delay: 0, count: 4, decay: 0.7, scale: 0.97, opacity: 0.72, hueShift: 18 }, { offset: ['groove * 0.055', 'groove * 0.012'], rotate: 'groove * 5' }, 7, fg);
  const st = N('fx', 'starglow', 'practicals', { threshold: 0.82, points: 1, len: 0.07, samples: 32, colorMode: 2, srcColor: 0.7, intensity: 0.2 + K.leak * 0.2 }); C(prev, st); prev = st;
  // light & film
  const sig = (name: string, keys: { t: number; v: number; ease?: 'lin' | 'hold' | 'smooth' | 'in' | 'out' }[]) => { const n = N('lf', 'sigconst', name); project.patchParam(n.id, 'value', s => { s.keys = [keys]; }); return n; };
  sig('rise', [{ t: 0, v: 0 }, ...rises.flatMap(([a, b]) => [{ t: a, v: 0, ease: 'in' as const }, { t: b - 0.02, v: 1, ease: 'hold' as const }, { t: b, v: 0 }])]);
  sig('letterbox_amount', [{ t: 0, v: 0 }, ...lowSections.flatMap(([a, b]) => [{ t: a, v: 0, ease: 'smooth' as const }, { t: a + 1.2, v: 1 }, { t: b - 0.02, v: 1, ease: 'hold' as const }, { t: b, v: 0 }])]);
  const then = (type: string, name: string, params: Record<string, unknown> = {}, ex: Record<string, string | string[]> = {}) => { const n = N('lf', type, name, params, ex); C(prev, n); prev = n; return n; };
  const lk = N('lf', 'lightleak', 'leak', { coverage: 0.3, softness: 0.7, speed: 0.1, saturation: 0.8, flicker: 0.1 }, { intensity: '0.25 + flow * 0.25' });
  const lm = N('lf', 'comp', 'leak_mix', { mode: 2 }, { opacity: `${(0.04 + K.leak * 0.03).toFixed(3)} + groove * ${(0.07 * K.leak).toFixed(3)}` }); C(prev, lm, 0); C(lk, lm, 1); prev = lm;
  // the camera: it breathes with the loudness, floats a little, and settles into each cut with a touch of blur, so
  // the picture moves with the music instead of twitching on every kick. Shots shorter than a beat are left alone.
  const land = '((cin + cout) > 0.55 ? exp(-max(0, cin) / 0.2) : 0)';
  then('transform', 'punch', { edge: 3 }, {
    scale: `1 + ${K.punch} * (0.012 + flow * 0.022 + groove * (energy > 0.72 ? 0.005 : 0.002) + ${land} * 0.04 + rise * 0.07)`,
    translate: [`${K.punch} * sin(beat * 0.39) * 0.004`, `${K.punch} * cos(beat * 0.31) * 0.003`],
    rotate: `${K.punch} * sin(beat * 0.27) * 0.22`,
  });
  then('radialblur', 'rise_blur', { samples: 24 }, { amount: `rise * rise * 0.08 + ${K.punch} * ${land} * 0.022` });
  then('rgbshift', 'split', { jitter: 0.0008 * K.split }, { amount: `${K.split} * (groove * (energy > 0.72 ? 0.0022 : 0.001) + flow * 0.0008 + cutpulse * 0.002 + mosh(0) * 0.002)`, angle: 'beat * 22.5' });
  then('chromab', 'fringe', {}, { amount: '0.0015 + mosh(0) * 0.003' });
  then('bloom', 'glow', { threshold: 0.7, radius: 0.75 }, { intensity: `${K.glow} + ${Math.min(2, K.glow / 0.18).toFixed(2)} * (groove * 0.08 + flow * 0.1 + flash * 0.5)` });
  then('grade', 'grade', { contrast: K.contrast, saturation: K.saturation, temperature: K.warmth, pivot: 0.2 }, { exposure: 'flash * 0.9 + cutpulse * 0.05 + groove * 0.03' });
  then('halation', 'halation', { threshold: 0.55, strength: 0.8, radius: 0.012 });
  const lb = then('wgsl', 'letterbox', {}, { p1: 'letterbox_amount' });
  project.setParam(lb.id, 'code', 'fn op(uv: vec2f) -> vec4f {\n  let c = textureSampleLevel(a, smp, uv, 0.0);\n  let h = u.p1 * 0.115;\n  if (uv.y < h || uv.y > 1.0 - h) { return vec4f(0.0, 0.0, 0.0, 1.0); }\n  return c;\n}', false);
  then('vhs', 'tape', { speed: 0.6, chromaShift: 0.003, chromaBleed: 0.01, noise: 0.03, jitter: 0.0008, wobble: 0.0015, tracking: 0.15, headSwitch: 0.25 }, { intensity: `${K.tape} + ${Math.min(1.5, K.tape * 2).toFixed(2)} * (mosh(0) * 0.3 + cutpulse * 0.2)` });
  then('grain', 'grain', { amount: K.grain });
  then('vignette', 'vignette', { amount: K.vignette });
  const out = N('io', 'out', 'out1'); C(prev, out); project.setDisplay(out.id);
  if (!groups) return;
  const G = (key: string, name: string, note: string, exposed: [string, string, string][]) => { const vid = makeGroup(made[key], name, exposed.map(([node, param, label]) => ({ node, param, label }))); project.tx(d => { const g = d.groups?.find(q => 'g:' + q.id === vid); if (g) g.note = note; }); };
  G('dm', 'Depth & Mattes', 'Finds the subject by depth and tracks the scene. The matte drives the subject effects; the tracked grid keeps projected footage glued to the walls.', [['subject_matte', 'low', 'Subject cut-off'], ['subject_matte', 'feather', 'Matte softness'], ['subject_edge', 'amount', 'Ragged edge'], ['uv', 'parallax', 'Projection depth']]);
  G('bl', 'Blends', 'Combines a shot with the Second picture track. Choose the blend per clip: right-click a clip in the timeline.', [['spirit', 'opacity', 'Spirit strength'], ['double', 'opacity', 'Double exposure'], ['second_projected', 'shade', 'Projection shading'], ['cutout', 'paper', 'Torn paper rim']]);
  G('tr', 'Transitions', 'Datamosh transitions between clips. Choose the kind and length per clip: right-click a clip.', [['mosh_carry', 'amount', 'Carry strength'], ['mosh_bloom', 'amount', 'Bloom strength'], ['mosh_ghost', 'residual', 'Ghost burn'], ['mosh_cross', 'amount', 'Cross strength']]);
  G('ti', 'Titles', 'Draws the titles on the timeline text row. Double-click a title there to retype it; drag it to move it.', [['title', 'size', 'Size'], ['title', 'pos', 'Position'], ['title', 'face', 'Typeface'], ['title', 'tracking', 'Letter spacing'], ['title_split', 'jitter', 'Colour tear']]);
  G('hi', 'Colour Hits', 'Looks that snap on for one clip: hue cycle, solarize, posterize, invert, acid. Choose per clip: right-click a clip.', [['hit_poster', 'steps', 'Poster colours'], ['hit_acid', 'frequency', 'Acid bands']]);
  G('fx', 'Subject FX', 'Effects on the person or objects in each shot, chosen per clip. They fade in and out with the shot.', [['twins', 'opacity', 'Twins'], ['echoes', 'opacity', 'Echoes'], ['trail', 'persistence', 'Trail length'], ['duplicates', 'opacity', 'Duplicates'], ['practicals', 'intensity', 'Lamp glints']]);
  G('lf', 'Light & Film', 'Camera punch, glow, grade and film texture over the whole edit.', [['grade', 'contrast', 'Contrast'], ['grade', 'saturation', 'Saturation'], ['glow', 'threshold', 'Glow threshold'], ['tape', 'chromaBleed', 'Tape bleed'], ['grain', 'amount', 'Grain'], ['vignette', 'amount', 'Vignette']]);
  for (const g of project.doc.groups ?? []) tidy(g.id);
  tidy(null);
}

// ---------------- entry point ----------------
export interface EditResult { ok: boolean; text: string }
/** Start and end of what gets cut: the marked region, else the song, else the footage on the timeline. */
export function editRange(doc: Doc, R: Recipe, songLen: number | null, songStart = 0): [number, number] {
  if (R.regionOnly && doc.region) return doc.region;
  if (songLen != null) return [songStart, songStart + songLen];
  let end = 0; for (const c of doc.tracks[0]?.clips ?? []) end = Math.max(end, c.start + c.dur);
  return [0, end || doc.settings.duration];
}
/** Writes a plan's clips and titles into a project, leaving its effects network alone. */
export function writePlan(P: Project, R: Recipe, p: Plan, pool: { path: string; name: string; dur: number }[]) {
  P.tx(d => {
    d.pool = pool;
    const keep = R.cut === 'keep', rest = keep ? d.tracks.slice(2) : [];
    d.tracks = [{ id: d.tracks[0]?.id ?? uid('t'), name: keep ? d.tracks[0]?.name ?? 'Shots' : 'Shots', clips: p.main }, { id: d.tracks[1]?.id ?? uid('t'), name: keep ? d.tracks[1]?.name ?? 'Second picture' : 'Second picture', clips: p.second }, ...rest];
    d.titles = p.titles;
    if (p.end > d.settings.duration) d.settings.duration = Math.ceil(p.end);
    if (!keep) d.region = [p.start, p.end];
  });
}
/** Writes a plan into a project: the two picture tracks, the titles and the effects network. */
export function applyPlan(P: Project, R: Recipe, p: Plan, pool: { path: string; name: string; dur: number }[], groups = true) {
  const secs = P.doc.sections;
  const low = secs.map((s, i) => [s, secs[i + 1]?.t ?? p.end] as const).filter(([s]) => s.level < 0.4 && s.t > p.start + 1).map(([s, e]) => [s.t, e] as [number, number]);
  const extra = R.cut === 'keep' ? Math.max(0, P.doc.tracks.length - 2) : 0;
  P.batch(() => { writePlan(P, R, p, pool); buildNetwork(P, R, p.rises, low, extra, groups); });
}

/** `lend` is footage to cut from when the project has none of its own yet (the lab's sample clips). */
/** Makes sure the project knows where its song hits (per sixteenth), on the tempo and downbeat it has now. */
export function ensureAccents() {
  const song = musicTrack(), d = project.doc;
  if (!song) return;
  const A = (d as any).accents as { t0: number; bpm: number } | undefined, t0 = d.settings.offset ?? 0;
  if (A && Math.abs(A.bpm - d.settings.bpm) < 0.01 && Math.abs(A.t0 - t0) < 0.002) return;
  const v = engine.audio.accentMap(song.id, d.settings.bpm, t0 - song.start);
  if (v) project.tx(dd => { (dd as any).accents = { t0, bpm: dd.settings.bpm, v }; });
}

export async function autoEdit(R: Recipe, onStage: (s: string) => void, lend?: { path: string; name: string; dur: number }[]): Promise<EditResult> {
  const doc = project.doc;
  const song = musicTrack();
  const keep = R.cut === 'keep';
  if (!song && !keep) return { ok: false, text: 'Import a song first: the auto cut follows the music. Or choose Keep my cut to dress the clips already on the timeline.' };
  let pool = footagePool(doc);
  if (!pool.length && lend?.length && !keep) pool = lend;
  if (!pool.length) return { ok: false, text: 'Import some footage first: one long video works, several clips give more variety.' };
  if (keep && !(doc.tracks[0]?.clips.length)) return { ok: false, text: 'Keep my cut needs clips on the first video layer. Cut them together on the timeline first, or switch to Auto cut.' };
  if (song && !doc.sections.length) analyzeSong();
  ensureAccents();
  onStage('Measuring motion in your footage…');
  const sources = await measure(pool, onStage);
  onStage(keep ? 'Dressing your cut…' : 'Cutting to the beat…');
  const songLen = song ? engine.audio.tracks.get(song.id)?.buffer.duration ?? doc.settings.duration : null;
  const [start, end] = editRange(project.doc, R, songLen, song?.start ?? 0);
  const p = keep ? planKeep(project.doc, sources, R, start, end) : plan(project.doc, sources, R, start, end);
  if (!p.main.length) return { ok: false, text: 'Your clips are too short for these shot lengths. Try shorter shots.' };
  applyPlan(project, R, p, pool);
  engine.restart();
  ui.set({ sel: [], groupView: null, bottomTab: 'timeline' });
  const inR = p.main.filter(c => c.start < end && c.start + c.dur > start);
  const withFx = inR.filter(c => c.fx).length, moshes = inR.filter(c => c.trans && c.trans !== 5).length, blends = inR.filter(c => c.blend).length, hits = inR.filter(c => c.hit).length;
  return { ok: true, text: `${keep ? 'Your cut, dressed' : `${p.main.length} shots from ${(n => n === 1 ? 'your video' : `${n} videos`)(new Set(p.main.map(c => c.path)).size)}`} · ${withFx} effects · ${moshes} moshes · ${blends} blends · ${hits} colour hits${p.titles.length ? ` · ${p.titles.length} titles` : ''}. Right-click any clip to change it.` };
}
