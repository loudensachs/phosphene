import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { engine, project } from './state';
import { footagePool } from './autoedit';
import { autoFrame } from './reframe';

export function ResolutionDialog({ onClose }: { onClose: () => void }) {
  const settings = project.doc.settings;
  const output = settings.stretchOutput ?? settings;
  const max = engine.gpu?.device.limits.maxTextureDimension2D ?? 8192;
  const [renderWidth, setRenderWidth] = useState(String(settings.width));
  const [renderHeight, setRenderHeight] = useState(String(settings.height));
  const [outputWidth, setOutputWidth] = useState(String(output.width));
  const [outputHeight, setOutputHeight] = useState(String(output.height));
  const [stretch, setStretch] = useState(!!settings.stretchOutput);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);

  const valid = (value: string) => {
    const n = Number(value);
    return Number.isInteger(n) && n >= 16 && n <= max && n % 2 === 0;
  };
  const canApply = valid(renderWidth) && valid(renderHeight)
    && (!stretch || (valid(outputWidth) && valid(outputHeight)));
  const dimension = (label: string, value: string, set: (value: string) => void) =>
    <input className="sel" aria-label={label} type="number" min={16} max={max} step={2}
      value={value} onChange={e => set(e.target.value)} required />;

  return createPortal(
    <dialog ref={dialog} className="pop resolution-dialog" aria-labelledby="resolution-title"
      onCancel={e => { e.preventDefault(); onClose(); }} onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <form onSubmit={e => {
        e.preventDefault();
        if (!canApply) return;
        const width = Number(renderWidth), height = Number(renderHeight);
        const changed = width !== settings.width || height !== settings.height;
        project.tx(d => {
          d.settings.width = width;
          d.settings.height = height;
          if (stretch) d.settings.stretchOutput = { width: Number(outputWidth), height: Number(outputHeight) };
          else delete d.settings.stretchOutput;
        });
        onClose();
        if (changed && width / height < 1.3 && footagePool(project.doc).some(p => !project.doc.focus?.[p.path])) void autoFrame();
      }}>
        <div className="pane-tabs"><h2 id="resolution-title">Advanced resolution</h2></div>
        <div className="resolution-fields">
          <span>Render size</span>
          {dimension('Render width', renderWidth, setRenderWidth)}<span aria-hidden>×</span>
          {dimension('Render height', renderHeight, setRenderHeight)}
          <label className="resolution-stretch"><input type="checkbox" checked={stretch} onChange={e => {
            if (e.target.checked && !settings.stretchOutput) {
              setOutputWidth(renderWidth);
              setOutputHeight(renderHeight);
            }
            setStretch(e.target.checked);
          }} /> Stretch to a separate output size</label>
          {stretch && <>
            <span>Output size</span>
            {dimension('Output width', outputWidth, setOutputWidth)}<span aria-hidden>×</span>
            {dimension('Output height', outputHeight, setOutputHeight)}
            <p className="dim">Fills the output by stretching width and height independently.</p>
          </>}
          {!canApply && <p role="status">Use even dimensions from 16 to {max} pixels.</p>}
        </div>
        <div className="resolution-actions">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="tool primary" disabled={!canApply}>Apply</button>
        </div>
      </form>
    </dialog>, document.body);
}
