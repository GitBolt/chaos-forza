// Ultra-Clean Minimal Arcade HUD
// Public API:
//   new HUD()
//   hud.onMuteClick(callback)
//   hud.triggerImpactFlash(variant)
//   hud.pushEvent(label, points, color)
//   hud.update(delta, telemetry, combatState, radarData, lockTargetScreen, fps)

const MAX_TOASTS = 2;

export class HUD {
    constructor() {
        this.els = {
            score: document.getElementById('hud-score'),
            combo: document.getElementById('hud-combo'),
            wave: document.getElementById('hud-wave'),
            powerup: document.getElementById('hud-powerup'),
            powerupLabel: document.getElementById('hud-powerup-label'),
            powerupTime: document.getElementById('hud-powerup-time'),

            kills: document.getElementById('hud-kills'),
            muteBtn: document.getElementById('hud-mute-btn'),
            muteIconOn: document.getElementById('hud-mute-icon-on'),
            muteIconOff: document.getElementById('hud-mute-icon-off'),

            telemetry: document.getElementById('hud-telemetry'),
            speed: document.getElementById('hud-speed'),
            nitroFill: document.getElementById('hud-nitro-fill'),
            rocketPips: Array.from(document.querySelectorAll('.rocket-pip')),
            rocketPipFills: Array.from(document.querySelectorAll('.rocket-pip-fill')),

            lock: document.getElementById('hud-lock'),
            lockDist: document.getElementById('hud-lock-dist'),
            toastFeed: document.getElementById('hud-toast-feed'),
            impactFlash: document.getElementById('impact-flash')
        };

        this.cache = {
            kmh: -1,
            nitroFrac: -1,
            score: -1,
            combo: -1,
            wave: -1,
            overdriveVisible: false,
            overdriveStr: '',
            kills: -1,
            muted: null,
            boosting: false,
            lockVisible: false,
            lockDist: -1,
            boostIntensity: -1
        };

        this._muteCallback = null;
        this._comboPopTimer = 0;
        this._killsPopTimer = 0;
        this._flashTimer = 0;
        this._toasts = [];

        if (this.els.muteBtn) {
            this.els.muteBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (this._muteCallback) this._muteCallback();
            });
        }
    }

    onMuteClick(callback) {
        this._muteCallback = callback;
    }

    triggerImpactFlash(variant = 'crimson') {
        const el = this.els.impactFlash;
        if (!el) return;
        el.classList.remove('flash-crimson', 'flash-cyan', 'flash-gold');
        void el.offsetWidth;
        el.classList.add(`flash-${variant}`);
        this._flashTimer = 0.08;
    }

    pushEvent(label, points = 0, color = '#00e5ff') {
        const feed = this.els.toastFeed;
        if (!feed) return;

        const el = document.createElement('div');
        el.className = 'hud-toast';
        el.style.borderColor = color;
        el.style.color = color;

        const textSpan = document.createElement('span');
        textSpan.textContent = label;
        el.appendChild(textSpan);

        if (points && points > 0) {
            const ptsSpan = document.createElement('span');
            ptsSpan.className = 'hud-toast-pts';
            ptsSpan.textContent = `+${Math.round(points)}`;
            el.appendChild(ptsSpan);
        }

        feed.prepend(el);
        this._toasts.unshift({ el, age: 0, fading: false });

        while (this._toasts.length > MAX_TOASTS) {
            const oldest = this._toasts.pop();
            if (oldest && oldest.el.parentNode) {
                oldest.el.parentNode.removeChild(oldest.el);
            }
        }
    }

    update(delta, telemetry, combatState, _radarData, lockTargetScreen, _fps) {
        const dt = Math.min(delta || 0.016, 0.1);

        this._updateToasts(dt);
        this._updateFlash(dt);
        this._updateTelemetry(telemetry);
        this._updateCombat(dt, combatState);
        this._updateLock(lockTargetScreen);
    }

    _updateToasts(dt) {
        for (let i = this._toasts.length - 1; i >= 0; i--) {
            const item = this._toasts[i];
            item.age += dt;
            if (!item.fading && item.age >= 1.45) {
                item.fading = true;
                item.el.classList.add('fade-out');
            }
            if (item.age >= 1.75) {
                if (item.el.parentNode) item.el.parentNode.removeChild(item.el);
                this._toasts.splice(i, 1);
            }
        }
    }

    _updateFlash(dt) {
        if (this._flashTimer > 0) {
            this._flashTimer -= dt;
            if (this._flashTimer <= 0 && this.els.impactFlash) {
                this.els.impactFlash.classList.remove('flash-crimson', 'flash-cyan', 'flash-gold');
            }
        }
    }

    _updateTelemetry(telemetry) {
        if (!telemetry) return;

        const kmh = Math.max(0, Math.round(telemetry.speedKmh || 0));
        if (kmh !== this.cache.kmh) {
            this.cache.kmh = kmh;
            if (this.els.speed) this.els.speed.textContent = String(kmh);
        }

        const nitroFrac = Math.max(0, Math.min(1, (telemetry.nitro ?? 100) / 100));
        const qNitro = Math.round(nitroFrac * 200) / 200;
        if (qNitro !== this.cache.nitroFrac) {
            this.cache.nitroFrac = qNitro;
            if (this.els.nitroFill) {
                this.els.nitroFill.style.transform = `scaleX(${qNitro.toFixed(3)})`;
            }
        }

        const isBoosting = !!telemetry.isBoosting;
        if (isBoosting !== this.cache.boosting) {
            this.cache.boosting = isBoosting;
            if (this.els.telemetry) this.els.telemetry.classList.toggle('boosting', isBoosting);
        }
    }

    _updateCombat(dt, combatState) {
        if (!combatState) return;

        // Speed vignette intensity
        const boostInt = Math.max(0, Math.min(1, combatState.boostIntensity || 0));
        const qBoost = Math.round(boostInt * 50) / 50;
        if (qBoost !== this.cache.boostIntensity) {
            this.cache.boostIntensity = qBoost;
            document.documentElement.style.setProperty('--boost-intensity', String(qBoost));
        }

        // Score (clean formatted number, no leading zero wall)
        const score = Math.max(0, Math.round(combatState.score || 0));
        if (score !== this.cache.score && this.els.score) {
            this.cache.score = score;
            this.els.score.textContent = score.toLocaleString('en-US');
        }

        // Multiplier badge (only shown when > 1)
        const combo = Math.max(1, Math.round(combatState.combo || 1));
        if (combo !== this.cache.combo && this.els.combo) {
            const grew = combo > this.cache.combo && combo > 1;
            this.cache.combo = combo;
            this.els.combo.hidden = combo <= 1;
            if (combo > 1) {
                this.els.combo.textContent = `x${combo}`;
                this.els.combo.classList.toggle('hot', combo >= 5);
                if (grew) {
                    this.els.combo.classList.add('pop');
                    this._comboPopTimer = 0.14;
                }
            }
        }

        if (this._comboPopTimer > 0) {
            this._comboPopTimer -= dt;
            if (this._comboPopTimer <= 0 && this.els.combo) {
                this.els.combo.classList.remove('pop');
            }
        }

        // Wave pill
        const wave = Math.max(1, Math.round(combatState.wave || 1));
        if (wave !== this.cache.wave && this.els.wave) {
            this.cache.wave = wave;
            this.els.wave.textContent = `WAVE ${wave}`;
        }

        // Active Power-Up timer pill (OVERDRIVE)
        const overdriveTimer = Math.max(0, combatState.overdriveTimer || 0);
        const overdriveActive = overdriveTimer > 0.05;
        if (overdriveActive !== this.cache.overdriveVisible) {
            this.cache.overdriveVisible = overdriveActive;
            if (this.els.powerup) this.els.powerup.hidden = !overdriveActive;
            if (this.els.telemetry) this.els.telemetry.classList.toggle('overdrive', overdriveActive);
        }
        if (overdriveActive && this.els.powerupTime) {
            const str = `${overdriveTimer.toFixed(1)}s`;
            if (str !== this.cache.overdriveStr) {
                this.cache.overdriveStr = str;
                this.els.powerupTime.textContent = str;
            }
        }

        // Kills
        const kills = Math.max(0, Math.round(combatState.kills || 0));
        if (kills !== this.cache.kills && this.els.kills) {
            if (this.cache.kills >= 0 && kills > this.cache.kills) {
                this.els.kills.classList.add('pop');
                this._killsPopTimer = 0.18;
            }
            this.cache.kills = kills;
            this.els.kills.textContent = String(kills);
        }

        if (this._killsPopTimer > 0) {
            this._killsPopTimer -= dt;
            if (this._killsPopTimer <= 0 && this.els.kills) {
                this.els.kills.classList.remove('pop');
            }
        }

        // Mute state
        const muted = !!combatState.muted;
        if (muted !== this.cache.muted) {
            this.cache.muted = muted;
            if (this.els.muteBtn) this.els.muteBtn.classList.toggle('muted', muted);
            if (this.els.muteIconOn) this.els.muteIconOn.style.display = muted ? 'none' : 'block';
            if (this.els.muteIconOff) this.els.muteIconOff.style.display = muted ? 'block' : 'none';
        }

        // 3 rocket pips
        const ammo = overdriveActive ? 3 : Math.max(0, combatState.ammo ?? 3);
        const recharge = Math.max(0, Math.min(1, combatState.ammoRechargeProgress || 0));
        for (let i = 0; i < this.els.rocketPips.length; i++) {
            const pip = this.els.rocketPips[i];
            const fill = this.els.rocketPipFills[i];
            if (!pip || !fill) continue;
            if (i < ammo) {
                pip.classList.remove('recharging');
                fill.style.transform = 'scaleX(1)';
            } else if (i === ammo) {
                pip.classList.add('recharging');
                fill.style.transform = `scaleX(${recharge.toFixed(3)})`;
            } else {
                pip.classList.add('recharging');
                fill.style.transform = 'scaleX(0)';
            }
        }
    }

    _updateLock(lock) {
        const el = this.els.lock;
        if (!el) return;

        const visible = !!(lock && lock.visible);
        if (visible !== this.cache.lockVisible) {
            this.cache.lockVisible = visible;
            el.classList.toggle('visible', visible);
        }
        if (!visible) return;

        el.style.transform = `translate3d(${lock.x.toFixed(1)}px, ${lock.y.toFixed(1)}px, 0)`;

        const dist = Math.round(lock.distance || 0);
        if (dist !== this.cache.lockDist && this.els.lockDist) {
            this.cache.lockDist = dist;
            this.els.lockDist.textContent = `${dist}m`;
        }
    }
}
