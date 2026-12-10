// Auto Edit dialog: a few big choices (style, pace, how much happens), then one button. Re-roll keeps the choices
// and draws a different cut.
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { project } from './state';
import { Seg, Toggle } from './Fields';
import { Icon } from './Icon';
import { autoEdit, DEFAULT_OPTIONS, footagePool, lanes, STYLES, type EditOptions } from './autoedit';
import { autoFrame } from './reframe';
import { CUTOUT_STYLES, DEFAULT_CUTOUT_STYLE } from '../nerve/ops/cutout';

let saved: EditOptions = { ...DEFAULT_OPTIONS };
const fmtDur = (x: number) => (x >= 60 ? `${Math.floor(x / 60)}:${String(Math.round(x % 60)).padStart(2, '0')}` : `${Math.round(x)} s`);

export function AutoEditDialog({ onClose }: { onClose(): void }) {
  const [o, setO] = useState<EditOptions>(saved);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const set = (p: Partial<EditOptions>) => { const n = { ...o, ...p }; saved = n; setO(n); };
  const [name, setName] = useState('');
  const [library, setLibrary] = useState<Record<string,EditOptions>>(() => {
    try { return JSON.parse(localStorage.getItem('phosphene.editMixes.v1') || '{}') ?? {}; }
    catch { return {}; }
  });
  const save = () => {
    const key = name.trim();
    if (!key || (Object.hasOwn(library,key) && !window.confirm('Replace this saved mix?'))) return;
    const next = {...library,[key]:o};
    try {
      localStorage.setItem('phosphene.editMixes.v1',JSON.stringify(next));
      setLibrary(next); setName('');
    } catch { setMsg({ok:false,text:'Could not save this mix on this device.'}); }
  };
  const select = (label:string,value:string,change:(v:string)=>void,inherit=false) =>
    <select aria-label={label} value={value} onChange={e=>change(e.target.value)}>
      {inherit && <option value="">Use mix</option>}
      {STYLES.map(x=><option key={x}>{x}</option>)}
    </select>;
  const total = 100 + o.layers.reduce((sum,x)=>sum+x.weight,0);
  const share = (w:number) => <output>{Math.round(100*w/total)}%</output>;
  const slider = (label:string,key:'density'|'duration'|'punch'|'split'|'glow'|'tape'|'warmth'|'saturation',min=0,max=2) =>
    row(label,<><input aria-label={label} type="range" min={min} max={max} step={0.05} value={o[key]} onChange={e=>set({[key]:Number(e.target.value)})}/>
      <output>{Math.round(o[key]*100)}%</output></>);
  const pool = footagePool(project.doc), region = project.doc.region;
  const go = async (reroll: boolean) => {
    const opts = reroll ? { ...o, seed: o.seed + 1 } : o;
    if (reroll) set({ seed: opts.seed });
    setBusy(true); setMsg(null);
    try {
      const r = await autoEdit(opts, setStage);
      setMsg(r);
      // a narrow project needs the subjects found so the crop can follow them
      const s = project.doc.settings;
      if (r.ok && s.width / s.height < 1.3) { setStage('Finding the subject in each clip for the vertical crop…'); await autoFrame(); }
    } catch (e: any) { setMsg({ ok: false, text: String(e.message ?? e) }); }
    setBusy(false); setStage('');
  };
  const row = (label: string, ctl: React.ReactNode, help?: string) => (
    <div className="row" style={{ gridTemplateColumns: '120px 1fr', paddingRight: 14 }} title={help}><span className="lbl">{label}</span><div className="ctl">{ctl}</div></div>
  );
  return createPortal(
    <div style={{ position: 'fixed', inset: 0, zIndex: 60, background: 'rgba(4,4,6,0.6)', display: 'grid', placeItems: 'center' }} onPointerDown={e => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="pop edit-mix" style={{ position: 'static', width: 'min(550px, 96vw)', maxHeight: '92vh', overflowY: 'auto' }}>
        <div className="pane-tabs" style={{ height: 34, alignItems: 'center', padding: '0 12px', gap: 8 }}>
          <Icon n="cut" /><b style={{ fontSize: 12.5 }}>Auto Edit</b>
          <span className="mono dim" style={{ marginLeft: 'auto' }}>{pool.length ? `${pool.length} video${pool.length === 1 ? '' : 's'} · ${fmtDur(pool.reduce((a, p) => a + p.dur, 0))}` : 'no footage yet'}</span>
        </div>
        <div className="dim" style={{ padding: '10px 14px 4px', fontSize: 11, lineHeight: 1.5 }}>
          Cut footage to the song. Mix styles by weight, then choose which parts to borrow from a specific preset.
        </div>
        <fieldset disabled={busy} style={{border:0,margin:0,padding:0,opacity:busy?.45:1}}>
          {row('Saved mixes',<><select aria-label="Load saved mix" value="" onChange={e=>{
            const key=e.target.value;
            if(key){set({cutoutMode:undefined,...library[key],regionOnly:o.regionOnly});setName(key);}
          }}><option value="">Load a mix…</option>{Object.keys(library).map(k=><option key={k}>{k}</option>)}</select>
          <button className="btn" onClick={()=>{set({cutoutMode:undefined,...DEFAULT_OPTIONS,regionOnly:o.regionOnly});setName('');}}>Reset</button></>)}
          {row('Base style',<>{select('Base style',o.style,style=>set({style}))}{share(100)}</>)}
          {o.layers.map((layer,i)=>{
            const patch=(p:Partial<typeof layer>)=>set({layers:o.layers.map((x,j)=>i===j?{...x,...p}:x)});
            return <div key={i}>{row('Style '+(i+2),<>
              {select('Style '+(i+2),layer.style,style=>patch({style}))}
              <input aria-label={'Weight '+(i+2)} type="range" min="0" max="300" value={layer.weight} onChange={e=>patch({weight:Number(e.target.value)})}/>
              {share(layer.weight)}
              <button className="btn" aria-label="Remove style" onClick={()=>set({layers:o.layers.filter((_,j)=>j!==i)})}>×</button>
            </>)}</div>;
          })}
          {row('',<button className="btn" onClick={()=>set({layers:[...o.layers,{style:STYLES.find(x=>x!==o.style&&!o.layers.some(y=>y.style===x))||'Clean',weight:100}]})}>+ Mix another style</button>)}
          <details><summary>Choose styles separately</summary>
            {(Object.keys(lanes) as (keyof typeof lanes)[]).map(k=><div key={k}>{row(lanes[k],select(lanes[k],o.overrides[k]||'',v=>set({overrides:{...o.overrides,[k]:v||undefined}}),true))}</div>)}
          </details>
          {row('Pace', <Seg options={['Slow', 'Medium', 'Fast']} value={o.pace} onChange={v => set({ pace: v })} />, 'How long shots last. Loud parts of the song always cut faster than quiet ones.')}
          {row('Effects', <Seg options={['Light', 'Medium', 'Heavy', 'Off']} value={o.effects} onChange={v => set({ effects: v })} />, 'How many clips get an effect on the subject: twins, echoes, trails, duplicates, background melts.')}
          {row('Transitions', <Seg options={['Few', 'Some', 'Most', 'Off']} value={o.transitions} onChange={v => set({ transitions: v })} />, 'How many cuts become datamosh transitions instead of straight cuts.')}
          {row('Blends', <><Toggle on={o.blends} onChange={v => set({ blends: v })} /><span className="dim">Mix in a second clip on some longer shots</span></>)}
          <details><summary>Timing and overlays</summary>
            {row('Section accents',<Toggle on={o.accents} onChange={accents=>set({accents})}/>,'Prioritize transitions at song section changes.')}
            {slider('Mosh duration','duration',.25,2)}
            {o.blends && slider('Overlay rate','density',0,3)}
            {slider('Beat zoom','punch')}
          </details>
          <details><summary>Colour and texture</summary>
            {row('Cutout style', <select aria-label="Cutout style" value={o.cutoutMode ?? ''} onChange={e=>set({cutoutMode:e.target.value === '' ? undefined : Number(e.target.value)})}>
              <option value="">Follow preset</option><option value={-1}>Original paper</option>
              {CUTOUT_STYLES.map((style,index)=><option key={style} value={index}>{style}</option>)}
            </select>, `Controls the Shadow clip effect. Glitch defaults to ${CUTOUT_STYLES[DEFAULT_CUTOUT_STYLE]}.`)}
            {slider('Warmth offset','warmth',-.6,.6)}
            {slider('Saturation','saturation')}
            {slider('Bloom','glow')}
            {slider('Tape','tape')}
            {slider('RGB split','split')}
          </details>
          {row('Save locally',<><input type="text" placeholder="Mix name" aria-label="Mix name" value={name} onChange={e=>setName(e.target.value)}/><button className="btn" disabled={!name.trim()} onClick={save}>Save mix</button></>)}
          {region && row('Range', <><Toggle on={o.regionOnly} onChange={v => set({ regionOnly: v })} /><span className="dim">Only the marked region</span></>)}
        </fieldset>
        <div className="dim" style={{ padding: '2px 14px 8px', fontSize: 10.5 }}>Replaces the timeline and the effects network. ⌘Z brings back what you had.</div>
        {(stage || msg) && <div style={{ padding: '8px 14px', borderTop: '1px solid #1c1c1f', fontSize: 11, color: msg && !msg.ok ? 'var(--err)' : undefined }}>{stage || msg?.text}</div>}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', padding: '10px 12px', borderTop: '1px solid #1c1c1f' }}>
          <button className="btn ghost" disabled={busy} onClick={onClose}>Close</button>
          {msg?.ok && <button className="btn" disabled={busy} onClick={() => void go(true)} title="Same settings, a different cut">Re-roll</button>}
          <button className="tool primary" disabled={busy || pool.length < 1} onClick={() => void go(false)}><Icon n="cut" />{msg?.ok ? 'Edit again' : 'Make the edit'}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
