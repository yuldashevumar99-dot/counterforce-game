type Cue = 'select' | 'order' | 'scan' | 'launch' | 'intercept' | 'impact' | 'alarm' | 'victory' | 'error';

const noiseBuffers = new WeakMap<BaseAudioContext, AudioBuffer>();

/** A short crack, low-frequency blast and rolling noise tail, synthesized without external assets. */
export function buildExplosionGraph(context: BaseAudioContext, destination: AudioNode, power = 180, pan = 0): void {
  const now = context.currentTime;
  const strength = Math.max(0.25, Math.min(1.25, Math.sqrt(Math.max(1, power) / 180)));
  let buffer = noiseBuffers.get(context);
  if (!buffer) {
    buffer = context.createBuffer(1, Math.ceil(context.sampleRate * 1.4), context.sampleRate);
    const data = buffer.getChannelData(0);
    let seed = 73123, low = 0;
    for (let i = 0; i < data.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const white = seed / 2147483648 - 1;
      low = (low + white * 0.05) / 1.025;
      data[i] = white * 0.4 + low * 0.6;
    }
    noiseBuffers.set(context, buffer);
  }
  const position = context.createStereoPanner();
  position.pan.value = Math.max(-0.75, Math.min(0.75, pan));
  position.connect(destination);
  const blast = context.createOscillator();
  const bass = context.createGain();
  blast.type = 'sine';
  blast.frequency.setValueAtTime(115, now);
  blast.frequency.exponentialRampToValueAtTime(27, now + 0.55);
  bass.gain.setValueAtTime(0.001, now);
  bass.gain.exponentialRampToValueAtTime(0.9 * strength, now + 0.008);
  bass.gain.exponentialRampToValueAtTime(0.001, now + 0.7);
  blast.connect(bass); bass.connect(position);
  blast.start(now); blast.stop(now + 0.75);
  blast.onended = () => { blast.disconnect(); bass.disconnect(); };
  const noise = context.createBufferSource();
  const filter = context.createBiquadFilter();
  const envelope = context.createGain();
  noise.buffer = buffer;
  filter.type = 'lowpass'; filter.Q.value = 0.7;
  filter.frequency.setValueAtTime(4500, now);
  filter.frequency.exponentialRampToValueAtTime(160, now + 1.2);
  envelope.gain.setValueAtTime(0.001, now);
  envelope.gain.exponentialRampToValueAtTime(1.15 * strength, now + 0.004);
  envelope.gain.exponentialRampToValueAtTime(0.24 * strength, now + 0.12);
  envelope.gain.exponentialRampToValueAtTime(0.001, now + 1.3);
  noise.connect(filter); filter.connect(envelope); envelope.connect(position);
  noise.start(now); noise.stop(now + 1.4);
  noise.onended = () => { noise.disconnect(); filter.disconnect(); envelope.disconnect(); position.disconnect(); };
}

/** Procedural audio is original, tiny, and has no external streaming or licensing dependency. */
export class CommandAudio {
  private context: AudioContext | null = null;
  private gain: GainNode | null = null;
  private enabled = true;
  private lastAlarm = 0;
  private lastImpact = -Infinity;
  readonly stats = { impactsTriggered: 0, impactsPlayed: 0, lastPower: 0 };

  enable(enabled: boolean): void {
    this.enabled = enabled;
    if (this.gain && this.context) this.gain.gain.setTargetAtTime(enabled ? 0.18 : 0, this.context.currentTime, 0.04);
  }

  unlock(): void {
    try { if (!this.context) {
      this.context = new AudioContext();
      this.gain = this.context.createGain();
      this.gain.gain.value = this.enabled ? 0.18 : 0;
      this.gain.connect(this.context.destination);
    }
    if (this.context.state === 'suspended') void this.context.resume().catch(() => {});
    } catch { /* Audio is optional; restrictive browser settings must not block play. */ }
  }

  cue(cue: Cue): void {
    if (cue === 'impact') { this.impact(); return; }
    if (!this.enabled || !this.context || !this.gain) return;
    const now = this.context.currentTime;
    if (cue === 'alarm' && now - this.lastAlarm < 2) return;
    if (cue === 'alarm') this.lastAlarm = now;
    const notes: Record<Cue, number[]> = {
      select: [640], order: [520, 780], scan: [330, 550, 880], launch: [130, 95],
      intercept: [940, 430], impact: [65, 38], alarm: [720, 580, 720], victory: [392, 494, 587, 784], error: [170, 150],
    };
    for (const [i, frequency] of notes[cue].entries()) {
      const start = now + i * 0.075;
      const oscillator = this.context.createOscillator();
      const envelope = this.context.createGain();
      oscillator.type = cue === 'launch' ? 'triangle' : 'sine';
      oscillator.frequency.setValueAtTime(frequency, start);
      oscillator.frequency.exponentialRampToValueAtTime(Math.max(20, frequency * 0.94), start + 0.18);
      envelope.gain.setValueAtTime(0.001, start);
      envelope.gain.exponentialRampToValueAtTime(cue === 'alarm' ? 0.18 : 0.24, start + 0.008);
      envelope.gain.exponentialRampToValueAtTime(0.001, start + 0.16);
      oscillator.connect(envelope); envelope.connect(this.gain);
      oscillator.start(start); oscillator.stop(start + 0.45);
      oscillator.onended = () => { oscillator.disconnect(); envelope.disconnect(); };
    }
  }

  impact(power = 180, pan = 0): void {
    this.stats.impactsTriggered++; this.stats.lastPower = power;
    if (!this.enabled || !this.context || !this.gain || this.context.state !== 'running') return;
    const now = this.context.currentTime;
    // Same-tick salvos form one layered blast instead of dozens of clipping voices.
    if (now - this.lastImpact < 0.06) return;
    this.lastImpact = now;
    buildExplosionGraph(this.context, this.gain, power, pan);
    this.stats.impactsPlayed++;
  }
}
