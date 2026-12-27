import * as THREE from 'three';

const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
const isLowEndMobile = isMobile && (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4);

// Reusable math constants
const KMH_PER_UNIT = 4.2; // 45 u/s ≈ 189 km/h, 72 u/s boost ≈ 302 km/h
const GEAR_THRESHOLDS = [0, 12, 22, 32, 43, 56, 76]; // 6-speed gearbox thresholds (u/s)

export class Car {
    constructor(object, modelOrNull = null) {
        this.object = object;

        // Dedicated inner chassis group for visual pitch, body roll, and landing squat
        // so `this.object.rotation.y` stays pure yaw for camera, radar, and rockets.
        this.chassisGroup = new THREE.Group();
        this.object.add(this.chassisGroup);

        // Wheel & visual references
        this.frontWheelPivots = [];
        this.wheelMeshes = [];
        this.brakeLightMaterials = [];
        this.isPlaceholderModel = false;
        this.model = null;

        // Attach model immediately: either passed GLTF scene or instant procedural supercar
        if (modelOrNull) {
            this._attachModel(modelOrNull, false);
        } else {
            const placeholder = this._buildProceduralCar();
            this._attachModel(placeholder, true);
        }

        // Attach twin afterburner exhaust cones to chassisGroup (persists across swapModel)
        this._buildAfterburners();

        // Handling & speed tuning (units/sec) — tight, playful arcade Forza feel
        this.maxForwardSpeed = 48;
        this.boostMaxSpeed = 76;
        this.maxReverseSpeed = 15;
        this.acceleration = 34;
        this.boostAcceleration = 60;
        this.deceleration = 9.0;
        this.brakeForce = 46;
        this.turnSpeed = 3.25;

        // Arcade grip & drift physics + Drift-Boost Release
        this.velocity = new THREE.Vector3();
        this.direction = new THREE.Vector3(0, 0, -1);
        this.right = new THREE.Vector3(1, 0, 0);
        this.speed = 0; // Signed forward speed (u/s)
        this.lateralSpeed = 0;
        this.steerInput = 0; // Smoothed steer [-1, 1] (-1 = left, +1 = right)
        this.driftAngle = 0;
        this.isDrifting = false;
        this.driftBlend = 0; // 0 = full grip, 1 = full drift
        this.driftDuration = 0; // Seconds spent in continuous drift
        this.driftBoostTimer = 0; // Remaining mini-turbo surge duration (1.0s on release)

        // Nitro boost state (0–100)
        this.nitro = 100;
        this.isBoosting = false;
        this.nitroBurnRate = 25;
        this.nitroPassiveRegen = 4.5;
        this.nitroDriftRegen = 15;

        // Gearbox & RPM (normalized 0..1)
        this.gear = 1;
        this.rpm = 0.12;
        this._shiftDip = 0;

        // Legacy state flags (for backwards compat)
        this.isAccelerating = false;
        this.isBraking = false;
        this.isReversing = false;
        this.isTurningLeft = false;
        this.isTurningRight = false;

        // Arena boundary
        this.boundaryRadius = 995;

        // Jump, bump & airtime physics
        this.verticalVelocity = 0;
        this.verticalPosition = 0;
        this.isAirborne = false;
        this.airTime = 0;
        this.gravity = 22;
        this.bumpForce = 19;
        this.wasOnBump = false;

        // Visual suspension & attitude state
        this.visualPitch = 0;
        this.visualRoll = 0;
        this.airPitch = 0;
        this.airPitchVelocity = 0;
        this.suspensionY = 0;
        this.suspensionVel = 0;
        this._exhaustFlickerTime = 0;

        // Pre-allocated scratch objects (zero per-frame GC)
        this._updateResult = {
            landed: false,
            airTime: 0,
            jumpTriggered: false,
            driftScoreDelta: 0,
            driftBoostTriggered: false
        };
        this._telemetry = {
            speed: 0,
            speedKmh: 0,
            maxSpeed: this.maxForwardSpeed,
            rpm: 0.12,
            gear: 1,
            nitro: 100,
            isBoosting: false,
            isDrifting: false,
            driftAngle: 0,
            isAirborne: false,
            position: this.object.position,
            heading: 0
        };
        this._normalizedInput = {
            throttle: 0,
            brake: 0,
            steer: 0,
            boost: false,
            drift: false
        };
    }

    /**
     * Build a sleek low-poly wedge supercar at t=0ms so the player can drive
     * immediately without any loading screen. Oriented facing -Z.
     */
    _buildProceduralCar() {
        const group = new THREE.Group();
        group.name = 'procedural_supercar';

        const paintMat = new THREE.MeshStandardMaterial({
            color: 0xe61e32,
            metalness: 0.78,
            roughness: 0.22
        });
        const carbonMat = new THREE.MeshStandardMaterial({
            color: 0x151922,
            metalness: 0.35,
            roughness: 0.6
        });
        const glassMat = new THREE.MeshStandardMaterial({
            color: 0x0b1628,
            metalness: 0.9,
            roughness: 0.12
        });
        const headlightMat = new THREE.MeshBasicMaterial({
            color: 0xdff6ff
        });
        const taillightMat = new THREE.MeshStandardMaterial({
            color: 0xff1e2a,
            emissive: 0xff1122,
            emissiveIntensity: 1.4,
            roughness: 0.2,
            metalness: 0.1
        });
        this.brakeLightMaterials = [taillightMat];

        // Lower carbon splitter / underbody
        const splitter = new THREE.Mesh(new THREE.BoxGeometry(2.04, 0.22, 4.46), carbonMat);
        splitter.position.set(0, 0.28, 0.02);
        splitter.castShadow = true;
        splitter.receiveShadow = true;
        group.add(splitter);

        // Main sculpted wedge body
        const body = new THREE.Mesh(new THREE.BoxGeometry(1.94, 0.44, 4.22), paintMat);
        body.position.set(0, 0.54, 0.05);
        body.castShadow = true;
        body.receiveShadow = true;
        group.add(body);

        // Sloped front nose wedge
        const nose = new THREE.Mesh(new THREE.BoxGeometry(1.86, 0.28, 1.35), paintMat);
        nose.position.set(0, 0.56, -1.52);
        nose.rotation.x = 0.19;
        nose.castShadow = true;
        group.add(nose);

        // Cockpit canopy
        const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.42, 1.75), glassMat);
        cabin.position.set(0, 0.9, 0.12);
        cabin.castShadow = true;
        group.add(cabin);

        // Aerodynamic rear deck & louvers
        const rearDeck = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.24, 1.15), carbonMat);
        rearDeck.position.set(0, 0.82, 1.35);
        rearDeck.rotation.x = -0.14;
        group.add(rearDeck);

        // Rear wing + twin struts
        const wingBlade = new THREE.Mesh(new THREE.BoxGeometry(2.06, 0.07, 0.36), carbonMat);
        wingBlade.position.set(0, 1.12, 1.98);
        wingBlade.rotation.x = 0.12;
        wingBlade.castShadow = true;
        group.add(wingBlade);

        const strutGeo = new THREE.BoxGeometry(0.08, 0.38, 0.2);
        const leftStrut = new THREE.Mesh(strutGeo, carbonMat);
        leftStrut.position.set(-0.62, 0.92, 1.92);
        const rightStrut = new THREE.Mesh(strutGeo, carbonMat);
        rightStrut.position.set(0.62, 0.92, 1.92);
        group.add(leftStrut, rightStrut);

        // Side air intakes
        const intakeGeo = new THREE.BoxGeometry(0.14, 0.26, 1.1);
        const leftIntake = new THREE.Mesh(intakeGeo, carbonMat);
        leftIntake.position.set(-0.98, 0.54, 0.5);
        const rightIntake = new THREE.Mesh(intakeGeo, carbonMat);
        rightIntake.position.set(0.98, 0.54, 0.5);
        group.add(leftIntake, rightIntake);

        // Glowing LED headlights (front = -Z)
        const hlGeo = new THREE.BoxGeometry(0.46, 0.11, 0.08);
        const leftHL = new THREE.Mesh(hlGeo, headlightMat);
        leftHL.position.set(-0.62, 0.54, -2.14);
        const rightHL = new THREE.Mesh(hlGeo, headlightMat);
        rightHL.position.set(0.62, 0.54, -2.14);
        group.add(leftHL, rightHL);

        // Full-width glowing LED taillight bar (rear = +Z)
        const tailBar = new THREE.Mesh(new THREE.BoxGeometry(1.76, 0.12, 0.08), taillightMat);
        tailBar.position.set(0, 0.64, 2.18);
        group.add(tailBar);

        // Wheels (4x with front steering pivots)
        const tireMat = new THREE.MeshStandardMaterial({
            color: 0x161618,
            roughness: 0.85,
            metalness: 0.1
        });
        const rimMat = new THREE.MeshStandardMaterial({
            color: 0xc8d0dc,
            roughness: 0.25,
            metalness: 0.85
        });
        const tireGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.28, 14);
        tireGeo.rotateZ(Math.PI / 2);
        const rimGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.3, 10);
        rimGeo.rotateZ(Math.PI / 2);

        const wheelCoords = [
            { x: -0.96, y: 0.36, z: -1.36, isFront: true },
            { x:  0.96, y: 0.36, z: -1.36, isFront: true },
            { x: -0.98, y: 0.36, z:  1.34, isFront: false },
            { x:  0.98, y: 0.36, z:  1.34, isFront: false }
        ];

        this.frontWheelPivots = [];
        this.wheelMeshes = [];

        for (let i = 0; i < wheelCoords.length; i++) {
            const wc = wheelCoords[i];
            const pivot = new THREE.Group();
            pivot.position.set(wc.x, wc.y, wc.z);

            const wheelSpinGroup = new THREE.Group();
            const tire = new THREE.Mesh(tireGeo, tireMat);
            const rim = new THREE.Mesh(rimGeo, rimMat);
            wheelSpinGroup.add(tire, rim);

            pivot.add(wheelSpinGroup);
            group.add(pivot);

            if (wc.isFront) {
                this.frontWheelPivots.push(pivot);
            }
            this.wheelMeshes.push(wheelSpinGroup);
        }

        return group;
    }

    /**
     * Build twin glowing nitro afterburner exhaust cones.
     */
    _buildAfterburners() {
        this.afterburnerGroup = new THREE.Group();
        this.afterburnerGroup.visible = false;

        const outerGeo = new THREE.ConeGeometry(0.18, 1.35, 10, 1, true);
        outerGeo.rotateX(Math.PI / 2);
        outerGeo.translate(0, 0, 0.675);

        const innerGeo = new THREE.ConeGeometry(0.1, 0.85, 8, 1, true);
        innerGeo.rotateX(Math.PI / 2);
        innerGeo.translate(0, 0, 0.425);

        const outerMat = new THREE.MeshBasicMaterial({
            color: 0x00d4ff,
            transparent: true,
            opacity: 0.78,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            side: THREE.DoubleSide
        });
        const innerMat = new THREE.MeshBasicMaterial({
            color: 0xfff2b2,
            transparent: true,
            opacity: 0.92,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            side: THREE.DoubleSide
        });

        this._exhaustCones = [];
        const offsets = [-0.42, 0.42];
        for (let i = 0; i < offsets.length; i++) {
            const nozzle = new THREE.Group();
            nozzle.position.set(offsets[i], 0.36, 2.15);

            const outer = new THREE.Mesh(outerGeo, outerMat);
            const inner = new THREE.Mesh(innerGeo, innerMat);
            nozzle.add(outer, inner);
            this.afterburnerGroup.add(nozzle);
            this._exhaustCones.push(nozzle);
        }

        this.chassisGroup.add(this.afterburnerGroup);
    }

    _attachModel(model, isPlaceholder) {
        this.model = model;
        this.isPlaceholderModel = isPlaceholder;

        if (!isPlaceholder) {
            this._enhanceImportedModel(model);
        }

        this.chassisGroup.add(model);
    }

    _normalizeMaterial(orig, meshNameLower) {
        if (!orig) return orig;
        const matNameLower = (orig.name || '').toLowerCase();
        const combined = meshNameLower + ' ' + matNameLower;

        const isGlass = Boolean(orig.transparent) ||
            (orig.opacity !== undefined && orig.opacity < 0.95) ||
            /glass|window|windshield|windscreen|headlight_cover/.test(combined);
        const isTire = /tire|tyre|rubber|tread/.test(combined);
        const isBrakeLight = /tail|brake|rear_light/.test(combined);

        let metalness = orig.metalness !== undefined ? orig.metalness : 0.45;
        let roughness = orig.roughness !== undefined ? orig.roughness : 0.32;
        let envMapIntensity = 0.85;

        if (isGlass) {
            metalness = 0.22;
            roughness = 0.14;
            envMapIntensity = 1.05;
        } else if (isTire) {
            metalness = 0.05;
            roughness = 0.82;
            envMapIntensity = 0.35;
        } else {
            // Clamp extreme metalness/roughness to eliminate harsh dark bands & specular artifacts
            metalness = Math.max(0.08, Math.min(0.68, metalness));
            roughness = Math.max(0.24, Math.min(0.86, roughness));
            envMapIntensity = isMobile ? 0.7 : 0.9;
        }

        const mat = new THREE.MeshStandardMaterial({
            name: orig.name || '',
            map: orig.map || null,
            normalMap: isLowEndMobile ? null : (orig.normalMap || null),
            normalScale: orig.normalScale ? orig.normalScale.clone() : new THREE.Vector2(1, 1),
            roughnessMap: orig.roughnessMap || null,
            metalnessMap: orig.metalnessMap || null,
            aoMap: orig.aoMap || null,
            aoMapIntensity: orig.aoMapIntensity !== undefined ? orig.aoMapIntensity : 1.0,
            emissiveMap: orig.emissiveMap || null,
            alphaMap: orig.alphaMap || null,
            color: orig.color ? orig.color.clone() : new THREE.Color(0xcccccc),
            metalness,
            roughness,
            envMapIntensity,
            flatShading: false,
            vertexColors: Boolean(orig.vertexColors),
            transparent: isGlass ? true : Boolean(orig.transparent),
            opacity: isGlass
                ? Math.max(0.32, Math.min(0.75, orig.opacity !== undefined ? orig.opacity : 0.55))
                : (orig.opacity !== undefined ? orig.opacity : 1.0),
            alphaTest: orig.alphaTest || 0,
            side: orig.side !== undefined ? orig.side : THREE.FrontSide,
            emissive: orig.emissive ? orig.emissive.clone() : new THREE.Color(0x000000),
            emissiveIntensity: orig.emissiveIntensity || 0
        });

        if (isBrakeLight) {
            this.brakeLightMaterials.push(mat);
        }

        return mat;
    }

    _enhanceImportedModel(model) {
        this.frontWheelPivots = [];
        this.wheelMeshes = [];
        this.brakeLightMaterials = [];

        model.traverse((child) => {
            if (!child.isMesh) return;

            // Cast crisp shadow onto road, disable self-shadowing to prevent dark shadow-acne bands
            child.castShadow = !isLowEndMobile;
            child.receiveShadow = false;

            // Ensure smooth vertex normals exist
            if (child.geometry && !child.geometry.attributes.normal) {
                child.geometry.computeVertexNormals();
            }

            const nameLower = (child.name || '').toLowerCase();
            if (/wheel|tire|rim/.test(nameLower)) {
                this.wheelMeshes.push(child);
            }

            if (child.material) {
                if (Array.isArray(child.material)) {
                    child.material = child.material.map((m) => this._normalizeMaterial(m, nameLower));
                } else {
                    child.material = this._normalizeMaterial(child.material, nameLower);
                }
            }
        });
    }

    /**
     * Seamlessly hot-swap the loaded GLB scene without losing position,
     * velocity, drift, nitro, or airtime state.
     */
    swapModel(gltfScene) {
        if (!gltfScene) return;

        if (this.model) {
            this.chassisGroup.remove(this.model);
            if (this.isPlaceholderModel) {
                this._disposeGroup(this.model);
            }
        }

        gltfScene.position.set(0, 0, 0);
        gltfScene.rotation.set(0, 0, 0);
        this._attachModel(gltfScene, false);
    }

    _disposeGroup(group) {
        const geometries = new Set();
        const materials = new Set();
        group.traverse((child) => {
            if (child.isMesh) {
                if (child.geometry) geometries.add(child.geometry);
                if (child.material) {
                    if (Array.isArray(child.material)) {
                        for (let i = 0; i < child.material.length; i++) materials.add(child.material[i]);
                    } else {
                        materials.add(child.material);
                    }
                }
            }
        });
        geometries.forEach((g) => g.dispose());
        materials.forEach((m) => m.dispose());
    }

    /**
     * Add or subtract nitro, clamped to [0, 100].
     */
    addNitro(amount) {
        if (!Number.isFinite(amount)) return;
        this.nitro = Math.max(0, Math.min(100, this.nitro + amount));
    }

    /**
     * Apply an instantaneous velocity impulse (world space Vector3).
     */
    applyImpulse(vec3) {
        if (!vec3) return;
        if (Number.isFinite(vec3.x)) this.velocity.x += vec3.x;
        if (Number.isFinite(vec3.z)) this.velocity.z += vec3.z;
        if (Number.isFinite(vec3.y) && vec3.y !== 0) {
            this.verticalVelocity += vec3.y;
            if (this.verticalVelocity > 0.5) {
                this.isAirborne = true;
            }
        }
    }

    /**
     * Support both the new `input.state` contract and legacy `input.keys`.
     */
    _readInput(inputState) {
        const out = this._normalizedInput;
        if (!inputState) {
            out.throttle = 0;
            out.brake = 0;
            out.steer = 0;
            out.boost = false;
            out.drift = false;
            return out;
        }

        if (typeof inputState.throttle === 'number') {
            out.throttle = inputState.throttle;
            out.brake = inputState.brake || 0;
            out.steer = inputState.steer || 0;
            out.boost = Boolean(inputState.boost);
            out.drift = Boolean(inputState.drift);
        } else {
            // Backwards compatibility with raw `input.keys`
            out.throttle = (inputState['w'] || inputState['arrowup']) ? 1 : 0;
            out.brake = (inputState['s'] || inputState['arrowdown']) ? 1 : 0;
            const left = (inputState['a'] || inputState['arrowleft']) ? 1 : 0;
            const right = (inputState['d'] || inputState['arrowright']) ? 1 : 0;
            out.steer = right - left;
            out.boost = Boolean(inputState['shift']);
            out.drift = Boolean(inputState['f'] || inputState['c']);
        }
        return out;
    }

    /**
     * Main simulation step. Returns `{ landed, airTime, jumpTriggered, driftScoreDelta }`.
     */
    update(rawDelta, inputState, road) {
        const delta = Math.min(Math.max(rawDelta || 0, 0), 0.05);
        const inp = this._readInput(inputState);

        const result = this._updateResult;
        result.landed = false;
        result.airTime = 0;
        result.jumpTriggered = false;
        result.driftScoreDelta = 0;
        result.driftBoostTriggered = false;

        if (delta <= 0) return result;

        // Legacy flags
        this.isAccelerating = inp.throttle > 0.05;
        this.isBraking = inp.brake > 0.05 && this.speed > 0.5;
        this.isReversing = inp.brake > 0.05 && this.speed <= 0.5;
        this.isTurningLeft = inp.steer < -0.05;
        this.isTurningRight = inp.steer > 0.05;

        // 1. Update heading basis vectors
        const heading = this.object.rotation.y;
        const sinH = Math.sin(heading);
        const cosH = Math.cos(heading);
        this.direction.set(-sinH, 0, -cosH);
        this.right.set(cosH, 0, -sinH);

        // Decompose current horizontal velocity into car-local forward & lateral components
        let forwardSpeed = this.velocity.x * this.direction.x + this.velocity.z * this.direction.z;
        let lateralSpeed = this.velocity.x * this.right.x + this.velocity.z * this.right.z;

        // 2. Nitro boost & Drift-Boost Release mini-turbo logic
        if (this.driftBoostTimer > 0) {
            this.driftBoostTimer = Math.max(0, this.driftBoostTimer - delta);
        }
        const hasDriftBoost = this.driftBoostTimer > 0;

        const wantsBoost = inp.boost && (inp.throttle > 0.05 || forwardSpeed > 8);
        if (wantsBoost && (this.isBoosting ? this.nitro > 0 : this.nitro >= 4)) {
            this.isBoosting = true;
            this.addNitro(-this.nitroBurnRate * delta);
            if (this.nitro <= 0.01) {
                this.isBoosting = false;
            }
        } else {
            this.isBoosting = false;
            this.addNitro(this.nitroPassiveRegen * delta);
        }

        const turboActive = this.isBoosting || hasDriftBoost;
        const effectiveMaxSpeed = turboActive
            ? (hasDriftBoost ? this.boostMaxSpeed * 1.04 : this.boostMaxSpeed)
            : this.maxForwardSpeed;

        // 3. Smooth snappy steering ramp (left = -1 -> +yaw, right = +1 -> -yaw)
        const targetSteer = Math.max(-1, Math.min(1, inp.steer));
        const steerRate = Math.abs(targetSteer) > Math.abs(this.steerInput) ? 13.5 : 16.0;
        this.steerInput += (targetSteer - this.steerInput) * Math.min(1, steerRate * delta);
        if (Math.abs(this.steerInput) < 0.002 && targetSteer === 0) {
            this.steerInput = 0;
        }

        // 4. Longitudinal acceleration / braking / coasting
        const accelInput = turboActive ? Math.max(inp.throttle, 1.0) : inp.throttle;
        const onGround = !this.isAirborne;

        if (onGround) {
            if (accelInput > 0.05) {
                const accelRate = turboActive ? this.boostAcceleration : this.acceleration;
                // Extra low-end punch for snappy Forza launch feel
                const lowEndBoost = forwardSpeed < 18 ? 1.32 : 1.0;
                if (forwardSpeed < effectiveMaxSpeed) {
                    forwardSpeed = Math.min(
                        effectiveMaxSpeed,
                        forwardSpeed + accelRate * lowEndBoost * accelInput * delta
                    );
                } else {
                    // Gently bleed excess speed down after boost ends
                    forwardSpeed -= 14 * delta;
                }
            }

            if (inp.brake > 0.05) {
                if (forwardSpeed > 0.5) {
                    // If steering hard at speed, tapping brake initiates drift instead of dead-stopping
                    const brakeScale = (Math.abs(this.steerInput) > 0.35 && forwardSpeed > 15) ? 0.55 : 1.0;
                    forwardSpeed = Math.max(0, forwardSpeed - this.brakeForce * brakeScale * inp.brake * delta);
                } else {
                    forwardSpeed = Math.max(-this.maxReverseSpeed, forwardSpeed - this.acceleration * 0.85 * inp.brake * delta);
                }
            }

            // Natural aerodynamic & rolling drag when coasting
            if (accelInput <= 0.05 && inp.brake <= 0.05) {
                if (forwardSpeed > 0) {
                    forwardSpeed = Math.max(0, forwardSpeed - this.deceleration * delta);
                } else if (forwardSpeed < 0) {
                    forwardSpeed = Math.min(0, forwardSpeed + this.deceleration * delta);
                }
            } else if (forwardSpeed > effectiveMaxSpeed) {
                forwardSpeed = Math.max(effectiveMaxSpeed, forwardSpeed - 12 * delta);
            }
        } else {
            // Very light air drag while airborne
            forwardSpeed *= Math.exp(-0.25 * delta);
        }

        // 5. Drift state & lateral grip physics
        const brakeDriftTrigger = inp.brake > 0.1 && Math.abs(this.steerInput) > 0.3 && forwardSpeed > 14;
        const handbrakeDrift = inp.drift && forwardSpeed > 10 && (Math.abs(this.steerInput) > 0.15 || Math.abs(lateralSpeed) > 3.5);
        const wantsDrift = onGround && (handbrakeDrift || brakeDriftTrigger);

        // Smoothly blend drift factor so entering & exiting drifts feel silky
        const targetDriftBlend = wantsDrift ? 1.0 : 0.0;
        const blendRate = wantsDrift ? 7.5 : 4.5;
        this.driftBlend += (targetDriftBlend - this.driftBlend) * Math.min(1, blendRate * delta);

        // Steering yaw rate (speed-sensitive, boosted slightly during drift)
        const absSpeed = Math.abs(forwardSpeed);
        if (absSpeed > 0.25) {
            const speedNorm = Math.min(absSpeed / this.maxForwardSpeed, 1.35);
            const lowSpeedScale = Math.min(1, absSpeed / 5.5);
            const highSpeedCalm = 1.0 - Math.min(speedNorm, 1.0) * 0.34;
            const airControl = onGround ? 1.0 : 0.32;
            const driftTurnBoost = 1.0 + this.driftBlend * 0.38;
            const reverseSign = forwardSpeed >= 0 ? 1 : -1;

            const yawDelta = -this.steerInput * this.turnSpeed * lowSpeedScale * highSpeedCalm * driftTurnBoost * airControl * reverseSign * delta;
            this.object.rotation.y += yawDelta;

            // Kick the tail out smoothly when initiating a drift
            if (this.driftBlend > 0.15 && onGround) {
                const kickStrength = 10.5 * this.driftBlend * Math.min(1, forwardSpeed / 26);
                lateralSpeed += -this.steerInput * kickStrength * delta;
            }
        }

        // Recompute basis after yaw update
        const newHeading = this.object.rotation.y;
        const newSin = Math.sin(newHeading);
        const newCos = Math.cos(newHeading);
        this.direction.set(-newSin, 0, -newCos);
        this.right.set(newCos, 0, -newSin);

        // Lateral grip damping + counter-steer stability assist
        if (onGround) {
            const lateralGrip = 11.5 * (1 - this.driftBlend) + 2.4 * this.driftBlend;
            lateralSpeed *= Math.exp(-lateralGrip * delta);

            // Clamp maximum slip angle so the car feels heroic and never spins out uncontrollably
            const maxLateral = Math.max(4, Math.abs(forwardSpeed) * (0.28 + this.driftBlend * 0.52));
            if (lateralSpeed > maxLateral) lateralSpeed = maxLateral;
            else if (lateralSpeed < -maxLateral) lateralSpeed = -maxLateral;

            // Gentle drift speed scrub only at very steep slip angles
            const slipRatio = Math.abs(lateralSpeed) / Math.max(absSpeed, 1);
            if (slipRatio > 0.35 && !this.isBoosting) {
                forwardSpeed *= Math.exp(-0.55 * slipRatio * delta);
            }
        } else {
            lateralSpeed *= Math.exp(-0.4 * delta);
        }

        // Reconstruct world-space velocity
        this.velocity.x = this.direction.x * forwardSpeed + this.right.x * lateralSpeed;
        this.velocity.z = this.direction.z * forwardSpeed + this.right.z * lateralSpeed;
        this.speed = forwardSpeed;
        this.lateralSpeed = lateralSpeed;

        // Compute drift angle, drift scoring & Drift-Boost Release (>0.6s drift -> 1.0s mini-turbo + bonus nitro)
        this.driftAngle = absSpeed > 3
            ? Math.atan2(lateralSpeed, Math.max(absSpeed, 1))
            : 0;
        const wasDrifting = this.isDrifting;
        const activeDrift = onGround && forwardSpeed > 11 && (
            (this.driftBlend > 0.25 && Math.abs(this.driftAngle) > 0.12) ||
            Math.abs(this.driftAngle) > 0.22
        );
        this.isDrifting = activeDrift;

        if (activeDrift) {
            this.driftDuration += delta;
            const intensity = Math.min(Math.abs(this.driftAngle) / 0.45, 1.4);
            result.driftScoreDelta = forwardSpeed * intensity * delta * 2.4;
            this.addNitro(this.nitroDriftRegen * intensity * delta);
        } else {
            if (wasDrifting && onGround && this.driftDuration > 0.6 && forwardSpeed > 10) {
                // Snappy 1.0s mini-turbo surge + bonus nitro on drift release!
                this.driftBoostTimer = 1.0;
                const bonusNitro = Math.min(28, 16 + Math.floor((this.driftDuration - 0.6) * 8));
                this.addNitro(bonusNitro);
                const surge = 11;
                forwardSpeed = Math.min(this.boostMaxSpeed * 1.04, forwardSpeed + surge);
                this.velocity.x = this.direction.x * forwardSpeed + this.right.x * lateralSpeed * 0.5;
                this.velocity.z = this.direction.z * forwardSpeed + this.right.z * lateralSpeed * 0.5;
                this.speed = forwardSpeed;
                result.driftBoostTriggered = true;
            }
            this.driftDuration = 0;
        }

        // 6. Integrate XZ position & smooth circular arena wall slide
        this.object.position.x += this.velocity.x * delta;
        this.object.position.z += this.velocity.z * delta;

        const maxR = (road && road.boundaryRadius) ? (road.boundaryRadius - 5) : this.boundaryRadius;
        const distSq = this.object.position.x * this.object.position.x + this.object.position.z * this.object.position.z;
        if (distSq > maxR * maxR) {
            const dist = Math.sqrt(distSq) || 1;
            const nx = this.object.position.x / dist;
            const nz = this.object.position.z / dist;
            this.object.position.x = nx * maxR;
            this.object.position.z = nz * maxR;

            // Project velocity onto tangent & add slight inward bounce so wall slides feel smooth
            const outwardDot = this.velocity.x * nx + this.velocity.z * nz;
            if (outwardDot > 0) {
                this.velocity.x -= nx * outwardDot * 1.25;
                this.velocity.z -= nz * outwardDot * 1.25;
                this.velocity.x *= 0.82;
                this.velocity.z *= 0.82;
                this.speed = this.velocity.x * this.direction.x + this.velocity.z * this.direction.z;
            }
        }

        // 7. Road bumps, boost pads & airtime physics
        this._updateJumpAndAirtime(delta, road, result);

        // 8. Gearbox & RPM simulation
        this._updateGearboxAndRpm(delta, accelInput);

        // 9. Visual suspension, body roll, pitch, wheels, brake lights & afterburners
        this._updateVisuals(delta, accelInput, inp.brake);

        return result;
    }

    _updateJumpAndAirtime(delta, road, result) {
        const bump = road && typeof road.getBumpAtPosition === 'function'
            ? road.getBumpAtPosition(this.object.position)
            : null;

        if (bump && !this.wasOnBump && this.verticalPosition <= 0.12) {
            const speedRatio = Math.min(Math.abs(this.speed) / this.maxForwardSpeed, 1.35);
            const padStrength = Math.max(bump.height || 0.85, 0.75);
            const rawVert = padStrength * this.bumpForce * (0.65 + speedRatio * 0.72);
            this.verticalVelocity = bump.isMegaRamp ? Math.min(42, Math.max(26, rawVert)) : rawVert;
            this.airPitchVelocity = Math.min(2.8, padStrength * 1.55) * (this.speed >= 0 ? 1 : -1);
            this.isAirborne = true;
            result.jumpTriggered = true;

            if (bump.isMegaRamp) {
                this.addNitro(24);
                const megaSurge = 16;
                this.velocity.x += this.direction.x * megaSurge;
                this.velocity.z += this.direction.z * megaSurge;
                this.speed += megaSurge;
            } else if (bump.isBoostPad) {
                this.addNitro(18);
                // Give a punchy forward surge on boost pads
                const surge = 12;
                this.velocity.x += this.direction.x * surge;
                this.velocity.z += this.direction.z * surge;
                this.speed += surge;
            } else {
                // Keep 96% speed so jumps feel exhilarating
                this.velocity.x *= 0.96;
                this.velocity.z *= 0.96;
                this.speed *= 0.96;
            }
        }
        this.wasOnBump = Boolean(bump);

        const wasAirborne = this.isAirborne;

        if (this.verticalPosition > 0 || this.verticalVelocity > 0) {
            this.verticalVelocity -= this.gravity * delta;
        }

        this.verticalPosition += this.verticalVelocity * delta;

        if (this.verticalPosition <= 0) {
            const impactSpeed = -this.verticalVelocity;
            this.verticalPosition = 0;
            this.verticalVelocity = 0;

            if (wasAirborne) {
                this.isAirborne = false;
                if (this.airTime > 0.18) {
                    result.landed = true;
                    result.airTime = this.airTime;
                }
                // Trigger spring-damped landing squat
                this.suspensionVel -= Math.min(4.8, impactSpeed * 0.24);
                this.airTime = 0;
            }
        } else {
            this.isAirborne = this.verticalPosition > 0.08;
            if (this.isAirborne) {
                this.airTime += delta;
            }
        }

        this.object.position.y = this.verticalPosition;

        // Air pitch integration
        if (this.isAirborne) {
            this.airPitch += this.airPitchVelocity * delta;
            this.airPitchVelocity *= Math.exp(-3.2 * delta);
            // Nose gently tilts with vertical velocity
            const targetAirPitch = Math.max(-0.28, Math.min(0.32, this.verticalVelocity * 0.018));
            this.airPitch += (targetAirPitch - this.airPitch) * Math.min(1, 2.2 * delta);
        } else {
            this.airPitch *= Math.exp(-10 * delta);
            this.airPitchVelocity = 0;
        }
    }

    _updateGearboxAndRpm(delta, accelInput) {
        const absSpeed = Math.abs(this.speed);

        let newGear;
        if (this.speed < -0.5) {
            newGear = 'R';
        } else {
            newGear = 1;
            for (let g = 1; g < GEAR_THRESHOLDS.length - 1; g++) {
                if (absSpeed >= GEAR_THRESHOLDS[g]) {
                    newGear = g + 1;
                }
            }
        }

        // Brief realistic RPM dip on upshift
        if (typeof newGear === 'number' && typeof this.gear === 'number' && newGear > this.gear) {
            this._shiftDip = 0.22;
        }
        this.gear = newGear;
        this._shiftDip = Math.max(0, this._shiftDip - delta * 1.4);

        let targetRpm;
        if (newGear === 'R') {
            targetRpm = 0.18 + Math.min(1, absSpeed / this.maxReverseSpeed) * 0.72;
        } else {
            const gIdx = newGear - 1;
            const low = GEAR_THRESHOLDS[gIdx];
            const high = GEAR_THRESHOLDS[gIdx + 1];
            const gearProgress = Math.max(0, Math.min(1, (absSpeed - low) / Math.max(1, high - low)));
            // Idle at 0.12, climb across gear band from ~0.32 to 0.94
            const baseFloor = newGear === 1 ? 0.12 : 0.34;
            targetRpm = baseFloor + gearProgress * (0.94 - baseFloor);
            if (accelInput > 0.1) targetRpm += 0.04;
            if (this.isBoosting) targetRpm = Math.min(1.0, targetRpm + 0.12);
            if (this.isDrifting) targetRpm = Math.min(0.98, targetRpm + 0.08);
            targetRpm = Math.max(0.12, targetRpm - this._shiftDip);
        }

        this.rpm += (targetRpm - this.rpm) * Math.min(1, 12 * delta);
    }

    _updateVisuals(delta, accelInput, brakeInput) {
        // Spring-damper landing squat on Y
        const springK = 85;
        const damping = 12;
        this.suspensionVel += (-springK * this.suspensionY - damping * this.suspensionVel) * delta;
        this.suspensionY += this.suspensionVel * delta;
        this.suspensionY = Math.max(-0.28, Math.min(0.18, this.suspensionY));

        // Acceleration squat & braking nose-dive (X rotation: +X lifts nose, -X dips nose)
        let targetPitch = 0;
        if (!this.isAirborne) {
            if (this.isBoosting) {
                targetPitch = 0.055;
            } else if (accelInput > 0.05 && this.speed >= 0) {
                targetPitch = 0.032 * accelInput;
            } else if (brakeInput > 0.05 && this.speed > 1) {
                targetPitch = -0.052 * brakeInput;
            }
        }
        this.visualPitch += (targetPitch - this.visualPitch) * Math.min(1, 9 * delta);

        // Body roll leaning outward during turns & drifts (Z rotation)
        const speedRollFactor = Math.min(1, Math.abs(this.speed) / 28);
        const driftRollBonus = this.driftAngle * 0.16;
        const targetRoll = (!this.isAirborne)
            ? Math.max(-0.14, Math.min(0.14, -this.steerInput * 0.075 * speedRollFactor + driftRollBonus))
            : 0;
        this.visualRoll += (targetRoll - this.visualRoll) * Math.min(1, 9 * delta);

        // Apply chassis transforms
        this.chassisGroup.position.y = this.suspensionY;
        this.chassisGroup.rotation.x = this.visualPitch + this.airPitch;
        this.chassisGroup.rotation.z = this.visualRoll;

        // Subtle visual yaw slip offset when drifting so the car visibly kicks sideways
        const targetVisualSlip = this.isAirborne ? 0 : Math.max(-0.22, Math.min(0.22, -this.driftAngle * 0.25));
        this.chassisGroup.rotation.y += (targetVisualSlip - this.chassisGroup.rotation.y) * Math.min(1, 10 * delta);

        // Front wheel steering angle & wheel spin
        const wheelSteerAngle = -this.steerInput * 0.42;
        for (let i = 0; i < this.frontWheelPivots.length; i++) {
            this.frontWheelPivots[i].rotation.y = wheelSteerAngle;
        }
        const wheelSpinDelta = -(this.speed / 0.36) * delta;
        for (let i = 0; i < this.wheelMeshes.length; i++) {
            this.wheelMeshes[i].rotation.x += wheelSpinDelta;
        }

        // Brake light intensity boost when braking
        const targetBrakeEmissive = (brakeInput > 0.05 && this.speed > 0.5) ? 3.2 : 1.3;
        for (let i = 0; i < this.brakeLightMaterials.length; i++) {
            const mat = this.brakeLightMaterials[i];
            if (mat && mat.emissiveIntensity !== undefined) {
                mat.emissiveIntensity = targetBrakeEmissive;
            }
        }

        // Afterburner exhaust flames (active during Nitro OR Drift-Boost mini-turbo)
        const turboFlame = this.isBoosting || this.driftBoostTimer > 0;
        if (this.afterburnerGroup) {
            if (turboFlame) {
                this.afterburnerGroup.visible = true;
                this._exhaustFlickerTime += delta * 48;
                const flicker = 0.85 + Math.sin(this._exhaustFlickerTime) * 0.18 + Math.cos(this._exhaustFlickerTime * 1.7) * 0.1;
                for (let i = 0; i < this._exhaustCones.length; i++) {
                    this._exhaustCones[i].scale.set(1, 1, flicker * 1.25);
                }
            } else {
                this.afterburnerGroup.visible = false;
            }
        }
    }

    /**
     * Live telemetry snapshot (reuses pre-allocated object, zero GC).
     */
    getTelemetry() {
        const t = this._telemetry;
        t.speed = this.speed;
        t.speedKmh = Math.round(Math.abs(this.speed) * KMH_PER_UNIT);
        t.maxSpeed = this.boostMaxSpeed;
        t.rpm = this.rpm;
        t.gear = this.gear;
        t.nitro = this.nitro;
        t.isBoosting = this.isBoosting || this.driftBoostTimer > 0;
        t.isDrifting = this.isDrifting;
        t.driftAngle = this.driftAngle;
        t.isAirborne = this.isAirborne;
        t.position = this.object.position;
        t.heading = this.object.rotation.y;
        return t;
    }
}
