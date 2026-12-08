/**
 * The soundtrack, synthesised for each video, so there's no licence to buy and
 * no two years sound the same. It's rendered into one AudioBuffer: the player
 * plays it and the MP4 encoder takes it, so what you hear in the preview is
 * exactly what's in the file.
 *
 * Layers: kick, clap, hats, sub bass (ducked under the kick), a detuned pad,
 * a plucked arpeggio through a tempo-synced delay, and a bell lead for the
 * reveal, all in one reverb. Sound design follows the pictures: a heartbeat as
 * the line draws, a whoosh on each cut, ticks while numbers count, a riser into
 * the personality and an impact when it lands.
 *
 * How it's made fast: each distinct sound (a kick, a C pluck, a pad chord) is
 * synthesised once into a short buffer, the arrangement mixes those buffers
 * into stems in plain JS, and one final pass adds reverb, delay and the master
 * compressor. Building the whole minute as a single Web Audio graph instead
 * takes Chrome longer than the music lasts.
 */

import { COUNT_LEN, type Plan, type Scene } from "./timeline";

const SR = 48000;

// A minor-key loop, one chord a bar: i – VI – III – VII.
const PROGRESSION = [
  [0, 3, 7],
  [-4, 0, 3],
  [3, 7, 10],
  [-2, 2, 5],
];
const ROOTS = [0, -4, 3, -2];
// Bell motif for the reveal, over two bars: [semitones, beat].
const MOTIF: [number, number][] = [[12, 0], [15, 0.75], [19, 1.5], [17, 2.5], [15, 3], [12, 4], [10, 4.75], [12, 5.5], [7, 6.5]];

const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
/** Hands the main thread back between heavy passes so the page stays responsive. */
const breathe = () => new Promise((r) => setTimeout(r, 0));

type Stem = "drums" | "music" | "sfx";
type Build = (ctx: OfflineAudioContext, out: AudioNode, noise: AudioBuffer) => void;
interface Hit {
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
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return (noiseCache = b);
}

// ── Voices: each renders one sound at full velocity, starting at 0 ──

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

const V: Record<"kick" | "clap" | "hat" | "openHat" | "crash" | "heartbeat" | "impact", [number, Build]> = {
  kick: [0.5, ((ctx, out, n) => {
    const o = osc(ctx, "sine", 155, 0, 0.45);
    o.frequency.setValueAtTime(155, 0);
    o.frequency.exponentialRampToValueAtTime(46, 0.11);
    o.connect(env(ctx, out, 0.002, 0.38));
    noiseSrc(ctx, n, 0, 0.02).connect(filter(ctx, "highpass", 3000)).connect(env(ctx, out, 0.001, 0.015, 0, 0.25));
  }) as Build],
  clap: [0.4, ((ctx, out, n) => {
    noiseSrc(ctx, n, 0, 0.25, 0.9).connect(filter(ctx, "bandpass", 1700, 0.9)).connect(env(ctx, out, 0.003, 0.2));
    osc(ctx, "triangle", 200, 0, 0.12).connect(env(ctx, out, 0.002, 0.08, 0, 0.35));
  }) as Build],
  hat: [0.12, ((ctx, out, n) => {
    noiseSrc(ctx, n, 0, 0.06, 1.4).connect(filter(ctx, "highpass", 7500)).connect(env(ctx, out, 0.001, 0.04));
  }) as Build],
  openHat: [0.35, ((ctx, out, n) => {
    noiseSrc(ctx, n, 0, 0.3, 1.7).connect(filter(ctx, "highpass", 7500)).connect(env(ctx, out, 0.001, 0.22));
  }) as Build],
  crash: [2.5, ((ctx, out, n) => {
    noiseSrc(ctx, n, 0, 2.4, 0.1).connect(filter(ctx, "highpass", 5000)).connect(env(ctx, out, 0.002, 2.2));
  }) as Build],
  heartbeat: [0.6, ((ctx, out) => {
    for (const [dt, v, f] of [[0, 0.9, 80], [0.2, 0.6, 66]] as const) {
      const o = osc(ctx, "sine", f, dt, 0.3);
      o.frequency.setValueAtTime(f, dt);
      o.frequency.exponentialRampToValueAtTime(38, dt + 0.16);
      o.connect(env(ctx, out, 0.004, 0.22, dt, v));
    }
  }) as Build],
  impact: [1.9, ((ctx, out, n) => {
    const o = osc(ctx, "sine", 90, 0, 1.8);
    o.frequency.setValueAtTime(90, 0);
    o.frequency.exponentialRampToValueAtTime(28, 1.2);
    o.connect(env(ctx, out, 0.003, 1.6, 0, 0.9));
    const lp = filter(ctx, "lowpass", 5000);
    lp.frequency.setValueAtTime(5000, 0);
    lp.frequency.exponentialRampToValueAtTime(200, 1);
    noiseSrc(ctx, n, 0, 1.5).connect(lp).connect(env(ctx, out, 0.002, 1.4, 0, 0.5));
  }) as Build],
};

const pluck = (midi: number): [number, Build] => [0.45, (ctx, out) => {
  const lp = filter(ctx, "lowpass", 5200);
  lp.frequency.setValueAtTime(5200, 0);
  lp.frequency.exponentialRampToValueAtTime(700, 0.22);
  lp.connect(env(ctx, out, 0.002, 0.3));
  osc(ctx, "triangle", hz(midi), 0, 0.4).connect(lp);
  const sq = ctx.createGain();
  sq.gain.value = 0.35;
  osc(ctx, "square", hz(midi), 0, 0.4).connect(sq).connect(lp);
}];

const bass = (midi: number, dur: number): [number, Build] => [dur + 0.1, (ctx, out) => {
  const lp = filter(ctx, "lowpass", 900);
  lp.frequency.setValueAtTime(900, 0);
  lp.frequency.exponentialRampToValueAtTime(220, dur);
  lp.connect(env(ctx, out, 0.006, dur));
  const saw = ctx.createGain();
  saw.gain.value = 0.5;
  osc(ctx, "sawtooth", hz(midi), 0, dur + 0.05).connect(saw).connect(lp);
  osc(ctx, "sine", hz(midi), 0, dur + 0.05).connect(lp);
}];

const pad = (notes: number[], dur: number, bright: number): [number, Build] => [dur + 0.8, (ctx, out) => {
  const lp = filter(ctx, "lowpass", bright * 0.6);
  lp.frequency.setValueAtTime(bright * 0.6, 0);
  lp.frequency.linearRampToValueAtTime(bright, dur * 0.6);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, 0);
  g.gain.linearRampToValueAtTime(1, Math.min(0.5, dur * 0.3));
  g.gain.setValueAtTime(1, dur - 0.1);
  g.gain.linearRampToValueAtTime(0.0001, dur + 0.6);
  lp.connect(g).connect(out);
  for (const nn of notes)
    for (const cents of [-9, 0, 9]) {
      const o = osc(ctx, "sawtooth", hz(nn), 0, dur + 0.7);
      o.detune.value = cents;
      const pan = ctx.createStereoPanner();
      pan.pan.value = cents / 14;
      o.connect(pan).connect(lp);
    }
}];

const bell = (midi: number, len: number): [number, Build] => [len + 0.2, (ctx, out) => {
  const e = env(ctx, out, 0.003, len);
  for (const [mult, gain] of [[1, 1], [2, 0.35], [3.01, 0.15], [4.2, 0.08]]) {
    const g = ctx.createGain();
    g.gain.value = gain;
    osc(ctx, "sine", hz(midi) * mult, 0, len + 0.1).connect(g).connect(e);
  }
}];

const tick = (i: number): [number, Build] => [0.06, (ctx, out) => {
  osc(ctx, "sine", 1800 + i * 40, 0, 0.05).connect(env(ctx, out, 0.001, 0.03));
}];

/** A whoosh is built around the cut: `lead` seconds of rise, then a tail. */
const whoosh = (lead: number): [number, Build] => [lead + 0.4, (ctx, out, n) => {
  const t = lead;
  const bp = filter(ctx, "bandpass", 350, 1.4);
  bp.frequency.setValueAtTime(350, 0);
  bp.frequency.exponentialRampToValueAtTime(6500, t);
  bp.frequency.exponentialRampToValueAtTime(1200, t + 0.25);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, 0);
  g.gain.exponentialRampToValueAtTime(1, t - 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
  const pan = ctx.createStereoPanner();
  pan.pan.setValueAtTime(-0.6, 0);
  pan.pan.linearRampToValueAtTime(0.6, t + 0.3);
  noiseSrc(ctx, n, 0, t + 0.35, 0.5).connect(bp).connect(g).connect(pan).connect(out);
}];

const riser = (dur: number): [number, Build] => [dur + 0.05, (ctx, out, n) => {
  const hp = filter(ctx, "highpass", 400);
  hp.frequency.setValueAtTime(400, 0);
  hp.frequency.exponentialRampToValueAtTime(9000, dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, 0);
  g.gain.exponentialRampToValueAtTime(1, dur);
  g.gain.setValueAtTime(0.0001, dur + 0.01);
  noiseSrc(ctx, n, 0, dur, 0.2).connect(hp).connect(g).connect(out);
  const o = osc(ctx, "sawtooth", 110, 0, dur + 0.02);
  o.frequency.setValueAtTime(110, 0);
  o.frequency.exponentialRampToValueAtTime(880, dur);
  const og = ctx.createGain();
  og.gain.setValueAtTime(0.0001, 0);
  og.gain.exponentialRampToValueAtTime(0.23, dur);
  og.gain.setValueAtTime(0.0001, dur + 0.01);
  o.connect(filter(ctx, "lowpass", 2400)).connect(og).connect(out);
}];

async function renderVoice([len, build]: [number, Build]): Promise<AudioBuffer> {
  const ctx = new OfflineAudioContext(2, Math.ceil(len * SR), SR);
  build(ctx, ctx.destination, noise());
  return ctx.startRendering();
}

// ── The arrangement ──

export async function renderScore(plan: Plan): Promise<AudioBuffer> {
  const { beat, bar } = plan;
  const voices = new Map<string, [number, Build]>();
  const hits: Hit[] = [];
  const ducks: number[] = [];

  const play = (t: number, id: string, make: () => [number, Build], gain: number, stem: Stem, rev = 0, dly = 0, lead = 0) => {
    if (!voices.has(id)) voices.set(id, make());
    hits.push({ t: t - lead, voice: id, gain, stem, rev, dly });
  };
  const kick = (t: number, v = 1) => {
    play(t, "kick", () => V.kick, v, "drums");
    ducks.push(t);
  };
  const clap = (t: number, v = 0.55) => play(t, "clap", () => V.clap, v, "drums", 0.25);
  const hat = (t: number, open: boolean, v: number) => play(t, open ? "openHat" : "hat", () => (open ? V.openHat : V.hat), v, "drums");
  const n = (x: number) => x.toFixed(3);

  const k = plan.key;
  const BASS = 33 + k; // A1
  const PAD = 57 + k; // A3
  const ARP = 69 + k; // A4
  const months = plan.recap.contributions?.monthly ?? [];
  const busiest = Math.max(1, ...months);
  let barIndex = 0;

  plan.scenes.forEach((s: Scene, si: number) => {
    for (let b = 0; b < s.bars; b++, barIndex++) {
      const t0 = s.start + b * bar;
      const chord = PROGRESSION[barIndex % 4].map((x) => PAD + x);
      const root = BASS + ROOTS[barIndex % 4];
      const padAt = (v: number, bright: number) =>
        play(t0, `pad${chord}:${n(bar)}:${bright}`, () => pad(chord, bar, bright), v, "music", 0.9);
      const bassAt = (t: number, dur: number, v: number) => play(t, `bass${root}:${n(dur)}`, () => bass(root, dur), v, "music");
      const pluckAt = (t: number, midi: number, v: number) => play(t, `pluck${midi}`, () => pluck(midi), v, "music", 0.25, 0.55);

      if (s.section === "open") {
        padAt(0.05, 700 + b * 500);
        if (b === 0) {
          for (const at of [1.5, 3.5]) {
            play(t0 + beat * at, "heartbeat", () => V.heartbeat, 1, "sfx", 0.15);
            ducks.push(t0 + beat * at);
          }
        } else {
          play(t0, "impact", () => V.impact, 0.55, "sfx", 0.8);
          bassAt(t0, bar * 0.9, 0.3);
          for (let i = 0; i < 4; i++) pluckAt(t0 + i * beat, ARP + chord[i % 3] - PAD, 0.07);
        }
        continue;
      }

      if (s.section === "build") {
        padAt(0.06, 3000);
        play(t0, `riser${n(bar)}`, () => riser(bar - beat * 0.25), 0.35, "sfx", 0.4);
        // A snare roll speeding up: eighths, sixteenths, then thirty-seconds.
        let t = t0;
        for (const [step, until] of [[beat / 2, 2], [beat / 4, 3], [beat / 8, 3.75]] as const)
          while (t < t0 + beat * until - 1e-6) {
            clap(t, 0.12 + ((t - t0) / bar) * 0.4);
            t += step;
          }
        continue;
      }

      const outro = s.section === "outro";
      const drop = s.section === "drop";
      const fade = outro && b === s.bars - 1;

      padAt(fade ? 0.05 : 0.07, drop ? 2600 : 1500);

      if (fade) {
        // The last bar rings out: no drums, one long bass note and a bell.
        bassAt(t0, bar, 0.3);
        play(t0, `bell${ARP + 12}:3`, () => bell(ARP + 12, 3), 0.12, "music", 0.6, 0.3);
        continue;
      }

      for (let i = 0; i < 4; i++) {
        const t = t0 + i * beat;
        if (plan.halfTime) {
          if (i === 0 || (i === 2 && b % 2 === 1)) kick(t);
          if (i === 2) clap(t);
        } else {
          kick(t, i === 0 ? 1 : 0.9);
          if (i % 2 === 1) clap(t);
        }
        if (!outro) {
          hat(t + beat / 2, true, 0.1);
          hat(t, false, 0.08);
          hat(t + beat * 0.25, false, 0.05);
          hat(t + beat * 0.75, false, 0.06);
        }
      }
      if (b === 0 && (si === 1 || drop)) play(t0, "crash", () => V.crash, 0.22, "drums", 0.4);

      // Bass: a note on the one, then the offbeats, the house pump.
      for (let i = 0; i < 8; i++) if (i === 0 || i % 2 === 1) bassAt(t0 + i * (beat / 2), beat * 0.45, 0.42);

      // Arpeggio in sixteenths, louder in the bars that stand for busier months.
      const energy = 0.06 + 0.06 * ((months[barIndex % 12] ?? 0) / busiest);
      const shape = [0, 1, 2, 1, 2, 0, 1, 2];
      for (let i = 0; i < 16; i++) {
        if (outro && i % 2) continue;
        const note = chord[shape[i % 8]] - PAD + ARP + (i >= 8 && drop ? 12 : 0);
        pluckAt(t0 + i * (beat / 4), note, i % 4 === 0 ? energy * 1.3 : energy);
      }

      if (drop && b < 2)
        for (const [semi, at] of MOTIF)
          if (at >= b * 4 && at < b * 4 + 4) play(t0 + (at - b * 4) * beat, `bell${ARP + semi}:1.6`, () => bell(ARP + semi, 1.6), 0.14, "music", 0.6, 0.3);
    }
  });

  // ── Cues from the pictures ──
  for (const s of plan.scenes) {
    if (s.key !== "open" && s.key !== "archetype") {
      const lead = s.key === "intro" ? 1.2 : 0.55;
      play(s.start, `whoosh${lead}`, () => whoosh(lead), 0.32, "sfx", 0.3, 0, lead);
    }
    if (s.key === "intro" || s.key === "archetype") {
      play(s.start, "impact", () => V.impact, s.key === "intro" ? 0.8 : 1, "sfx", 0.8);
      ducks.push(s.start);
    }
    if (s.countAt !== undefined) {
      const count = 22;
      for (let i = 0; i < count; i++) {
        // Spaced like the count-up's easing: fast, then slowing to the final value.
        const x = 1 - Math.cbrt(1 - i / count);
        play(s.start + s.countAt + x * COUNT_LEN, `tick${i}`, () => tick(i), 0.06, "sfx");
      }
    }
    if (s.key === "stars")
      [0, 3, 7, 10, 12, 15].forEach((semi, i) =>
        play(s.start + beat * (2 + i * 0.5), `bell${ARP + 12 + semi}:1.2`, () => bell(ARP + 12 + semi, 1.2), 0.07, "music", 0.6, 0.3),
      );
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
  for (const [n, h] of hits.entries()) {
    if (n % 150 === 149) await breathe();
    const buf = rendered.get(h.voice)!;
    const at = Math.round(h.t * SR);
    for (let ch = 0; ch < 2; ch++) {
      const src = buf.getChannelData(ch);
      add(stems[h.stem][ch], src, at, h.gain);
      if (h.rev) add(stems.rev[ch], src, at, h.gain * h.rev);
      if (h.dly) add(stems.dly[ch], src, at, h.gain * h.dly);
    }
  }

  // The music ducks under every kick and recovers over most of a beat.
  ducks.sort((a, b) => a - b);
  const rec = beat * 0.6 * SR;
  for (let d = 0; d < ducks.length; d++) {
    const from = Math.round(ducks[d] * SR);
    const to = d + 1 < ducks.length ? Math.min(len, Math.round(ducks[d + 1] * SR)) : len;
    for (let j = Math.max(0, from); j < to; j++) {
      const g = 0.35 + 0.65 * Math.min(1, (j - from) / rec);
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
    for (let j = 0; j < len; j++) out[ch][j] = s.drums[ch][j] * 0.9 + s.music[ch][j] + s.sfx[ch][j] * 0.75;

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
  stage(-14, 3.5, 0.006, 0.2, 2.8);
  await breathe();
  stage(-1.5, 30, 0.0005, 0.06, 1);

  // A soft clipper catches the few transients the limiter lets through.
  for (const d of [L, R])
    for (let j = 0; j < len; j++) {
      const x = d[j];
      const m = Math.abs(x);
      if (m > 0.8) d[j] = Math.sign(x) * (0.8 + 0.2 * Math.tanh((m - 0.8) / 0.2));
    }

  // Fade the last half second, then set the peak just under full scale.
  const f0 = Math.round(Math.max(0, plan.duration - 0.6) * SR);
  const f1 = Math.round(plan.duration * SR);
  for (let j = f0; j < len; j++) {
    const g = j >= f1 ? 0 : 1 - (j - f0) / (f1 - f0);
    L[j] *= g;
    R[j] *= g;
  }
  peak = 0;
  for (let j = 0; j < len; j++) peak = Math.max(peak, Math.abs(L[j]), Math.abs(R[j]));
  const g = peak > 0 ? 0.89 / peak : 1;
  const buf = new AudioBuffer({ length: len, numberOfChannels: 2, sampleRate: SR });
  const bl = buf.getChannelData(0);
  const br = buf.getChannelData(1);
  for (let j = 0; j < len; j++) {
    bl[j] = L[j] * g;
    br[j] = R[j] * g;
  }
  return buf;
}
