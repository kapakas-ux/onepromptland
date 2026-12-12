export type SurfaceType = 'sand' | 'grass' | 'wood' | 'water';
export type AnimalSpecies = 'cow' | 'pig' | 'chicken' | 'seagull';

export interface AmbientParams {
  dt: number;
  distToShore: number;
  isNight: number;
  fireProximity: number;
  tripIntensity: number;
  underwater: boolean;
}

interface NoiseBuffers {
  white: AudioBuffer;
  pink: AudioBuffer;
  brown: AudioBuffer;
}

function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function randomRange(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const g = globalThis as typeof globalThis & {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

/**
 * Procedural Web Audio API sound engine for ambient island soundscapes and one-shot SFX.
 * Generates all audio dynamically via noise buffers, oscillators, and filter graphs.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private initialized = false;
  private muted = false;

  // Master graph
  private masterGain: GainNode | null = null;
  private masterLowpass: BiquadFilterNode | null = null;
  private sfxBus: GainNode | null = null;

  // Reusable noise buffers
  private buffers: NoiseBuffers | null = null;

  // Continuous ambient layer nodes
  private surfGain: GainNode | null = null;
  private surfFoamGain: GainNode | null = null;
  private surfFilter: BiquadFilterNode | null = null;
  private breezeGain: GainNode | null = null;
  private cricketsGain: GainNode | null = null;
  private fireGain: GainNode | null = null;
  private tripGain: GainNode | null = null;
  private tripFilter: BiquadFilterNode | null = null;

  // Continuous sources & LFOs for clean shutdown
  private continuousSources: AudioScheduledSourceNode[] = [];
  private continuousNodes: AudioNode[] = [];

  // Frame-driven procedural timers for sporadic ambient events
  private cricketTimer = 0.6;
  private crackleTimer = 0.2;
  private wasUnderwater = false;

  public init(): void {
    if (this.initialized) {
      this.resumeIfSuspended();
      return;
    }

    const AudioCtx = getAudioContextCtor();
    if (!AudioCtx) return;

    let ctx: AudioContext;
    try {
      ctx = new AudioCtx();
    } catch {
      return;
    }

    this.ctx = ctx;
    this.initialized = true;
    this.resumeIfSuspended();

    const now = ctx.currentTime;

    // Master chain: [ambientBus, sfxBus] -> masterLowpass -> compressor -> masterGain -> destination
    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(this.muted ? 0 : 0.85, now);

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-16, now);
    compressor.knee.setValueAtTime(18, now);
    compressor.ratio.setValueAtTime(3.2, now);
    compressor.attack.setValueAtTime(0.008, now);
    compressor.release.setValueAtTime(0.22, now);

    const masterLowpass = ctx.createBiquadFilter();
    masterLowpass.type = 'lowpass';
    masterLowpass.frequency.setValueAtTime(20000, now);
    masterLowpass.Q.setValueAtTime(0.7, now);

    const ambientBus = ctx.createGain();
    ambientBus.gain.setValueAtTime(0.85, now);

    const sfxBus = ctx.createGain();
    sfxBus.gain.setValueAtTime(0.9, now);

    ambientBus.connect(masterLowpass);
    sfxBus.connect(masterLowpass);
    masterLowpass.connect(compressor);
    compressor.connect(masterGain);
    masterGain.connect(ctx.destination);

    this.masterGain = masterGain;
    this.masterLowpass = masterLowpass;
    this.sfxBus = sfxBus;
    this.continuousNodes.push(masterGain, compressor, masterLowpass, ambientBus, sfxBus);

    this.buffers = {
      white: this.createNoiseBuffer(ctx, 'white', 3),
      pink: this.createNoiseBuffer(ctx, 'pink', 3),
      brown: this.createNoiseBuffer(ctx, 'brown', 4),
    };

    this.buildAmbientLayers(ctx, ambientBus, this.buffers);
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (!this.ctx || !this.masterGain) return;

    const now = this.ctx.currentTime;
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.85, now, 0.03);

    if (!muted) {
      this.resumeIfSuspended();
    }
  }

  public toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  public updateAmbient(params: AmbientParams): void {
    if (!this.initialized || !this.ctx || !this.masterLowpass) return;

    const ctx = this.ctx;
    if (ctx.state === 'suspended' && !this.muted) {
      this.resumeIfSuspended();
    }

    const now = ctx.currentTime;
    const dt = clamp(params.dt, 0, 0.25);
    const timeConstant = Math.max(0.06, Math.min(0.35, dt > 0 ? dt * 2.5 : 0.12));

    const dist = Math.max(0, params.distToShore);
    const isNight = clamp01(params.isNight);
    const fireProx = clamp01(params.fireProximity);
    const trip = clamp01(params.tripIntensity);
    const underwater = Boolean(params.underwater);

    // Underwater muffling on master filter
    const targetCutoff = underwater ? 360 : 20000;
    const targetQ = underwater ? 1.4 : 0.7;
    this.masterLowpass.frequency.setTargetAtTime(targetCutoff, now, underwater ? 0.08 : 0.14);
    this.masterLowpass.Q.setTargetAtTime(targetQ, now, 0.1);

    // Trigger subtle submersion bubble cue on transition underwater
    if (underwater && !this.wasUnderwater && !this.muted) {
      this.triggerSubmergeCue(ctx, now);
    }
    this.wasUnderwater = underwater;

    // 1. Ocean surf: louder near shore, muted slightly deeper inland
    if (this.surfGain && this.surfFoamGain && this.surfFilter) {
      const shoreFalloff = Math.exp(-dist / 45);
      const targetSurf = underwater ? 0.24 : 0.04 + 0.34 * shoreFalloff;
      const targetFoam = underwater ? 0.0 : 0.16 * Math.exp(-dist / 22);
      const targetSurfBaseFreq = underwater ? 220 : 320 + 220 * shoreFalloff;

      this.surfGain.gain.setTargetAtTime(targetSurf, now, timeConstant);
      this.surfFoamGain.gain.setTargetAtTime(targetFoam, now, timeConstant);
      this.surfFilter.frequency.setTargetAtTime(targetSurfBaseFreq, now, timeConstant);
    }

    // 2. Island breeze: gentler when underwater
    if (this.breezeGain) {
      const targetBreeze = underwater ? 0.01 : 0.12 + 0.05 * (1 - Math.exp(-dist / 30));
      this.breezeGain.gain.setTargetAtTime(targetBreeze, now, timeConstant);
    }

    // 3. Night crickets: fade in smoothly with isNight, suppressed underwater
    if (this.cricketsGain) {
      const targetCrickets = underwater ? 0 : 0.18 * isNight;
      this.cricketsGain.gain.setTargetAtTime(targetCrickets, now, timeConstant);
    }

    if (!this.muted && !underwater && isNight > 0.05 && dt > 0) {
      this.cricketTimer -= dt * (0.6 + 0.7 * isNight);
      if (this.cricketTimer <= 0) {
        this.triggerCricketChirp(ctx, now);
        this.cricketTimer = randomRange(0.45, 1.35);
      }
    }

    // 4. Campfire warmth & crackle pops scaled by fireProximity
    if (this.fireGain) {
      const targetFire = underwater ? 0 : 0.36 * fireProx;
      this.fireGain.gain.setTargetAtTime(targetFire, now, timeConstant);
    }

    if (!this.muted && !underwater && fireProx > 0.05 && dt > 0) {
      this.crackleTimer -= dt * (0.5 + 1.4 * fireProx);
      if (this.crackleTimer <= 0) {
        this.triggerFireCrackle(ctx, now, fireProx);
        this.crackleTimer = randomRange(0.07, 0.34);
      }
    }

    // 5. Psychedelic trip shimmer pad
    if (this.tripGain && this.tripFilter) {
      const targetTrip = 0.24 * Math.pow(trip, 1.15);
      const targetTripQ = 2.5 + 4.5 * trip;
      this.tripGain.gain.setTargetAtTime(targetTrip, now, timeConstant);
      this.tripFilter.Q.setTargetAtTime(targetTripQ, now, timeConstant);
    }
  }

  public playFootstep(surface: SurfaceType): void {
    const ctx = this.prepareSfx();
    if (!ctx || !this.sfxBus || !this.buffers) return;

    const now = ctx.currentTime;
    const pitchJitter = randomRange(0.92, 1.09);

    switch (surface) {
      case 'sand': {
        // Soft granular crunch + muted low heel thud
        const crunch = this.createNoiseShot(ctx, this.buffers.pink, now, 0.09);
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(1150 * pitchJitter, now);
        filter.Q.setValueAtTime(1.1, now);

        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(0.18, now + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.085);

        crunch.connect(filter);
        filter.connect(gain);
        gain.connect(this.sfxBus);

        this.playToneEnvelope(ctx, {
          type: 'sine',
          startFreq: 95 * pitchJitter,
          endFreq: 52,
          duration: 0.06,
          peakGain: 0.11,
          startTime: now,
        });
        break;
      }

      case 'grass': {
        // Light leafy swish + soft ground tap
        const swish = this.createNoiseShot(ctx, this.buffers.white, now, 0.1);
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(2600 * pitchJitter, now);
        filter.frequency.exponentialRampToValueAtTime(1500, now + 0.09);
        filter.Q.setValueAtTime(1.4, now);

        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(0.14, now + 0.014);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);

        swish.connect(filter);
        filter.connect(gain);
        gain.connect(this.sfxBus);

        this.playToneEnvelope(ctx, {
          type: 'triangle',
          startFreq: 110 * pitchJitter,
          endFreq: 62,
          duration: 0.045,
          peakGain: 0.07,
          startTime: now,
        });
        break;
      }

      case 'wood': {
        // Resonant hollow plank knock
        this.playToneEnvelope(ctx, {
          type: 'triangle',
          startFreq: 165 * pitchJitter,
          endFreq: 88,
          duration: 0.07,
          peakGain: 0.22,
          startTime: now,
        });
        this.playToneEnvelope(ctx, {
          type: 'sine',
          startFreq: 370 * pitchJitter,
          endFreq: 250,
          duration: 0.055,
          peakGain: 0.11,
          startTime: now,
        });

        const tap = this.createNoiseShot(ctx, this.buffers.pink, now, 0.04);
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(850 * pitchJitter, now);
        filter.Q.setValueAtTime(2.6, now);

        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.12, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.038);

        tap.connect(filter);
        filter.connect(gain);
        gain.connect(this.sfxBus);
        break;
      }

      case 'water': {
        // Shallow splash + liquid droplet pings
        const splash = this.createNoiseShot(ctx, this.buffers.pink, now, 0.17);
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(1100 * pitchJitter, now);
        filter.frequency.exponentialRampToValueAtTime(3200, now + 0.06);
        filter.frequency.exponentialRampToValueAtTime(1300, now + 0.16);
        filter.Q.setValueAtTime(1.0, now);

        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(0.24, now + 0.018);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.165);

        splash.connect(filter);
        filter.connect(gain);
        gain.connect(this.sfxBus);

        this.playToneEnvelope(ctx, {
          type: 'sine',
          startFreq: 190,
          endFreq: 95,
          duration: 0.09,
          peakGain: 0.14,
          startTime: now,
        });
        this.playToneEnvelope(ctx, {
          type: 'sine',
          startFreq: 680 * pitchJitter,
          endFreq: 1120 * pitchJitter,
          duration: 0.045,
          peakGain: 0.06,
          startTime: now + 0.035,
        });
        break;
      }
    }
  }

  public playChop(): void {
    const ctx = this.prepareSfx();
    if (!ctx || !this.sfxBus || !this.buffers) return;

    const now = ctx.currentTime;
    const jitter = randomRange(0.93, 1.07);

    // Sharp axe-bite transient
    const crack = this.createNoiseShot(ctx, this.buffers.white, now, 0.055);
    const crackFilter = ctx.createBiquadFilter();
    crackFilter.type = 'bandpass';
    crackFilter.frequency.setValueAtTime(1950 * jitter, now);
    crackFilter.Q.setValueAtTime(1.7, now);

    const crackGain = ctx.createGain();
    crackGain.gain.setValueAtTime(0.32, now);
    crackGain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);

    crack.connect(crackFilter);
    crackFilter.connect(crackGain);
    crackGain.connect(this.sfxBus);

    // Woody trunk resonance
    this.playToneEnvelope(ctx, {
      type: 'triangle',
      startFreq: 225 * jitter,
      endFreq: 105,
      duration: 0.13,
      peakGain: 0.34,
      startTime: now,
    });
    this.playToneEnvelope(ctx, {
      type: 'sine',
      startFreq: 450 * jitter,
      endFreq: 245,
      duration: 0.085,
      peakGain: 0.18,
      startTime: now,
    });

    // Splintering tail
    const wood = this.createNoiseShot(ctx, this.buffers.brown, now, 0.11);
    const woodFilter = ctx.createBiquadFilter();
    woodFilter.type = 'bandpass';
    woodFilter.frequency.setValueAtTime(620 * jitter, now);
    woodFilter.Q.setValueAtTime(2.2, now);

    const woodGain = ctx.createGain();
    woodGain.gain.setValueAtTime(0.24, now);
    woodGain.gain.exponentialRampToValueAtTime(0.001, now + 0.105);

    wood.connect(woodFilter);
    woodFilter.connect(woodGain);
    woodGain.connect(this.sfxBus);
  }

  public playTreeFall(): void {
    const ctx = this.prepareSfx();
    if (!ctx || !this.sfxBus || !this.buffers) return;

    const now = ctx.currentTime;

    // 1. Creaking timber groan (0.0s - 0.7s)
    const creakOsc = ctx.createOscillator();
    creakOsc.type = 'sawtooth';
    creakOsc.frequency.setValueAtTime(185, now);
    creakOsc.frequency.linearRampToValueAtTime(132, now + 0.25);
    creakOsc.frequency.linearRampToValueAtTime(162, now + 0.44);
    creakOsc.frequency.exponentialRampToValueAtTime(84, now + 0.72);

    const creakLfo = ctx.createOscillator();
    creakLfo.type = 'sine';
    creakLfo.frequency.setValueAtTime(22, now);
    const creakLfoGain = ctx.createGain();
    creakLfoGain.gain.setValueAtTime(18, now);
    creakLfo.connect(creakLfoGain);
    creakLfoGain.connect(creakOsc.frequency);

    const creakFilter = ctx.createBiquadFilter();
    creakFilter.type = 'bandpass';
    creakFilter.frequency.setValueAtTime(420, now);
    creakFilter.frequency.linearRampToValueAtTime(260, now + 0.7);
    creakFilter.Q.setValueAtTime(3.2, now);

    const creakGain = ctx.createGain();
    creakGain.gain.setValueAtTime(0.001, now);
    creakGain.gain.linearRampToValueAtTime(0.22, now + 0.12);
    creakGain.gain.linearRampToValueAtTime(0.28, now + 0.52);
    creakGain.gain.exponentialRampToValueAtTime(0.001, now + 0.74);

    creakOsc.connect(creakFilter);
    creakFilter.connect(creakGain);
    creakGain.connect(this.sfxBus);

    creakOsc.start(now);
    creakLfo.start(now);
    creakOsc.stop(now + 0.76);
    creakLfo.stop(now + 0.76);

    // 2. Heavy timber ground impact (0.68s - 1.2s)
    const impactTime = now + 0.68;
    this.playToneEnvelope(ctx, {
      type: 'sine',
      startFreq: 92,
      endFreq: 32,
      duration: 0.45,
      peakGain: 0.45,
      startTime: impactTime,
    });

    const crash = this.createNoiseShot(ctx, this.buffers.brown, impactTime, 0.52);
    const crashFilter = ctx.createBiquadFilter();
    crashFilter.type = 'lowpass';
    crashFilter.frequency.setValueAtTime(1200, impactTime);
    crashFilter.frequency.exponentialRampToValueAtTime(160, impactTime + 0.5);

    const crashGain = ctx.createGain();
    crashGain.gain.setValueAtTime(0.001, impactTime);
    crashGain.gain.linearRampToValueAtTime(0.42, impactTime + 0.02);
    crashGain.gain.exponentialRampToValueAtTime(0.001, impactTime + 0.51);

    crash.connect(crashFilter);
    crashFilter.connect(crashGain);
    crashGain.connect(this.sfxBus);

    // 3. Leafy canopy foliage rustle (0.72s - 1.55s)
    const rustleTime = now + 0.72;
    const foliage = this.createNoiseShot(ctx, this.buffers.pink, rustleTime, 0.85);
    const foliageFilter = ctx.createBiquadFilter();
    foliageFilter.type = 'bandpass';
    foliageFilter.frequency.setValueAtTime(1850, rustleTime);
    foliageFilter.frequency.exponentialRampToValueAtTime(620, rustleTime + 0.82);
    foliageFilter.Q.setValueAtTime(0.9, rustleTime);

    const foliageGain = ctx.createGain();
    foliageGain.gain.setValueAtTime(0.001, rustleTime);
    foliageGain.gain.linearRampToValueAtTime(0.28, rustleTime + 0.08);
    foliageGain.gain.exponentialRampToValueAtTime(0.001, rustleTime + 0.84);

    foliage.connect(foliageFilter);
    foliageFilter.connect(foliageGain);
    foliageGain.connect(this.sfxBus);
  }

  public playPickup(): void {
    const ctx = this.prepareSfx();
    if (!ctx || !this.sfxBus) return;

    const now = ctx.currentTime;
    const jitter = randomRange(0.96, 1.06);

    // Tactile upward pop
    this.playToneEnvelope(ctx, {
      type: 'sine',
      startFreq: 430 * jitter,
      endFreq: 920 * jitter,
      duration: 0.06,
      peakGain: 0.24,
      startTime: now,
    });

    // Subtle crisp harmonic ping
    this.playToneEnvelope(ctx, {
      type: 'triangle',
      startFreq: 1260 * jitter,
      endFreq: 1480 * jitter,
      duration: 0.075,
      peakGain: 0.1,
      startTime: now + 0.018,
    });
  }

  public playBuild(): void {
    const ctx = this.prepareSfx();
    if (!ctx || !this.sfxBus || !this.buffers) return;

    const now = ctx.currentTime;
    const jitter = randomRange(0.94, 1.06);

    // Hammered timber thud
    this.playToneEnvelope(ctx, {
      type: 'triangle',
      startFreq: 145 * jitter,
      endFreq: 58,
      duration: 0.15,
      peakGain: 0.36,
      startTime: now,
    });

    // Timber body knock
    const wood = this.createNoiseShot(ctx, this.buffers.brown, now, 0.12);
    const woodFilter = ctx.createBiquadFilter();
    woodFilter.type = 'bandpass';
    woodFilter.frequency.setValueAtTime(360 * jitter, now);
    woodFilter.Q.setValueAtTime(2.5, now);

    const woodGain = ctx.createGain();
    woodGain.gain.setValueAtTime(0.26, now);
    woodGain.gain.exponentialRampToValueAtTime(0.001, now + 0.115);

    wood.connect(woodFilter);
    woodFilter.connect(woodGain);
    woodGain.connect(this.sfxBus);

    // Crisp hammer-nail transient
    const hit = this.createNoiseShot(ctx, this.buffers.white, now, 0.025);
    const hitFilter = ctx.createBiquadFilter();
    hitFilter.type = 'bandpass';
    hitFilter.frequency.setValueAtTime(2400 * jitter, now);
    hitFilter.Q.setValueAtTime(3.0, now);

    const hitGain = ctx.createGain();
    hitGain.gain.setValueAtTime(0.2, now);
    hitGain.gain.exponentialRampToValueAtTime(0.001, now + 0.024);

    hit.connect(hitFilter);
    hitFilter.connect(hitGain);
    hitGain.connect(this.sfxBus);
  }

  public playDrink(): void {
    const ctx = this.prepareSfx();
    if (!ctx || !this.sfxBus || !this.buffers) return;

    const now = ctx.currentTime;

    // Two refreshing liquid gulps
    this.playToneEnvelope(ctx, {
      type: 'sine',
      startFreq: 260,
      endFreq: 590,
      duration: 0.085,
      peakGain: 0.2,
      startTime: now,
    });
    this.playToneEnvelope(ctx, {
      type: 'sine',
      startFreq: 310,
      endFreq: 690,
      duration: 0.09,
      peakGain: 0.22,
      startTime: now + 0.1,
    });

    // Light watery splash swirl
    const splash = this.createNoiseShot(ctx, this.buffers.pink, now, 0.21);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1100, now);
    filter.frequency.exponentialRampToValueAtTime(2200, now + 0.14);
    filter.Q.setValueAtTime(1.5, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.14, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);

    splash.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxBus);
  }

  public playEat(): void {
    const ctx = this.prepareSfx();
    if (!ctx || !this.sfxBus || !this.buffers) return;

    const now = ctx.currentTime;
    const biteOffsets = [0, 0.095, 0.19];

    for (let i = 0; i < biteOffsets.length; i++) {
      const t = now + biteOffsets[i];
      const freq = randomRange(1250, 2350);

      const crunch = this.createNoiseShot(ctx, this.buffers.white, t, 0.07);
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(freq, t);
      filter.Q.setValueAtTime(1.4, t);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.22, t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.068);

      crunch.connect(filter);
      filter.connect(gain);
      gain.connect(this.sfxBus);

      this.playToneEnvelope(ctx, {
        type: 'triangle',
        startFreq: 145 - i * 10,
        endFreq: 75,
        duration: 0.05,
        peakGain: 0.1,
        startTime: t,
      });
    }
  }

  public playSizzle(): void {
    const ctx = this.prepareSfx();
    if (!ctx || !this.sfxBus || !this.buffers) return;

    const now = ctx.currentTime;
    const duration = 0.52;

    const hiss = this.createNoiseShot(ctx, this.buffers.white, now, duration);
    const highpass = ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.setValueAtTime(2600, now);

    const peak = ctx.createBiquadFilter();
    peak.type = 'bandpass';
    peak.frequency.setValueAtTime(5200, now);
    peak.Q.setValueAtTime(1.2, now);

    const hissGain = ctx.createGain();
    hissGain.gain.setValueAtTime(0.001, now);
    hissGain.gain.linearRampToValueAtTime(0.22, now + 0.035);
    hissGain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    hiss.connect(highpass);
    highpass.connect(peak);
    peak.connect(hissGain);
    hissGain.connect(this.sfxBus);

    // Hot grease crackle pops
    for (let i = 0; i < 6; i++) {
      const popTime = now + randomRange(0.02, 0.42);
      const pop = this.createNoiseShot(ctx, this.buffers.white, popTime, 0.018);
      const popFilter = ctx.createBiquadFilter();
      popFilter.type = 'bandpass';
      popFilter.frequency.setValueAtTime(randomRange(3000, 6200), popTime);
      popFilter.Q.setValueAtTime(2.5, popTime);

      const popGain = ctx.createGain();
      popGain.gain.setValueAtTime(randomRange(0.07, 0.15), popTime);
      popGain.gain.exponentialRampToValueAtTime(0.001, popTime + 0.017);

      pop.connect(popFilter);
      popFilter.connect(popGain);
      popGain.connect(this.sfxBus);
    }
  }

  public playHallucinationOnset(): void {
    const ctx = this.prepareSfx();
    if (!ctx || !this.sfxBus) return;

    const now = ctx.currentTime;
    const duration = 1.45;
    const baseFreqs = [220, 329.63, 443.5, 659.25];

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(340, now);
    filter.frequency.exponentialRampToValueAtTime(2600, now + duration * 0.85);
    filter.Q.setValueAtTime(4.2, now);

    const envGain = ctx.createGain();
    envGain.gain.setValueAtTime(0.001, now);
    envGain.gain.linearRampToValueAtTime(0.24, now + 0.35);
    envGain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    // Shimmering vibrato LFO
    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.setValueAtTime(6.5, now);
    const lfoGain = ctx.createGain();
    lfoGain.gain.setValueAtTime(14, now);
    lfo.connect(lfoGain);

    filter.connect(envGain);
    envGain.connect(this.sfxBus);

    for (let i = 0; i < baseFreqs.length; i++) {
      const osc = ctx.createOscillator();
      osc.type = i % 2 === 0 ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(baseFreqs[i], now);
      osc.frequency.exponentialRampToValueAtTime(baseFreqs[i] * 1.5, now + duration);
      lfoGain.connect(osc.frequency);
      osc.connect(filter);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    }

    lfo.start(now);
    lfo.stop(now + duration + 0.02);
  }

  public playAnimalSound(species: AnimalSpecies, distance: number): void {
    const ctx = this.prepareSfx();
    if (!ctx || !this.sfxBus || !this.buffers) return;

    const d = Math.max(0, distance);
    const attenuation = 1 / (1 + Math.pow(d / 15, 1.55));
    if (attenuation < 0.015) return;

    const now = ctx.currentTime;
    const distanceBus = ctx.createGain();
    distanceBus.gain.setValueAtTime(attenuation, now);
    distanceBus.connect(this.sfxBus);

    switch (species) {
      case 'cow': {
        // Low resonant moo with vocal formant shaping
        const duration = randomRange(0.78, 0.96);
        const base = randomRange(108, 124);

        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(base, now);
        osc.frequency.linearRampToValueAtTime(base * 1.15, now + duration * 0.35);
        osc.frequency.exponentialRampToValueAtTime(base * 0.78, now + duration);

        const subOsc = ctx.createOscillator();
        subOsc.type = 'triangle';
        subOsc.frequency.setValueAtTime(base * 0.5, now);
        subOsc.frequency.linearRampToValueAtTime(base * 0.57, now + duration * 0.35);
        subOsc.frequency.exponentialRampToValueAtTime(base * 0.4, now + duration);

        const formant = ctx.createBiquadFilter();
        formant.type = 'lowpass';
        formant.frequency.setValueAtTime(340, now);
        formant.frequency.linearRampToValueAtTime(520, now + duration * 0.35);
        formant.frequency.exponentialRampToValueAtTime(250, now + duration);
        formant.Q.setValueAtTime(2.6, now);

        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(0.32, now + 0.11);
        gain.gain.setValueAtTime(0.3, now + duration * 0.65);
        gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

        osc.connect(formant);
        subOsc.connect(formant);
        formant.connect(gain);
        gain.connect(distanceBus);

        osc.start(now);
        subOsc.start(now);
        osc.stop(now + duration + 0.02);
        subOsc.stop(now + duration + 0.02);
        break;
      }

      case 'pig': {
        // Snorty two-pulse low grunt with nasal buzz
        const pulses = [0, 0.16];
        for (let i = 0; i < pulses.length; i++) {
          const t = now + pulses[i];
          const dur = i === 0 ? 0.12 : 0.16;
          const base = randomRange(86, 102);

          const osc = ctx.createOscillator();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(base, t);
          osc.frequency.exponentialRampToValueAtTime(base * 0.74, t + dur);

          // Fluttering snort modulation
          const snortMod = ctx.createOscillator();
          snortMod.type = 'sine';
          snortMod.frequency.setValueAtTime(32, t);
          const snortModGain = ctx.createGain();
          snortModGain.gain.setValueAtTime(16, t);
          snortMod.connect(snortModGain);
          snortModGain.connect(osc.frequency);

          const filter = ctx.createBiquadFilter();
          filter.type = 'bandpass';
          filter.frequency.setValueAtTime(360, t);
          filter.Q.setValueAtTime(2.2, t);

          const gain = ctx.createGain();
          gain.gain.setValueAtTime(0.001, t);
          gain.gain.linearRampToValueAtTime(0.36, t + 0.025);
          gain.gain.exponentialRampToValueAtTime(0.001, t + dur);

          osc.connect(filter);
          filter.connect(gain);
          gain.connect(distanceBus);

          osc.start(t);
          snortMod.start(t);
          osc.stop(t + dur + 0.02);
          snortMod.stop(t + dur + 0.02);

          // Nasal air snort burst
          const air = this.createNoiseShot(ctx, this.buffers.pink, t, dur);
          const airFilter = ctx.createBiquadFilter();
          airFilter.type = 'bandpass';
          airFilter.frequency.setValueAtTime(520, t);
          airFilter.Q.setValueAtTime(2.5, t);
          const airGain = ctx.createGain();
          airGain.gain.setValueAtTime(0.001, t);
          airGain.gain.linearRampToValueAtTime(0.16, t + 0.02);
          airGain.gain.exponentialRampToValueAtTime(0.001, t + dur);

          air.connect(airFilter);
          airFilter.connect(airGain);
          airGain.connect(distanceBus);
        }
        break;
      }

      case 'chicken': {
        // Rapid staccato cluck-cluck-cluck
        const count = 3 + (Math.random() > 0.5 ? 1 : 0);
        for (let i = 0; i < count; i++) {
          const t = now + i * randomRange(0.085, 0.11);
          const pitch = randomRange(480, 580);

          const osc = ctx.createOscillator();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(pitch, t);
          osc.frequency.exponentialRampToValueAtTime(pitch * 0.52, t + 0.055);

          const filter = ctx.createBiquadFilter();
          filter.type = 'bandpass';
          filter.frequency.setValueAtTime(920, t);
          filter.Q.setValueAtTime(2.4, t);

          const gain = ctx.createGain();
          gain.gain.setValueAtTime(0.001, t);
          gain.gain.linearRampToValueAtTime(0.28, t + 0.008);
          gain.gain.exponentialRampToValueAtTime(0.001, t + 0.058);

          osc.connect(filter);
          filter.connect(gain);
          gain.connect(distanceBus);

          osc.start(t);
          osc.stop(t + 0.07);
        }
        break;
      }

      case 'seagull': {
        // Piercing upward chirp followed by descending warbling cry
        const chirpOsc = ctx.createOscillator();
        chirpOsc.type = 'triangle';
        chirpOsc.frequency.setValueAtTime(1250, now);
        chirpOsc.frequency.exponentialRampToValueAtTime(1880, now + 0.11);

        const chirpFilter = ctx.createBiquadFilter();
        chirpFilter.type = 'bandpass';
        chirpFilter.frequency.setValueAtTime(1600, now);
        chirpFilter.Q.setValueAtTime(1.8, now);

        const chirpGain = ctx.createGain();
        chirpGain.gain.setValueAtTime(0.001, now);
        chirpGain.gain.linearRampToValueAtTime(0.2, now + 0.02);
        chirpGain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);

        chirpOsc.connect(chirpFilter);
        chirpFilter.connect(chirpGain);
        chirpGain.connect(distanceBus);
        chirpOsc.start(now);
        chirpOsc.stop(now + 0.14);

        // Main descending gull cry
        const cryStart = now + 0.16;
        const cryDur = 0.44;
        const cryOsc = ctx.createOscillator();
        cryOsc.type = 'sawtooth';
        cryOsc.frequency.setValueAtTime(randomRange(1980, 2180), cryStart);
        cryOsc.frequency.exponentialRampToValueAtTime(1120, cryStart + cryDur);

        const warble = ctx.createOscillator();
        warble.type = 'sine';
        warble.frequency.setValueAtTime(17, cryStart);
        const warbleGain = ctx.createGain();
        warbleGain.gain.setValueAtTime(55, cryStart);
        warble.connect(warbleGain);
        warbleGain.connect(cryOsc.frequency);

        const cryFilter = ctx.createBiquadFilter();
        cryFilter.type = 'bandpass';
        cryFilter.frequency.setValueAtTime(1750, cryStart);
        cryFilter.frequency.exponentialRampToValueAtTime(1150, cryStart + cryDur);
        cryFilter.Q.setValueAtTime(2.0, cryStart);

        const cryGain = ctx.createGain();
        cryGain.gain.setValueAtTime(0.001, cryStart);
        cryGain.gain.linearRampToValueAtTime(0.22, cryStart + 0.045);
        cryGain.gain.exponentialRampToValueAtTime(0.001, cryStart + cryDur);

        cryOsc.connect(cryFilter);
        cryFilter.connect(cryGain);
        cryGain.connect(distanceBus);

        cryOsc.start(cryStart);
        warble.start(cryStart);
        cryOsc.stop(cryStart + cryDur + 0.02);
        warble.stop(cryStart + cryDur + 0.02);
        break;
      }
    }
  }

  public dispose(): void {
    for (const source of this.continuousSources) {
      try {
        source.stop();
      } catch {
        // Ignore already-stopped source errors
      }
      try {
        source.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    }
    this.continuousSources = [];

    for (const node of this.continuousNodes) {
      try {
        node.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    }
    this.continuousNodes = [];

    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }

    this.masterGain = null;
    this.masterLowpass = null;
    this.sfxBus = null;
    this.buffers = null;

    this.surfGain = null;
    this.surfFoamGain = null;
    this.surfFilter = null;
    this.breezeGain = null;
    this.cricketsGain = null;
    this.fireGain = null;
    this.tripGain = null;
    this.tripFilter = null;

    this.initialized = false;
    this.wasUnderwater = false;
  }

  private resumeIfSuspended(): void {
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  private prepareSfx(): AudioContext | null {
    if (!this.initialized || !this.ctx || this.muted) return null;
    this.resumeIfSuspended();
    return this.ctx;
  }

  private buildAmbientLayers(
    ctx: AudioContext,
    ambientBus: GainNode,
    buffers: NoiseBuffers,
  ): void {
    const now = ctx.currentTime;

    // 1. Ocean surf: brown noise -> lowpass modulated by 0.13 Hz swell LFO + shoreline foam
    const surfSource = this.createLoopingSource(ctx, buffers.brown, now);
    const surfFilter = ctx.createBiquadFilter();
    surfFilter.type = 'lowpass';
    surfFilter.frequency.setValueAtTime(380, now);
    surfFilter.Q.setValueAtTime(0.7, now);

    const surfSwellGain = ctx.createGain();
    surfSwellGain.gain.setValueAtTime(0.58, now);

    const surfGain = ctx.createGain();
    surfGain.gain.setValueAtTime(0.08, now);

    const surfLfo = ctx.createOscillator();
    surfLfo.type = 'sine';
    surfLfo.frequency.setValueAtTime(0.13, now);

    const surfAmpDepth = ctx.createGain();
    surfAmpDepth.gain.setValueAtTime(0.36, now);

    const surfFreqDepth = ctx.createGain();
    surfFreqDepth.gain.setValueAtTime(260, now);

    surfLfo.connect(surfAmpDepth);
    surfAmpDepth.connect(surfSwellGain.gain);
    surfLfo.connect(surfFreqDepth);
    surfFreqDepth.connect(surfFilter.frequency);

    surfSource.connect(surfFilter);
    surfFilter.connect(surfSwellGain);
    surfSwellGain.connect(surfGain);
    surfGain.connect(ambientBus);

    // Shoreline wave foam hiss
    const foamSource = this.createLoopingSource(ctx, buffers.pink, now);
    const foamFilter = ctx.createBiquadFilter();
    foamFilter.type = 'bandpass';
    foamFilter.frequency.setValueAtTime(1150, now);
    foamFilter.Q.setValueAtTime(0.8, now);

    const foamSwellGain = ctx.createGain();
    foamSwellGain.gain.setValueAtTime(0.45, now);

    const foamLfoDepth = ctx.createGain();
    foamLfoDepth.gain.setValueAtTime(0.42, now);
    surfLfo.connect(foamLfoDepth);
    foamLfoDepth.connect(foamSwellGain.gain);

    const surfFoamGain = ctx.createGain();
    surfFoamGain.gain.setValueAtTime(0.0, now);

    foamSource.connect(foamFilter);
    foamFilter.connect(foamSwellGain);
    foamSwellGain.connect(surfFoamGain);
    surfFoamGain.connect(ambientBus);

    surfLfo.start(now);

    this.surfFilter = surfFilter;
    this.surfGain = surfGain;
    this.surfFoamGain = surfFoamGain;
    this.continuousSources.push(surfLfo);
    this.continuousNodes.push(
      surfFilter,
      surfSwellGain,
      surfGain,
      surfAmpDepth,
      surfFreqDepth,
      foamFilter,
      foamSwellGain,
      foamLfoDepth,
      surfFoamGain,
    );

    // 2. Island breeze: pink noise through gently drifting bandpass filter
    const breezeSource = this.createLoopingSource(ctx, buffers.pink, now);
    const breezeFilter = ctx.createBiquadFilter();
    breezeFilter.type = 'bandpass';
    breezeFilter.frequency.setValueAtTime(540, now);
    breezeFilter.Q.setValueAtTime(1.15, now);

    const breezeGain = ctx.createGain();
    breezeGain.gain.setValueAtTime(0.12, now);

    const breezeLfo = ctx.createOscillator();
    breezeLfo.type = 'sine';
    breezeLfo.frequency.setValueAtTime(0.08, now);

    const breezeFreqDepth = ctx.createGain();
    breezeFreqDepth.gain.setValueAtTime(210, now);

    breezeLfo.connect(breezeFreqDepth);
    breezeFreqDepth.connect(breezeFilter.frequency);

    breezeSource.connect(breezeFilter);
    breezeFilter.connect(breezeGain);
    breezeGain.connect(ambientBus);

    breezeLfo.start(now);

    this.breezeGain = breezeGain;
    this.continuousSources.push(breezeLfo);
    this.continuousNodes.push(breezeFilter, breezeGain, breezeFreqDepth);

    // 3. Night crickets bus (chirps triggered procedurally in updateAmbient)
    const cricketsGain = ctx.createGain();
    cricketsGain.gain.setValueAtTime(0, now);
    cricketsGain.connect(ambientBus);
    this.cricketsGain = cricketsGain;
    this.continuousNodes.push(cricketsGain);

    // 4. Campfire warm rumble & crackle bus
    const fireSource = this.createLoopingSource(ctx, buffers.brown, now);
    const fireFilter = ctx.createBiquadFilter();
    fireFilter.type = 'lowpass';
    fireFilter.frequency.setValueAtTime(180, now);
    fireFilter.Q.setValueAtTime(0.9, now);

    const fireLfo = ctx.createOscillator();
    fireLfo.type = 'sine';
    fireLfo.frequency.setValueAtTime(4.2, now);
    const fireLfoDepth = ctx.createGain();
    fireLfoDepth.gain.setValueAtTime(55, now);
    fireLfo.connect(fireLfoDepth);
    fireLfoDepth.connect(fireFilter.frequency);

    const fireGain = ctx.createGain();
    fireGain.gain.setValueAtTime(0, now);

    fireSource.connect(fireFilter);
    fireFilter.connect(fireGain);
    fireGain.connect(ambientBus);

    fireLfo.start(now);

    this.fireGain = fireGain;
    this.continuousSources.push(fireLfo);
    this.continuousNodes.push(fireFilter, fireLfoDepth, fireGain);

    // 5. Psychedelic trip shimmer pad: detuned harmonic drone + slow resonant filter sweep
    const tripFilter = ctx.createBiquadFilter();
    tripFilter.type = 'bandpass';
    tripFilter.frequency.setValueAtTime(640, now);
    tripFilter.Q.setValueAtTime(3.2, now);

    const tripGain = ctx.createGain();
    tripGain.gain.setValueAtTime(0, now);

    const tripSweepLfo = ctx.createOscillator();
    tripSweepLfo.type = 'sine';
    tripSweepLfo.frequency.setValueAtTime(0.11, now);
    const tripSweepDepth = ctx.createGain();
    tripSweepDepth.gain.setValueAtTime(420, now);
    tripSweepLfo.connect(tripSweepDepth);
    tripSweepDepth.connect(tripFilter.frequency);

    const tripVibratoLfo = ctx.createOscillator();
    tripVibratoLfo.type = 'sine';
    tripVibratoLfo.frequency.setValueAtTime(0.27, now);
    const tripVibratoDepth = ctx.createGain();
    tripVibratoDepth.gain.setValueAtTime(1.8, now);
    tripVibratoLfo.connect(tripVibratoDepth);

    const padVoices: Array<{ freq: number; detune: number; type: OscillatorType; level: number }> = [
      { freq: 110, detune: -8, type: 'triangle', level: 0.28 },
      { freq: 164.81, detune: 7, type: 'sine', level: 0.24 },
      { freq: 277.18, detune: 13, type: 'sine', level: 0.18 },
      { freq: 440, detune: -6, type: 'sine', level: 0.14 },
    ];

    for (const voice of padVoices) {
      const osc = ctx.createOscillator();
      osc.type = voice.type;
      osc.frequency.setValueAtTime(voice.freq, now);
      osc.detune.setValueAtTime(voice.detune, now);

      const voiceGain = ctx.createGain();
      voiceGain.gain.setValueAtTime(voice.level, now);

      tripVibratoDepth.connect(osc.frequency);
      osc.connect(voiceGain);
      voiceGain.connect(tripFilter);
      osc.start(now);

      this.continuousSources.push(osc);
      this.continuousNodes.push(voiceGain);
    }

    tripFilter.connect(tripGain);
    tripGain.connect(ambientBus);

    tripSweepLfo.start(now);
    tripVibratoLfo.start(now);

    this.tripFilter = tripFilter;
    this.tripGain = tripGain;
    this.continuousSources.push(tripSweepLfo, tripVibratoLfo);
    this.continuousNodes.push(
      tripFilter,
      tripGain,
      tripSweepDepth,
      tripVibratoDepth,
    );
  }

  private createLoopingSource(
    ctx: AudioContext,
    buffer: AudioBuffer,
    startTime: number,
  ): AudioBufferSourceNode {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.start(startTime);
    this.continuousSources.push(source);
    return source;
  }

  private createNoiseBuffer(
    ctx: AudioContext,
    kind: 'white' | 'pink' | 'brown',
    seconds: number,
  ): AudioBuffer {
    const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    if (kind === 'white') {
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      return buffer;
    }

    if (kind === 'pink') {
      // Paul Kellet pink noise approximation
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      let b3 = 0;
      let b4 = 0;
      let b5 = 0;
      let b6 = 0;

      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        const pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
        b6 = white * 0.115926;
        data[i] = clamp(pink * 0.11, -0.95, 0.95);
      }
    } else {
      // Brown noise via leaky integrator
      let lastOut = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        lastOut = (lastOut + 0.02 * white) / 1.02;
        data[i] = clamp(lastOut * 3.5, -0.95, 0.95);
      }
    }

    // Smooth loop seam crossfade at ends to prevent clicks on wrap-around
    const fadeSamples = Math.min(Math.floor(ctx.sampleRate * 0.05), Math.floor(length / 4));
    for (let i = 0; i < fadeSamples; i++) {
      const t = i / fadeSamples;
      const tailIdx = length - fadeSamples + i;
      const blended = data[tailIdx] * (1 - t) + data[i] * t;
      data[i] = blended;
    }

    return buffer;
  }

  private createNoiseShot(
    ctx: AudioContext,
    buffer: AudioBuffer,
    startTime: number,
    duration: number,
  ): AudioBufferSourceNode {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const maxOffset = Math.max(0, buffer.duration - 0.1);
    const offset = Math.random() * maxOffset;
    source.start(startTime, offset, duration + 0.02);
    return source;
  }

  private playToneEnvelope(
    ctx: AudioContext,
    opts: {
      type: OscillatorType;
      startFreq: number;
      endFreq: number;
      duration: number;
      peakGain: number;
      startTime: number;
    },
  ): void {
    if (!this.sfxBus) return;

    const { type, startFreq, endFreq, duration, peakGain, startTime } = opts;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, startFreq), startTime);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), startTime + duration);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + Math.min(0.012, duration * 0.25));
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);

    osc.connect(gain);
    gain.connect(this.sfxBus);

    osc.start(startTime);
    osc.stop(startTime + duration + 0.01);
  }

  private triggerCricketChirp(ctx: AudioContext, now: number): void {
    if (!this.cricketsGain) return;

    const pulses = 3 + (Math.random() > 0.45 ? 1 : 0);
    const carrierFreq = randomRange(4150, 4750);

    for (let i = 0; i < pulses; i++) {
      const t = now + i * 0.045;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(carrierFreq, t);
      osc.frequency.linearRampToValueAtTime(carrierFreq * 0.96, t + 0.028);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.28, t + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.029);

      osc.connect(gain);
      gain.connect(this.cricketsGain);

      osc.start(t);
      osc.stop(t + 0.032);
    }
  }

  private triggerFireCrackle(ctx: AudioContext, now: number, fireProx: number): void {
    if (!this.fireGain || !this.buffers) return;

    const burstCount = Math.random() > 0.6 ? 2 : 1;
    for (let i = 0; i < burstCount; i++) {
      const t = now + i * randomRange(0.02, 0.06);
      const pop = this.createNoiseShot(ctx, this.buffers.white, t, 0.016);
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(randomRange(2000, 4800), t);
      filter.Q.setValueAtTime(2.6, t);

      const gain = ctx.createGain();
      const level = randomRange(0.18, 0.42) * clamp01(fireProx + 0.25);
      gain.gain.setValueAtTime(level, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.015);

      pop.connect(filter);
      filter.connect(gain);
      gain.connect(this.fireGain);
    }
  }

  private triggerSubmergeCue(ctx: AudioContext, now: number): void {
    if (!this.sfxBus || !this.buffers) return;

    this.playToneEnvelope(ctx, {
      type: 'sine',
      startFreq: 170,
      endFreq: 68,
      duration: 0.22,
      peakGain: 0.2,
      startTime: now,
    });

    const whoosh = this.createNoiseShot(ctx, this.buffers.brown, now, 0.25);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(420, now);
    filter.frequency.exponentialRampToValueAtTime(140, now + 0.24);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.18, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);

    whoosh.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxBus);
  }
}
