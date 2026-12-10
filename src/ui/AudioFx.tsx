// Audio effects panel for one audio track: a visual EQ you drag, presets, cut filters, saturation, compressor with a
// live gain-reduction meter, tempo-synced delay, reverb and pan. Changes apply live while playing and in export.
import { useEffect, useRef, useState } from 'react';
import { engine, project, ui, useDoc, useTick } from './state';
import { Num, Seg, Toggle } from './Fields';
import { Icon } from './Icon';
import { PRESETS, eqResponse, withDefaults, type AudioFx, type BandType } from '../nerve/audiofx';

const BAND_COL = ['#e6b450', '#ff7a59', '#7bd88f', '#5ab0ff', '#c792ea', '#ff9cd6'];
const FMIN = 20, FMAX = 20000, DBR = 18;
const fx2x = (f: number, w: number) => (Math.log(f / FMIN) / Math.log(FMAX / FMIN)) * w;
const x2f = (x: number, w: number) => FMIN * Math.pow(FMAX / FMIN, Math.min(1, Math.max(0, x / w)));
const db2y = (db: number, h: number) => h / 2 - (db / DBR) * (h / 2 - 8);
const y2db = (y: number, h: number) => Math.max(-DBR, Math.min(DBR, ((h / 2 - y) / (h / 2 - 8)) * DBR));
const hz = (f: number) => (f >= 1000 ? `${(f / 1000).toFixed(f >= 10000 ? 0 : 1)}k` : `${Math.round(f)}`);

/** Edit this track's effects: one undo step per gesture, applied to the live sound straight away. */
function editFx(id: string, fn: (fx: AudioFx) => void, coalesce?: string) {
  project.tx(d => {
    const a = d.audio.find(q => q.id === id);
    if (!a) return;
    const fx = withDefaults(a.fx);
    fn(fx);
    a.fx = fx;
  }, coalesce);
  engine.audio.refreshFx(project.doc.audio, project.doc.settings.bpm);
}

export function AudioFxPanel({ id }: { id: string }) {
  const doc = useDoc();
  useTick(100);
  const a = doc.audio.find(q => q.id === id);
  const [band, setBand] = useState(0);
  if (!a) return <div className="empty">This audio track no longer exists.</div>;
  const fx = withDefaults(a.fx);
  const set = (fn: (f: AudioFx) => void, k?: string) => editFx(id, fn, k ? `afx:${id}:${k}` : undefined);
  const commit = () => project.commit();
  const red = engine.audio.chains.get(id)?.reduction() ?? 0;
  const row = (label: string, ctl: React.ReactNode, help?: string) => <div className="row" title={help}><span className="lbl">{label}</span><div className="ctl">{ctl}</div><div className="acts" /></div>;
  const section = (title: string, on: boolean, toggle: (v: boolean) => void, body: React.ReactNode) => (
    <>
      <div className="sect-head open afx-head"><Toggle on={on} onChange={v => { toggle(v); commit(); }} /><span>{title}</span></div>
      {on && <div className="sect-body">{body}</div>}
    </>
  );
  const b = fx.eq.bands[band] ?? fx.eq.bands[0];
  return (
    <>
      <div className="insp-head">
        <i className="cat" style={{ background: '#6cc08b' }} />
        <span className="insp-name" style={{ display: 'flex', alignItems: 'center' }}>{a.name}</span>
        <span className="insp-type">Audio effects</span>
      </div>
      <div className="afx-bar">
        <Toggle on={fx.on} onChange={v => { set(f => { f.on = v; }); commit(); }} /><span className="dim">{fx.on ? 'Effects on' : 'Bypassed'}</span>
        <select className="sel" style={{ marginLeft: 'auto' }} value="" onChange={e => { const p = PRESETS[e.target.value]; if (p) { set(f => Object.assign(f, p(f))); commit(); ui.set({ status: `${a.name}: ${e.target.value}` }); } }}>
          <option value="">Preset…</option>{Object.keys(PRESETS).map(k => <option key={k}>{k}</option>)}
        </select>
      </div>
      <EqGraph fx={fx} sel={band} onSel={setBand} onEdit={(fn, k) => set(fn, k)} onCommit={commit} />
      <div className="insp">
        {section('EQ', fx.eq.on, v => set(f => { f.eq.on = v; }), <>
          <div className="afx-bands">{fx.eq.bands.map((q, i) => <button key={i} className={`afx-band${i === band ? ' on' : ''}`} style={{ borderColor: BAND_COL[i] }} onClick={() => setBand(i)}>{hz(q.freq)}<span>{q.gain > 0 ? '+' : ''}{q.gain.toFixed(1)}</span></button>)}</div>
          {row('Shape', <Seg options={['Low shelf', 'Peak', 'High shelf']} value={['lowshelf', 'peaking', 'highshelf'].indexOf(b.type)} onChange={v => { set(f => { f.eq.bands[band].type = (['lowshelf', 'peaking', 'highshelf'] as BandType[])[v]; }); commit(); }} />)}
          {row('Frequency', <Num value={b.freq} min={20} max={20000} step={1} unit="Hz" def={b.freq} onChange={v => set(f => { f.eq.bands[band].freq = v; }, 'f' + band)} onCommit={commit} />)}
          {row('Gain', <Num value={b.gain} min={-18} max={18} step={0.1} unit="dB" def={0} onChange={v => set(f => { f.eq.bands[band].gain = v; }, 'g' + band)} onCommit={commit} />)}
          {row('Width (Q)', <Num value={b.q} min={0.1} max={12} step={0.01} def={1} onChange={v => set(f => { f.eq.bands[band].q = v; }, 'q' + band)} onCommit={commit} />, 'Higher is a narrower band. Scroll over a dot on the graph to change it.')}
        </>)}
        {section('Low cut', fx.lowcut.on, v => set(f => { f.lowcut.on = v; }), row('Below', <Num value={fx.lowcut.freq} min={20} max={2000} step={1} unit="Hz" def={30} onChange={v => set(f => { f.lowcut.freq = v; }, 'lc')} onCommit={commit} />))}
        {section('High cut', fx.highcut.on, v => set(f => { f.highcut.on = v; }), row('Above', <Num value={fx.highcut.freq} min={200} max={20000} step={1} unit="Hz" def={18000} onChange={v => set(f => { f.highcut.freq = v; }, 'hc')} onCommit={commit} />))}
        {section('Saturation', fx.drive.on, v => set(f => { f.drive.on = v; }), <>
          {row('Drive', <Num value={fx.drive.amount} min={0} max={1} step={0.01} def={0.3} onChange={v => set(f => { f.drive.amount = v; }, 'da')} onCommit={commit} />)}
          {row('Mix', <Num value={fx.drive.mix} min={0} max={1} step={0.01} def={0.5} onChange={v => set(f => { f.drive.mix = v; }, 'dm')} onCommit={commit} />)}
        </>)}
        {section('Compressor', fx.comp.on, v => set(f => { f.comp.on = v; }), <>
          <div className="afx-meter" title="Gain reduction right now"><span>Reduction</span><i><b style={{ width: `${Math.min(100, (-red / 24) * 100)}%` }} /></i><em>{red.toFixed(1)} dB</em></div>
          {row('Threshold', <Num value={fx.comp.threshold} min={-60} max={0} step={0.5} unit="dB" def={-18} onChange={v => set(f => { f.comp.threshold = v; }, 'ct')} onCommit={commit} />)}
          {row('Ratio', <Num value={fx.comp.ratio} min={1} max={20} step={0.1} def={4} onChange={v => set(f => { f.comp.ratio = v; }, 'cr')} onCommit={commit} />)}
          {row('Attack', <Num value={fx.comp.attack * 1000} min={0} max={500} step={0.5} unit="ms" def={10} onChange={v => set(f => { f.comp.attack = v / 1000; }, 'ca')} onCommit={commit} />)}
          {row('Release', <Num value={fx.comp.release * 1000} min={10} max={1500} step={1} unit="ms" def={200} onChange={v => set(f => { f.comp.release = v / 1000; }, 'cl')} onCommit={commit} />)}
          {row('Makeup', <Num value={fx.comp.makeup} min={0} max={24} step={0.1} unit="dB" def={3} onChange={v => set(f => { f.comp.makeup = v; }, 'cm')} onCommit={commit} />)}
        </>)}
        {section('Delay', fx.delay.on, v => set(f => { f.delay.on = v; }), <>
          {row('Time', <Seg options={['1/8', '1/4', '3/8', '1/2', '1']} value={[0.5, 1, 1.5, 2, 4].indexOf(fx.delay.beats * 2) >= 0 ? [0.5, 1, 1.5, 2, 4].indexOf(fx.delay.beats * 2) : 2} onChange={v => { set(f => { f.delay.beats = [0.25, 0.5, 0.75, 1, 2][v]; }); commit(); }} />, 'In beats of the project tempo: 1/8 note to a whole bar of 2 beats.')}
          {row('Feedback', <Num value={fx.delay.feedback} min={0} max={0.92} step={0.01} def={0.35} onChange={v => set(f => { f.delay.feedback = v; }, 'fb')} onCommit={commit} />)}
          {row('Tone', <Num value={fx.delay.tone} min={300} max={16000} step={10} unit="Hz" def={4000} onChange={v => set(f => { f.delay.tone = v; }, 'dt')} onCommit={commit} />, 'Echoes get darker each repeat above this frequency.')}
          {row('Mix', <Num value={fx.delay.mix} min={0} max={1} step={0.01} def={0.25} onChange={v => set(f => { f.delay.mix = v; }, 'dx')} onCommit={commit} />)}
        </>)}
        {section('Reverb', fx.reverb.on, v => set(f => { f.reverb.on = v; }), <>
          {row('Size', <Num value={fx.reverb.size} min={0} max={1} step={0.01} def={0.5} onChange={v => set(f => { f.reverb.size = v; }, 'rs')} onCommit={commit} />)}
          {row('Decay', <Num value={fx.reverb.decay} min={0.2} max={8} step={0.05} unit="s" def={2.2} onChange={v => set(f => { f.reverb.decay = v; }, 'rd')} onCommit={commit} />)}
          {row('Mix', <Num value={fx.reverb.mix} min={0} max={1} step={0.01} def={0.2} onChange={v => set(f => { f.reverb.mix = v; }, 'rx')} onCommit={commit} />)}
        </>)}
        <div className="sect-head open afx-head" style={{ pointerEvents: 'none' }}><span>Output</span></div>
        <div className="sect-body">
          {row('Pan', <Num value={fx.pan} min={-1} max={1} step={0.01} def={0} onChange={v => set(f => { f.pan = v; }, 'pan')} onCommit={commit} />, '-1 is hard left, 1 hard right.')}
          {row('Gain', <Num value={a.gain} min={0} max={2} step={0.01} def={1} onChange={v => { project.tx(d => { const q = d.audio.find(x => x.id === id); if (q) q.gain = v; }, `again:${id}`); if (engine.playing) { engine.pause(); engine.play(); } }} onCommit={commit} />)}
        </div>
        <div className="group-actions"><button className="btn sm ghost" onClick={() => { set(f => Object.assign(f, PRESETS.Flat(f))); commit(); }}><Icon n="reset" size={10} />Reset all</button></div>
      </div>
    </>
  );
}

/** The EQ curve over a log frequency axis. Drag a dot to move its band; scroll over it to change its width. */
function EqGraph({ fx, sel, onSel, onEdit, onCommit }: { fx: AudioFx; sel: number; onSel(i: number): void; onEdit(fn: (f: AudioFx) => void, key: string): void; onCommit(): void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drag = useRef<number | null>(null);
  useEffect(() => {
    const cv = ref.current!, c = cv.getContext('2d')!;
    const dpr = devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = '#0d0d0f'; c.fillRect(0, 0, w, h);
    c.font = '9px "Fragment Mono", monospace'; c.fillStyle = '#4a4a52';
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) { const x = Math.round(fx2x(f, w)) + 0.5; c.fillStyle = 'rgba(255,255,255,0.05)'; c.fillRect(x, 0, 1, h); c.fillStyle = '#4a4a52'; c.fillText(hz(f), x + 3, h - 4); }
    for (const db of [-12, -6, 0, 6, 12]) { const y = Math.round(db2y(db, h)) + 0.5; c.fillStyle = db === 0 ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.05)'; c.fillRect(0, y, w, 1); if (db) { c.fillStyle = '#4a4a52'; c.fillText(`${db > 0 ? '+' : ''}${db}`, 3, y - 2); } }
    const n = Math.max(64, Math.floor(w)), freqs = new Float32Array(n);
    for (let i = 0; i < n; i++) freqs[i] = x2f((i / (n - 1)) * w, w);
    const db = eqResponse(fx, freqs);
    c.beginPath();
    for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * w, y = db2y(Math.max(-DBR - 4, db[i]), h); i ? c.lineTo(x, y) : c.moveTo(x, y); }
    c.lineTo(w, h / 2); c.lineTo(0, h / 2); c.closePath();
    const g = c.createLinearGradient(0, 0, 0, h); g.addColorStop(0, 'rgba(108,192,139,0.28)'); g.addColorStop(0.5, 'rgba(108,192,139,0.06)'); g.addColorStop(1, 'rgba(108,192,139,0.28)');
    c.fillStyle = fx.on ? g : 'rgba(255,255,255,0.03)'; c.fill();
    c.beginPath();
    for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * w, y = db2y(Math.max(-DBR - 4, db[i]), h); i ? c.lineTo(x, y) : c.moveTo(x, y); }
    c.strokeStyle = fx.on ? '#7bd88f' : '#55555d'; c.lineWidth = 1.6; c.stroke();
    fx.eq.bands.forEach((b, i) => {
      const x = fx2x(b.freq, w), y = db2y(b.gain, h);
      c.beginPath(); c.arc(x, y, i === sel ? 7 : 5.5, 0, Math.PI * 2);
      c.fillStyle = fx.eq.on ? BAND_COL[i] : '#55555d'; c.fill();
      c.strokeStyle = i === sel ? '#fff' : 'rgba(0,0,0,0.8)'; c.lineWidth = i === sel ? 2 : 1; c.stroke();
    });
  });
  const at = (e: React.PointerEvent | React.WheelEvent) => { const r = ref.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height }; };
  const nearest = (x: number, y: number, w: number, h: number) => {
    let best = -1, bd = 1e9;
    fx.eq.bands.forEach((b, i) => { const d = Math.hypot(fx2x(b.freq, w) - x, db2y(b.gain, h) - y); if (d < bd) { bd = d; best = i; } });
    return bd < 18 ? best : -1;
  };
  return (
    <div className="afx-graph">
      <canvas ref={ref}
        onPointerDown={e => { const p = at(e), i = nearest(p.x, p.y, p.w, p.h); if (i < 0) return; e.currentTarget.setPointerCapture(e.pointerId); drag.current = i; onSel(i); project.commit(); }}
        onPointerMove={e => { const i = drag.current; if (i === null) return; const p = at(e); onEdit(f => { const b = f.eq.bands[i]; b.freq = Math.round(x2f(p.x, p.w)); b.gain = +y2db(p.y, p.h).toFixed(1); f.eq.on = true; }, 'drag' + i); }}
        onPointerUp={() => { drag.current = null; onCommit(); }}
        onDoubleClick={e => { const p = at(e as any), i = nearest(p.x, p.y, p.w, p.h); if (i >= 0) { onEdit(f => { f.eq.bands[i].gain = 0; }, 'zero' + i); onCommit(); } }}
        onWheel={e => { const p = at(e), i = nearest(p.x, p.y, p.w, p.h); if (i < 0) return; onSel(i); onEdit(f => { const b = f.eq.bands[i]; b.q = +Math.min(12, Math.max(0.1, b.q * Math.exp(-e.deltaY * 0.004))).toFixed(2); }, 'q' + i); }} />
      <div className="afx-hint">Drag a dot to move a band · scroll on it for width · double-click to flatten</div>
    </div>
  );
}
