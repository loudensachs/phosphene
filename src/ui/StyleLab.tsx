// Style Lab: where an edit's style is built by eye. The middle plays the recipe live on real footage (a second copy
// of the engine, so the open project is untouched until Apply); the left holds presets as playing tiles; the right
// is the recipe: every effect, transition, blend and colour hit as a live tile with its own "how often", then the
// rhythm of the cut, titles and the look. Auto cut lets the lab cut the footage; Keep my cut dresses the timeline.
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CLIP_BLENDS, CLIP_EFFECTS, CLIP_EFFECT_HELP, CLIP_HITS, TRANSITIONS } from '../nerve/clipfx';
import { CUTOUT_STYLES } from '../nerve/ops/cutout';
import type { Clip } from '../nerve/types';
import { engine, project } from './state';
import { host } from './host';
import { Num, Seg, Toggle } from './Fields';
import { Icon } from './Icon';
import { analyzeSong, musicTrack } from './actions';
import { autoEdit, ensureAccents, footagePool, measure, type Source } from './autoedit';
import { autoFrame } from './reframe';
import { fetchLabStock, labFootage, labTrack, LAB_TRACKS, TRACK_LICENCE } from './labStock';
import { Baker, Stage, demoLoop, stripOf, tileKey, TILE, type StageMusic, type TileJob } from './labStage';
import { BLANK, PRESETS, cloneRecipe, loadMine, normalize, saveMine, type Recipe } from './recipe';

// engines outlive the dialog: opening the lab a second time is instant, and baked tiles stay in memory
let stage: Stage | null = null, baker: Baker | null = null;
let remembered: Recipe | null = null;
(globalThis as any).__lab = { get stage() { return stage; }, get baker() { return baker; } };

// ---------------- playing tiles ----------------
const tiles = new Map<HTMLCanvasElement, () => string | null>();
let tileRaf = 0, tileAt = 0;
function tileLoop(now: number) {
  tileRaf = tiles.size ? requestAnimationFrame(tileLoop) : 0;
  if (now - tileAt < 110) return;
  tileAt = now;
  const fr = Math.floor(now / 125);
  for (const [cv, keyOf] of tiles) {
    const key = keyOf(), st = key ? stripOf(key) : null;
    if (!st) { if (cv.dataset.k) { cv.dataset.k = ''; cv.getContext('2d')!.clearRect(0, 0, cv.width, cv.height); } continue;
    }
    const f = fr % st.n, tag = `${key}:${f}`;
    if (cv.dataset.k === tag) continue;
    cv.dataset.k = tag;
    if (cv.width !== st.w) { cv.width = st.w; cv.height = st.h; }
    cv.getContext('2d')!.drawImage(st.cv, 0, f * st.h, st.w, st.h, 0, 0, st.w, st.h);
  }
}
function Moving({ job, pri = 0 }: { job: TileJob; pri?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const jobRef = useRef(job); jobRef.current = job;
  useEffect(() => {
    const cv = ref.current!;
    tiles.set(cv, () => (baker && baker.footageKey ? baker.want(jobRef.current, pri) : null));
    if (!tileRaf) tileRaf = requestAnimationFrame(tileLoop);
    return () => { tiles.delete(cv); };
  }, [pri]);
  return <canvas ref={ref} width={TILE.w} height={TILE.h} />;
}

/** One effect / transition / blend / hit: plays what it does; click switches it on or off, drag sideways sets how often. */
function Pick({ job, name, help, w, onW }: { job: TileJob; name: string; help?: string; w: number; onW(v: number): void }) {
  const drag = useRef<{ x: number; moved: boolean } | null>(null);
  return (
    <div className={`lab-pick${w > 0 ? ' on' : ''}`} title={`${help ? help + '\n' : ''}Click to switch on or off. Drag sideways to set how often it turns up.`}
      onPointerDown={e => { drag.current = { x: e.clientX, moved: false }; e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={e => { const d = drag.current; if (!d) return; if (!d.moved && Math.abs(e.clientX - d.x) < 4) return; d.moved = true; const r = e.currentTarget.getBoundingClientRect(); onW(+Math.min(1, Math.max(0, (e.clientX - r.left - 4) / (r.width - 8))).toFixed(2)); }}
      onPointerUp={() => { const d = drag.current; drag.current = null; if (d && !d.moved) onW(w > 0 ? 0 : 1); }}>
      <Moving job={job} pri={w > 0 ? 4 : 3} />
      <div className="lab-pick-name">{name}</div>
      <div className="lab-pick-bar"><i style={{ width: `${w * 100}%` }} /></div>
    </div>
  );
}

const pct = (v: number) => Math.round(v * 100);
function Rate({ label, v, set, max = 1, help }: { label: string; v: number; set(v: number): void; max?: number; help?: string }) {
  return <div className="lab-rate" title={help}><span>{label}</span><Num value={pct(v)} min={0} max={pct(max)} step={1} int unit="%" onChange={x => set(Math.min(max, Math.max(0, x / 100)))} /></div>;
}
function Field({ label, children, help }: { label: string; children: React.ReactNode; help?: string }) {
  return <div className="lab-field" title={help}><span>{label}</span><div>{children}</div></div>;
}

// ---------------- the cut, drawn ----------------
const TRC = ['', '#e6b450', '#59c2c0', '#b58bd6', '#e5604f', '#f2f2f2', '#7bd88f', '#5ab0ff', '#ffffff', '#ff9cd6', '#c792ea', '#8a8a92', '#59c2c0', '#f2b84b', '#e5604f', '#9bd1ff'];
const HITC = ['', '#ff6ad5', '#ffd23f', '#3ddc97', '#f2f2f2', '#9b5de5'];
const shade = (path: string) => { let h = 0; for (let i = 0; i < path.length; i++) h = (h * 31 + path.charCodeAt(i)) | 0; const hue = ((h >>> 0) % 12) * 30; return [`hsl(${hue} 22% 30%)`, `hsl(${hue} 30% 46%)`]; };
function CutMap({ rev }: { rev: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current!, st = stage;
    if (!st) return;
    let raf = 0, scrub = false;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const dpr = devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
      if (!w) return;
      if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
      const c = cv.getContext('2d')!; c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.fillStyle = '#0b0b0c'; c.fillRect(0, 0, w, h);
      const [a, b] = st.win, p = st.plan, d = st.proj.doc, X = (t: number) => ((t - a) / (b - a)) * w;
      // energy of the song across the window
      d.sections.forEach((s, i) => { const x0 = Math.max(0, X(s.t)), x1 = Math.min(w, X(d.sections[i + 1]?.t ?? b)); if (x1 > x0) { c.fillStyle = s.level > 0.72 ? '#e6b450' : s.level > 0.4 ? '#8a6c30' : '#4a3f28'; c.fillRect(x0, 0, x1 - x0 - 1, 3); } });
      const beat = 60 / d.settings.bpm, off = d.settings.offset ?? 0;
      for (let k = Math.ceil((a - off) / beat); off + k * beat < b; k++) { const x = Math.round(X(off + k * beat)) + 0.5; c.strokeStyle = k % 4 === 0 ? 'rgba(255,255,255,0.10)' : 'rgba(255,255,255,0.035)'; c.beginPath(); c.moveTo(x, 4); c.lineTo(x, h); c.stroke(); }
      if (p) {
        const row = (cl: Clip, y: number, hh: number, main: boolean) => {
          const x = X(cl.start), ww = Math.max(1.5, X(cl.start + cl.dur) - x - 1), [lo, hi] = shade(cl.path);
          if (x > w || x + ww < 0) return;
          c.fillStyle = lo; c.fillRect(x, y, ww, hh); c.fillStyle = hi; c.fillRect(x, y, ww, 2);
          if (!main) return;
          if (cl.blend) { c.fillStyle = 'rgba(255,255,255,0.55)'; c.fillRect(x, y - 3, ww, 1.5); }
          if (cl.trans) { const col = TRC[cl.trans] ?? '#fff', wl = cl.trans === 5 ? 3 : Math.max(3, Math.min(ww, (cl.transLen ?? 0.4) / (b - a) * w)); const g = c.createLinearGradient(x, 0, x + wl, 0); g.addColorStop(0, col + 'ee'); g.addColorStop(1, col + '22'); c.fillStyle = g; c.fillRect(x, y + 2, wl, hh - 2); }
          if (cl.hit) { c.fillStyle = HITC[cl.hit] ?? '#fff'; c.fillRect(x, y + hh - 4, ww, 4); }
          if (cl.fx && ww > 7) { c.fillStyle = '#fff'; c.beginPath(); c.arc(x + ww / 2, y + hh / 2, 2, 0, 7); c.fill(); }
        };
        for (const t of p.titles) { const x = X(t.start), ww = X(t.start + t.dur) - x; c.fillStyle = '#e6b450'; c.fillRect(x, 8, Math.max(2, ww - 1), 9); if (ww > 30) { c.fillStyle = '#16130a'; c.font = '600 8px "Instrument Sans", sans-serif'; c.textBaseline = 'middle'; c.save(); c.beginPath(); c.rect(x, 8, ww - 2, 9); c.clip(); c.fillText(t.text, x + 3, 13); c.restore(); } }
        for (const cl of p.second) row(cl, 22, 12, false);
        for (const cl of p.main) row(cl, 40, h - 44, true);
      }
      const px = Math.round(X(st.eng.time)) + 0.5;
      c.strokeStyle = '#e6b450'; c.lineWidth = 1; c.beginPath(); c.moveTo(px, 0); c.lineTo(px, h); c.stroke();
    };
    raf = requestAnimationFrame(draw);
    const seek = (e: PointerEvent) => { const r = cv.getBoundingClientRect(); st.eng.seek(st.win[0] + Math.min(0.999, Math.max(0, (e.clientX - r.left) / r.width)) * (st.win[1] - st.win[0])); };
    const down = (e: PointerEvent) => { scrub = true; cv.setPointerCapture(e.pointerId); seek(e); };
    const move = (e: PointerEvent) => { if (scrub) seek(e); };
    const up = () => { scrub = false; };
    cv.addEventListener('pointerdown', down); cv.addEventListener('pointermove', move); cv.addEventListener('pointerup', up);
    return () => { cancelAnimationFrame(raf); cv.removeEventListener('pointerdown', down); cv.removeEventListener('pointermove', move); cv.removeEventListener('pointerup', up); };
  }, [rev]);
  return <canvas ref={ref} className="lab-map" />;
}

/** A line of the song diced into shots of `beats` beats: what "4 beats a shot" looks like. */
function Dice({ beats, total = 32, alt = false }: { beats: number; total?: number; alt?: boolean }) {
  const n = Math.min(64, Math.max(1, Math.round(total / beats)));
  return <div className="lab-dice">{Array.from({ length: n }, (_, i) => <i key={i} className={alt && i % 2 ? 'b' : ''} />)}</div>;
}

const BEATS = [0.5, 1, 2, 4, 8, 16, 32], BEAT_L = ['½', '1', '2', '4', '8', '16', '32'];
const STEPS = [1, 0.5, 0.25], STEP_L = ['1 beat', '½ beat', '¼ beat'];
const FACES = ['Instrument Serif', 'Instrument Sans', 'Michroma', 'Fragment Mono', 'Bodoni Moda'];
const TABS = ['Palette', 'Rhythm', 'Titles', 'Look'] as const;
const hashS = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };

export function StyleLab({ onClose }: { onClose(): void }) {
  const [R, setR] = useState<Recipe>(() => remembered ?? cloneRecipe(PRESETS[0]));
  const [tab, setTab] = useState<(typeof TABS)[number]>('Palette');
  const [mine, setMine] = useState<Recipe[]>(loadMine);
  const [mode, setMode] = useState<'stock' | 'mine'>('stock');
  const [status, setStatus] = useState('Starting the lab…');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [playing, setPlaying] = useState(true);
  const [sound, setSound] = useState(true);
  const [ready, setReady] = useState(0);
  const [, bump] = useState(0);
  const cvRef = useRef<HTMLCanvasElement>(null), boxRef = useRef<HTMLDivElement>(null);
  const ctx = useRef<{ stock: Source[]; mine: Source[]; music: StageMusic; own: boolean } | null>(null);
  const [track, setTrack] = useState(() => localStorage.getItem('phosphene.lab.track') ?? LAB_TRACKS[0].key);
  const hasCut = !!project.doc.tracks[0]?.clips.length, poolN = footagePool(project.doc).length;
  const set = (p: Partial<Recipe>) => setR(r => { const n = { ...r, ...p }; remembered = n; return n; });
  const setW = (k: 'fx' | 'tr' | 'bl' | 'hit', i: number, v: number) => set({ [k]: R[k].map((x, j) => (j === i ? v : x)) } as Partial<Recipe>);

  // ---- start: engines, music, footage ----
  useEffect(() => {
    let dead = false;
    engine.pause();
    stage ??= new Stage(); baker ??= new Baker();
    const st = stage, bk = baker;
    bk.resume();
    (async () => {
      const song = musicTrack();
      let music: StageMusic = demoLoop(), own = false;
      if (song) {
        if (!project.doc.sections.length) analyzeSong();
        const data = await host.readFile(song.path), len = engine.audio.tracks.get(song.id)?.buffer.duration;
        ensureAccents();
        const d = project.doc;
        if (data && len) { music = { id: song.id, name: song.name, path: song.path, data, start: song.start, bpm: d.settings.bpm, offset: d.settings.offset ?? 0, sections: d.sections, len, accents: (d as any).accents }; own = true; }
      }
      if (!own) {
        // no song in the project: one of the lab's sample tracks, analysed here the same way a project song is
        const t = LAB_TRACKS.find(x => x.key === track) ?? LAB_TRACKS[0];
        setStatus(`Loading "${t.title}"…`);
        try {
          const f = await labTrack(t);
          if (f && !dead) {
            const id = `lab-${t.key}`;
            await st.init();
            await st.eng.audio.loadTrack(id, f.data.slice(0));
            const r = st.eng.audio.analyzeSong(id), len = st.eng.audio.tracks.get(id)?.buffer.duration;
            if (r && len) music = { id, name: `${t.title} · ${t.artist}`, path: f.path, data: f.data, start: 0, bpm: r.bpm, offset: r.offset, sections: r.sections, len, accents: { t0: r.offset, bpm: r.bpm, v: r.accents } };
          }
        } catch (e) { console.warn('lab track', e); }
        if (dead) return;
      }
      const loadStock = async () => measure(await labFootage(), () => {});
      let stock = await loadStock();
      if (dead) return;
      ctx.current = { stock, mine: [], music, own };
      const s = project.doc.settings, k = 960 / Math.max(s.width, s.height);
      await st.setup({ width: Math.round((s.width * k) / 2) * 2, height: Math.round((s.height * k) / 2) * 2, fps: 30, music }, 600);
      if (dead) return;
      st.attach(cvRef.current!, boxRef.current!);
      st.eng.audio.volume = 1;
      const useStock = () => { bk.sources = ctx.current!.stock; bk.music = demoLoop(); bk.footageKey = hashS(ctx.current!.stock.map(x => x.path).join('|')); };
      if (stock.length) useStock();
      setStatus(''); setReady(n => n + 1);
      // the user's own footage, measured in the background (the first time takes a moment per clip)
      const pool = footagePool(project.doc);
      if (pool.length) {
        if (!stock.length) setMode('mine');
        void measure(pool, t => { if (!dead) setStatus(t); }).then(m => { if (dead) return; ctx.current!.mine = m; if (!bk.sources.length) { bk.sources = m; bk.music = demoLoop(); bk.footageKey = 'own' + hashS(m.map(x => x.path).join('|')); } setStatus(''); setReady(n => n + 1); });
      }
      // sample clips still missing: fetch them now, and bring each in as it lands
      void fetchLabStock((t) => { if (!dead && t) setStatus(t); else if (!dead) setStatus(''); }, async () => {
        stock = await loadStock();
        if (dead) return;
        ctx.current!.stock = stock; useStock(); setReady(n => n + 1);
      });
    })().catch(e => setStatus(String(e?.message ?? e)));
    return () => { dead = true; st.detach(); bk.stop(); };
  }, [track]);

  // ---- every change to the recipe re-cuts the preview ----
  const keep = R.cut === 'keep';
  useEffect(() => {
    const c = ctx.current, st = stage;
    if (!c || !st || !ready) return;
    const id = setTimeout(() => {
      const d = project.doc, beat = 60 / c.music.bpm, grid = (t: number) => c.music.offset + Math.round((t - c.music.offset) / (beat * 4)) * beat * 4;
      const sources = keep || mode === 'mine' ? c.mine : c.stock;
      if (!sources.length) { setNote({ ok: false, text: keep || mode === 'mine' ? (poolN ? 'Measuring your footage…' : 'There is no footage in the project yet. Import some, or use the sample clips.') : 'Waiting for the sample clips…' }); return; }
      let win: [number, number];
      if (keep) {
        const cl = d.tracks[0]?.clips ?? [], first = cl.reduce((m, x) => Math.min(m, x.start), Infinity), last = cl.reduce((m, x) => Math.max(m, x.start + x.dur), 0);
        const a = d.region?.[0] ?? (Number.isFinite(first) ? first : 0);
        win = [a, Math.max(a + 2, Math.min(d.region?.[1] ?? last, a + Math.max(16, beat * 32)))];
      } else {
        const loud = c.music.sections.find(s => s.level > 0.72)?.t ?? c.music.start + beat * 16;
        const a = Math.max(grid(c.music.start), grid(loud - beat * 16));
        win = [a, Math.min(c.music.start + c.music.len, a + beat * 32)];
      }
      try {
        const p = st.build(R, sources, win, keep ? { tracks: d.tracks, titles: d.titles ?? [] } : undefined);
        const m = p.main.filter(x => x.start < win[1] && x.start + x.dur > win[0]);
        setNote({ ok: true, text: `${m.length} shots · ${m.filter(x => x.trans && x.trans !== 5).length} moshes · ${m.filter(x => x.fx).length} effects · ${m.filter(x => x.blend).length} blends · ${m.filter(x => x.hit).length} colour hits${p.titles.length ? ` · ${p.titles.length} titles` : ''}` });
        if (playing && !st.eng.playing) st.eng.play();
        bump(n => n + 1);
      } catch (e: any) { setNote({ ok: false, text: String(e?.message ?? e) }); }
    }, 140);
    return () => clearTimeout(id);
  }, [R, mode, ready]);
  useEffect(() => { const st = stage; if (!st || !ready) return; if (playing) st.eng.play(); else st.eng.pause(); }, [playing, ready]);
  useEffect(() => { const st = stage; if (!st) return; st.eng.audio.volume = sound ? 1 : 0; if (st.eng.playing) { st.eng.pause(); st.eng.play(); } }, [sound, ready]);

  const load = (r: Recipe) => { const n = { ...cloneRecipe(r), cut: R.cut, regionOnly: R.regionOnly, title: r.title.when ? { ...r.title, text: R.title.text.trim() && R.title.text !== 'YOUR TITLE' ? R.title.text : r.title.text } : { ...r.title } }; remembered = n; setR(n); };
  const save = () => {
    const name = R.name.trim();
    if (!name) return;
    const next = [...mine.filter(m => m.name !== name), cloneRecipe({ ...R, name })];
    if (saveMine(next)) { setMine(next); setNote({ ok: true, text: `Saved "${name}" to your recipes.` }); } else setNote({ ok: false, text: 'Could not save this recipe on this device.' });
  };
  const apply = async () => {
    setBusy(true); stage?.eng.pause(); setPlaying(false);
    try {
      const lend = mode === 'stock' && !poolN ? ctx.current?.stock.map(s => ({ path: s.path, name: s.name, dur: s.dur })) : undefined;
      const r = await autoEdit(R, setStatus, lend);
      if (r.ok) {
        // a narrow project needs the subjects found so the crop can follow them
        const s = project.doc.settings;
        if (s.width / s.height < 1.3) { setStatus('Finding the subject in each clip for the vertical crop…'); await autoFrame(); }
        setStatus(''); setBusy(false); onClose(); return;
      }
      setNote(r);
    } catch (e: any) { setNote({ ok: false, text: String(e?.message ?? e) }); }
    setStatus(''); setBusy(false);
  };
  const presetJobs = useMemo(() => new Map<string, TileJob>(), []);
  const jobFor = (r: Recipe): TileJob => { const k = JSON.stringify(r); let j = presetJobs.get(k); if (!j) { j = { kind: 'preset', recipe: r }; presetJobs.set(k, j); } return j; };
  void tileKey;

  const palette = (
    <>
      {([['fx', 'Subject effects', CLIP_EFFECTS.slice(0, 8), 'fxRate', 'Share of shots that get an effect on the person or object in them.'], ['tr', 'Transitions', TRANSITIONS, 'trRate', 'Share of cuts that become a transition instead of a straight cut.'], ['hit', 'Colour hits', CLIP_HITS, 'hitRate', 'Share of shots that snap to another colour look for their whole length.'], ['bl', 'Blends', CLIP_BLENDS, 'blRate', 'Share of longer shots that are merged with a second picture.']] as const).map(([k, title, names, rate, help]) => (
        <section key={k} className="lab-sec">
          <header><b>{title}</b><Rate label="How often" v={R[rate]} set={v => set({ [rate]: v } as Partial<Recipe>)} help={help} /></header>
          <div className="lab-grid">
            {names.map((n, i) => i > 0 && <Pick key={n} job={{ kind: k, id: i }} name={n} help={CLIP_EFFECT_HELP[n]} w={R[k][i] ?? 0} onW={v => setW(k, i, v)} />)}
          </div>
        </section>
      ))}
    </>
  );
  const rhythm = (
    <>
      {keep ? (
        <section className="lab-sec">
          <header><b>Your cut</b></header>
          <p className="lab-p">The clips on your timeline stay where you put them. The lab joins them with transitions, adds effects and colour hits, and blends in whatever you placed on the layer above.</p>
          <Field label="Snap cuts to the beat" help="Cuts that sit within a third of a beat of the grid move onto it."><Toggle on={R.snap} onChange={v => set({ snap: v })} /></Field>
          <Field label="Find second pictures" help="Where the layer above is empty, the lab may bring in another of your clips to blend with."><Toggle on={R.secondFill} onChange={v => set({ secondFill: v })} /></Field>
        </section>
      ) : (
        <>
          <section className="lab-sec">
            <header><b>Shot length</b><span className="dim">beats per shot, by how loud the song is</span></header>
            {(['Quiet', 'Medium', 'Loud'] as const).map((n, i) => (
              <div key={n} className="lab-len">
                <span>{n}</span>
                <Seg options={BEAT_L} value={Math.max(0, BEATS.indexOf(R.len[i]))} onChange={v => set({ len: R.len.map((x, j) => (j === i ? BEATS[v] : x)) as [number, number, number] })} />
                <Dice beats={R.len[i]} />
              </div>
            ))}
            <Rate label="Variation" v={R.vary} set={v => set({ vary: v })} help="How often a shot runs half or double its length." />
          </section>
          <section className="lab-sec">
            <header><b>Flash-cut bursts</b><Rate label="How often" v={R.burst} set={v => set({ burst: v })} help="Share of loud bars that break into a burst of very short cuts." /></header>
            <div className="lab-len"><span>Each cut</span><Seg options={STEP_L} value={Math.max(0, STEPS.indexOf(R.burstStep))} onChange={v => set({ burstStep: STEPS[v] })} /><Dice beats={R.burstStep} total={4} alt={R.intercut} /></div>
            <Field label="Back and forth between two scenes" help="The burst ping-pongs between two shots that look unlike each other, each carrying on where it left off. Off: every cut is a new shot."><Toggle on={R.intercut} onChange={v => set({ intercut: v })} /></Field>
            <Rate label="Stutter" v={R.stutter} set={v => set({ stutter: v })} help="Share of loud shots that open by repeating their first quarter-beat three times." />
          </section>
        </>
      )}
      <section className="lab-sec">
        <header><b>Moshes</b></header>
        <Rate label="Hold" v={R.hold} set={v => set({ hold: v })} help="How long a mosh lasts, as a share of its shot. Low: a quick transition. Full: the picture stays torn until the next cut." />
        <div className="lab-hold"><i style={{ width: `${Math.max(6, R.hold * 100)}%` }} /></div>
        <Field label="Favour section changes" help="Where the song moves to a new section, the cut there always gets a transition."><Toggle on={R.accents} onChange={v => set({ accents: v })} /></Field>
      </section>
    </>
  );
  const T = R.title, setT = (p: Partial<Recipe['title']>) => set({ title: { ...T, ...p } });
  const titles = (
    <section className="lab-sec">
      <header><b>Titles</b></header>
      <p className="lab-p">Titles are laid in before the transitions, so a mosh tears the letters with the picture. Titles you add on the timeline (the Text button there) are always kept; this adds more.</p>
      <Field label="Text"><input className="lab-in" value={T.text} placeholder="Type a title" onChange={e => setT({ text: e.target.value })} /></Field>
      <Field label="Appears"><Seg options={['Never', 'On loud sections', 'Every few bars']} value={T.when} onChange={v => setT({ when: v })} /></Field>
      {T.when === 2 && <Field label="Every"><Num value={T.every} min={1} max={32} step={1} int unit="bars" onChange={v => setT({ every: Math.max(1, Math.round(v)) })} /></Field>}
      <Field label="Stays for"><Num value={T.beats} min={1} max={32} step={1} int unit="beats" onChange={v => setT({ beats: Math.max(1, Math.round(v)) })} /></Field>
      <Field label="Typeface"><select className="lab-in" value={T.face} onChange={e => setT({ face: +e.target.value })}>{FACES.map((f, i) => <option key={f} value={i}>{f}</option>)}</select></Field>
      <Field label="Weight"><Seg options={['Regular', 'Italic', 'Bold', 'Black']} value={T.style} onChange={v => setT({ style: v })} /></Field>
      <Field label="Size"><Num value={pct(T.size)} min={2} max={40} step={0.5} unit="% of height" onChange={v => setT({ size: v / 100 })} /></Field>
      <Field label="Height in frame"><Num value={pct(T.y)} min={5} max={95} step={1} int unit="%" onChange={v => setT({ y: v / 100 })} /></Field>
    </section>
  );
  const K = R.look, setK = (p: Partial<Recipe['look']>) => set({ look: { ...K, ...p } });
  const lk = (label: string, key: Exclude<keyof Recipe['look'], 'cutout'>, min: number, max: number, help: string) =>
    <Field label={label} help={help}><Num value={pct(K[key])} min={pct(min)} max={pct(max)} step={1} int unit="%" def={pct(BLANK.look[key])} onChange={v => setK({ [key]: v / 100 } as Partial<Recipe['look']>)} /></Field>;
  const look = (
    <>
      <section className="lab-sec">
        <header><b>Colour</b></header>
        {lk('Warmth', 'warmth', -0.6, 0.6, 'Cooler or warmer overall.')}
        {lk('Saturation', 'saturation', 0, 2, 'Zero is black and white.')}
        {lk('Contrast', 'contrast', 0.6, 1.6, 'How hard the grade is.')}
      </section>
      <section className="lab-sec">
        <header><b>Light</b></header>
        {lk('Glow', 'glow', 0, 0.6, 'Bloom on the bright parts, pulsing a little on the kick.')}
        {lk('Light leaks', 'leak', 0, 1, 'Coloured leaks and lamp glints over the picture.')}
        {lk('Camera move', 'punch', 0, 2, 'How much the camera breathes with the music, floats, and settles into each cut.')}
        {lk('Colour split', 'split', 0, 2, 'Red/blue separation on kicks and cuts.')}
      </section>
      <section className="lab-sec">
        <header><b>Texture</b></header>
        {lk('Tape', 'tape', 0, 1, 'VHS wobble, bleed and noise.')}
        {lk('Grain', 'grain', 0, 0.3, 'Film grain.')}
        {lk('Vignette', 'vignette', 0, 0.8, 'Darkened corners.')}
        <Field label="Shadow effect edge" help="How the Shadow subject effect styles the edge of the person."><select className="lab-in" value={K.cutout} onChange={e => setK({ cutout: +e.target.value })}><option value={-1}>Paper shadow</option>{CUTOUT_STYLES.map((s, i) => <option key={s} value={i}>{s}</option>)}</select></Field>
      </section>
    </>
  );

  return createPortal(
    <div className="lab" tabIndex={-1} ref={el => el?.focus()} onKeyDown={e => {
      const typing = (e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'SELECT';
      if (e.key === 'Escape' && !busy) { e.stopPropagation(); onClose(); }
      else if (e.key === ' ' && !typing) { e.preventDefault(); e.stopPropagation(); setPlaying(p => !p); }
      else e.stopPropagation();
    }}>
      <div className="lab-top">
        <Icon n="sparkle" /><b className="lab-title">Style Lab</b>
        <div className="lab-seg" title="Auto cut: the lab cuts your footage to the song. Keep my cut: your timeline stays as you cut it, and the lab dresses it."><Seg options={['Auto cut', 'Keep my cut']} value={keep ? 1 : 0} onChange={v => { if (v === 1 && !hasCut) { setNote({ ok: false, text: 'Keep my cut needs clips on the first video layer. Close the lab, cut your clips together on the timeline, then come back.' }); return; } set({ cut: v ? 'keep' : 'auto' }); }} /></div>
        {!keep && <div className="lab-seg" title="What the preview is cut from. Apply always uses the footage in your project."><Seg options={['Sample clips', 'My footage']} value={mode === 'mine' ? 1 : 0} onChange={v => { if (v === 1 && !poolN) { setNote({ ok: false, text: 'There is no footage in the project yet. Import some first.' }); return; } setMode(v ? 'mine' : 'stock'); }} /></div>}
        {ctx.current?.own
          ? <span className="lab-music mono dim" title="The preview plays the song in your project.">♪ {ctx.current.music.name}</span>
          : <select className="lab-in lab-track" value={track} title={`Sample music for the preview, from Free Music Archive (${TRACK_LICENCE}: free to use with credit to the artist). Apply always uses the song in your project.`} onChange={e => { localStorage.setItem('phosphene.lab.track', e.target.value); setTrack(e.target.value); }}>
              {LAB_TRACKS.map(t => <option key={t.key} value={t.key}>♪ {t.style} · {t.title} by {t.artist}</option>)}
            </select>}
        {!keep && mode !== 'mine' && <span className="lab-credit" title="The sample clips come from Mixkit under the Mixkit Stock Video Free License. The sample tracks are by 1000 Handz, CC BY 4.0, from Free Music Archive. They are only for previewing; your edit uses your own footage and song.">Clips: Mixkit{ctx.current?.own ? '' : ` · Music: 1000 Handz, ${TRACK_LICENCE}`}</span>}
        <div className="lab-top-r">
          <button className={`tool icon${playing ? ' on' : ''}`} title="Play or pause the preview (Space)" onClick={() => setPlaying(p => !p)}><Icon n={playing ? 'pause' : 'play'} /></button>
          <button className={`tool icon${sound ? ' on' : ''}`} title="Sound" onClick={() => setSound(s => !s)}><Icon n={sound ? 'audio' : 'mute'} /></button>
          <button className="tool" title="Same recipe, a different cut" onClick={() => set({ seed: R.seed + 1 })}><Icon n="loop" />Re-roll</button>
          <button className="tool icon" title="Close (Esc)" disabled={busy} onClick={onClose}><Icon n="close" /></button>
        </div>
      </div>
      <div className="lab-body">
        <aside className="lab-left">
          {mine.length > 0 && <><h4>Your recipes</h4><div className="lab-presets">{mine.map(m => (
            <div key={'m' + m.name} className={`lab-preset${R.name === m.name ? ' on' : ''}`} onClick={() => load(m)}>
              <Moving job={jobFor(m)} pri={1} /><span>{m.name}</span>
              <button className="lab-x" title="Delete this recipe" onClick={e => { e.stopPropagation(); const next = mine.filter(x => x.name !== m.name); if (saveMine(next)) setMine(next); }}><Icon n="close" size={10} /></button>
            </div>))}</div></>}
          <h4>Presets</h4>
          <div className="lab-presets">{PRESETS.map((m, i) => (
            <div key={m.name} className={`lab-preset${R.name === m.name ? ' on' : ''}`} onClick={() => load(m)}><Moving job={jobFor(m)} pri={i < 8 ? 2 : 0} /><span>{m.name}</span></div>))}</div>
        </aside>
        <main className="lab-mid">
          <div className="lab-view" ref={boxRef}><canvas ref={cvRef} />{!ready && <div className="lab-wait">{status || 'Starting the lab…'}</div>}</div>
          <div className="lab-legend"><span><i style={{ background: '#59c2c0' }} />mosh</span><span><i style={{ background: '#ff6ad5' }} />colour hit</span><span><i className="dot" />effect</span><span><i className="line" />blend</span><span><i style={{ background: '#e6b450' }} />title</span><em className={note && !note.ok ? 'bad' : ''}>{status || note?.text}</em></div>
          <CutMap rev={ready} />
        </main>
        <aside className="lab-right">
          <div className="lab-tabs">{TABS.map(t => <button key={t} className={t === tab ? 'on' : ''} onClick={() => setTab(t)}>{t}</button>)}</div>
          <div className="lab-scroll">{tab === 'Palette' ? palette : tab === 'Rhythm' ? rhythm : tab === 'Titles' ? titles : look}</div>
        </aside>
      </div>
      <div className="lab-foot">
        <input className="lab-in" style={{ width: 180, flex: 'none' }} value={R.name} placeholder="Recipe name" onChange={e => set({ name: e.target.value })} />
        <button className="btn" disabled={!R.name.trim()} onClick={save}>Save recipe</button>
        {project.doc.region && <label className="lab-chk"><Toggle on={R.regionOnly} onChange={v => set({ regionOnly: v })} />Only the marked region</label>}
        <span className="dim lab-foot-note">{keep ? 'Apply dresses the clips on your timeline and rebuilds the effects network.' : 'Apply replaces the timeline and the effects network.'} Undo brings back what you had.</span>
        <button className="btn ghost" disabled={busy} onClick={onClose}>Close</button>
        <button className="tool primary" disabled={busy || (!poolN && !(mode === 'stock' && ctx.current?.stock.length))} onClick={() => void apply()}><Icon n="cut" />{keep ? 'Apply to my cut' : 'Make the edit'}</button>
      </div>
    </div>,
    document.body,
  );
}
