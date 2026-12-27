export class SoundManager {
    constructor() {
        this.ctx = null;
        this.masterGain = null;
        this.muted = false;
        this._unlocked = false;
        this._loadingStarted = false;

        // Decoded AudioBuffers & prefetched raw ArrayBuffers (zero first-hit stall)
        this.buffers = {
            car: null,
            rocket: null,
            explosion: null
        };
        this._rawPromises = {};

        // Shared reusable white-noise buffer for procedural synth layers
        this._noiseBuffer = null;

        // Start fetching raw audio files immediately in background (no AudioContext needed yet)
        if (typeof fetch === 'function') {
            this._prefetchRaw('car', 'sound/car.mp3');
            this._prefetchRaw('rocket', 'sound/rocket.mp3');
            this._prefetchRaw('explosion', 'sound/explosion.mp3');
        }

        // Continuous engine / boost / drift nodes
        this._engineSource = null;
        this._engineFilter = null;
        this._engineGain = null;
        this._engineUsingBuffer = false;

        // Procedural fallback engine oscillators (used before car.mp3 finishes decoding)
        this._synthOsc1 = null;
        this._synthOsc2 = null;
        this._synthFilter = null;
        this._synthGain = null;

        // Nitro turbine whoosh layer
        this._boostSource = null;
        this._boostFilter = null;
        this._boostGain = null;

        // Tire drift screech layer
        this._driftSource = null;
        this._driftFilter = null;
        this._driftGain = null;

        // Auto-unlock on first user gesture as a safety net
        this._autoUnlockHandler = () => {
            this.unlock();
        };
        if (typeof window !== 'undefined') {
            window.addEventListener('pointerdown', this._autoUnlockHandler, { once: true, passive: true });
            window.addEventListener('keydown', this._autoUnlockHandler, { once: true, passive: true });
        }
    }

    /**
     * Initialize or resume Web Audio API context on user gesture.
     * Safe to call multiple times.
     */
    unlock() {
        try {
            if (!this.ctx) {
                const AudioCtx = window.AudioContext || window.webkitAudioContext;
                if (!AudioCtx) return;

                this.ctx = new AudioCtx();
                this.masterGain = this.ctx.createGain();
                this.masterGain.gain.value = this.muted ? 0 : 0.85;
                this.masterGain.connect(this.ctx.destination);

                this._noiseBuffer = this._createNoiseBuffer(1.0);
                this._setupContinuousLayers();
                this._prewarmAudioGraph();
            }

            if (this.ctx.state === 'suspended') {
                this.ctx.resume().catch(() => {});
            }

            this._unlocked = true;

            if (!this._loadingStarted) {
                this._loadingStarted = true;
                this._loadAllBuffers();
            }
        } catch (err) {
            // Gracefully ignore audio errors on restricted environments
        }
    }

    _prefetchRaw(key, url) {
        this._rawPromises[key] = fetch(url)
            .then((res) => (res.ok ? res.arrayBuffer() : null))
            .catch(() => null);
    }

    // Silently touch BufferSource, BiquadFilter, GainNode & OscillatorNode so first explosion never stalls
    _prewarmAudioGraph() {
        if (!this.ctx || !this.masterGain) return;
        try {
            const now = this.ctx.currentTime;
            const silentGain = this.ctx.createGain();
            silentGain.gain.setValueAtTime(0.0001, now);
            silentGain.connect(this.masterGain);

            if (this._noiseBuffer) {
                const src = this.ctx.createBufferSource();
                src.buffer = this._noiseBuffer;
                const filt = this.ctx.createBiquadFilter();
                filt.type = 'lowpass';
                filt.frequency.setValueAtTime(500, now);
                src.connect(filt);
                filt.connect(silentGain);
                src.start(now);
                src.stop(now + 0.01);
            }

            const osc = this.ctx.createOscillator();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(100, now);
            osc.connect(silentGain);
            osc.start(now);
            osc.stop(now + 0.01);
        } catch (_) {}
    }

    _prewarmBuffer(buffer) {
        if (!this.ctx || !this.masterGain || !buffer) return;
        try {
            const now = this.ctx.currentTime;
            const src = this.ctx.createBufferSource();
            src.buffer = buffer;
            const gain = this.ctx.createGain();
            gain.gain.setValueAtTime(0.0001, now);
            src.connect(gain);
            gain.connect(this.masterGain);
            src.start(now, 0, 0.008);
        } catch (_) {}
    }

    _createNoiseBuffer(durationSec) {
        const sampleRate = this.ctx.sampleRate;
        const length = Math.floor(sampleRate * durationSec);
        const buffer = this.ctx.createBuffer(1, length, sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < length; i++) {
            data[i] = Math.random() * 2 - 1;
        }
        return buffer;
    }

    async _loadAllBuffers() {
        await Promise.allSettled([
            this._fetchAndDecode('car', 'sound/car.mp3'),
            this._fetchAndDecode('rocket', 'sound/rocket.mp3'),
            this._fetchAndDecode('explosion', 'sound/explosion.mp3')
        ]);
    }

    async _fetchAndDecode(key, url) {
        if (!this.ctx) return;
        try {
            let arrayBuffer = null;
            if (this._rawPromises[key]) {
                arrayBuffer = await this._rawPromises[key];
            } else {
                const response = await fetch(url);
                if (!response.ok) return;
                arrayBuffer = await response.arrayBuffer();
            }
            if (!arrayBuffer || !this.ctx) return;
            const decoded = await this.ctx.decodeAudioData(arrayBuffer.slice(0));
            this.buffers[key] = decoded;

            if (key === 'car' && this.ctx && !this._engineUsingBuffer) {
                this._startEngineBufferLoop();
            } else if (key === 'explosion' || key === 'rocket') {
                this._prewarmBuffer(decoded);
            }
        } catch (_) {
            // Keep procedural synth fallback active
        }
    }

    _setupContinuousLayers() {
        if (!this.ctx || !this.masterGain) return;
        const now = this.ctx.currentTime;

        // 1. Procedural engine synth fallback (immediate at t=0ms)
        this._synthFilter = this.ctx.createBiquadFilter();
        this._synthFilter.type = 'lowpass';
        this._synthFilter.frequency.setValueAtTime(240, now);
        this._synthFilter.Q.setValueAtTime(2.0, now);

        this._synthGain = this.ctx.createGain();
        this._synthGain.gain.setValueAtTime(0.0001, now);

        this._synthOsc1 = this.ctx.createOscillator();
        this._synthOsc1.type = 'sawtooth';
        this._synthOsc1.frequency.setValueAtTime(58, now);

        this._synthOsc2 = this.ctx.createOscillator();
        this._synthOsc2.type = 'triangle';
        this._synthOsc2.frequency.setValueAtTime(116, now);

        this._synthOsc1.connect(this._synthFilter);
        this._synthOsc2.connect(this._synthFilter);
        this._synthFilter.connect(this._synthGain);
        this._synthGain.connect(this.masterGain);

        this._synthOsc1.start(now);
        this._synthOsc2.start(now);

        // 2. Nitro boost turbine whoosh (bandpass noise)
        this._boostFilter = this.ctx.createBiquadFilter();
        this._boostFilter.type = 'bandpass';
        this._boostFilter.frequency.setValueAtTime(900, now);
        this._boostFilter.Q.setValueAtTime(1.4, now);

        this._boostGain = this.ctx.createGain();
        this._boostGain.gain.setValueAtTime(0.0001, now);

        this._boostSource = this.ctx.createBufferSource();
        this._boostSource.buffer = this._noiseBuffer;
        this._boostSource.loop = true;
        this._boostSource.connect(this._boostFilter);
        this._boostFilter.connect(this._boostGain);
        this._boostGain.connect(this.masterGain);
        this._boostSource.start(now);

        // 3. Tire drift screech (high-Q resonant bandpass noise)
        this._driftFilter = this.ctx.createBiquadFilter();
        this._driftFilter.type = 'bandpass';
        this._driftFilter.frequency.setValueAtTime(1650, now);
        this._driftFilter.Q.setValueAtTime(6.5, now);

        this._driftGain = this.ctx.createGain();
        this._driftGain.gain.setValueAtTime(0.0001, now);

        this._driftSource = this.ctx.createBufferSource();
        this._driftSource.buffer = this._noiseBuffer;
        this._driftSource.loop = true;
        this._driftSource.connect(this._driftFilter);
        this._driftFilter.connect(this._driftGain);
        this._driftGain.connect(this.masterGain);
        this._driftSource.start(now);
    }

    _startEngineBufferLoop() {
        if (!this.ctx || !this.buffers.car || this._engineUsingBuffer) return;
        try {
            const now = this.ctx.currentTime;
            this._engineFilter = this.ctx.createBiquadFilter();
            this._engineFilter.type = 'lowpass';
            this._engineFilter.frequency.setValueAtTime(800, now);

            this._engineGain = this.ctx.createGain();
            this._engineGain.gain.setValueAtTime(0.0001, now);

            this._engineSource = this.ctx.createBufferSource();
            this._engineSource.buffer = this.buffers.car;
            this._engineSource.loop = true;
            this._engineSource.playbackRate.setValueAtTime(0.7, now);

            this._engineSource.connect(this._engineFilter);
            this._engineFilter.connect(this._engineGain);
            this._engineGain.connect(this.masterGain);
            this._engineSource.start(now);

            this._engineUsingBuffer = true;

            // Fade out procedural fallback synth smoothly
            if (this._synthGain) {
                this._synthGain.gain.setTargetAtTime(0.0001, now, 0.08);
            }
        } catch (_) {
            // Keep procedural synth active
        }
    }

    /**
     * Dynamically modulate engine pitch/filter, boost turbine, and drift screech
     * from `car.getTelemetry()`.
     */
    updateEngine(telemetry) {
        if (!this.ctx || !telemetry || this.ctx.state !== 'running') return;

        const now = this.ctx.currentTime;
        const rawRpm = Number.isFinite(telemetry.rpm) ? telemetry.rpm : 0.12;
        const rpmNorm = rawRpm > 2 ? Math.min(1, rawRpm / 9000) : Math.max(0, Math.min(1, rawRpm));
        const absSpeed = Math.abs(telemetry.speed || 0);
        const isBoosting = Boolean(telemetry.isBoosting);
        const isDrifting = Boolean(telemetry.isDrifting) && !telemetry.isAirborne;

        // Engine playback rate & lowpass filter cutoff
        const targetRate = (0.62 + rpmNorm * 1.38) * (isBoosting ? 1.16 : 1.0);
        const targetCutoff = (450 + rpmNorm * 2400) * (isBoosting ? 1.45 : 1.0);
        const targetEngineVol = absSpeed < 0.3
            ? 0.06
            : Math.min(0.42, 0.12 + rpmNorm * 0.22 + (isBoosting ? 0.08 : 0));

        if (this._engineUsingBuffer && this._engineSource && this._engineFilter && this._engineGain) {
            this._engineSource.playbackRate.setTargetAtTime(targetRate, now, 0.05);
            this._engineFilter.frequency.setTargetAtTime(Math.min(12000, targetCutoff), now, 0.06);
            this._engineGain.gain.setTargetAtTime(targetEngineVol, now, 0.06);
        } else if (this._synthOsc1 && this._synthOsc2 && this._synthFilter && this._synthGain) {
            const baseFreq = (52 + rpmNorm * 165) * (isBoosting ? 1.15 : 1.0);
            this._synthOsc1.frequency.setTargetAtTime(baseFreq, now, 0.04);
            this._synthOsc2.frequency.setTargetAtTime(baseFreq * 2.01, now, 0.04);
            this._synthFilter.frequency.setTargetAtTime(220 + rpmNorm * 1100, now, 0.05);
            this._synthGain.gain.setTargetAtTime(targetEngineVol * 0.32, now, 0.06);
        }

        // Nitro boost turbine whoosh
        if (this._boostGain && this._boostFilter) {
            this._boostGain.gain.setTargetAtTime(isBoosting ? 0.14 : 0.0001, now, 0.07);
            this._boostFilter.frequency.setTargetAtTime(isBoosting ? 950 + rpmNorm * 650 : 600, now, 0.08);
        }

        // Drift tire screech
        if (this._driftGain && this._driftFilter) {
            const driftIntensity = isDrifting ? Math.min(1, Math.abs(telemetry.driftAngle || 0.3) * 2.2) : 0;
            this._driftGain.gain.setTargetAtTime(isDrifting ? 0.09 * driftIntensity : 0.0001, now, 0.06);
            this._driftFilter.frequency.setTargetAtTime(1450 + driftIntensity * 480, now, 0.06);
        }
    }

    /**
     * Low-latency rocket launch SFX (MP3 buffer or procedural whoosh fallback).
     */
    playRocket() {
        if (!this.ctx || this.ctx.state !== 'running' || this.muted) return;
        const now = this.ctx.currentTime;

        if (this.buffers.rocket) {
            const src = this.ctx.createBufferSource();
            src.buffer = this.buffers.rocket;
            src.playbackRate.value = 0.96 + Math.random() * 0.1;

            const gain = this.ctx.createGain();
            gain.gain.setValueAtTime(0.42, now);

            src.connect(gain);
            gain.connect(this.masterGain);
            src.start(now);
            return;
        }

        // Procedural rocket ignition + whoosh fallback
        const noise = this.ctx.createBufferSource();
        noise.buffer = this._noiseBuffer;

        const filter = this.ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(1400, now);
        filter.frequency.exponentialRampToValueAtTime(320, now + 0.38);
        filter.Q.value = 1.5;

        const gain = this.ctx.createGain();
        gain.gain.setValueAtTime(0.32, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.4);

        noise.connect(filter);
        filter.connect(gain);
        gain.connect(this.masterGain);
        noise.start(now);
        noise.stop(now + 0.42);
    }

    /**
     * Distance-attenuated explosion SFX (MP3 buffer or procedural boom+noise fallback).
     */
    playExplosion(distance = 0) {
        if (!this.ctx || this.ctx.state !== 'running' || this.muted) return;
        const now = this.ctx.currentTime;
        const safeDist = Math.max(0, Number.isFinite(distance) ? distance : 0);
        const attenuation = Math.max(0.1, Math.min(1.0, 1 / (1 + safeDist * 0.012)));

        if (this.buffers.explosion) {
            const src = this.ctx.createBufferSource();
            src.buffer = this.buffers.explosion;
            src.playbackRate.value = 0.88 + Math.random() * 0.22;

            const gain = this.ctx.createGain();
            gain.gain.setValueAtTime(0.68 * attenuation, now);

            src.connect(gain);
            gain.connect(this.masterGain);
            src.start(now);
            return;
        }

        // Procedural sub-boom + filtered blast noise fallback
        const osc = this.ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(115, now);
        osc.frequency.exponentialRampToValueAtTime(28, now + 0.45);

        const oscGain = this.ctx.createGain();
        oscGain.gain.setValueAtTime(0.55 * attenuation, now);
        oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.5);

        osc.connect(oscGain);
        oscGain.connect(this.masterGain);
        osc.start(now);
        osc.stop(now + 0.52);

        if (this._noiseBuffer) {
            const noise = this.ctx.createBufferSource();
            noise.buffer = this._noiseBuffer;

            const filter = this.ctx.createBiquadFilter();
            filter.type = 'lowpass';
            filter.frequency.setValueAtTime(950, now);
            filter.frequency.exponentialRampToValueAtTime(140, now + 0.75);

            const nGain = this.ctx.createGain();
            nGain.gain.setValueAtTime(0.45 * attenuation, now);
            nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.8);

            noise.connect(filter);
            filter.connect(nGain);
            nGain.connect(this.masterGain);
            noise.start(now);
            noise.stop(now + 0.82);
        }
    }

    /**
     * Crisp tactical dual-beep lock-on synth.
     */
    playLockOn() {
        if (!this.ctx || this.ctx.state !== 'running' || this.muted) return;
        const now = this.ctx.currentTime;

        const freqs = [880, 1320];
        for (let i = 0; i < freqs.length; i++) {
            const t = now + i * 0.055;
            const osc = this.ctx.createOscillator();
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(freqs[i], t);

            const gain = this.ctx.createGain();
            gain.gain.setValueAtTime(0.001, t);
            gain.gain.linearRampToValueAtTime(0.14, t + 0.008);
            gain.gain.exponentialRampToValueAtTime(0.001, t + 0.05);

            osc.connect(gain);
            gain.connect(this.masterGain);
            osc.start(t);
            osc.stop(t + 0.055);
        }
    }

    /**
     * High-speed Doppler air-whoosh for Near Misses.
     */
    playNearMiss() {
        if (!this.ctx || this.ctx.state !== 'running' || this.muted || !this._noiseBuffer) return;
        const now = this.ctx.currentTime;

        const noise = this.ctx.createBufferSource();
        noise.buffer = this._noiseBuffer;

        const filter = this.ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(1500, now);
        filter.frequency.exponentialRampToValueAtTime(240, now + 0.24);
        filter.Q.value = 2.2;

        const gain = this.ctx.createGain();
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(0.28, now + 0.05);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);

        noise.connect(filter);
        filter.connect(gain);
        gain.connect(this.masterGain);
        noise.start(now);
        noise.stop(now + 0.28);
    }

    /**
     * Rising harmonic Forza-style combo chime scaled by multiplier (x2..x10).
     */
    playCombo(mult = 2) {
        if (!this.ctx || this.ctx.state !== 'running' || this.muted) return;
        const now = this.ctx.currentTime;

        // Pentatonic pitch climb from x2 up to x10
        const step = Math.max(0, Math.min(9, (Number.isFinite(mult) ? mult : 2) - 1));
        const semitones = [0, 2, 4, 7, 9, 12, 14, 16, 19, 24][step];
        const baseFreq = 523.25 * Math.pow(2, semitones / 12); // C5 root

        const chord = [baseFreq, baseFreq * 1.25];
        for (let i = 0; i < chord.length; i++) {
            const t = now + i * 0.045;
            const osc = this.ctx.createOscillator();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(chord[i], t);

            const gain = this.ctx.createGain();
            gain.gain.setValueAtTime(0.001, t);
            gain.gain.linearRampToValueAtTime(0.15, t + 0.012);
            gain.gain.exponentialRampToValueAtTime(0.001, t + 0.22);

            osc.connect(gain);
            gain.connect(this.masterGain);
            osc.start(t);
            osc.stop(t + 0.24);
        }
    }

    /**
     * Crisp synth chimes for Arena Power-Ups & Speed Rings.
     * Supports: 'nitro' | 'overdrive' | 'emp' | 'speedring'
     */
    playPickup(type = 'nitro') {
        if (!this.ctx || this.ctx.state !== 'running' || this.muted) return;
        const now = this.ctx.currentTime;

        if (type === 'speedring') {
            // High-speed bright octave chime + air whoosh
            const notes = [880, 1318.5, 1760];
            for (let i = 0; i < notes.length; i++) {
                const t = now + i * 0.032;
                const osc = this.ctx.createOscillator();
                osc.type = 'triangle';
                osc.frequency.setValueAtTime(notes[i], t);

                const gain = this.ctx.createGain();
                gain.gain.setValueAtTime(0.001, t);
                gain.gain.linearRampToValueAtTime(0.16, t + 0.01);
                gain.gain.exponentialRampToValueAtTime(0.001, t + 0.18);

                osc.connect(gain);
                gain.connect(this.masterGain);
                osc.start(t);
                osc.stop(t + 0.2);
            }
            return;
        }

        if (type === 'overdrive') {
            // Aggressive punchy triple-rocket power-up triad
            const notes = [440, 554.37, 659.25, 880];
            for (let i = 0; i < notes.length; i++) {
                const t = now + i * 0.04;
                const osc = this.ctx.createOscillator();
                osc.type = 'sawtooth';
                osc.frequency.setValueAtTime(notes[i], t);

                const filt = this.ctx.createBiquadFilter();
                filt.type = 'lowpass';
                filt.frequency.setValueAtTime(2400, t);

                const gain = this.ctx.createGain();
                gain.gain.setValueAtTime(0.001, t);
                gain.gain.linearRampToValueAtTime(0.14, t + 0.01);
                gain.gain.exponentialRampToValueAtTime(0.001, t + 0.22);

                osc.connect(filt);
                filt.connect(gain);
                gain.connect(this.masterGain);
                osc.start(t);
                osc.stop(t + 0.24);
            }
            return;
        }

        if (type === 'emp') {
            // Sci-fi electric shimmer pickup
            const notes = [740, 1108.73, 1480];
            for (let i = 0; i < notes.length; i++) {
                const t = now + i * 0.045;
                const osc = this.ctx.createOscillator();
                osc.type = 'sine';
                osc.frequency.setValueAtTime(notes[i], t);
                osc.frequency.exponentialRampToValueAtTime(notes[i] * 1.12, t + 0.18);

                const gain = this.ctx.createGain();
                gain.gain.setValueAtTime(0.001, t);
                gain.gain.linearRampToValueAtTime(0.16, t + 0.012);
                gain.gain.exponentialRampToValueAtTime(0.001, t + 0.22);

                osc.connect(gain);
                gain.connect(this.masterGain);
                osc.start(t);
                osc.stop(t + 0.24);
            }
            return;
        }

        // Default / 'nitro': crisp electric rising arpeggio
        const notes = [659.25, 830.61, 987.77, 1318.51];
        for (let i = 0; i < notes.length; i++) {
            const t = now + i * 0.035;
            const osc = this.ctx.createOscillator();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(notes[i], t);

            const gain = this.ctx.createGain();
            gain.gain.setValueAtTime(0.001, t);
            gain.gain.linearRampToValueAtTime(0.15, t + 0.01);
            gain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);

            osc.connect(gain);
            gain.connect(this.masterGain);
            osc.start(t);
            osc.stop(t + 0.18);
        }
    }

    /**
     * Heroic rising synth fanfare for Wave Up / Escalation.
     */
    playWaveUp() {
        if (!this.ctx || this.ctx.state !== 'running' || this.muted) return;
        const now = this.ctx.currentTime;
        const notes = [523.25, 659.25, 783.99, 1046.5]; // C5 - E5 - G5 - C6

        for (let i = 0; i < notes.length; i++) {
            const t = now + i * 0.075;
            const dur = i === notes.length - 1 ? 0.42 : 0.18;

            const osc = this.ctx.createOscillator();
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(notes[i], t);

            const osc2 = this.ctx.createOscillator();
            osc2.type = 'sawtooth';
            osc2.frequency.setValueAtTime(notes[i] * 0.5, t);

            const filt = this.ctx.createBiquadFilter();
            filt.type = 'lowpass';
            filt.frequency.setValueAtTime(2600, t);

            const gain = this.ctx.createGain();
            gain.gain.setValueAtTime(0.001, t);
            gain.gain.linearRampToValueAtTime(0.16, t + 0.015);
            gain.gain.exponentialRampToValueAtTime(0.001, t + dur);

            osc.connect(filt);
            osc2.connect(filt);
            filt.connect(gain);
            gain.connect(this.masterGain);

            osc.start(t);
            osc2.start(t);
            osc.stop(t + dur + 0.02);
            osc2.stop(t + dur + 0.02);
        }
    }

    /**
     * Massive sci-fi EMP shockwave blast (sub-bass drop + electric discharge sweep).
     */
    playEmp() {
        if (!this.ctx || this.ctx.state !== 'running' || this.muted) return;
        const now = this.ctx.currentTime;

        // 1. Deep sub-bass electromagnetic drop
        const sub = this.ctx.createOscillator();
        sub.type = 'sine';
        sub.frequency.setValueAtTime(190, now);
        sub.frequency.exponentialRampToValueAtTime(26, now + 0.6);

        const subGain = this.ctx.createGain();
        subGain.gain.setValueAtTime(0.55, now);
        subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.65);

        sub.connect(subGain);
        subGain.connect(this.masterGain);
        sub.start(now);
        sub.stop(now + 0.68);

        // 2. High-voltage resonant sweep
        const zap = this.ctx.createOscillator();
        zap.type = 'sawtooth';
        zap.frequency.setValueAtTime(1400, now);
        zap.frequency.exponentialRampToValueAtTime(120, now + 0.42);

        const zapFilter = this.ctx.createBiquadFilter();
        zapFilter.type = 'bandpass';
        zapFilter.frequency.setValueAtTime(2200, now);
        zapFilter.frequency.exponentialRampToValueAtTime(240, now + 0.42);
        zapFilter.Q.value = 4.5;

        const zapGain = this.ctx.createGain();
        zapGain.gain.setValueAtTime(0.26, now);
        zapGain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);

        zap.connect(zapFilter);
        zapFilter.connect(zapGain);
        zapGain.connect(this.masterGain);
        zap.start(now);
        zap.stop(now + 0.48);

        // 3. Electric discharge noise burst
        if (this._noiseBuffer) {
            const noise = this.ctx.createBufferSource();
            noise.buffer = this._noiseBuffer;

            const nFilter = this.ctx.createBiquadFilter();
            nFilter.type = 'highpass';
            nFilter.frequency.setValueAtTime(900, now);
            nFilter.frequency.exponentialRampToValueAtTime(180, now + 0.5);

            const nGain = this.ctx.createGain();
            nGain.gain.setValueAtTime(0.28, now);
            nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.52);

            noise.connect(nFilter);
            nFilter.connect(nGain);
            nGain.connect(this.masterGain);
            noise.start(now);
            noise.stop(now + 0.55);
        }
    }

    /**
     * Toggle mute state smoothly. Returns new `muted` boolean.
     */
    toggleMute() {
        this.muted = !this.muted;
        if (this.ctx && this.masterGain) {
            const now = this.ctx.currentTime;
            this.masterGain.gain.setTargetAtTime(this.muted ? 0.0001 : 0.85, now, 0.02);
        }
        return this.muted;
    }

    // Backwards-compatible aliases
    playRocketSound() { this.playRocket(); }
    playExplosionSound() { this.playExplosion(0); }
    updateCarSound(speed) {
        this.updateEngine({
            speed,
            rpm: Math.min(1, 0.12 + Math.abs(speed || 0) / 45),
            isBoosting: false,
            isDrifting: false,
            isAirborne: false
        });
    }

    dispose() {
        try {
            if (this._engineSource) this._engineSource.stop();
            if (this._synthOsc1) this._synthOsc1.stop();
            if (this._synthOsc2) this._synthOsc2.stop();
            if (this._boostSource) this._boostSource.stop();
            if (this._driftSource) this._driftSource.stop();
            if (this.ctx) this.ctx.close();
        } catch (_) {}
    }
}
