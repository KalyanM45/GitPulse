/**
 * The sound kit every production shares: synth building blocks, a mixer that
 * renders each distinct sound once and lays the notes into stems, and the
 * master bus (delay, room, compressor, limiter). A production's score only
 * writes the arrangement: which sound plays when.
 */

import type { Plan } from "../timeline";

export const SR = 48000;
/** A short id for a duration, so sounds of the same length share one render. */
export const n3 = (x: number) => x.toFixed(3);

export const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
export const breathe = () => new Promise((r) => setTimeout(r, 0));

export type Stem = "drums" | "music" | "sfx";
export type Build = (ctx: OfflineAudioContext, out: AudioNode, noise: AudioBuffer) => void;
export type Voice = [number, Build];
export interface Note {
  t: number;
  voice: string;
  gain: number;
  stem: Stem;
  rev: number;
  dly: number;
}

let noiseCache: AudioBuffer | null = null;
export function noise(): AudioBuffer {
  if (noiseCache) return noiseCache;
  const b = new AudioBuffer({ length: SR * 3, numberOfChannels: 1, sampleRate: SR });
  const d = b.getChannelData(0);
  let seed = 7;
  for (let i = 0; i < d.length; i++) {
    seed = (seed * 16807) % 2147483647;
    d[i] = (seed / 2147483647) * 2 - 1;
  }
  return (noiseCache = b);
}


export function env(ctx: BaseAudioContext, out: AudioNode, a: number, d: number, at = 0, peak = 1) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(peak, at + a);
  g.gain.exponentialRampToValueAtTime(0.0001, at + a + d);
  g.connect(out);
  return g;
}
export function noiseSrc(ctx: BaseAudioContext, n: AudioBuffer, at: number, dur: number, offset = 0.3) {
  const s = ctx.createBufferSource();
  s.buffer = n;
  s.start(at, offset, dur + 0.05);
  return s;
}
export function osc(ctx: BaseAudioContext, type: OscillatorType, f: number, at: number, dur: number) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.value = f;
  o.start(at);
  o.stop(at + dur);
  return o;
}
export function filter(ctx: BaseAudioContext, type: BiquadFilterType, f: number, q = 0.7) {
  const b = ctx.createBiquadFilter();
  b.type = type;
  b.frequency.value = f;
  b.Q.value = q;
  return b;
}
export function gain(ctx: BaseAudioContext, v: number) {
  const g = ctx.createGain();
  g.gain.value = v;
  return g;
}

export async function renderVoice([len, build]: Voice): Promise<AudioBuffer> {
  const ctx = new OfflineAudioContext(2, Math.ceil(len * SR), SR);
  build(ctx, ctx.destination, noise());
  return ctx.startRendering();
}

/** Collects the notes of a score, then renders and mixes them. */
export class Mixer {
  readonly voices = new Map<string, Voice>();
  readonly notes: Note[] = [];
  /** Times the music ducks under, like a kick. */
  readonly ducks: number[] = [];
  constructor(private readonly plan: Plan, private readonly duckDepth = 0.25) {}

  /** Plays sound `id` (made by `make` the first time) at time t; `lead` starts it early so its peak lands on t. */
  play = (t: number, id: string, make: () => Voice, g: number, stem: Stem, rev = 0, dly = 0, lead = 0) => {
    if (g <= 0) return;
    if (!this.voices.has(id)) this.voices.set(id, make());
    this.notes.push({ t: t - lead, voice: id, gain: g, stem, rev, dly });
  };

  async render(): Promise<AudioBuffer> {
    const { plan, voices, notes, ducks } = this;
    // Synthesise each distinct sound once, a few at a time.
    const rendered = new Map<string, AudioBuffer>();
    const ids = [...voices.keys()];
    for (let i = 0; i < ids.length; i += 8)
      await Promise.all(ids.slice(i, i + 8).map(async (id) => rendered.set(id, await renderVoice(voices.get(id)!))));

    // Mix into stems: dry drums, music and effects, plus the reverb and delay sends.
    const len = Math.ceil((plan.duration + 0.05) * SR);
    const stereo = () => [new Float32Array(len), new Float32Array(len)];
    const stems = { drums: stereo(), music: stereo(), sfx: stereo(), rev: stereo(), dly: stereo() };
    const add = (dst: Float32Array, src: Float32Array, at: number, g: number) => {
      const from = Math.max(0, -at);
      const to = Math.min(src.length, len - at);
      for (let j = from; j < to; j++) dst[at + j] += src[j] * g;
    };
    for (const [i, h] of notes.entries()) {
      if (i % 150 === 149) await breathe();
      const buf = rendered.get(h.voice)!;
      const at = Math.round(h.t * SR);
      for (let ch = 0; ch < 2; ch++) {
        const src = buf.getChannelData(ch);
        add(stems[h.stem][ch], src, at, h.gain);
        if (h.rev) add(stems.rev[ch], src, at, h.gain * h.rev);
        if (h.dly) add(stems.dly[ch], src, at, h.gain * h.dly);
      }
    }

    // Sidechain: the music pumps under every duck.
    ducks.sort((a, b) => a - b);
    const rec = plan.beat * 0.7 * SR;
    const floor = this.duckDepth;
    for (let d = 0; d < ducks.length; d++) {
      const from = Math.round(ducks[d] * SR);
      const to = d + 1 < ducks.length ? Math.min(len, Math.round(ducks[d + 1] * SR)) : len;
      for (let j = Math.max(0, from); j < to; j++) {
        const x = Math.min(1, (j - from) / rec);
        const g = floor + (1 - floor) * x * x * (3 - 2 * x);
        stems.music[0][j] *= g;
        stems.music[1][j] *= g;
      }
    }

    await breathe();
    return master(plan, stems, len);
  }
}

/**
 * The shared effects and the master bus, in plain JS: a tempo-synced delay,
 * a Freeverb-style room, a glue compressor and a limiter. Chrome's offline
 * convolver alone takes several seconds over a minute of audio; this takes
 * a fraction of one.
 */
export async function master(plan: Plan, s: Record<"drums" | "music" | "sfx" | "rev" | "dly", Float32Array[]>, len: number): Promise<AudioBuffer> {
  const L = new Float32Array(len);
  const R = new Float32Array(len);
  const out = [L, R];
  for (let ch = 0; ch < 2; ch++)
    for (let j = 0; j < len; j++) out[ch][j] = s.drums[ch][j] * 0.9 + s.music[ch][j] + s.sfx[ch][j] * 0.9;

  // Delay: dotted eighths, each repeat darker than the last; the repeats also go to the room.
  const dt = Math.round(plan.beat * 0.75 * SR);
  for (let ch = 0; ch < 2; ch++) {
    const x = s.dly[ch];
    const y = new Float32Array(len);
    let lp = 0;
    const a = 1 - Math.exp((-2 * Math.PI * 3200) / SR);
    for (let j = 0; j < len; j++) {
      const back = j >= dt ? y[j - dt] : 0;
      lp += a * (back - lp);
      y[j] = x[j] + lp * 0.32;
      const wet = lp * 0.45;
      out[ch][j] += wet;
      s.rev[ch][j] += wet;
    }
  }

  // Room: Freeverb's combs and allpasses, tuned for 48 kHz.
  const scale = SR / 44100;
  const COMBS = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
  const ALLPASS = [556, 441, 341, 225];
  const feedback = 0.86;
  const damp = 0.3;
  const X = new Float32Array(len);
  for (let j = 0; j < len; j++) X[j] = (s.rev[0][j] + s.rev[1][j]) * 0.015;
  const Y = new Float32Array(len);
  for (let ch = 0; ch < 2; ch++) {
    const spread = ch ? 23 : 0;
    Y.fill(0);
    // One tight pass per filter: much faster than visiting every filter per sample.
    for (const n of COMBS) {
      await breathe();
      const buf = new Float32Array(Math.round((n + spread) * scale));
      const size = buf.length;
      let i = 0;
      let store = 0;
      for (let j = 0; j < len; j++) {
        const o = buf[i];
        store = o * (1 - damp) + store * damp;
        buf[i] = X[j] + store * feedback;
        if (++i === size) i = 0;
        Y[j] += o;
      }
    }
    for (const n of ALLPASS) {
      const buf = new Float32Array(Math.round((n + spread) * scale));
      const size = buf.length;
      let i = 0;
      for (let j = 0; j < len; j++) {
        const b = buf[i];
        const y = Y[j];
        buf[i] = y + b * 0.5;
        if (++i === size) i = 0;
        Y[j] = b - y;
      }
    }
    const o = out[ch];
    for (let j = 0; j < len; j++) o[j] += Y[j] * 1.6;
  }

  await breathe();
  // Glue compressor, then a limiter, both following the louder side.
  const coef = (sec: number) => Math.exp(-1 / (sec * SR));
  const stage = (thrDb: number, ratio: number, attack: number, release: number, makeup: number) => {
    const thr = 10 ** (thrDb / 20);
    const at = coef(attack);
    const rl = coef(release);
    let env = 0;
    for (let j = 0; j < len; j++) {
      const lvl = Math.max(Math.abs(L[j]), Math.abs(R[j]));
      env = lvl > env ? at * env + (1 - at) * lvl : rl * env + (1 - rl) * lvl;
      const g = env > thr ? (thr * (env / thr) ** (1 / ratio)) / env : 1;
      L[j] *= g * makeup;
      R[j] *= g * makeup;
    }
  };
  // Levels are relative here; set them so the compressor sees a sensible signal.
  let peak = 0;
  for (let j = 0; j < len; j++) peak = Math.max(peak, Math.abs(L[j]), Math.abs(R[j]));
  const pre = peak > 0 ? 1 / peak : 1;
  for (let j = 0; j < len; j++) {
    L[j] *= pre;
    R[j] *= pre;
  }
  stage(-16, 2, 0.01, 0.25, 1.7);
  await breathe();
  stage(-1.5, 30, 0.0005, 0.06, 1);

  // A soft clipper catches the few transients the limiter lets through.
  for (const d of [L, R])
    for (let j = 0; j < len; j++) {
      const x = d[j];
      const m = Math.abs(x);
      if (m > 0.8) d[j] = Math.sign(x) * (0.8 + 0.2 * Math.tanh((m - 0.8) / 0.2));
    }

  // Fade the last half second, then leave headroom: pleasant, not loud.
  const f0 = Math.round(Math.max(0, plan.duration - 0.6) * SR);
  const f1 = Math.round(plan.duration * SR);
  for (let j = f0; j < len; j++) {
    const g = j >= f1 ? 0 : 1 - (j - f0) / (f1 - f0);
    L[j] *= g;
    R[j] *= g;
  }
  peak = 0;
  for (let j = 0; j < len; j++) peak = Math.max(peak, Math.abs(L[j]), Math.abs(R[j]));
  const g = peak > 0 ? 0.75 / peak : 1;
  const buf = new AudioBuffer({ length: len, numberOfChannels: 2, sampleRate: SR });
  const bl = buf.getChannelData(0);
  const br = buf.getChannelData(1);
  for (let j = 0; j < len; j++) {
    bl[j] = L[j] * g;
    br[j] = R[j] * g;
  }
  return buf;
}
