/**
 * The soundtrack, synthesised for each video, so there's no licence to buy and
 * no two years sound the same. It's rendered into one AudioBuffer: the player
 * plays it and the MP4 encoder takes it.
 *
 * A bright synth-pop track in a major key (IV – I – V – vi), arranged like a
 * song: a heartbeat intro, a groove that fills out, a lead hook, a breakdown,
 * a build and a drop for the personality, and an outro that rings out on the
 * logo. On top, every landing in the pictures plays a note: calendar days are
 * mallets, stars are glockenspiel, followers pop, blocks knock. The data plays
 * the melody.
 *
 * How it's made fast: each distinct sound is synthesised once into a short
 * buffer, the arrangement mixes those buffers into stems in plain JS, and one
 * final pass adds delay, reverb and the master compressor.
 */

import type { Plan, Scene } from "./timeline";

const SR = 48000;

// IV – I – V – vi, voiced around middle C (semitones from C4).
const CHORDS = [
  [-7, -3, 0, 4],
  [-8, -5, 0, 2],
  [-5, -1, 2, 7],
  [-8, -3, 0, 4],
];
const ROOTS = [29, 36, 31, 33]; // F1, C2, G1, A1
const ARP_SHAPE = [0, 1, 2, 3, 2, 1, 2, 3];
// The hook, one bar per chord: [semitones from C4, beat, length in beats].
const HOOK: [number, number, number][][] = [
  [[9, 0, 0.5], [12, 0.75, 0.5], [9, 1.5, 0.5], [7, 2, 1], [5, 3, 0.75]],
  [[4, 0, 0.5], [7, 0.75, 0.5], [12, 1.5, 1.25], [11, 3, 0.5], [12, 3.5, 0.5]],
  [[14, 0, 0.5], [12, 0.75, 0.5], [11, 1.5, 0.5], [7, 2, 1.25], [7, 3.5, 0.4]],
  [[9, 0, 0.75], [12, 0.75, 0.75], [16, 1.5, 1.25], [14, 3, 0.9]],
];
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
/** A scale step (0 = root, 7 = octave, negative goes down) in semitones. */
const deg = (n: number) => 12 * Math.floor(n / 7) + MAJOR[((n % 7) + 7) % 7];

const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
const breathe = () => new Promise((r) => setTimeout(r, 0));

type Stem = "drums" | "music" | "sfx";
type Build = (ctx: OfflineAudioContext, out: AudioNode, noise: AudioBuffer) => void;
type Voice = [number, Build];
interface Note {
  t: number;
  voice: string;
  gain: number;
  stem: Stem;
  rev: number;
  dly: number;
}

let noiseCache: AudioBuffer | null = null;
function noise(): AudioBuffer {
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

// ── Building blocks ──

function env(ctx: BaseAudioContext, out: AudioNode, a: number, d: number, at = 0, peak = 1) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(peak, at + a);
  g.gain.exponentialRampToValueAtTime(0.0001, at + a + d);
  g.connect(out);
  return g;
}
function noiseSrc(ctx: BaseAudioContext, n: AudioBuffer, at: number, dur: number, offset = 0.3) {
  const s = ctx.createBufferSource();
  s.buffer = n;
  s.start(at, offset, dur + 0.05);
  return s;
}
function osc(ctx: BaseAudioContext, type: OscillatorType, f: number, at: number, dur: number) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.value = f;
  o.start(at);
  o.stop(at + dur);
  return o;
}
function filter(ctx: BaseAudioContext, type: BiquadFilterType, f: number, q = 0.7) {
  const b = ctx.createBiquadFilter();
  b.type = type;
  b.frequency.value = f;
  b.Q.value = q;
  return b;
}
function gain(ctx: BaseAudioContext, v: number) {
  const g = ctx.createGain();
  g.gain.value = v;
  return g;
}

// ── Drums and effects ──

const DRUMS: Record<string, Voice> = {
  kick: [0.5, (ctx, out, n) => {
    const o = osc(ctx, "sine", 180, 0, 0.45);
    o.frequency.setValueAtTime(180, 0);
    o.frequency.exponentialRampToValueAtTime(48, 0.09);
    o.connect(env(ctx, out, 0.001, 0.4));
    const sh = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) curve[i] = Math.tanh(((i / 128 - 1) * 2.5));
    sh.curve = curve;
    const o2 = osc(ctx, "sine", 180, 0, 0.1);
    o2.frequency.exponentialRampToValueAtTime(60, 0.05);
    o2.connect(sh).connect(env(ctx, out, 0.001, 0.06, 0, 0.35));
    noiseSrc(ctx, n, 0, 0.02).connect(filter(ctx, "highpass", 2500)).connect(env(ctx, out, 0.001, 0.012, 0, 0.4));
  }],
  clap: [0.45, (ctx, out, n) => {
    const bp = filter(ctx, "bandpass", 1500, 0.8);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, 0);
    for (const at of [0, 0.011, 0.022]) {
      g.gain.setValueAtTime(1, at);
      g.gain.exponentialRampToValueAtTime(0.15, at + 0.009);
    }
    g.gain.setValueAtTime(1, 0.033);
    g.gain.exponentialRampToValueAtTime(0.0001, 0.3);
    noiseSrc(ctx, n, 0, 0.35, 0.9).connect(bp).connect(g).connect(out);
    osc(ctx, "triangle", 190, 0, 0.1).connect(env(ctx, out, 0.001, 0.07, 0, 0.3));
  }],
  snare: [0.2, (ctx, out, n) => {
    noiseSrc(ctx, n, 0, 0.18, 1.1).connect(filter(ctx, "bandpass", 2200, 0.7)).connect(env(ctx, out, 0.001, 0.12));
    osc(ctx, "triangle", 220, 0, 0.08).connect(env(ctx, out, 0.001, 0.05, 0, 0.4));
  }],
  hat: [0.08, (ctx, out, n) => {
    noiseSrc(ctx, n, 0, 0.05, 1.4).connect(filter(ctx, "highpass", 7500)).connect(env(ctx, out, 0.001, 0.035));
  }],
  openHat: [0.4, (ctx, out, n) => {
    noiseSrc(ctx, n, 0, 0.35, 1.7).connect(filter(ctx, "highpass", 6500)).connect(env(ctx, out, 0.002, 0.25));
  }],
  crash: [2.6, (ctx, out, n) => {
    noiseSrc(ctx, n, 0, 2.5, 0.1).connect(filter(ctx, "highpass", 4500)).connect(env(ctx, out, 0.002, 2.3));
  }],
  heartbeat: [0.6, (ctx, out) => {
    for (const [dt, v, f] of [[0, 1, 75], [0.22, 0.7, 62]] as const) {
      const o = osc(ctx, "sine", f, dt, 0.32);
      o.frequency.setValueAtTime(f * 1.6, dt);
      o.frequency.exponentialRampToValueAtTime(38, dt + 0.16);
      o.connect(env(ctx, out, 0.004, 0.24, dt, v));
    }
  }],
  impact: [2.2, (ctx, out, n) => {
    const o = osc(ctx, "sine", 100, 0, 2);
    o.frequency.setValueAtTime(100, 0);
    o.frequency.exponentialRampToValueAtTime(30, 1.3);
    o.connect(env(ctx, out, 0.002, 1.9, 0, 1));
    const lp = filter(ctx, "lowpass", 6000);
    lp.frequency.setValueAtTime(6000, 0);
    lp.frequency.exponentialRampToValueAtTime(180, 1.1);
    noiseSrc(ctx, n, 0, 1.6).connect(lp).connect(env(ctx, out, 0.001, 1.5, 0, 0.6));
  }],
};

/** Noise that swells into a downbeat `dur` seconds later: a reversed cymbal. */
const swell = (dur: number): Voice => [dur + 0.05, (ctx, out, n) => {
  const hp = filter(ctx, "highpass", 3000);
  hp.frequency.setValueAtTime(1500, 0);
  hp.frequency.exponentialRampToValueAtTime(7000, dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, 0);
  g.gain.exponentialRampToValueAtTime(1, dur);
  g.gain.setValueAtTime(0.0001, dur + 0.01);
  noiseSrc(ctx, n, 0, dur, 0.4).connect(hp).connect(g).connect(out);
}];

const riser = (dur: number): Voice => [dur + 0.05, (ctx, out, n) => {
  swell(dur)[1](ctx, out, n);
  for (const det of [-12, 0, 12]) {
    const o = osc(ctx, "sawtooth", 110, 0, dur + 0.02);
    o.detune.value = det;
    o.frequency.setValueAtTime(110, 0);
    o.frequency.exponentialRampToValueAtTime(880, dur);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.0001, 0);
    og.gain.exponentialRampToValueAtTime(0.12, dur);
    og.gain.setValueAtTime(0.0001, dur + 0.01);
    o.connect(filter(ctx, "lowpass", 3000)).connect(og).connect(out);
  }
}];

const whoosh = (lead: number): Voice => [lead + 0.45, (ctx, out, n) => {
  const t = lead;
  const bp = filter(ctx, "bandpass", 300, 1.2);
  bp.frequency.setValueAtTime(300, 0);
  bp.frequency.exponentialRampToValueAtTime(3500, t);
  bp.frequency.exponentialRampToValueAtTime(900, t + 0.3);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, 0);
  g.gain.exponentialRampToValueAtTime(1, t - 0.03);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
  const pan = ctx.createStereoPanner();
  pan.pan.setValueAtTime(0.7, 0);
  pan.pan.linearRampToValueAtTime(-0.7, t + 0.35);
  noiseSrc(ctx, n, 0, t + 0.4, 0.5).connect(bp).connect(g).connect(pan).connect(out);
}];

// ── Pitched voices ──

const pluck = (midi: number): Voice => [0.5, (ctx, out) => {
  const lp = filter(ctx, "lowpass", 4200, 2);
  lp.frequency.setValueAtTime(4200, 0);
  lp.frequency.exponentialRampToValueAtTime(500, 0.25);
  lp.connect(env(ctx, out, 0.002, 0.35));
  for (const d of [-7, 7]) {
    const o = osc(ctx, "sawtooth", hz(midi), 0, 0.45);
    o.detune.value = d;
    o.connect(gain(ctx, 0.5)).connect(lp);
  }
}];

const bass = (midi: number, dur: number): Voice => [dur + 0.1, (ctx, out) => {
  const lp = filter(ctx, "lowpass", 1100, 1.5);
  lp.frequency.setValueAtTime(1100, 0);
  lp.frequency.exponentialRampToValueAtTime(240, dur);
  lp.connect(env(ctx, out, 0.004, dur));
  osc(ctx, "sawtooth", hz(midi), 0, dur + 0.05).connect(gain(ctx, 0.55)).connect(lp);
  osc(ctx, "sine", hz(midi), 0, dur + 0.05).connect(lp);
}];

const sub = (midi: number, dur: number): Voice => [dur + 0.3, (ctx, out) => {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, 0);
  g.gain.linearRampToValueAtTime(1, 0.05);
  g.gain.setValueAtTime(1, dur - 0.05);
  g.gain.linearRampToValueAtTime(0.0001, dur + 0.25);
  g.connect(out);
  osc(ctx, "sine", hz(midi), 0, dur + 0.3).connect(g);
}];

/** A wide supersaw chord. `bright` sets the filter: dark in the intro, open in the drop. */
const pad = (notes: number[], dur: number, bright: number, attack: number): Voice => [dur + 0.8, (ctx, out) => {
  const lp = filter(ctx, "lowpass", bright * 0.5, 0.9);
  lp.frequency.setValueAtTime(bright * 0.5, 0);
  lp.frequency.linearRampToValueAtTime(bright, dur * 0.5);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, 0);
  g.gain.linearRampToValueAtTime(1, attack);
  g.gain.setValueAtTime(1, dur - 0.05);
  g.gain.linearRampToValueAtTime(0.0001, dur + 0.7);
  lp.connect(g).connect(out);
  for (const nn of notes)
    for (const cents of [-14, -6, 0, 6, 14]) {
      const o = osc(ctx, "sawtooth", hz(nn), 0, dur + 0.75);
      o.detune.value = cents;
      const pan = ctx.createStereoPanner();
      pan.pan.value = cents / 18;
      o.connect(gain(ctx, 0.2)).connect(pan).connect(lp);
    }
}];

/** The hook's voice: two detuned saws and a square an octave down, with a little vibrato. */
const lead = (midi: number, len: number): Voice => [len + 0.4, (ctx, out) => {
  const lp = filter(ctx, "lowpass", 5200, 1.2);
  lp.frequency.setValueAtTime(5200, 0);
  lp.frequency.exponentialRampToValueAtTime(1800, len);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, 0);
  g.gain.exponentialRampToValueAtTime(1, 0.012);
  g.gain.exponentialRampToValueAtTime(0.7, 0.15);
  g.gain.setValueAtTime(0.7, len);
  g.gain.exponentialRampToValueAtTime(0.0001, len + 0.3);
  lp.connect(g).connect(out);
  const vib = osc(ctx, "sine", 5.5, 0, len + 0.4);
  const vg = ctx.createGain();
  vg.gain.setValueAtTime(0, 0);
  vg.gain.linearRampToValueAtTime(12, Math.min(len, 0.5));
  vib.connect(vg);
  for (const [type, mult, det, v] of [["sawtooth", 1, -8, 0.4], ["sawtooth", 1, 8, 0.4], ["square", 0.5, 0, 0.25]] as const) {
    const o = osc(ctx, type, hz(midi) * mult, 0, len + 0.35);
    o.detune.value = det;
    vg.connect(o.detune);
    o.connect(gain(ctx, v)).connect(lp);
  }
}];

/** Marimba-like: a wooden note for each calendar day landing. */
const mallet = (midi: number): Voice => [0.7, (ctx, out) => {
  osc(ctx, "sine", hz(midi), 0, 0.65).connect(env(ctx, out, 0.002, 0.6));
  osc(ctx, "sine", hz(midi) * 3.99, 0, 0.1).connect(env(ctx, out, 0.001, 0.06, 0, 0.35));
  osc(ctx, "sine", hz(midi) * 10, 0, 0.03).connect(env(ctx, out, 0.001, 0.015, 0, 0.12));
}];

const bell = (midi: number, len: number): Voice => [len + 0.2, (ctx, out) => {
  const e = env(ctx, out, 0.002, len);
  for (const [mult, gn] of [[1, 1], [2, 0.4], [3.01, 0.18], [5.4, 0.1]]) osc(ctx, "sine", hz(midi) * mult, 0, len + 0.1).connect(gain(ctx, gn)).connect(e);
}];

/** A bubbly pop: a sine that bends up. */
const popV = (midi: number): Voice => [0.25, (ctx, out) => {
  const o = osc(ctx, "sine", hz(midi) * 0.6, 0, 0.2);
  o.frequency.exponentialRampToValueAtTime(hz(midi), 0.04);
  o.connect(env(ctx, out, 0.002, 0.16));
  osc(ctx, "triangle", hz(midi) * 2, 0, 0.08).connect(env(ctx, out, 0.001, 0.05, 0, 0.25));
}];

/** The opposite: a note that sags as a follower drifts off. */
const dropV = (midi: number): Voice => [0.45, (ctx, out) => {
  const o = osc(ctx, "triangle", hz(midi), 0, 0.4);
  o.frequency.exponentialRampToValueAtTime(hz(midi) * 0.5, 0.35);
  o.connect(filter(ctx, "lowpass", 2000)).connect(env(ctx, out, 0.005, 0.35));
}];

/** A wood block, for blocks coupling and stacking. */
const blockV = (midi: number): Voice => [0.2, (ctx, out) => {
  const bp = filter(ctx, "bandpass", hz(midi), 8);
  osc(ctx, "triangle", hz(midi), 0, 0.15).connect(env(ctx, out, 0.001, 0.12));
  osc(ctx, "square", hz(midi) * 1.5, 0, 0.04).connect(bp).connect(env(ctx, out, 0.001, 0.03, 0, 0.5));
}];

/** A digit landing: a low tom under a bright note. */
const thump = (midi: number): Voice => [0.9, (ctx, out, n) => {
  const o = osc(ctx, "sine", 140, 0, 0.5);
  o.frequency.exponentialRampToValueAtTime(55, 0.18);
  o.connect(env(ctx, out, 0.001, 0.45));
  noiseSrc(ctx, n, 0, 0.05).connect(filter(ctx, "lowpass", 3000)).connect(env(ctx, out, 0.001, 0.04, 0, 0.5));
  bell(midi, 0.8)[1](ctx, env(ctx, out, 0.001, 0.8, 0, 0.5), n);
}];

const ping = (midi: number): Voice => [1.2, (ctx, out) => {
  osc(ctx, "sine", hz(midi), 0, 1.1).connect(env(ctx, out, 0.002, 1));
  osc(ctx, "sine", hz(midi) * 2.01, 0, 0.5).connect(env(ctx, out, 0.002, 0.4, 0, 0.3));
}];

async function renderVoice([len, build]: Voice): Promise<AudioBuffer> {
  const ctx = new OfflineAudioContext(2, Math.ceil(len * SR), SR);
  build(ctx, ctx.destination, noise());
  return ctx.startRendering();
}

// ── The arrangement ──

export async function renderScore(plan: Plan): Promise<AudioBuffer> {
  const { beat, bar } = plan;
  const K = plan.key;
  const voices = new Map<string, Voice>();
  const notes: Note[] = [];
  const ducks: number[] = [];
  const n3 = (x: number) => x.toFixed(3);

  const play = (t: number, id: string, make: () => Voice, g: number, stem: Stem, rev = 0, dly = 0, lead = 0) => {
    if (g <= 0) return;
    if (!voices.has(id)) voices.set(id, make());
    notes.push({ t: t - lead, voice: id, gain: g, stem, rev, dly });
  };
  const drum = (t: number, k: string, g: number, rev = 0) => play(t, k, () => DRUMS[k], g, "drums", rev);
  const kick = (t: number, g = 1) => {
    drum(t, "kick", g);
    ducks.push(t);
  };

  let barNo = 0;
  plan.scenes.forEach((s: Scene, si: number) => {
    const next = plan.scenes[si + 1];
    for (let b = 0; b < s.bars; b++, barNo++) {
      const t0 = s.start + b * bar;
      const ci = barNo % 4;
      const chord = CHORDS[ci].map((x) => 60 + K + x);
      const root = ROOTS[ci] + K;
      const last = b === s.bars - 1;
      const padAt = (g: number, bright: number, attack = 0.04) =>
        play(t0, `pad${chord}:${n3(bar)}:${bright}:${attack}`, () => pad(chord, bar, bright, attack), g, "music", 0.6);
      const arp = (g: number, step: number, oct = 12) => {
        for (let i = 0; i * step < 4 - 1e-6; i++) {
          const midi = chord[ARP_SHAPE[i % 8]] + oct;
          play(t0 + i * step * beat, `pluck${midi}`, () => pluck(midi), g * (i % 4 === 0 ? 1.25 : 1), "music", 0.2, 0.45);
        }
      };
      const pumpBass = (g: number) => {
        for (let i = 0; i < 8; i++) {
          if (i % 2 === 0 && i !== 0) continue;
          play(t0 + i * (beat / 2), `bass${root + 12}:${n3(beat * 0.42)}`, () => bass(root + 12, beat * 0.42), g, "music");
        }
        play(t0, `sub${root}:${n3(bar)}`, () => sub(root, bar - 0.05), g * 0.7, "music");
      };
      const hats = (g: number, open: boolean) => {
        for (let i = 0; i < 16; i++) {
          const at = t0 + i * (beat / 4);
          if (i % 4 === 2) drum(at, "hat", g * 1.4);
          else if (i % 2 === 1) drum(at, "hat", g * 0.55);
          if (open && i % 4 === 2) drum(at, "openHat", g * 0.8);
        }
      };
      const fourFloor = (g = 1) => {
        for (let i = 0; i < 4; i++) kick(t0 + i * beat, g);
      };
      const claps = (g: number) => [1, 3].forEach((i) => drum(t0 + i * beat, "clap", g, 0.3));
      const hook = (g: number, oct = 0) =>
        HOOK[ci].forEach(([semi, at, len]) => {
          const midi = 60 + K + semi + oct;
          play(t0 + at * beat, `lead${midi}:${n3(len * beat)}`, () => lead(midi, len * beat), g, "music", 0.4, 0.5);
        });
      // A snare fill over the last beat or two, getting louder.
      const fill = (beats: number, g: number) => {
        const from = t0 + (4 - beats) * beat;
        const steps = beats * 4;
        for (let i = 0; i < steps; i++) drum(from + i * (beat / 4), "snare", g * (0.35 + 0.65 * (i / steps)), 0.2);
      };

      switch (s.section) {
        case "intro":
          if (b === 0) {
            padAt(0.05, 500, 1.2);
            for (const at of [1.5, 3.5]) {
              play(t0 + beat * at, "heartbeat", () => DRUMS.heartbeat, 1, "sfx", 0.15);
              ducks.push(t0 + beat * at);
            }
          } else if (b === 1) {
            padAt(0.08, 1400, 0.3);
            arp(0.05, 0.5);
            play(t0, `sub${root}:${n3(bar)}`, () => sub(root, bar - 0.05), 0.35, "music");
            play(t0 + bar, `riser${n3(bar)}`, () => riser(bar), 0.12, "sfx", 0.3, 0, bar);
          } else {
            padAt(0.09, 2200);
            pumpBass(0.4);
            fill(1, 0.3);
            play(t0 + bar, `swell${n3(beat * 2)}`, () => swell(beat * 2), 0.18, "sfx", 0.2, 0, beat * 2);
          }
          break;

        case "rise":
          // The beginning: the groove assembles itself, half-time first.
          padAt(0.08, 1600 + b * 900, b === 0 ? 0.3 : 0.04);
          if (b < 2) {
            kick(t0, 0.8);
            kick(t0 + beat * 2, 0.7);
            for (let i = 0; i < 8; i++) drum(t0 + i * (beat / 2) + beat / 4, "hat", 0.03 + b * 0.015);
            play(t0, `sub${root}:${n3(bar)}`, () => sub(root, bar - 0.05), 0.42, "music");
            arp(0.04, 0.5);
          } else {
            fourFloor(0.9);
            hats(0.045, false);
            pumpBass(0.4);
            arp(0.045, 0.25);
            fill(1, 0.35);
            play(t0 + bar, `swell${n3(beat * 2)}`, () => swell(beat * 2), 0.2, "sfx", 0.2, 0, beat * 2);
          }
          break;

        case "grooveA": {
          const firstBars = s.key === "contributions" && b < 2;
          padAt(0.07, 2400);
          fourFloor(1);
          hats(0.05, false);
          if (!firstBars) claps(0.32);
          pumpBass(0.42);
          arp(s.key === "contributions" ? 0.03 : 0.05, 0.25);
          if (b === 0 && (s.key === "contributions" || s.key === "streak" || s.key === "hours")) drum(t0, "crash", 0.12, 0.3);
          if (s.key === "rhythm") for (let i = 0; i < 4; i++) play(t0 + i * beat, `block${72 + K + deg(i % 2 ? 4 : 0)}`, () => blockV(72 + K + deg(i % 2 ? 4 : 0)), 0.25, "sfx", 0.2);
          if (last && next?.section === "grooveB") {
            fill(1, 0.4);
            play(t0 + bar, `swell${n3(beat * 2)}`, () => swell(beat * 2), 0.2, "sfx", 0.2, 0, beat * 2);
          }
          break;
        }

        case "grooveB":
          padAt(0.08, 3600);
          fourFloor(1);
          hats(0.055, true);
          claps(0.36);
          pumpBass(0.46);
          arp(0.04, 0.25);
          hook(0.085);
          if (b === 0 && s.key !== "audience" && s.key !== "stars") drum(t0, "crash", 0.14, 0.3);
          if (s.key === "reach" && b < 2) for (let i = 0; i < 4; i++) play(t0 + i * beat, `ping${84 + K + deg(i % 2 ? 4 : 7)}`, () => ping(84 + K + deg(i % 2 ? 4 : 7)), 0.05, "sfx", 0.5, 0.3);
          if (s.key === "reach" && b === 2) for (let i = 0; i < 8; i++) play(t0 + i * (beat / 4), `glock${84 + K + deg(i)}`, () => bell(84 + K + deg(i), 0.8), 0.06, "sfx", 0.4, 0.3);
          if (last && next?.section === "breakdown") fill(2, 0.35);
          break;

        case "breakdown":
          padAt(0.1, 1800, 0.2);
          play(t0, `sub${root}:${n3(bar)}`, () => sub(root, bar - 0.05), 0.45, "music");
          arp(0.05, 0.5, 24);
          for (let i = 0; i < 8; i++) drum(t0 + i * (beat / 2) + beat / 4, "hat", 0.035);
          break;

        case "drop":
          if (b === 0) {
            // The build: the pad opens, a snare roll speeds up, a riser climbs.
            padAt(0.08, 1200 + 2000, 0.05);
            play(t0, `sub${root}:${n3(bar)}`, () => sub(root, bar - 0.05), 0.4, "music");
            play(t0 + bar, `riser${n3(bar)}`, () => riser(bar), 0.2, "sfx", 0.3, 0, bar);
            let tt = t0;
            for (const [step, until] of [[beat / 2, 1], [beat / 4, 2.5], [beat / 8, 4]] as const)
              while (tt < t0 + beat * until - 1e-6) {
                drum(tt, "snare", 0.12 + ((tt - t0) / bar) * 0.4, 0.2);
                tt += step;
              }
          } else {
            padAt(0.1, 5200);
            fourFloor(1.05);
            hats(0.06, true);
            claps(0.4);
            pumpBass(0.5);
            arp(0.05, 0.25);
            hook(0.11);
            hook(0.04, 12);
            if (b === 1) {
              drum(t0, "crash", 0.2, 0.4);
              play(t0, "impact", () => DRUMS.impact, 0.5, "sfx", 0.6);
              ducks.push(t0);
            }
          }
          break;

        case "outro":
          if (b < 2) {
            padAt(0.08, 3000);
            fourFloor(0.9);
            hats(0.04, b === 0);
            claps(0.3);
            pumpBass(0.42);
            hook(0.07);
            if (b === 0) drum(t0, "crash", 0.12, 0.3);
          } else if (b === 2) {
            padAt(0.09, 1800);
            play(t0, `sub${root}:${n3(bar)}`, () => sub(root, bar - 0.05), 0.45, "music");
            arp(0.05, 0.5);
            // The heartbeat as the line beats once under the logo.
            const hb = t0 + bar * 0.5 + beat * 0.42;
            play(hb, "heartbeat", () => DRUMS.heartbeat, 0.9, "sfx", 0.2);
          } else {
            // The last chord, on I, rings out under the logo.
            const home = CHORDS[1].map((x) => 60 + K + x);
            play(t0, `padhome:${n3(bar)}`, () => pad(home, bar * 0.9, 2400, 0.02), 0.1, "music", 0.8);
            play(t0, `sub${36 + K}:${n3(bar)}`, () => sub(36 + K, bar * 0.9), 0.4, "music");
            play(t0, `bell${84 + K}:3`, () => bell(84 + K, 3), 0.12, "music", 0.7, 0.4);
            play(t0, `bell${79 + K}:3`, () => bell(79 + K, 3), 0.08, "music", 0.7, 0.4);
          }
          break;
      }
    }
    // A breath of air into every cut after the first.
    if (si > 0) play(s.start, "whoosh", () => whoosh(0.5), 0.09, "sfx", 0.3, 0, 0.5);
  });

  // The data plays along.
  for (const h of plan.hits) {
    const at = h.t;
    if (h.kind === "mallet") {
      const m = 72 + K + deg(h.note);
      play(at, `mallet${m}`, () => mallet(m), 0.16 * h.gain, "sfx", 0.25, 0.25);
    } else if (h.kind === "glock") {
      const m = 84 + K + deg(h.note);
      play(at, `bell${m}:1.2`, () => bell(m, 1.2), 0.1 * h.gain, "sfx", 0.45, 0.35);
    } else if (h.kind === "pop") {
      const m = 79 + K + deg(h.note);
      play(at, `pop${m}`, () => popV(m), 0.16 * h.gain, "sfx", 0.25, 0.2);
    } else if (h.kind === "drop") {
      const m = 67 + K + deg(h.note);
      play(at, `drop${m}`, () => dropV(m), 0.12 * h.gain, "sfx", 0.3);
    } else if (h.kind === "block") {
      const m = 72 + K + deg(h.note);
      play(at, `block${m}`, () => blockV(m), 0.22 * h.gain, "sfx", 0.2, 0.15);
    } else if (h.kind === "thump") {
      const m = 72 + K + deg(h.note);
      play(at, `thump${m}`, () => thump(m), 0.55 * h.gain, "sfx", 0.35);
      ducks.push(at);
    }
  }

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

  // Sidechain: the music pumps under every kick, the house sound.
  ducks.sort((a, b) => a - b);
  const rec = beat * 0.7 * SR;
  for (let d = 0; d < ducks.length; d++) {
    const from = Math.round(ducks[d] * SR);
    const to = d + 1 < ducks.length ? Math.min(len, Math.round(ducks[d + 1] * SR)) : len;
    for (let j = Math.max(0, from); j < to; j++) {
      const x = Math.min(1, (j - from) / rec);
      const g = 0.25 + 0.75 * x * x * (3 - 2 * x);
      stems.music[0][j] *= g;
      stems.music[1][j] *= g;
    }
  }

  await breathe();
  return master(plan, stems, len);
}

/**
 * The shared effects and the master bus, in plain JS: a tempo-synced delay,
 * a Freeverb-style room, a glue compressor and a limiter. Chrome's offline
 * convolver alone takes several seconds over a minute of audio; this takes
 * a fraction of one.
 */
async function master(plan: Plan, s: Record<"drums" | "music" | "sfx" | "rev" | "dly", Float32Array[]>, len: number): Promise<AudioBuffer> {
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
