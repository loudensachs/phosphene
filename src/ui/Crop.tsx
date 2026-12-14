// Output crop editor: drawn over the Viewer. Outside the crop is darkened all the time so the picture reads as it will
// export; with Crop switched on there are handles, a rule-of-thirds grid and aspect presets.
import { useEffect, useState } from 'react';
import { project, useDoc } from './state';
import { activeCrop, clampCrop, cropForAspect, cropPixels, MIN_CROP, type CropRect } from '../nerve/crop';

type Rect = { x: number; y: number; w: number; h: number };
type Kind = 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

const PRESETS: [string, number | null][] = [['Free', null], ['16:9', 16 / 9], ['9:16', 9 / 16], ['1:1', 1], ['4:5', 4 / 5], ['4:3', 4 / 3], ['2.39:1', 2.39]];
const CURSOR: Record<Kind, string> = { move: 'move', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', ne: 'nesw-resize', sw: 'nesw-resize', nw: 'nwse-resize', se: 'nwse-resize' };

const setCrop = (c: CropRect | null) => project.tx(d => {
  if (c) d.settings.crop = { x: +c.x.toFixed(5), y: +c.y.toFixed(5), w: +c.w.toFixed(5), h: +c.h.toFixed(5) };
  else delete d.settings.crop;
}, 'crop');

export function CropOverlay({ rect, edit, onDone }: { rect: Rect; edit: boolean; onDone(): void }) {
  const doc = useDoc();
  const s = doc.settings, out = s.stretchOutput ?? s;
  const [preset, setPreset] = useState(0);
  const crop = activeCrop(s) ?? (edit ? { x: 0, y: 0, w: 1, h: 1 } : null);

  useEffect(() => {
    if (!edit) return;
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') return;
      if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); onDone(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [edit, onDone]);

  if (!crop) return null;
  const px = cropPixels(crop, out.width, out.height);
  // pixel aspect → aspect of the 0..1 rectangle (w / h)
  const lockAspect = PRESETS[preset][1];
  const L = rect.x + crop.x * rect.w, T = rect.y + crop.y * rect.h, Wd = crop.w * rect.w, Ht = crop.h * rect.h;

  const drag = (kind: Kind) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const el = e.currentTarget; el.setPointerCapture(e.pointerId); project.commit();
    const c0 = { ...crop }, x0 = e.clientX, y0 = e.clientY;
    const mv = (ev: PointerEvent) => {
      const dx = (ev.clientX - x0) / rect.w, dy = (ev.clientY - y0) / rect.h;
      if (kind === 'move') { setCrop(clampCrop({ ...c0, x: c0.x + dx, y: c0.y + dy })); return; }
      let l = c0.x, t = c0.y, r = c0.x + c0.w, b = c0.y + c0.h;
      if (kind.includes('w')) l = Math.min(r - MIN_CROP, Math.max(0, l + dx));
      if (kind.includes('e')) r = Math.max(l + MIN_CROP, Math.min(1, r + dx));
      if (kind.includes('n')) t = Math.min(b - MIN_CROP, Math.max(0, t + dy));
      if (kind.includes('s')) b = Math.max(t + MIN_CROP, Math.min(1, b + dy));
      // a locked aspect (or Shift on a corner) keeps the shape: width leads, height follows, from the opposite corner
      const A = lockAspect ?? (ev.shiftKey && kind.length === 2 ? (c0.w * out.width) / (c0.h * out.height) : null);
      if (A && kind.length === 2) {
        const k = (A * out.height) / out.width;   // normalized w / h
        let w = r - l, h = w / k;
        const maxH = kind.includes('n') ? b : 1 - t;
        if (h > maxH) { h = maxH; w = h * k; }
        if (kind.includes('w')) l = r - w; else r = l + w;
        if (kind.includes('n')) t = b - h; else b = t + h;
      }
      setCrop(clampCrop({ x: l, y: t, w: r - l, h: b - t }));
    };
    const up = () => { el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); project.commit(); };
    el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up);
  };

  const pick = (i: number) => {
    setPreset(i);
    const a = PRESETS[i][1];
    if (a) { setCrop(cropForAspect(a, out.width, out.height)); project.commit(); }
  };
  const handles: [Kind, number, number][] = [['nw', 0, 0], ['ne', 1, 0], ['sw', 0, 1], ['se', 1, 1]];
  if (!lockAspect) handles.push(['n', 0.5, 0], ['s', 0.5, 1], ['w', 0, 0.5], ['e', 1, 0.5]);

  return (
    <>
      <svg className="crop-shade" style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}>
        <path fillRule="evenodd" fill={edit ? 'rgba(6,6,8,0.62)' : 'rgba(6,6,8,0.86)'}
          d={`M0 0H${rect.w}V${rect.h}H0Z M${L - rect.x} ${T - rect.y}h${Wd}v${Ht}h${-Wd}Z`} />
        <rect x={L - rect.x + 0.5} y={T - rect.y + 0.5} width={Math.max(0, Wd - 1)} height={Math.max(0, Ht - 1)} fill="none"
          stroke={edit ? '#e6b450' : 'rgba(230,180,80,0.45)'} strokeWidth={1} />
        {edit && [1, 2].map(i => <g key={i} stroke="rgba(255,255,255,0.22)" strokeWidth={1}>
          <line x1={L - rect.x + (Wd * i) / 3} y1={T - rect.y} x2={L - rect.x + (Wd * i) / 3} y2={T - rect.y + Ht} />
          <line x1={L - rect.x} y1={T - rect.y + (Ht * i) / 3} x2={L - rect.x + Wd} y2={T - rect.y + (Ht * i) / 3} />
        </g>)}
      </svg>
      {edit && <>
        <div className="crop-move" style={{ left: L, top: T, width: Wd, height: Ht }} onPointerDown={drag('move')}
          title="Drag to move the crop · drag the handles to resize · Shift on a corner keeps the shape · Enter or Esc when done">
          <span className="crop-label">{px.w} × {px.h}</span>
        </div>
        {handles.map(([k, fx, fy]) => <div key={k} className={`crop-h crop-h-${k.length === 2 ? 'c' : 'e'}`} style={{ left: L + fx * Wd, top: T + fy * Ht, cursor: CURSOR[k] }} onPointerDown={drag(k)} />)}
        <div className="crop-bar" onPointerDown={e => e.stopPropagation()}>
          <span className="dim">Crop</span>
          {PRESETS.map(([n], i) => <button key={n} className={`btn sm${i === preset ? ' on' : ''}`} onClick={() => pick(i)}>{n}</button>)}
          <span className="crop-sep" />
          <button className="btn sm" title="Remove the crop and use the whole frame" onClick={() => { setPreset(0); setCrop(null); project.commit(); }}>Reset</button>
          <button className="btn sm on" onClick={onDone}>Done</button>
        </div>
      </>}
    </>
  );
}
