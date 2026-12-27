// Forza-Grade Motorsport HUD
// Strictly implements the Shared Interface Contract:
//   new HUD()
//   hud.update(delta, telemetry, combatState, radarData, lockTargetScreen, fps)
//   hud.pushEvent(label, points, color)

const RPM_ARC_LEN = 368.6;   // 240 deg of r=88 circle (2 * PI * 88 * 240/360)
const NITRO_ARC_LEN = 444.0; // 240 deg of r=106 circle (2 * PI * 106 * 240/360)
const MAX_FEED_ITEMS = 5;
const RADAR_RANGE = 260;     // world units visible from center to outer radar ring

const ARCHETYPE_COLORS = {
    cruiser: '#00e5ff',
    interceptor: '#ff2a55',
    tank: '#ffb300'
};

export class HUD {
    constructor() {
        // Cache DOM nodes once (zero lookups per frame)
        this.els = {
            score: document.getElementById('hud-score'),
            comboPill: document.getElementById('hud-combo-pill'),
            comboVal: document.getElementById('hud-combo-value'),
            comboBar: document.getElementById('hud-combo-bar'),
            eventFeed: document.getElementById('hud-event-feed'),

            fps: document.getElementById('hud-fps'),
            kills: document.getElementById('hud-kills'),
            muteBtn: document.getElementById('hud-mute-btn'),
            muteIconOn: document.getElementById('hud-mute-icon-on'),
            muteIconOff: document.getElementById('hud-mute-icon-off'),
            controlsToggle: document.getElementById('hud-controls-toggle'),
            controlsHint: document.getElementById('hud-controls-hint'),

            lockReticle: document.getElementById('hud-lock-reticle'),
            lockTag: document.getElementById('hud-lock-tag'),
            lockDist: document.getElementById('hud-lock-dist'),
            ammoPips: Array.from(document.querySelectorAll('.ammo-pip')),
            ammoPipFills: Array.from(document.querySelectorAll('.ammo-pip-fill')),

            speedoWrap: document.getElementById('hud-speedo-wrap'),
            rpmArc: document.getElementById('hud-rpm-arc'),
            nitroArc: document.getElementById('hud-nitro-arc'),
            rpmTicks: document.getElementById('hud-rpm-ticks'),
            speedVal: document.getElementById('hud-speed-val'),
            gearVal: document.getElementById('hud-gear-val'),
            nitroPct: document.getElementById('hud-nitro-pct'),
            driftBadge: document.getElementById('hud-drift-badge'),
            nitroBadge: document.getElementById('hud-nitro-badge'),

            radarCanvas: document.getElementById('hud-radar'),
            impactFlash: document.getElementById('impact-flash')
        };

        // Cached last-rendered values to avoid redundant DOM writes
        this.cache = {
            kmh: -1,
            gear: '',
            nitroPct: -1,
            score: -1,
            combo: -1,
            kills: -1,
            fps: -1,
            muted: null,
            boosting: false,
            drifting: false,
            redline: false,
            lockVisible: false,
            lockDist: -1,
            lockTag: '',
            boostIntensity: -1
        };

        this._muteCallback = null;
        this._radarPulse = 0;
        this._comboPopTimer = 0;
        this._killsPopTimer = 0;
        this._flashTimer = 0;
        this._feedItems = [];

        this._buildRpmTicks();
        this._initRadarCanvas();
        this._bindButtons();
    }

    onMuteClick(callback) {
        this._muteCallback = callback;
    }

    _bindButtons() {
        if (this.els.muteBtn) {
            this.els.muteBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (this._muteCallback) this._muteCallback();
            });
        }
        if (this.els.controlsToggle && this.els.controlsHint) {
            this.els.controlsToggle.addEventListener('click', (e) => {
                e.stopPropagation();
                this.els.controlsHint.classList.toggle('collapsed');
            });
        }
    }

    _buildRpmTicks() {
        const g = this.els.rpmTicks;
        if (!g) return;
        const ns = 'http://www.w3.org/2000/svg';
        const totalTicks = 24;
        const startDeg = 150;
        const sweepDeg = 240;

        for (let i = 0; i <= totalTicks; i++) {
            const frac = i / totalTicks;
            const deg = startDeg + frac * sweepDeg;
            const rad = (deg * Math.PI) / 180;
            const isMajor = i % 4 === 0;
            const isRed = frac >= 0.82;

            const rOuter = 79;
            const rInner = isMajor ? 69 : 73;

            const x1 = 120 + Math.cos(rad) * rInner;
            const y1 = 120 + Math.sin(rad) * rInner;
            const x2 = 120 + Math.cos(rad) * rOuter;
            const y2 = 120 + Math.sin(rad) * rOuter;

            const line = document.createElementNS(ns, 'line');
            line.setAttribute('x1', x1.toFixed(1));
            line.setAttribute('y1', y1.toFixed(1));
            line.setAttribute('x2', x2.toFixed(1));
            line.setAttribute('y2', y2.toFixed(1));
            line.setAttribute('stroke', isRed ? '#ff2a55' : (isMajor ? 'rgba(255,255,255,0.65)' : 'rgba(255,255,255,0.25)'));
            line.setAttribute('stroke-width', isMajor ? '2' : '1.2');
            g.appendChild(line);
        }
    }

    _initRadarCanvas() {
        const canvas = this.els.radarCanvas;
        if (!canvas) {
            this.radarCtx = null;
            return;
        }
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const cssSize = 168;
        canvas.width = cssSize * dpr;
        canvas.height = cssSize * dpr;
        const ctx = canvas.getContext('2d');
        ctx.scale(dpr, dpr);
        this.radarCtx = ctx;
        this.radarSize = cssSize;
    }

    triggerImpactFlash(variant = 'crimson') {
        const el = this.els.impactFlash;
        if (!el) return;
        el.classList.remove('flash-crimson', 'flash-cyan', 'flash-gold');
        // Force style flush only on discrete impact event
        void el.offsetWidth;
        el.classList.add(`flash-${variant}`);
        this._flashTimer = 0.08;
    }

    pushEvent(label, points = 0, color = '#00e5ff') {
        const feed = this.els.eventFeed;
        if (!feed) return;

        const el = document.createElement('div');
        el.className = 'hud-event-item';
        el.style.borderColor = color;
        el.style.color = color;

        const textSpan = document.createElement('span');
        textSpan.textContent = label;
        el.appendChild(textSpan);

        if (points && points > 0) {
            const ptsSpan = document.createElement('span');
            ptsSpan.className = 'hud-event-pts';
            ptsSpan.textContent = `+${Math.round(points)}`;
            el.appendChild(ptsSpan);
        }

        feed.prepend(el);
        this._feedItems.unshift({ el, age: 0, fading: false });

        while (this._feedItems.length > MAX_FEED_ITEMS) {
            const oldest = this._feedItems.pop();
            if (oldest && oldest.el.parentNode) {
                oldest.el.parentNode.removeChild(oldest.el);
            }
        }
    }

    update(delta, telemetry, combatState, radarData, lockTargetScreen, fps) {
        const dt = Math.min(delta || 0.016, 0.1);
        this._radarPulse += dt * 5.2;

        this._updateFeed(dt);
        this._updateFlash(dt);
        this._updateSpeedo(telemetry);
        this._updateCombat(dt, combatState, fps);
        this._updateLockReticle(lockTargetScreen);
        this._updateRadar(radarData);
    }

    _updateFeed(dt) {
        for (let i = this._feedItems.length - 1; i >= 0; i--) {
            const item = this._feedItems[i];
            item.age += dt;
            if (!item.fading && item.age >= 1.85) {
                item.fading = true;
                item.el.classList.add('fade-out');
            }
            if (item.age >= 2.2) {
                if (item.el.parentNode) item.el.parentNode.removeChild(item.el);
                this._feedItems.splice(i, 1);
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

    _updateSpeedo(telemetry) {
        if (!telemetry) return;

        const kmh = Math.max(0, Math.round(telemetry.speedKmh || 0));
        if (kmh !== this.cache.kmh) {
            this.cache.kmh = kmh;
            if (this.els.speedVal) this.els.speedVal.textContent = String(kmh);
        }

        const gear = telemetry.gear !== undefined ? String(telemetry.gear) : '1';
        if (gear !== this.cache.gear) {
            this.cache.gear = gear;
            if (this.els.gearVal) this.els.gearVal.textContent = gear;
        }

        const rpmNorm = Math.max(0, Math.min(1, telemetry.rpm || 0));
        if (this.els.rpmArc) {
            const offset = RPM_ARC_LEN * (1 - rpmNorm);
            this.els.rpmArc.style.strokeDashoffset = offset.toFixed(1);
        }

        const nitroNorm = Math.max(0, Math.min(1, (telemetry.nitro ?? 100) / 100));
        if (this.els.nitroArc) {
            const offset = NITRO_ARC_LEN * (1 - nitroNorm);
            this.els.nitroArc.style.strokeDashoffset = offset.toFixed(1);
        }

        const nitroPct = Math.round(nitroNorm * 100);
        if (nitroPct !== this.cache.nitroPct) {
            this.cache.nitroPct = nitroPct;
            if (this.els.nitroPct) this.els.nitroPct.textContent = `${nitroPct}%`;
        }

        const isBoosting = !!telemetry.isBoosting;
        if (isBoosting !== this.cache.boosting) {
            this.cache.boosting = isBoosting;
            if (this.els.speedoWrap) this.els.speedoWrap.classList.toggle('boosting', isBoosting);
            if (this.els.nitroBadge) this.els.nitroBadge.classList.toggle('active', isBoosting);
            if (this.els.nitroArc) {
                this.els.nitroArc.setAttribute('stroke', isBoosting ? 'url(#nitro-boost-grad)' : 'url(#nitro-grad)');
            }
        }

        const isDrifting = !!telemetry.isDrifting;
        if (isDrifting !== this.cache.drifting) {
            this.cache.drifting = isDrifting;
            if (this.els.driftBadge) this.els.driftBadge.classList.toggle('active', isDrifting);
        }

        const isRedline = rpmNorm >= 0.85;
        if (isRedline !== this.cache.redline) {
            this.cache.redline = isRedline;
            if (this.els.speedoWrap) this.els.speedoWrap.classList.toggle('redline', isRedline);
        }
    }

    _updateCombat(dt, combatState, fps) {
        // FPS
        const roundedFps = Math.max(0, Math.round(fps || 0));
        if (roundedFps !== this.cache.fps && this.els.fps) {
            this.cache.fps = roundedFps;
            this.els.fps.textContent = String(roundedFps);
            this.els.fps.className = roundedFps >= 50 ? 'stat-val fps-good' : (roundedFps >= 30 ? 'stat-val fps-mid' : 'stat-val fps-low');
        }

        if (!combatState) return;

        // Speed vignette intensity
        const boostInt = Math.max(0, Math.min(1, combatState.boostIntensity || 0));
        const quantizedBoost = Math.round(boostInt * 50) / 50;
        if (quantizedBoost !== this.cache.boostIntensity) {
            this.cache.boostIntensity = quantizedBoost;
            document.documentElement.style.setProperty('--boost-intensity', String(quantizedBoost));
        }

        // Score
        const score = Math.max(0, Math.round(combatState.score || 0));
        if (score !== this.cache.score && this.els.score) {
            this.cache.score = score;
            this.els.score.textContent = score.toLocaleString('en-US').padStart(7, '0');
        }

        // Combo
        const combo = Math.max(1, Math.round(combatState.combo || 1));
        if (combo !== this.cache.combo) {
            if (combo > this.cache.combo && combo >= 2 && this.els.comboPill) {
                this.els.comboPill.classList.add('pop');
                this._comboPopTimer = 0.16;
            }
            this.cache.combo = combo;
            if (this.els.comboVal) this.els.comboVal.textContent = `x${combo}`;
            if (this.els.comboPill) {
                this.els.comboPill.classList.toggle('active', combo >= 2);
                this.els.comboPill.classList.toggle('hot', combo >= 5);
            }
        }

        if (this._comboPopTimer > 0) {
            this._comboPopTimer -= dt;
            if (this._comboPopTimer <= 0 && this.els.comboPill) {
                this.els.comboPill.classList.remove('pop');
            }
        }

        if (this.els.comboBar) {
            const maxT = combatState.comboMaxTime || 4;
            const frac = combo >= 2 ? Math.max(0, Math.min(1, (combatState.comboTimer || 0) / maxT)) : 0;
            this.els.comboBar.style.transform = `scaleX(${frac.toFixed(3)})`;
        }

        // Kills
        const kills = Math.max(0, Math.round(combatState.kills || 0));
        if (kills !== this.cache.kills && this.els.kills) {
            if (this.cache.kills >= 0 && kills > this.cache.kills) {
                this.els.kills.classList.add('pop');
                this._killsPopTimer = 0.2;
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

        // 3-pip rocket ammo
        const ammo = Math.max(0, combatState.ammo ?? 3);
        const recharge = Math.max(0, Math.min(1, combatState.ammoRechargeProgress || 0));
        for (let i = 0; i < this.els.ammoPips.length; i++) {
            const pip = this.els.ammoPips[i];
            const fill = this.els.ammoPipFills[i];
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

    _updateLockReticle(lock) {
        const el = this.els.lockReticle;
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

        const tag = (lock.archetype || 'LOCK').toUpperCase();
        if (tag !== this.cache.lockTag && this.els.lockTag) {
            this.cache.lockTag = tag;
            this.els.lockTag.textContent = tag;
        }
    }

    _updateRadar(radarData) {
        const ctx = this.radarCtx;
        if (!ctx || !radarData || !radarData.playerPos) return;

        const size = this.radarSize;
        const cx = size * 0.5;
        const cy = size * 0.5;
        const radius = size * 0.46;
        const scale = radius / RADAR_RANGE;

        ctx.clearRect(0, 0, size, size);

        // Clip to circular radar dish
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.clip();

        // Subtle concentric range rings
        ctx.strokeStyle = 'rgba(0, 229, 255, 0.14)';
        ctx.lineWidth = 1;
        for (let r = 1; r <= 2; r++) {
            ctx.beginPath();
            ctx.arc(cx, cy, radius * (r / 3), 0, Math.PI * 2);
            ctx.stroke();
        }

        // Crosshair axes
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
        ctx.beginPath();
        ctx.moveTo(cx - radius, cy);
        ctx.lineTo(cx + radius, cy);
        ctx.moveTo(cx, cy - radius);
        ctx.lineTo(cx, cy + radius);
        ctx.stroke();

        // Player heading cone (always pointing UP on radar)
        const coneGrad = ctx.createRadialGradient(cx, cy, 4, cx, cy, radius * 0.85);
        coneGrad.addColorStop(0, 'rgba(0, 229, 255, 0.24)');
        coneGrad.addColorStop(1, 'rgba(0, 229, 255, 0)');
        ctx.fillStyle = coneGrad;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, radius * 0.85, -Math.PI * 0.5 - 0.36, -Math.PI * 0.5 + 0.36);
        ctx.closePath();
        ctx.fill();

        const px = radarData.playerPos.x;
        const pz = radarData.playerPos.z;
        // Player forward vector in Three.js with rotation.y = heading is (-sin(h), -cos(h))
        const heading = radarData.playerHeading || 0;
        const cosH = Math.cos(heading);
        const sinH = Math.sin(heading);

        // Arena boundary ring transformed into player-up radar space
        const arenaRadius = radarData.arenaRadius || 500;
        const relOriginX = -px;
        const relOriginZ = -pz;
        const rotOriginX = relOriginX * cosH - relOriginZ * sinH;
        const rotOriginZ = relOriginX * sinH + relOriginZ * cosH;

        ctx.strokeStyle = 'rgba(255, 42, 85, 0.45)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cx + rotOriginX * scale, cy + rotOriginZ * scale, arenaRadius * scale, 0, Math.PI * 2);
        ctx.stroke();

        // Enemy blips
        const enemies = radarData.enemies || [];
        for (let i = 0; i < enemies.length; i++) {
            const e = enemies[i];
            const dx = e.x - px;
            const dz = e.z - pz;
            // Rotate world delta so player forward (-sinH, -cosH) maps to radar UP (0, -1)
            let rx = (dx * cosH - dz * sinH) * scale;
            let ry = (dx * sinH + dz * cosH) * scale;

            const distPx = Math.hypot(rx, ry);
            const maxPx = radius - 6;
            const clamped = distPx > maxPx;
            if (clamped) {
                const s = maxPx / distPx;
                rx *= s;
                ry *= s;
            }

            const bx = cx + rx;
            const by = cy + ry;
            const color = ARCHETYPE_COLORS[e.archetype] || '#00e5ff';

            if (e.isLocked) {
                const pulseR = 6 + Math.sin(this._radarPulse) * 2.5;
                ctx.strokeStyle = '#ff2a55';
                ctx.lineWidth = 1.6;
                ctx.beginPath();
                ctx.arc(bx, by, pulseR, 0, Math.PI * 2);
                ctx.stroke();
            }

            ctx.fillStyle = color;
            ctx.globalAlpha = clamped ? 0.65 : 1;
            ctx.beginPath();
            ctx.arc(bx, by, e.archetype === 'tank' ? 4 : 3.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.globalAlpha = 1;
        }

        // Player chevron at center
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.moveTo(cx, cy - 6.5);
        ctx.lineTo(cx + 4.8, cy + 5);
        ctx.lineTo(cx, cy + 2.2);
        ctx.lineTo(cx - 4.8, cy + 5);
        ctx.closePath();
        ctx.fill();

        ctx.restore();
    }
}
