import * as THREE from 'three';

const POOL_SIZE = 24;
const DIRECT_HIT_RADIUS = 1.35;
const SPLASH_RADIUS = 11.5;
const MAX_RANGE = 270;
const BASE_SPEED = 62;
const MAX_SPEED = 128;
const ACCELERATION = 105;
const OVERDRIVE_FAN_RAD = (8 * Math.PI) / 180; // ±8° wing rockets

// Scratch vectors (zero per-frame allocations)
const _prevPos = new THREE.Vector3();
const _segDir = new THREE.Vector3();
const _toEnemy = new THREE.Vector3();
const _closestPt = new THREE.Vector3();
const _targetPos = new THREE.Vector3();
const _desiredDir = new THREE.Vector3();
const _lookTarget = new THREE.Vector3();
const _exhaustPos = new THREE.Vector3();
const _exhaustDir = new THREE.Vector3();
const _hitPos = new THREE.Vector3();
const _fanDir = new THREE.Vector3();
const _upAxis = new THREE.Vector3(0, 1, 0);

function closestPointOnSegment(a, b, p, out) {
    _segDir.subVectors(b, a);
    const lenSq = _segDir.lengthSq();
    if (lenSq < 1e-6) {
        return out.copy(a);
    }
    const t = THREE.MathUtils.clamp(_toEnemy.subVectors(p, a).dot(_segDir) / lenSq, 0, 1);
    return out.copy(a).addScaledVector(_segDir, t);
}

export class RocketManager {
    constructor(scene, vfx) {
        this.scene = scene;
        this.vfx = vfx;

        // Shared geometries & materials across all 12 pooled rockets (zero leaks, zero per-shot allocs)
        this._sharedGeos = {
            body: new THREE.CylinderGeometry(0.15, 0.23, 2.2, 10),
            nose: new THREE.ConeGeometry(0.15, 0.55, 10),
            fin: new THREE.BoxGeometry(0.05, 0.48, 0.52),
            core: new THREE.SphereGeometry(0.22, 8, 8),
            flare: new THREE.ConeGeometry(0.26, 0.95, 8)
        };
        // Pre-orient geometries once so every rocket mesh stays clean
        this._sharedGeos.body.rotateX(Math.PI / 2);
        this._sharedGeos.nose.rotateX(-Math.PI / 2);
        this._sharedGeos.flare.rotateX(Math.PI / 2);

        this._sharedMats = {
            body: new THREE.MeshStandardMaterial({
                color: 0xd8dee9,
                metalness: 0.78,
                roughness: 0.25
            }),
            nose: new THREE.MeshStandardMaterial({
                color: 0xff2233,
                emissive: 0xaa1111,
                emissiveIntensity: 0.5,
                metalness: 0.45,
                roughness: 0.35
            }),
            fin: new THREE.MeshStandardMaterial({
                color: 0x222831,
                metalness: 0.65,
                roughness: 0.35
            }),
            core: new THREE.MeshBasicMaterial({
                color: 0xffee88
            }),
            flare: new THREE.MeshBasicMaterial({
                color: 0xff6600,
                transparent: true,
                opacity: 0.8,
                blending: THREE.AdditiveBlending,
                depthWrite: false
            })
        };

        this._pool = [];
        this._activeList = [];
        this._warmupFrames = 2;

        for (let i = 0; i < POOL_SIZE; i++) {
            this._pool.push(this._createRocketSlot());
        }

        // Pre-warm rocket shaders on boot frame 0 so first shot/hit causes ZERO shader stall
        const warmSlot = this._pool[0];
        if (warmSlot) {
            warmSlot.object.position.set(0, -120, 0);
            warmSlot.object.scale.setScalar(0.0001);
            warmSlot.object.visible = true;
            warmSlot.object.traverse((obj) => { obj.frustumCulled = false; });
        }
    }

    _createRocketSlot() {
        const root = new THREE.Object3D();
        const spinGroup = new THREE.Object3D();
        root.add(spinGroup);

        const body = new THREE.Mesh(this._sharedGeos.body, this._sharedMats.body);
        spinGroup.add(body);

        const nose = new THREE.Mesh(this._sharedGeos.nose, this._sharedMats.nose);
        nose.position.z = -1.36;
        spinGroup.add(nose);

        for (let i = 0; i < 4; i++) {
            const fin = new THREE.Mesh(this._sharedGeos.fin, this._sharedMats.fin);
            const angle = i * (Math.PI / 2);
            fin.position.set(Math.sin(angle) * 0.28, Math.cos(angle) * 0.28, 0.72);
            fin.rotation.z = angle;
            spinGroup.add(fin);
        }

        const thrusterCore = new THREE.Mesh(this._sharedGeos.core, this._sharedMats.core);
        thrusterCore.position.z = 1.15;
        root.add(thrusterCore);

        const thrusterFlare = new THREE.Mesh(this._sharedGeos.flare, this._sharedMats.flare);
        thrusterFlare.position.z = 1.62;
        root.add(thrusterFlare);

        root.visible = false;
        this.scene.add(root);

        return {
            object: root,
            spinGroup,
            thrusterFlare,
            position: root.position,
            direction: new THREE.Vector3(0, 0, -1),
            speed: 0,
            distanceTraveled: 0,
            age: 0,
            active: false,
            targetEnemy: null,
            exhaustAccum: 0
        };
    }

    get activeRockets() {
        return this._activeList;
    }

    _acquireSlot() {
        let oldestAge = -1;
        let oldestSlot = this._pool[0];

        for (let i = 0; i < this._pool.length; i++) {
            const candidate = this._pool[i];
            if (!candidate.active) {
                return candidate;
            }
            if (candidate.age > oldestAge) {
                oldestAge = candidate.age;
                oldestSlot = candidate;
            }
        }
        return oldestSlot;
    }

    _spawnRocket(pos, dir, carSpeed, inAir, targetEnemy, yawOffsetRad, speedBonus, emitMuzzle) {
        const slot = this._acquireSlot();

        // Restore full scale & frustum culling if slot 0 was in warmup state
        if (slot === this._pool[0] && this._warmupFrames > 0) {
            this._warmupFrames = 0;
            slot.object.scale.setScalar(1);
            slot.object.traverse((obj) => { obj.frustumCulled = true; });
        }

        // Direction setup (zero allocations)
        slot.direction.copy(dir);
        if (!targetEnemy) {
            if (inAir) {
                slot.direction.y = Math.min(slot.direction.y, -0.08);
            } else {
                slot.direction.y = 0;
            }
            if (yawOffsetRad === 0) {
                // Subtle micro-spread when unguided single shot
                slot.direction.x += (Math.random() - 0.5) * 0.03;
                slot.direction.z += (Math.random() - 0.5) * 0.03;
            }
        }

        if (yawOffsetRad !== 0) {
            slot.direction.applyAxisAngle(_upAxis, yawOffsetRad);
        }

        if (slot.direction.lengthSq() < 1e-6) {
            slot.direction.set(0, 0, -1);
        } else {
            slot.direction.normalize();
        }

        // Spawn slightly ahead and above the car hood
        slot.object.position.copy(pos).addScaledVector(slot.direction, 3.0);
        slot.object.position.y = Math.max(0.75, slot.object.position.y + 0.65);

        _lookTarget.copy(slot.object.position).add(slot.direction);
        slot.object.lookAt(_lookTarget);

        slot.speed = Math.min(MAX_SPEED, Math.max(BASE_SPEED + speedBonus, (carSpeed || 0) + 38 + speedBonus));
        slot.distanceTraveled = 0;
        slot.age = 0;
        slot.exhaustAccum = 0;
        slot.targetEnemy = (targetEnemy && !targetEnemy.destroyed) ? targetEnemy : null;
        slot.active = true;
        slot.object.visible = true;

        // Muzzle flash burst
        if (emitMuzzle && this.vfx) {
            _exhaustDir.copy(slot.direction).negate();
            this.vfx.emitExhaust(slot.object.position, _exhaustDir, 0xffdd77);
            this.vfx.spawnSparks(slot.object.position, 5);
        }

        return slot;
    }

    fire(pos, dir, carSpeed = 0, inAir = false, targetEnemy = null, overdrive = false) {
        if (!pos || !dir) return null;

        if (overdrive) {
            // Fast 3-rocket fan salvo: center homing + ±8° wing rockets (zero allocations)
            _fanDir.copy(dir);
            const center = this._spawnRocket(pos, _fanDir, carSpeed, inAir, targetEnemy, 0, 16, true);
            this._spawnRocket(pos, _fanDir, carSpeed, inAir, null, OVERDRIVE_FAN_RAD, 14, false);
            this._spawnRocket(pos, _fanDir, carSpeed, inAir, null, -OVERDRIVE_FAN_RAD, 14, false);
            this._rebuildActiveList();
            return center;
        }

        const slot = this._spawnRocket(pos, dir, carSpeed, inAir, targetEnemy, 0, 0, true);
        this._rebuildActiveList();
        return slot;
    }

    _rebuildActiveList() {
        this._activeList.length = 0;
        for (let i = 0; i < this._pool.length; i++) {
            if (this._pool[i].active) {
                this._activeList.push(this._pool[i]);
            }
        }
    }

    _detonate(slot, hitPos, directEnemy, enemies, onHit) {
        slot.active = false;
        slot.object.visible = false;
        slot.targetEnemy = null;

        _hitPos.copy(hitPos);

        if (this.vfx) {
            this.vfx.spawnExplosion(_hitPos, directEnemy ? 1.25 : 0.95);
            this.vfx.spawnSparks(_hitPos, directEnemy ? 18 : 10);
        }

        // Direct hit callback
        if (directEnemy && !directEnemy.destroyed) {
            if (typeof onHit === 'function') {
                onHit(directEnemy, _hitPos, true);
            } else if (typeof directEnemy.destroy === 'function') {
                directEnemy.destroy(_hitPos);
            }
        }

        // Splash damage radius check
        if (enemies && enemies.length > 0) {
            for (let i = 0; i < enemies.length; i++) {
                const enemy = enemies[i];
                if (!enemy || enemy.destroyed || enemy === directEnemy) continue;

                const inSplash = typeof enemy.checkCollision === 'function'
                    ? enemy.checkCollision(_hitPos, SPLASH_RADIUS)
                    : enemy.object.position.distanceToSquared(_hitPos) <= SPLASH_RADIUS * SPLASH_RADIUS;

                if (inSplash) {
                    if (typeof onHit === 'function') {
                        onHit(enemy, _hitPos, false);
                    } else if (typeof enemy.destroy === 'function') {
                        enemy.destroy(_hitPos);
                    }
                }
            }
        }
    }

    update(delta, enemies = null, onHit = null) {
        if (this._warmupFrames > 0) {
            this._warmupFrames--;
            if (this._warmupFrames === 0 && this._pool[0] && !this._pool[0].active) {
                const warmSlot = this._pool[0];
                warmSlot.object.visible = false;
                warmSlot.object.scale.setScalar(1);
                warmSlot.object.traverse((obj) => { obj.frustumCulled = true; });
            }
        }

        const dt = Math.min(delta || 0, 0.1);
        if (dt <= 0) return;

        let activeChanged = false;

        for (let i = 0; i < this._pool.length; i++) {
            const slot = this._pool[i];
            if (!slot.active) continue;

            slot.age += dt;
            _prevPos.copy(slot.object.position);

            // Homing guidance toward locked targetEnemy
            const target = slot.targetEnemy;
            if (target && !target.destroyed && target.object) {
                _targetPos.copy(target.object.position);
                _targetPos.y += 1.05;
                _desiredDir.subVectors(_targetPos, slot.object.position);
                const distToTarget = _desiredDir.length();

                if (distToTarget > 0.1) {
                    _desiredDir.multiplyScalar(1 / distToTarget);
                    // Stronger homing authority at close-to-medium range
                    const turnRate = distToTarget < 90 ? 6.8 : 4.6;
                    const blend = Math.min(1, turnRate * dt);
                    slot.direction.lerp(_desiredDir, blend).normalize();
                }
            } else if (target && target.destroyed) {
                slot.targetEnemy = null;
            }

            // Accelerate smoothly toward high cruise velocity
            if (slot.speed < MAX_SPEED) {
                slot.speed = Math.min(MAX_SPEED, slot.speed + ACCELERATION * dt);
            }

            const step = slot.speed * dt;
            slot.distanceTraveled += step;
            slot.object.position.addScaledVector(slot.direction, step);

            // Orient rocket along flight vector + barrel roll spin
            _lookTarget.copy(slot.object.position).add(slot.direction);
            slot.object.lookAt(_lookTarget);
            slot.spinGroup.rotation.z += dt * 15;

            // Flicker thruster flare
            const flicker = 0.85 + Math.random() * 0.45;
            slot.thrusterFlare.scale.set(flicker, flicker, 0.8 + Math.random() * 0.6);

            // Emit continuous exhaust trail via VFXManager
            if (this.vfx) {
                slot.exhaustAccum += dt * 95;
                const emitCount = Math.min(4, Math.floor(slot.exhaustAccum));
                if (emitCount > 0) {
                    slot.exhaustAccum -= emitCount;
                    _exhaustDir.copy(slot.direction).negate();
                    const colorHex = slot.targetEnemy ? 0xffaa33 : 0xff7722;
                    for (let e = 0; e < emitCount; e++) {
                        const backFrac = 1.2 + (e / emitCount) * Math.min(step, 1.5);
                        _exhaustPos.copy(slot.object.position).addScaledVector(_exhaustDir, backFrac);
                        this.vfx.emitExhaust(_exhaustPos, _exhaustDir, colorHex);
                    }
                }
            }

            // Swept collision check against enemies (prevents tunneling at any FPS)
            let hitEnemy = null;
            let bestDistSq = Infinity;

            if (enemies && enemies.length > 0) {
                for (let j = 0; j < enemies.length; j++) {
                    const enemy = enemies[j];
                    if (!enemy || enemy.destroyed || !enemy.object) continue;

                    closestPointOnSegment(_prevPos, slot.object.position, enemy.object.position, _closestPt);
                    const hit = typeof enemy.checkCollision === 'function'
                        ? enemy.checkCollision(_closestPt, DIRECT_HIT_RADIUS)
                        : enemy.object.position.distanceToSquared(_closestPt) <= (3.5 + DIRECT_HIT_RADIUS) ** 2;

                    if (hit) {
                        const dSq = _prevPos.distanceToSquared(_closestPt);
                        if (dSq < bestDistSq) {
                            bestDistSq = dSq;
                            hitEnemy = enemy;
                            _hitPos.copy(_closestPt);
                        }
                    }
                }
            }

            if (hitEnemy) {
                this._detonate(slot, _hitPos, hitEnemy, enemies, onHit);
                activeChanged = true;
                continue;
            }

            // Ground impact or max range detonation
            if (slot.object.position.y <= 0.35) {
                slot.object.position.y = 0.35;
                this._detonate(slot, slot.object.position, null, enemies, onHit);
                activeChanged = true;
                continue;
            }

            if (slot.distanceTraveled >= MAX_RANGE) {
                this._detonate(slot, slot.object.position, null, enemies, onHit);
                activeChanged = true;
            }
        }

        if (activeChanged) {
            this._rebuildActiveList();
        }
    }

    dispose() {
        for (const slot of this._pool) {
            this.scene.remove(slot.object);
        }
        this._pool.length = 0;
        this._activeList.length = 0;

        for (const key in this._sharedGeos) {
            this._sharedGeos[key].dispose();
        }
        for (const key in this._sharedMats) {
            this._sharedMats[key].dispose();
        }
    }
}
