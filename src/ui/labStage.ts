// The Style Lab's own engines. The lab never touches the open project until Apply: a Stage is a second copy of the
// real engine that plays the recipe live, and the Baker is a third that renders the small looping tiles (one per
// effect, transition, blend, colour hit and preset) with the offline renderer, then keeps them on disk.
import { Engine } from '../nerve/engine';
import { Project, emptyDoc, uid } from '../nerve/project';
import { render } from '../nerve/export';
import type { Clip, Section, Title, Track } from '../nerve/types';
import { applyPlan, plan, planKeep, writePlan, type Plan, type Source } from './autoedit';
import { media } from './media';
import { BLANK, cloneRecipe, type Recipe } from './recipe';

export interface StageMusic { id: string; name: string; path: string; data: ArrayBuffer; start: number; bpm: number; offset: number; sections: Section[]; len: number; accents?: { t0: number; bpm: number; v: number[] } }
export interface StageSetup { width: number; height: number; fps: number; music: StageMusic }

/** A drum loop for when the project has no song yet: kick on every beat, snare on 2 and 4, hats between. 8 bars at 120. */
export function demoLoop(): StageMusic {
  const sr = 44100, bpm = 120, beat = 60 / bpm, len = beat * 32, n = Math.round(len * sr), f = new Float32Array(n);
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let b = 0; b < 64; b++) {
    const at = Math.round((b * beat * sr) / 2), loud = b >= 32;
    if (b % 2 === 0) for (let i = 0; i < sr * 0.22 && at + i < n; i++) { const t = i / sr; f[at + i] += Math.sin(2 * Math.PI * (48 * t + 22 * (1 - Math.exp(-t * 28)))) * Math.exp(-t * 13) * 0.9; }
    if (b % 4 === 2) for (let i = 0; i < sr * 0.16 && at + i < n; i++) { const t = i / sr; f[at + i] += rnd() * Math.exp(-t * 24) * (loud ? 0.45 : 0.3); }
    if (loud || b % 2 === 1) for (let i = 0; i < sr * 0.04 && at + i < n; i++) { const t = i / sr; f[at + i] += rnd() * Math.exp(-t * 90) * 0.16; }
  }
  const data = new ArrayBuffer(44 + n * 2), v = new DataView(data), w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, f[i])) * 32000, true);
  return { id: 'labloop', name: 'Lab beat', path: '', data, start: 0, bpm, offset: 0, len, sections: [{ t: 0, level: 0.5, name: 'Verse' }, { t: beat * 16, level: 0.9, name: 'Drop' }] };
}

const VIEW = { exposure: 0, mode: 0, tonemap: false };

class Rig {
  proj = new Project();
  eng = new Engine(this.proj);
  private up: Promise<void> | null = null;
  private song = '';
  protected netKey = '';
  init() { return (this.up ??= this.eng.init().then(() => { this.eng.media.resolve = p => media.url(p); })); }
  /** A fresh document at this size, with the music in place. Clears the network. */
  async setup(s: StageSetup, duration: number) {
    await this.init();
    const m = s.music, d = emptyDoc();
    d.settings = { width: s.width, height: s.height, fps: s.fps, bpm: m.bpm, offset: m.offset, duration };
    d.sections = m.sections.map(x => ({ ...x }));
    if (m.accents) (d as any).accents = m.accents;
    d.audio = [{ id: m.id, name: m.name, path: m.path, start: m.start, gain: 1 }];
    if (this.song !== m.id) { await this.eng.audio.loadTrack(m.id, m.data.slice(0)); this.song = m.id; }
    this.proj.load(d);
    this.netKey = '';
  }
  /** Lays a plan in. The network is rebuilt only when the recipe's look or titles changed: the clips alone are cheap. */
  lay(R: Recipe, p: Plan, pool: { path: string; name: string; dur: number }[]) {
    const key = JSON.stringify([R.look, R.title.face, R.title.style, R.title.size, R.title.y, R.cut === 'keep' ? this.proj.doc.tracks.length : 0]);
    if (key !== this.netKey) { applyPlan(this.proj, R, p, pool, false); this.netKey = key; }
    else writePlan(this.proj, R, p, pool);
  }
}

/** Plays a recipe live on a window of the song. */
export class Stage extends Rig {
  win: [number, number] = [0, 8];
  plan: Plan | null = null;
  private ctx: GPUCanvasContext | null = null;
  private off: (() => void) | null = null;
  private started = false;
  attach(cv: HTMLCanvasElement, box: HTMLElement, onFrame?: () => void) {
    this.ctx = this.eng.configure(cv);
    this.off?.();
    this.off = this.eng.onFrame(() => {
      const s = this.proj.doc.settings, dpr = window.devicePixelRatio || 1, bw = box.clientWidth, bh = box.clientHeight;
      if (bw < 20 || bh < 20 || !this.ctx) return;
      const k = Math.min(bw / s.width, bh / s.height), w = Math.round(s.width * k * dpr), h = Math.round(s.height * k * dpr);
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; cv.style.width = `${Math.round(w / dpr)}px`; cv.style.height = `${Math.round(h / dpr)}px`; }
      if (this.eng.playing && this.eng.time >= this.win[1] - 1 / s.fps) this.eng.seek(this.win[0]);
      this.eng.present(this.ctx, this.eng.finalNode(), VIEW);
      onFrame?.();
    });
    if (!this.started) { this.started = true; this.eng.loop = false; this.eng.start(); }
  }
  detach() { this.off?.(); this.off = null; this.ctx = null; this.eng.pause(); }
  /** Cuts (or dresses) the window with this recipe and shows it. `base` is the user's own cut, for Keep my cut. */
  build(R: Recipe, sources: Source[], win: [number, number], base?: { tracks: Track[]; titles: Title[] }) {
    this.win = win;
    const P = this.proj, keep = R.cut === 'keep' && !!base;
    if (keep) P.tx(d => { d.tracks = JSON.parse(JSON.stringify(base!.tracks)); d.titles = JSON.parse(JSON.stringify(base!.titles)); });
    else if (P.doc.titles?.length) P.tx(d => { d.titles = []; });
    const R2 = keep ? R : { ...R, cut: 'auto' as const };
    const p = keep ? planKeep(P.doc, sources, R2, win[0], win[1]) : plan(P.doc, sources, R2, win[0], win[1]);
    this.plan = p;
    this.lay(R2, p, sources.map(s => ({ path: s.path, name: s.name, dur: s.dur })));
    P.tx(d => { d.settings.duration = Math.ceil(win[1]) + 2; });
    if (this.eng.time < win[0] || this.eng.time > win[1]) this.eng.seek(win[0]);
    return p;
  }
}

// ---------------- baked tiles ----------------
export const TILE = { w: 192, h: 108, n: 16 };
export interface Strip { cv: HTMLCanvasElement; n: number; w: number; h: number }
const strips = new Map<string, Strip>();
const VERSION = 'v5';

let dbp: Promise<IDBDatabase | null> | null = null;
const db = () => (dbp ??= new Promise(res => { try { const rq = indexedDB.open('phosphene-lab', 1); rq.onupgradeneeded = () => rq.result.createObjectStore('strips'); rq.onsuccess = () => res(rq.result); rq.onerror = () => res(null); } catch { res(null); } }));
async function idbGet(key: string): Promise<Blob | null> { const d = await db(); if (!d) return null; return new Promise(res => { const rq = d.transaction('strips').objectStore('strips').get(key); rq.onsuccess = () => res((rq.result as Blob) ?? null); rq.onerror = () => res(null); }); }
async function idbPut(key: string, blob: Blob) { const d = await db(); if (!d) return; try { d.transaction('strips', 'readwrite').objectStore('strips').put(blob, key); } catch { /* storage full: the tile is simply baked again next time */ } }

export type TileJob =
  | { kind: 'fx' | 'tr' | 'bl' | 'hit'; id: number }
  | { kind: 'preset'; recipe: Recipe };
const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };
export const tileKey = (j: TileJob, footage: string) => `${VERSION}:${footage}:${j.kind === 'preset' ? 'p' + hash(JSON.stringify({ ...j.recipe, name: '', seed: 0 })) : j.kind + j.id}`;
export const stripOf = (key: string) => strips.get(key) ?? null;

/** Renders tiles one at a time, most wanted first. */
export class Baker extends Rig {
  private queue: { key: string; job: TileJob; pri: number }[] = [];
  private busy = false;
  private stopped = false;
  private setupKey = '';
  private elementNet = false;
  sources: Source[] = [];
  music: StageMusic | null = null;
  onDone: (key: string) => void = () => {};
  footageKey = '';
  /** Ask for a tile. Returns at once; `onDone(key)` fires when its strip is ready (from disk or freshly baked). */
  want(job: TileJob, pri = 0) {
    const key = tileKey(job, this.footageKey);
    if (strips.has(key) || this.queue.some(q => q.key === key)) return key;
    this.queue.push({ key, job, pri });
    this.queue.sort((a, b) => b.pri - a.pri);
    void this.pump();
    return key;
  }
  stop() { this.stopped = true; this.queue = []; this.handle?.cancel(); }
  resume() { this.stopped = false; }
  private handle: { cancel(): void } | null = null;
  private async pump() {
    if (this.busy || this.stopped) return;
    this.busy = true;
    try {
      while (this.queue.length && !this.stopped) {
        const { key, job } = this.queue.shift()!;
        const blob = await idbGet(key);
        let strip: Strip | null = null;
        if (blob) { try { const bm = await createImageBitmap(blob); const cv = document.createElement('canvas'); cv.width = bm.width; cv.height = bm.height; cv.getContext('2d')!.drawImage(bm, 0, 0); strip = { cv, n: Math.round(bm.height / TILE.h), w: TILE.w, h: TILE.h }; } catch { strip = null; } }
        if (!strip && this.sources.length && this.music) { try { strip = await this.bake(job); if (strip && !this.stopped) strip.cv.toBlob(b => { if (b) void idbPut(key, b); }, 'image/jpeg', 0.82); } catch (e) { console.warn('lab tile failed', key, e); } }
        if (strip && !this.stopped) { strips.set(key, strip); this.onDone(key); }
        await new Promise(r => setTimeout(r, 0));
      }
    } finally { this.busy = false; }
  }
  private pick(tag: (s: Source) => number, n: number): Source[] { return [...this.sources].sort((a, b) => tag(b) - tag(a)).slice(0, n); }
  private async bake(job: TileJob): Promise<Strip | null> {
    const m = this.music!, fps = 24, beat = 60 / m.bpm;
    const sk = `${TILE.w}x${TILE.h}:${m.id}`;
    if (this.setupKey !== sk) { await this.setup({ width: TILE.w * 2, height: TILE.h * 2, fps, music: m }, 60); this.setupKey = sk; this.elementNet = false; }
    const P = this.proj;
    // the loud half of the loop, so beat-driven effects have something to react to
    const loud = m.sections.find(s => s.level > 0.72)?.t ?? 0, t0 = m.offset + Math.round((loud - m.offset) / (beat * 4)) * beat * 4;
    let start = t0, len = 2, every = 3;
    if (job.kind === 'preset') {
      const R = { ...cloneRecipe(job.recipe), cut: 'auto' as const, seed: 3 };
      const win: [number, number] = [t0, t0 + beat * 16];
      const p = plan(P.doc, this.sources, R, win[0], win[1]);
      if (!p.main.length) return null;
      this.lay(R, p, this.sources); this.elementNet = false;
      // the busiest four seconds of the plan
      let best = win[0], top = -1;
      for (let a = win[0]; a + 3 <= win[1] + 1e-3; a += beat * 2) { const sc = p.main.filter(c => c.start >= a && c.start < a + 3).reduce((x, c) => x + 1 + (c.trans ? 1.5 : 0) + (c.hit ? 1 : 0) + (c.fx ? 0.5 : 0), 0) + p.titles.filter(x => x.start >= a - 0.5 && x.start < a + 3).length * 2; if (sc > top) { top = sc; best = a; } }
      start = best; len = 3; every = 3;
    } else {
      // two shots with the one thing under test switched on; people for the subject effects, movement for the moshes
      const src = this.sources, has = (s: Source, k: string) => (s.path.includes(k) ? 1 : 0);
      const people = (s: Source) => has(s, 'dancers') * 3 + has(s, 'busker') * 2 + has(s, 'drumline') * 2 + has(s, 'club');
      const subject = job.kind === 'fx' || job.kind === 'bl';
      const [A, B] = subject ? this.pick(people, 2) : this.pick(s => has(s, 'drumline') * 3 + has(s, 'walkway') * 2 + has(s, 'dancers') + has(s, 'tunnel'), 2);
      const C = src.find(s => s !== A && s !== B && (has(s, 'citynight') || has(s, 'surf') || has(s, 'stream'))) ?? src.find(s => s !== A) ?? A;
      const mk = (s: Source, st: number, d: number, inn: number): Clip => ({ id: uid('c'), path: s.path, name: s.name, start: +st.toFixed(4), in: Math.min(inn, Math.max(0, s.dur - d - 0.2)), dur: d, speed: 1, srcDur: s.dur, kind: 'video' });
      const a = mk(A, t0, job.kind === 'tr' ? 0.5 : 1, 2.5), b = mk(B ?? A, a.start + a.dur, 2.6 - a.dur, 3);
      const second: Clip[] = [];
      if (job.kind === 'fx') { a.fx = job.id; b.fx = job.id; }
      else if (job.kind === 'tr') { b.trans = job.id; b.transLen = job.id === 5 ? 0.3 : 1.1; if (job.id === 4) second.push(mk(C, t0 + 0.3, 1.1, 1)); }
      else if (job.kind === 'bl') { a.blend = job.id; b.blend = job.id; second.push(mk(C, t0, 2.6, 1)); }
      else { a.dur = 0.5; b.start = a.start + 0.5; b.dur = 2.1; b.hit = job.id; }
      const R: Recipe = { ...cloneRecipe(BLANK), look: { ...BLANK.look, tape: 0, grain: 0.02, leak: 0, vignette: 0.15, glow: 0.08, split: 0.5 } };
      const p: Plan = { main: [a, b], second, titles: [], start: t0, end: t0 + 2.6, rises: [] };
      if (!this.elementNet) { this.netKey = ''; this.lay(R, p, this.sources); this.elementNet = true; this.netKey = 'element'; }
      else writePlan(P, R, p, this.sources);
    }
    const total = Math.round(len * fps), keepN = Math.floor(total / every);
    const cv = document.createElement('canvas'); cv.width = TILE.w; cv.height = TILE.h * keepN;
    const g = cv.getContext('2d')!;
    let f = 0;
    const h = render(this.eng, { width: TILE.w, height: TILE.h, renderSize: [TILE.w * 2, TILE.h * 2], fps, start, end: start + len, supersample: 1, mbSamples: 1, shutter: 0.5, deep: false, vision: job.kind === 'fx' || job.kind === 'bl' ? 'exact' : 'live' },
      async px => { if (f % every === 0 && f / every < keepN) g.putImageData(new ImageData(new Uint8ClampedArray(px), TILE.w, TILE.h), 0, (f / every) * TILE.h); f++; }, () => {});
    this.handle = h;
    const r = await h.done; this.handle = null;
    return r.cancelled ? null : { cv, n: keepN, w: TILE.w, h: TILE.h };
  }
}
