export class InputHandler {
    constructor() {
        // Backwards-compatible raw key map (lowercase key names)
        this.keys = {};

        // Pointer / mouse fire state
        this._mouseFire = false;

        // One-shot mute toggle flag (consumed on read of `state.muteToggle`)
        this._muteToggleQueued = false;

        // Touch / mobile control state
        this.isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent)
            || ('ontouchstart' in window && navigator.maxTouchPoints > 0);
        this.joystickActive = false;
        this.joystickTouchId = null;
        this.joystickPosition = { x: 0, y: 0 };
        this.fireButtonActive = false;
        this.boostButtonActive = false;
        this.driftButtonActive = false;

        // Mobile DOM elements (optional, wired gracefully if present)
        this.joystickArea = null;
        this.joystick = null;
        this.fireButton = null;
        this.boostButton = null;
        this.driftButton = null;
        this.joystickAreaCenterX = 0;
        this.joystickAreaCenterY = 0;
        this.maxJoystickDistance = 40;
        this._touchListenersBound = false;

        // Normalized state object (Shared Interface Contract)
        const self = this;
        this.state = {
            throttle: 0,
            brake: 0,
            steer: 0,
            fire: false,
            boost: false,
            drift: false,
            get muteToggle() {
                if (self._muteToggleQueued) {
                    self._muteToggleQueued = false;
                    return true;
                }
                return false;
            }
        };

        // Bind handlers once
        this._onKeyDown = this._handleKeyDown.bind(this);
        this._onKeyUp = this._handleKeyUp.bind(this);
        this._onMouseDown = this._handleMouseDown.bind(this);
        this._onMouseUp = this._handleMouseUp.bind(this);
        this._onBlur = this._handleBlur.bind(this);
        this._onResize = this._handleResize.bind(this);

        this._onJoystickStart = this._handleJoystickStart.bind(this);
        this._onJoystickMove = this._handleJoystickMove.bind(this);
        this._onJoystickEnd = this._handleJoystickEnd.bind(this);
        this._onFireStart = this._handleFireStart.bind(this);
        this._onFireEnd = this._handleFireEnd.bind(this);
        this._onBoostStart = this._handleBoostStart.bind(this);
        this._onBoostEnd = this._handleBoostEnd.bind(this);
        this._onDriftStart = this._handleDriftStart.bind(this);
        this._onDriftEnd = this._handleDriftEnd.bind(this);

        // Keyboard & mouse listeners
        window.addEventListener('keydown', this._onKeyDown);
        window.addEventListener('keyup', this._onKeyUp);
        window.addEventListener('mousedown', this._onMouseDown);
        window.addEventListener('mouseup', this._onMouseUp);
        window.addEventListener('blur', this._onBlur);
        window.addEventListener('resize', this._onResize);

        // Initialize mobile touch controls once DOM is ready
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', () => this.setupMobileControls(), { once: true });
        } else {
            this.setupMobileControls();
        }
    }

    _handleKeyDown(event) {
        const key = event.key.toLowerCase();

        // Prevent page scroll on game keys
        if (key === ' ' || key === 'arrowup' || key === 'arrowdown' || key === 'arrowleft' || key === 'arrowright') {
            event.preventDefault();
        }

        // One-shot mute toggle on 'm' (ignore key auto-repeat)
        if (key === 'm' && !event.repeat) {
            this._muteToggleQueued = true;
        }

        this.keys[key] = true;
        this._syncState();
    }

    _handleKeyUp(event) {
        const key = event.key.toLowerCase();
        this.keys[key] = false;
        this._syncState();
    }

    _handleMouseDown(event) {
        if (event.button !== 0) return;
        // Don't fire rockets when clicking HUD buttons or mobile controls
        if (event.target && event.target.closest && event.target.closest('button, a, input, select, #mobile-controls, [data-ui-interactive]')) {
            return;
        }
        this._mouseFire = true;
        this.keys[' '] = true;
        this._syncState();
    }

    _handleMouseUp(event) {
        if (event.button !== 0) return;
        if (this._mouseFire) {
            this._mouseFire = false;
            this.keys[' '] = false;
            this._syncState();
        }
    }

    _handleBlur() {
        for (const k in this.keys) {
            this.keys[k] = false;
        }
        this._mouseFire = false;
        this.joystickActive = false;
        this.joystickTouchId = null;
        this.joystickPosition.x = 0;
        this.joystickPosition.y = 0;
        this.fireButtonActive = false;
        this.boostButtonActive = false;
        this.driftButtonActive = false;
        this._resetJoystickVisual();
        this._syncState();
    }

    _handleResize() {
        const isMobileView = this.isMobile || window.innerWidth < 768;
        const mobileControls = document.getElementById('mobile-controls');
        if (mobileControls) {
            mobileControls.style.display = isMobileView ? 'block' : 'none';
        }
        if (this.joystickArea && this.joystick && isMobileView) {
            this._updateJoystickDimensions();
        }
    }

    setupMobileControls() {
        this.joystickArea = document.getElementById('joystick-area');
        this.joystick = document.getElementById('joystick');
        this.fireButton = document.getElementById('fire-button');
        this.boostButton = document.getElementById('boost-button');
        this.driftButton = document.getElementById('drift-button');

        const isMobileView = this.isMobile || window.innerWidth < 768;
        const mobileControls = document.getElementById('mobile-controls');
        if (mobileControls) {
            mobileControls.style.display = isMobileView ? 'block' : 'none';
        }

        if (this.joystickArea && this.joystick) {
            this._updateJoystickDimensions();
            if (!this._touchListenersBound) {
                this.joystickArea.addEventListener('touchstart', this._onJoystickStart, { passive: false });
                this.joystickArea.addEventListener('touchmove', this._onJoystickMove, { passive: false });
                this.joystickArea.addEventListener('touchend', this._onJoystickEnd, { passive: false });
                this.joystickArea.addEventListener('touchcancel', this._onJoystickEnd, { passive: false });
            }
        }

        if (!this._touchListenersBound) {
            if (this.fireButton) {
                this.fireButton.addEventListener('touchstart', this._onFireStart, { passive: false });
                this.fireButton.addEventListener('touchend', this._onFireEnd, { passive: false });
                this.fireButton.addEventListener('touchcancel', this._onFireEnd, { passive: false });
            }
            if (this.boostButton) {
                this.boostButton.addEventListener('touchstart', this._onBoostStart, { passive: false });
                this.boostButton.addEventListener('touchend', this._onBoostEnd, { passive: false });
                this.boostButton.addEventListener('touchcancel', this._onBoostEnd, { passive: false });
            }
            if (this.driftButton) {
                this.driftButton.addEventListener('touchstart', this._onDriftStart, { passive: false });
                this.driftButton.addEventListener('touchend', this._onDriftEnd, { passive: false });
                this.driftButton.addEventListener('touchcancel', this._onDriftEnd, { passive: false });
            }
            this._touchListenersBound = true;
        }
    }

    _updateJoystickDimensions() {
        if (!this.joystickArea || !this.joystick) return;
        const rect = this.joystickArea.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        this.joystickAreaCenterX = rect.width / 2;
        this.joystickAreaCenterY = rect.height / 2;
        const knobHalf = (this.joystick.offsetWidth || 44) / 2;
        this.maxJoystickDistance = Math.max(20, rect.width / 2 - knobHalf);
        this._resetJoystickVisual();
    }

    _handleJoystickStart(e) {
        e.preventDefault();
        if (this.joystickTouchId !== null) return;
        const touch = e.changedTouches[0];
        if (!touch) return;
        this.joystickTouchId = touch.identifier;
        this.joystickActive = true;
        this._updateJoystickDimensions();
        this._processJoystickTouch(touch);
    }

    _handleJoystickMove(e) {
        e.preventDefault();
        if (!this.joystickActive) return;
        for (let i = 0; i < e.changedTouches.length; i++) {
            const touch = e.changedTouches[i];
            if (touch.identifier === this.joystickTouchId) {
                this._processJoystickTouch(touch);
                break;
            }
        }
    }

    _handleJoystickEnd(e) {
        e.preventDefault();
        for (let i = 0; i < e.changedTouches.length; i++) {
            if (e.changedTouches[i].identifier === this.joystickTouchId) {
                this.joystickActive = false;
                this.joystickTouchId = null;
                this.joystickPosition.x = 0;
                this.joystickPosition.y = 0;
                this._resetJoystickVisual();
                this._syncJoystickLegacyKeys();
                this._syncState();
                break;
            }
        }
    }

    _processJoystickTouch(touch) {
        if (!this.joystickArea || !this.joystick) return;
        const rect = this.joystickArea.getBoundingClientRect();
        const dx = (touch.clientX - rect.left) - this.joystickAreaCenterX;
        const dy = (touch.clientY - rect.top) - this.joystickAreaCenterY;
        const dist = Math.hypot(dx, dy);
        const clamped = Math.min(dist, this.maxJoystickDistance);
        const angle = Math.atan2(dy, dx);

        const kx = this.joystickAreaCenterX + clamped * Math.cos(angle);
        const ky = this.joystickAreaCenterY + clamped * Math.sin(angle);
        this.joystick.style.left = `${kx}px`;
        this.joystick.style.top = `${ky}px`;

        const normX = (clamped * Math.cos(angle)) / this.maxJoystickDistance;
        const normY = (clamped * Math.sin(angle)) / this.maxJoystickDistance;

        // Deadzone of 0.12 for clean center feel
        this.joystickPosition.x = Math.abs(normX) < 0.12 ? 0 : normX;
        this.joystickPosition.y = Math.abs(normY) < 0.12 ? 0 : normY;

        this._syncJoystickLegacyKeys();
        this._syncState();
    }

    _resetJoystickVisual() {
        if (!this.joystick || this.joystickAreaCenterX <= 0) return;
        this.joystick.style.left = `${this.joystickAreaCenterX}px`;
        this.joystick.style.top = `${this.joystickAreaCenterY}px`;
    }

    _syncJoystickLegacyKeys() {
        this.keys['w'] = this.joystickPosition.y < -0.25;
        this.keys['s'] = this.joystickPosition.y > 0.25;
        this.keys['a'] = this.joystickPosition.x < -0.25;
        this.keys['d'] = this.joystickPosition.x > 0.25;
    }

    _handleFireStart(e) {
        e.preventDefault();
        this.fireButtonActive = true;
        this.keys[' '] = true;
        if (this.fireButton) this.fireButton.classList.add('active');
        this._syncState();
    }

    _handleFireEnd(e) {
        e.preventDefault();
        this.fireButtonActive = false;
        this.keys[' '] = false;
        if (this.fireButton) this.fireButton.classList.remove('active');
        this._syncState();
    }

    _handleBoostStart(e) {
        e.preventDefault();
        this.boostButtonActive = true;
        this.keys['shift'] = true;
        if (this.boostButton) this.boostButton.classList.add('active');
        this._syncState();
    }

    _handleBoostEnd(e) {
        e.preventDefault();
        this.boostButtonActive = false;
        this.keys['shift'] = false;
        if (this.boostButton) this.boostButton.classList.remove('active');
        this._syncState();
    }

    _handleDriftStart(e) {
        e.preventDefault();
        this.driftButtonActive = true;
        this.keys['f'] = true;
        if (this.driftButton) this.driftButton.classList.add('active');
        this._syncState();
    }

    _handleDriftEnd(e) {
        e.preventDefault();
        this.driftButtonActive = false;
        this.keys['f'] = false;
        if (this.driftButton) this.driftButton.classList.remove('active');
        this._syncState();
    }

    _syncState() {
        const k = this.keys;

        const keyThrottle = (k['w'] || k['arrowup']) ? 1 : 0;
        const keyBrake = (k['s'] || k['arrowdown']) ? 1 : 0;
        const keySteer = ((k['d'] || k['arrowright']) ? 1 : 0) - ((k['a'] || k['arrowleft']) ? 1 : 0);

        const joyThrottle = this.joystickActive && this.joystickPosition.y < 0 ? -this.joystickPosition.y : 0;
        const joyBrake = this.joystickActive && this.joystickPosition.y > 0 ? this.joystickPosition.y : 0;
        const joySteer = this.joystickActive ? this.joystickPosition.x : 0;

        this.state.throttle = Math.max(keyThrottle, joyThrottle);
        this.state.brake = Math.max(keyBrake, joyBrake);
        this.state.steer = this.joystickActive ? joySteer : keySteer;
        this.state.fire = Boolean(k[' '] || this._mouseFire || this.fireButtonActive);
        this.state.boost = Boolean(k['shift'] || this.boostButtonActive);
        this.state.drift = Boolean(k['f'] || k['c'] || this.driftButtonActive);
    }

    dispose() {
        window.removeEventListener('keydown', this._onKeyDown);
        window.removeEventListener('keyup', this._onKeyUp);
        window.removeEventListener('mousedown', this._onMouseDown);
        window.removeEventListener('mouseup', this._onMouseUp);
        window.removeEventListener('blur', this._onBlur);
        window.removeEventListener('resize', this._onResize);
    }
}
