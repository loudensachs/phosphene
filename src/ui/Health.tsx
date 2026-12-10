// Health banner: watches for the conditions that make Phosphene go quiet or stall without saying why: memory running
// out, a song that never loaded, or the audio engine stuck while the transport plays. Says what happened and offers
// the fix, instead of leaving the user with silence.
import { useEffect, useState } from 'react';
import { engine, project, ui } from './state';
import { loadAudioFor, saveProject } from './actions';
import { Icon } from './Icon';

type Problem = { kind: 'memory' | 'audio-missing' | 'audio-stalled'; text: string; detail: string };

function check(stalledFor: { t: number }): Problem | null {
  const doc = project.doc;
  // a song in the project that the audio engine does not hold (decode failed, usually for lack of memory)
  const missing = doc.audio.filter(a => !a.mute && !engine.audio.tracks.has(a.id));
  if (missing.length) return {
    kind: 'audio-missing', text: `“${missing[0].name}” isn't loaded, so it won't play or export.`,
    detail: 'This usually means Phosphene ran short of memory while loading it. Save, then try Reload audio. If it keeps happening, restart Phosphene.',
  };
  // the transport is playing but the audio clock is not running
  const ctx = engine.audio.ctx;
  if (engine.playing && doc.audio.some(a => !a.mute) && ctx && ctx.state !== 'running') {
    if (!stalledFor.t) stalledFor.t = performance.now();
    if (performance.now() - stalledFor.t > 1500) return {
      kind: 'audio-stalled', text: 'Audio has stopped while playing.',
      detail: 'The system audio engine is suspended, often after memory pressure or an output device change. Click Restart audio; save first if the app feels slow.',
    };
  } else stalledFor.t = 0;
  // the page heap is close to its ceiling: long projects with many clips and big renders can push it there
  const m = (performance as any).memory as { usedJSHeapSize: number; jsHeapSizeLimit: number } | undefined;
  if (m && m.jsHeapSizeLimit > 0 && m.usedJSHeapSize / m.jsHeapSizeLimit > 0.85) return {
    kind: 'memory', text: `Phosphene is running low on memory (${(m.usedJSHeapSize / 1e9).toFixed(1)} of ${(m.jsHeapSizeLimit / 1e9).toFixed(1)} GB).`,
    detail: 'Audio and video can stop working when it runs out. Save your project now, then restart Phosphene to free memory.',
  };
  return null;
}

export function HealthBanner() {
  const [p, setP] = useState<Problem | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  useEffect(() => {
    const stalled = { t: 0 };
    const id = setInterval(() => setP(check(stalled)), 2500);
    return () => clearInterval(id);
  }, []);
  if (!p || dismissed === p.kind + p.text) return null;
  const fix = async () => {
    if (p.kind === 'audio-missing') { await loadAudioFor(project.doc); ui.set({ status: engine.audio.tracks.size ? 'Audio reloaded' : 'Audio still would not load: restart Phosphene' }); }
    else if (p.kind === 'audio-stalled') { try { await engine.audio.ctx?.resume(); } catch { /* reported below */ } if (engine.playing) { engine.pause(); engine.play(); } }
  };
  return (
    <div className={`health-banner ${p.kind === 'memory' ? 'warn' : 'bad'}`} role="alert">
      <Icon n="audio" size={14} />
      <div><b>{p.text}</b><span>{p.detail}</span></div>
      <div className="health-actions">
        <button className="btn sm" onClick={() => void saveProject()}>Save</button>
        {p.kind !== 'memory' && <button className="btn sm" onClick={() => void fix()}>{p.kind === 'audio-missing' ? 'Reload audio' : 'Restart audio'}</button>}
        <button className="btn sm ghost" title="Hide until something changes" onClick={() => setDismissed(p.kind + p.text)}>Dismiss</button>
      </div>
    </div>
  );
}
