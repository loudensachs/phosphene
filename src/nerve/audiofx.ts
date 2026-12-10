// Audio effects for a track: low and high cut, a six-band parametric EQ, saturation, compressor, tempo-synced delay,
// reverb and pan. One builder serves both live playback (AudioContext) and export (OfflineAudioContext), so the mix
// you hear is the mix you render. Every section always exists in the graph; switching one off sets it to neutral,
// so any change can be applied live without rebuilding or restarting playback.

export type BandType = 'lowshelf' | 'peaking' | 'highshelf';
export interface EqBand { type: BandType; freq: number; gain: number; q: number; on?: boolean }
export interface AudioFx {
  on: boolean;
  eq: { on: boolean; bands: EqBand[] };
  lowcut: { on: boolean; freq: number };
  highcut: { on: boolean; freq: number };
  drive: { on: boolean; amount: number; mix: number };
  comp: { on: boolean; threshold: number; ratio: number; attack: number; release: number; makeup: number };
  delay: { on: boolean; beats: number; feedback: number; mix: number; tone: number };
  reverb: { on: boolean; size: number; decay: number; mix: number };
  pan: number;
}

export const defaultBands = (): EqBand[] => [
  { type: 'lowshelf', freq: 90, gain: 0, q: 0.7 },
  { type: 'peaking', freq: 250, gain: 0, q: 1 },
  { type: 'peaking', freq: 900, gain: 0, q: 1 },
  { type: 'peaking', freq: 2500, gain: 0, q: 1 },
  { type: 'peaking', freq: 6000, gain: 0, q: 1 },
  { type: 'highshelf', freq: 11000, gain: 0, q: 0.7 },
];
export const defaultFx = (): AudioFx => ({
  on: true,
  eq: { on: true, bands: defaultBands() },
  lowcut: { on: false, freq: 30 },
  highcut: { on: false, freq: 18000 },
  drive: { on: false, amount: 0.3, mix: 0.5 },
  comp: { on: false, threshold: -18, ratio: 4, attack: 0.01, release: 0.2, makeup: 3 },
  delay: { on: false, beats: 0.75, feedback: 0.35, mix: 0.25, tone: 4000 },
  reverb: { on: false, size: 0.5, decay: 2.2, mix: 0.2 },
  pan: 0,
});
/** Fills in anything a saved project's effects are missing (older versions, partial presets). */
export function withDefaults(fx: Partial<AudioFx> | undefined): AudioFx {
  const d = defaultFx();
  if (!fx) return d;
  return {
    on: fx.on ?? d.on, pan: fx.pan ?? d.pan,
    eq: { on: fx.eq?.on ?? d.eq.on, bands: fx.eq?.bands?.length ? fx.eq.bands.map((b, i) => ({ ...d.eq.bands[Math.min(i, 5)], ...b })) : d.eq.bands },
    lowcut: { ...d.lowcut, ...fx.lowcut }, highcut: { ...d.highcut, ...fx.highcut }, drive: { ...d.drive, ...fx.drive },
    comp: { ...d.comp, ...fx.comp }, delay: { ...d.delay, ...fx.delay }, reverb: { ...d.reverb, ...fx.reverb },
  };
}

export const PRESETS: Record<string, (fx: AudioFx) => AudioFx> = {
  Flat: () => defaultFx(),
  'Bass boost': fx => ({ ...fx, eq: { on: true, bands: bands(fx, [[0, 'lowshelf', 80, 7], [1, 'peaking', 220, -2]]) } }),
  'Sub only': fx => ({ ...fx, highcut: { on: true, freq: 180 }, eq: { on: true, bands: bands(fx, [[0, 'lowshelf', 60, 4]]) } }),
  Telephone: fx => ({ ...fx, lowcut: { on: true, freq: 400 }, highcut: { on: true, freq: 3200 }, eq: { on: true, bands: bands(fx, [[3, 'peaking', 1800, 6]]) }, drive: { on: true, amount: 0.45, mix: 0.6 } }),
  Underwater: fx => ({ ...fx, highcut: { on: true, freq: 600 }, reverb: { on: true, size: 0.7, decay: 3, mix: 0.3 } }),
  Radio: fx => ({ ...fx, lowcut: { on: true, freq: 250 }, highcut: { on: true, freq: 6000 }, comp: { ...fx.comp, on: true, threshold: -24, ratio: 8, makeup: 6 } }),
  Club: fx => ({ ...fx, eq: { on: true, bands: bands(fx, [[0, 'lowshelf', 70, 5], [5, 'highshelf', 10000, 3]]) }, comp: { ...fx.comp, on: true, threshold: -16, ratio: 4, makeup: 4 } }),
  'Big room': fx => ({ ...fx, reverb: { on: true, size: 0.85, decay: 4.5, mix: 0.32 }, delay: { on: true, beats: 0.75, feedback: 0.3, mix: 0.15, tone: 3500 } }),
  Crushed: fx => ({ ...fx, drive: { on: true, amount: 0.85, mix: 0.75 }, comp: { ...fx.comp, on: true, threshold: -30, ratio: 12, makeup: 8 }, highcut: { on: true, freq: 9000 } }),
};
function bands(fx: AudioFx, set: [number, BandType, number, number][]): EqBand[] {
  const out = defaultBands().map((b, i) => ({ ...b, ...(fx.eq.bands[i] ?? {}), gain: 0 }));
  for (const [i, type, freq, gain] of set) out[i] = { ...out[i], type, freq, gain };
  return out;
}

// ---------------- the graph ----------------
function satCurve(amount: number): Float32Array<ArrayBuffer> {
  const n = 2048, k = 1 + amount * 24, out = new Float32Array(n), norm = Math.tanh(k);
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; out[i] = Math.tanh(k * x) / norm; }
  return out;
}
/** A deterministic stereo impulse response: decaying noise, brighter early and darker late. */
function impulse(ctx: BaseAudioContext, size: number, decay: number): AudioBuffer {
  const sr = ctx.sampleRate, len = Math.max(1, Math.floor(sr * Math.min(8, Math.max(0.1, decay)))), buf = ctx.createBuffer(2, len, sr);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let seed = 1234567 + ch * 7654321, lp = 0;
    const pre = Math.floor(sr * 0.01 * (0.5 + size * 2));
    for (let i = 0; i < len; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const noise = seed / 4294967296 * 2 - 1, t = i / len;
      // darker as it decays: a one-pole low-pass whose cutoff falls with time
      const k = 0.85 - 0.7 * t * (1 - size * 0.4);
      lp += (noise - lp) * k;
      d[i] = i < pre ? 0 : lp * Math.pow(1 - t, 2.2 + (1 - size) * 2);
    }
  }
  return buf;
}

export interface FxChain { input: AudioNode; output: AudioNode; update(fx: Partial<AudioFx> | undefined, bpm: number): void; reduction(): number }

export function buildChain(ctx: BaseAudioContext, fxIn: Partial<AudioFx> | undefined, bpm: number): FxChain {
  const input = ctx.createGain();
  const lowcut = ctx.createBiquadFilter(); lowcut.type = 'highpass';
  const highcut = ctx.createBiquadFilter(); highcut.type = 'lowpass';
  const eq = Array.from({ length: 6 }, () => ctx.createBiquadFilter());
  const driveIn = ctx.createGain(), shaper = ctx.createWaveShaper(), driveWet = ctx.createGain(), driveDry = ctx.createGain(), driveOut = ctx.createGain();
  shaper.oversample = '4x';
  const comp = ctx.createDynamicsCompressor(), makeup = ctx.createGain();
  const mid = ctx.createGain();
  const delay = ctx.createDelay(4), fb = ctx.createGain(), dTone = ctx.createBiquadFilter(), dWet = ctx.createGain();
  dTone.type = 'lowpass';
  const verb = ctx.createConvolver(), vWet = ctx.createGain();
  const pan = ctx.createStereoPanner(), output = ctx.createGain();

  // input → cuts → EQ → saturation (dry/wet) → compressor → makeup → mid
  let node: AudioNode = input.connect(lowcut).connect(highcut);
  for (const b of eq) node = node.connect(b);
  node.connect(driveIn);
  driveIn.connect(shaper).connect(driveWet).connect(driveOut);
  driveIn.connect(driveDry).connect(driveOut);
  driveOut.connect(comp).connect(makeup).connect(mid);
  // mid → pan → out, plus delay and reverb sends
  mid.connect(pan).connect(output);
  mid.connect(delay); delay.connect(dTone).connect(fb).connect(delay); dTone.connect(dWet).connect(pan);
  mid.connect(verb).connect(vWet).connect(pan);

  let lastVerb = '', lastSat = -1;
  const offline = typeof OfflineAudioContext !== 'undefined' && ctx instanceof OfflineAudioContext;
  const set = (p: AudioParam, v: number) => { if (offline || ctx.currentTime === 0) p.value = v; else p.setTargetAtTime(v, ctx.currentTime, 0.012); };
  const chain: FxChain = {
    input, output,
    reduction: () => comp.reduction,
    update(fxRaw, tempo) {
      const fx = withDefaults(fxRaw), all = fx.on;
      set(lowcut.frequency, all && fx.lowcut.on ? fx.lowcut.freq : 5); lowcut.Q.value = 0.707;
      set(highcut.frequency, all && fx.highcut.on ? fx.highcut.freq : Math.min(22000, ctx.sampleRate / 2 - 100)); highcut.Q.value = 0.707;
      eq.forEach((b, i) => {
        const band = fx.eq.bands[i];
        if (!band) { b.type = 'peaking'; set(b.gain, 0); return; }
        if (b.type !== band.type) b.type = band.type;
        set(b.frequency, band.freq); set(b.Q, band.q);
        set(b.gain, all && fx.eq.on && band.on !== false ? band.gain : 0);
      });
      const dOn = all && fx.drive.on;
      if (dOn && Math.abs(lastSat - fx.drive.amount) > 1e-3) { shaper.curve = satCurve(fx.drive.amount); lastSat = fx.drive.amount; }
      set(driveWet.gain, dOn ? fx.drive.mix : 0); set(driveDry.gain, dOn ? 1 - fx.drive.mix * 0.6 : 1); set(driveIn.gain, dOn ? 1 + fx.drive.amount : 1);
      const cOn = all && fx.comp.on;
      set(comp.threshold, cOn ? fx.comp.threshold : 0); set(comp.ratio, cOn ? fx.comp.ratio : 1);
      set(comp.attack, fx.comp.attack); set(comp.release, fx.comp.release); set(comp.knee, cOn ? 6 : 0);
      set(makeup.gain, cOn ? Math.pow(10, fx.comp.makeup / 20) : 1);
      const dlOn = all && fx.delay.on;
      set(delay.delayTime, Math.min(3.9, (fx.delay.beats * 60) / Math.max(30, tempo || 120)));
      set(fb.gain, dlOn ? Math.min(0.92, fx.delay.feedback) : 0); set(dTone.frequency, fx.delay.tone); set(dWet.gain, dlOn ? fx.delay.mix : 0);
      const rOn = all && fx.reverb.on;
      const vk = `${fx.reverb.size.toFixed(2)}|${fx.reverb.decay.toFixed(2)}`;
      if (rOn && vk !== lastVerb) { verb.buffer = impulse(ctx, fx.reverb.size, fx.reverb.decay); lastVerb = vk; }
      set(vWet.gain, rOn ? fx.reverb.mix * 1.4 : 0);
      set(pan.pan, all ? Math.max(-1, Math.min(1, fx.pan)) : 0);
    },
  };
  chain.update(fxIn, bpm);
  return chain;
}

/** Combined EQ + cut response in dB at the given frequencies (for drawing the curve). */
let probe: OfflineAudioContext | null = null;
export function eqResponse(fxRaw: Partial<AudioFx> | undefined, freqs: Float32Array<ArrayBuffer>): Float32Array<ArrayBuffer> {
  const fx = withDefaults(fxRaw), db = new Float32Array(freqs.length);
  probe ??= new OfflineAudioContext(1, 1, 48000);
  const mag = new Float32Array(freqs.length), ph = new Float32Array(freqs.length);
  const add = (type: BiquadFilterType, f: number, q: number, g: number) => {
    const b = probe!.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; b.gain.value = g;
    b.getFrequencyResponse(freqs, mag, ph);
    for (let i = 0; i < db.length; i++) db[i] += 20 * Math.log10(Math.max(1e-6, mag[i]));
  };
  if (!fx.on) return db;
  if (fx.lowcut.on) add('highpass', fx.lowcut.freq, 0.707, 0);
  if (fx.highcut.on) add('lowpass', fx.highcut.freq, 0.707, 0);
  if (fx.eq.on) for (const b of fx.eq.bands) if (b.on !== false && b.gain !== 0) add(b.type, b.freq, b.q, b.gain);
  return db;
}
