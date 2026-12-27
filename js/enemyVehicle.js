import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
    typeof navigator !== 'undefined' ? navigator.userAgent : ''
);

const ENEMY_MODEL_PATH = 'mclaren-enemy.glb';
const DRACO_DECODER_PATH = 'https://unpkg.com/three@0.154.0/examples/jsm/libs/draco/';

// Archetype definitions: distinct silhouette scale, neon accent glow, HP, speed & AI profile
const ARCHETYPES = {
    cruiser: {
        name: 'cruiser',
        bodyColor: 0x264b7a,
        accentColor: 0x00d8ff,
        baseSpeed: 20,
        speedVariance: 5,
        turnSpeed: 2.0,
        aggression: 0.58,
        preferredDistance: 32,
        collisionRadius: 3.4,
        dodgeChance: 0.5,
        dodgeBoost: 1.25,
        scale: 1.0,
        maxHp: 1,
        explosionScale: 1.25,
        points: 600,
        nitroReward: 20
    },
    interceptor: {
        name: 'interceptor',
        bodyColor: 0x99182e,
        accentColor: 0xff2a6d,
        baseSpeed: 28,
        speedVariance: 6,
        turnSpeed: 3.1,
        aggression: 0.88,
        preferredDistance: 22,
        collisionRadius: 3.2,
        dodgeChance: 0.88,
        dodgeBoost: 1.38,
        scale: 0.94,
        maxHp: 1,
        explosionScale: 1.1,
        points: 750,
        nitroReward: 22
    },
    tank: {
        name: 'tank',
        bodyColor: 0x454138,
        accentColor: 0xffaa00,
        baseSpeed: 14,
        speedVariance: 3.5,
        turnSpeed: 1.25,
        aggression: 0.42,
        preferredDistance: 44,
        collisionRadius: 4.2,
        dodgeChance: 0.18,
        dodgeBoost: 1.12,
        scale: 1.22,
        maxHp: 1,
        explosionScale: 1.5,
        points: 850,
        nitroReward: 28
    },
    boss: {
        name: 'boss',
        bodyColor: 0x2b1030,
        accentColor: 0xff00aa,
        baseSpeed: 16.5,
        speedVariance: 3.0,
        turnSpeed: 1.4,
        aggression: 0.78,
        preferredDistance: 28,
        collisionRadius: 5.2,
        dodgeChance: 0.14,
        dodgeBoost: 1.15,
        scale: 1.58,
        maxHp: 3,
        explosionScale: 2.35,
        points: 2000,
        nitroReward: 50
    },
    bounty: {
        name: 'bounty',
        bodyColor: 0xe6b422,
        accentColor: 0xfff066,
        baseSpeed: 33,
        speedVariance: 5.5,
        turnSpeed: 3.35,
        aggression: 0.35,
        preferredDistance: 58,
        collisionRadius: 3.3,
        dodgeChance: 0.92,
        dodgeBoost: 1.44,
        scale: 1.02,
        maxHp: 1,
        explosionScale: 1.55,
        points: 1500,
        nitroReward: 50
    }
};

// Standard random pool (boss & bounty are spawned intentionally by archetype name)
const DEFAULT_ARCHETYPE_KEYS = ['cruiser', 'interceptor', 'tank'];
const ALL_ARCHETYPE_KEYS = Object.keys(ARCHETYPES);

// Shared procedural supercar resources (allocated once across all enemies)
let sharedProceduralAssets = null;
function getSharedProceduralAssets() {
    if (sharedProceduralAssets) return sharedProceduralAssets;

    const wheelGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.34, 10);
    wheelGeo.rotateZ(Math.PI / 2);

    const geos = {
        chassis: new THREE.BoxGeometry(2.05, 0.52, 4.45),
        hood: new THREE.BoxGeometry(1.9, 0.24, 1.55),
        cabin: new THREE.BoxGeometry(1.58, 0.46, 1.95),
        spoilerBlade: new THREE.BoxGeometry(2.12, 0.08, 0.42),
        spoilerStrut: new THREE.BoxGeometry(0.08, 0.34, 0.24),
        wheel: wheelGeo,
        headlightBar: new THREE.BoxGeometry(1.78, 0.12, 0.12),
        taillightBar: new THREE.BoxGeometry(1.86, 0.14, 0.12),
        bossArmorBar: new THREE.BoxGeometry(2.28, 0.22, 0.36),
        underglow: new THREE.PlaneGeometry(2.3, 4.6)
    };
    geos.underglow.rotateX(-Math.PI / 2);

    const sharedMats = {
        glass: new THREE.MeshStandardMaterial({
            color: 0x0e1621,
            metalness: 0.9,
            roughness: 0.12
        }),
        wheel: new THREE.MeshStandardMaterial({
            color: 0x16181c,
            roughness: 0.85,
            metalness: 0.15
        }),
        trim: new THREE.MeshStandardMaterial({
            color: 0x1b2028,
            metalness: 0.65,
            roughness: 0.4
        }),
        headlight: new THREE.MeshBasicMaterial({
            color: 0xeef8ff
        })
    };

    const archetypeMats = {};
    for (const key of ALL_ARCHETYPE_KEYS) {
        const cfg = ARCHETYPES[key];
        const isGold = key === 'bounty';
        const isBoss = key === 'boss';
        archetypeMats[key] = {
            body: new THREE.MeshStandardMaterial({
                color: cfg.bodyColor,
                metalness: isGold ? 0.92 : (isBoss ? 0.78 : 0.72),
                roughness: isGold ? 0.16 : (isBoss ? 0.24 : 0.28)
            }),
            accent: new THREE.MeshBasicMaterial({
                color: cfg.accentColor
            }),
            underglow: new THREE.MeshBasicMaterial({
                color: cfg.accentColor,
                transparent: true,
                opacity: (isBoss || isGold) ? 0.58 : 0.38,
                blending: THREE.AdditiveBlending,
                depthWrite: false,
                side: THREE.DoubleSide
            })
        };
    }

    sharedProceduralAssets = { geos, sharedMats, archetypeMats };
    return sharedProceduralAssets;
}

// Shared GLB loader promise (loads mclaren-enemy.glb ONCE with DRACOLoader)
let sharedEnemyModelPromise = null;
const tintedMaterialCache = new Map();

function loadSharedEnemyModel() {
    if (sharedEnemyModelPromise) return sharedEnemyModelPromise;

    const loader = new GLTFLoader();
    const dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath(DRACO_DECODER_PATH);
    loader.setDRACOLoader(dracoLoader);

    sharedEnemyModelPromise = new Promise((resolve, reject) => {
        loader.load(
            ENEMY_MODEL_PATH,
            (gltf) => {
                const template = gltf.scene;

                // Normalize vertical ground placement once on template
                const box = new THREE.Box3().setFromObject(template);
                if (!box.isEmpty()) {
                    const size = new THREE.Vector3();
                    box.getSize(size);
                    // Keep scale ~1 if already car-sized (~3.5-6m), otherwise normalize to 4.5m length
                    const maxDim = Math.max(size.x, size.z);
                    if (maxDim > 0.01 && (maxDim < 2.2 || maxDim > 8.0)) {
                        const normScale = 4.5 / maxDim;
                        template.scale.multiplyScalar(normScale);
                        box.setFromObject(template);
                    }
                    template.position.y -= box.min.y;
                }

                template.traverse((child) => {
                    if (child.isMesh) {
                        child.castShadow = !isMobile;
                        child.receiveShadow = !isMobile;
                    }
                });

                resolve(template);
            },
            undefined,
            (err) => {
                console.warn('Could not load mclaren-enemy.glb; keeping procedural rival mesh:', err);
                reject(err);
            }
        );
    });

    return sharedEnemyModelPromise;
}

function getTintedMaterial(originalMat, archetypeKey) {
    if (!originalMat) return originalMat;
    const cacheKey = `${originalMat.uuid}_${archetypeKey}`;
    if (tintedMaterialCache.has(cacheKey)) {
        return tintedMaterialCache.get(cacheKey);
    }

    const cfg = ARCHETYPES[archetypeKey] || ARCHETYPES.cruiser;
    const mat = originalMat.clone();

    // Tint primary paint-like materials (non-dark, non-glass) toward archetype hue
    if (mat.color) {
        const hsl = { h: 0, s: 0, l: 0 };
        mat.color.getHSL(hsl);
        if (hsl.l > 0.16 && (!mat.transparent || mat.opacity > 0.85)) {
            const blend = archetypeKey === 'bounty' ? 0.82 : (archetypeKey === 'boss' ? 0.72 : 0.55);
            mat.color.lerp(new THREE.Color(cfg.bodyColor), blend);
        }
    }
    if (mat.metalness !== undefined) {
        if (archetypeKey === 'bounty') {
            mat.metalness = 0.9;
        } else {
            mat.metalness = Math.min(0.85, Math.max(0.35, mat.metalness));
        }
    }
    if (mat.roughness !== undefined) {
        if (archetypeKey === 'bounty') {
            mat.roughness = 0.18;
        } else {
            mat.roughness = Math.min(0.65, Math.max(0.2, mat.roughness));
        }
    }

    tintedMaterialCache.set(cacheKey, mat);
    return mat;
}

// Reusable scratch vectors (zero per-frame GC)
const _toPlayer = new THREE.Vector3();
const _sepVec = new THREE.Vector3();
const _toEnemy = new THREE.Vector3();
const _movement = new THREE.Vector3();
const _exhaustPos = new THREE.Vector3();
const _exhaustDir = new THREE.Vector3();
const _launchDir = new THREE.Vector3();

export class EnemyVehicle {
    constructor(scene, pos, road, vfx = null, archetype = null) {
        this.scene = scene;
        this.road = road;
        this.vfx = vfx;

        const archKey = (archetype && ARCHETYPES[archetype])
            ? archetype
            : DEFAULT_ARCHETYPE_KEYS[Math.floor(Math.random() * DEFAULT_ARCHETYPE_KEYS.length)];
        this.archetype = archKey;
        this.config = ARCHETYPES[archKey];

        this.object = new THREE.Object3D();
        this.modelContainer = new THREE.Object3D();
        this.object.add(this.modelContainer);

        this.destroyed = false;
        this.explosionComplete = false;
        this.maxHp = this.config.maxHp || 1;
        this.hp = this.maxHp;
        this.collisionRadius = this.config.collisionRadius;
        this.boundaryRadius = ((road && road.boundaryRadius) ? road.boundaryRadius : 1000) - 14;

        // Visceral tumble / launch destruction state (zero per-hit allocations)
        this.isTumbling = false;
        this.tumbleTimer = 0;
        this.tumbleDuration = 0.45;
        this.tumbleVel = new THREE.Vector3();
        this.tumbleRotVel = new THREE.Vector3();
        this.tumbleTrailTimer = 0;

        // Hit-flash feedback for multi-HP enemies (e.g. Boss)
        this.hitFlashTimer = 0;
        this.hitFlashDuration = 0.24;

        // Place at initial position
        if (pos) {
            this.object.position.set(pos.x, 0, pos.z);
        }
        this.object.rotation.y = Math.random() * Math.PI * 2;
        this.lastValidPosition = this.object.position.clone();

        // Kinematics & AI state
        this.direction = new THREE.Vector3(0, 0, -1);
        this.speed = this.config.baseSpeed + Math.random() * this.config.speedVariance;
        this.turnSpeed = this.config.turnSpeed;
        this.targetHeading = this.object.rotation.y;
        this.orbitDirection = Math.random() < 0.5 ? -1 : 1;
        this.directionChangeTimer = 0;
        this.directionChangeDuration = 1.1 + Math.random() * 1.8;

        // Dodge state
        this.dodgeTimer = 0;
        this.dodgeCooldown = 0;
        this.dodgeHeading = 0;
        this.currentRoll = 0;
        this.exhaustTimer = 0;

        // Instant boot: create procedural supercar + neon underglow at t=0ms
        this.placeholderMesh = this._buildProceduralCar();
        this.modelContainer.add(this.placeholderMesh);

        this.underglowMesh = this._buildUnderglow();
        this.object.add(this.underglowMesh);

        this.glbModel = null;
        this.scene.add(this.object);

        // Asynchronously hot-swap to mclaren-enemy.glb once loaded
        this._loadAndSwapModel();
    }

    _buildProceduralCar() {
        const { geos, sharedMats, archetypeMats } = getSharedProceduralAssets();
        const mats = archetypeMats[this.archetype];
        const group = new THREE.Group();

        const chassis = new THREE.Mesh(geos.chassis, mats.body);
        chassis.position.set(0, 0.62, 0);
        group.add(chassis);

        const hood = new THREE.Mesh(geos.hood, mats.body);
        hood.position.set(0, 0.9, -1.15);
        hood.rotation.x = 0.14;
        group.add(hood);

        const cabin = new THREE.Mesh(geos.cabin, sharedMats.glass);
        cabin.position.set(0, 1.1, 0.15);
        group.add(cabin);

        // Rear spoiler
        const blade = new THREE.Mesh(geos.spoilerBlade, sharedMats.trim);
        blade.position.set(0, 1.24, 2.02);
        group.add(blade);

        const strutL = new THREE.Mesh(geos.spoilerStrut, sharedMats.trim);
        strutL.position.set(-0.68, 1.02, 2.0);
        group.add(strutL);

        const strutR = new THREE.Mesh(geos.spoilerStrut, sharedMats.trim);
        strutR.position.set(0.68, 1.02, 2.0);
        group.add(strutR);

        // Boss front armored ram bumper
        if (this.archetype === 'boss') {
            const armorBar = new THREE.Mesh(geos.bossArmorBar, mats.accent);
            armorBar.position.set(0, 0.58, -2.32);
            group.add(armorBar);
        }

        // 4 wheels
        const wheelPositions = [
            [-1.04, 0.42, -1.38],
            [1.04, 0.42, -1.38],
            [-1.04, 0.42, 1.38],
            [1.04, 0.42, 1.38]
        ];
        for (let i = 0; i < 4; i++) {
            const w = new THREE.Mesh(geos.wheel, sharedMats.wheel);
            w.position.set(wheelPositions[i][0], wheelPositions[i][1], wheelPositions[i][2]);
            group.add(w);
        }

        // Glowing headlights (-Z front) & archetype-colored neon taillight bar (+Z rear)
        const headlights = new THREE.Mesh(geos.headlightBar, sharedMats.headlight);
        headlights.position.set(0, 0.68, -2.24);
        group.add(headlights);

        const taillights = new THREE.Mesh(geos.taillightBar, mats.accent);
        taillights.position.set(0, 0.72, 2.24);
        group.add(taillights);

        group.scale.setScalar(this.config.scale);
        return group;
    }

    _buildUnderglow() {
        const { geos, archetypeMats } = getSharedProceduralAssets();
        const mats = archetypeMats[this.archetype];
        const mesh = new THREE.Mesh(geos.underglow, mats.underglow);
        mesh.position.y = 0.08;
        mesh.scale.setScalar(this.config.scale);
        return mesh;
    }

    _loadAndSwapModel() {
        loadSharedEnemyModel()
            .then((template) => {
                if (!this.object.parent) return; // Already disposed

                const clone = template.clone(true);
                clone.traverse((child) => {
                    if (child.isMesh && child.material) {
                        if (Array.isArray(child.material)) {
                            child.material = child.material.map((m) => getTintedMaterial(m, this.archetype));
                        } else {
                            child.material = getTintedMaterial(child.material, this.archetype);
                        }
                    }
                });

                clone.scale.multiplyScalar(this.config.scale);
                clone.rotation.y = Math.PI;

                // Seamless hot-swap
                if (this.placeholderMesh) {
                    this.modelContainer.remove(this.placeholderMesh);
                    this.placeholderMesh = null;
                }
                this.glbModel = clone;
                this.modelContainer.add(clone);
            })
            .catch(() => {
                // Keep procedural supercar silently on load error
            });
    }

    _updateTumble(dt) {
        this.tumbleTimer += dt;

        // Integrate ballistic launch + gravity
        this.tumbleVel.y -= 32 * dt;
        const pos = this.object.position;
        pos.x += this.tumbleVel.x * dt;
        pos.y += this.tumbleVel.y * dt;
        pos.z += this.tumbleVel.z * dt;

        // Bounce off asphalt with sparks if it touches ground mid-tumble
        if (pos.y < 0.35) {
            pos.y = 0.35;
            if (this.tumbleVel.y < -3) {
                this.tumbleVel.y *= -0.42;
                this.tumbleVel.x *= 0.78;
                this.tumbleVel.z *= 0.78;
                if (this.vfx) {
                    this.vfx.spawnSparks(pos, 8);
                }
            } else {
                this.tumbleVel.y = 0;
            }
        }

        // Dramatic airborne barrel-roll / pitch-spin
        this.modelContainer.rotation.x += this.tumbleRotVel.x * dt;
        this.modelContainer.rotation.y += this.tumbleRotVel.y * dt;
        this.modelContainer.rotation.z += this.tumbleRotVel.z * dt;

        // Trail fiery sparks & dark smoke while tumbling through the air
        if (this.vfx) {
            this.tumbleTrailTimer += dt;
            if (this.tumbleTrailTimer >= 0.04) {
                this.tumbleTrailTimer = 0;
                _exhaustDir.copy(this.tumbleVel).normalize().negate();
                this.vfx.emitExhaust(pos, _exhaustDir, this.archetype === 'bounty' ? 0xffe64d : 0xff6611);
                this.vfx.emitDriftSmoke(pos);
            }
        }

        // Final detonation!
        if (this.tumbleTimer >= this.tumbleDuration) {
            this.isTumbling = false;
            this.explosionComplete = true;
            this.object.visible = false;
            this.modelContainer.rotation.set(0, 0, 0);

            if (this.vfx) {
                const scale = this.config.explosionScale || 1.25;
                this.vfx.spawnExplosion(pos, scale);
                const sparkCount = this.archetype === 'boss' ? 32 : (this.archetype === 'bounty' ? 26 : 18);
                this.vfx.spawnSparks(pos, sparkCount);
            }
        }
    }

    update(delta, playerPos, allEnemies = null, activeRockets = null) {
        const dt = Math.min(delta || 0, 0.1);
        if (dt <= 0) return;

        // Animate airborne tumble -> detonation even while `destroyed === true`
        if (this.destroyed) {
            if (this.isTumbling) {
                this._updateTumble(dt);
            }
            return;
        }

        // Animate multi-HP damage hit flash (scale punch + underglow flare)
        if (this.hitFlashTimer > 0) {
            this.hitFlashTimer = Math.max(0, this.hitFlashTimer - dt);
            const flashRatio = this.hitFlashTimer / this.hitFlashDuration;
            const punch = 1.0 + Math.sin(flashRatio * Math.PI) * 0.14;
            this.modelContainer.scale.setScalar(punch);
            if (this.underglowMesh) {
                this.underglowMesh.scale.setScalar(this.config.scale * (1.0 + flashRatio * 0.45));
            }
            if (this.hitFlashTimer === 0) {
                this.modelContainer.scale.setScalar(1);
                if (this.underglowMesh) {
                    this.underglowMesh.scale.setScalar(this.config.scale);
                }
            }
        }

        const pos = this.object.position;
        if (this.isWithinBoundary(pos)) {
            this.lastValidPosition.copy(pos);
        }

        if (this.dodgeCooldown > 0) this.dodgeCooldown -= dt;
        if (this.dodgeTimer > 0) this.dodgeTimer -= dt;

        // 1. Smart rocket-dodging detection
        if (activeRockets && activeRockets.length > 0 && this.dodgeTimer <= 0 && this.dodgeCooldown <= 0) {
            for (let i = 0; i < activeRockets.length; i++) {
                const rocket = activeRockets[i];
                if (!rocket || !rocket.active) continue;

                const rPos = rocket.position || (rocket.object && rocket.object.position);
                const rDir = rocket.direction;
                if (!rPos || !rDir) continue;

                _toEnemy.subVectors(pos, rPos);
                const distSq = _toEnemy.lengthSq();
                if (distSq > 55 * 55 || distSq < 4) continue;

                const dist = Math.sqrt(distSq);
                const alignment = (_toEnemy.x * rDir.x + _toEnemy.z * rDir.z) / dist;

                if (alignment > 0.78) {
                    if (Math.random() < this.config.dodgeChance) {
                        // Swerve perpendicular to incoming rocket trajectory
                        const crossY = rDir.x * _toEnemy.z - rDir.z * _toEnemy.x;
                        const side = crossY >= 0 ? 1 : -1;
                        const perpX = -rDir.z * side;
                        const perpZ = rDir.x * side;
                        this.dodgeHeading = Math.atan2(-perpX, -perpZ);
                        this.dodgeTimer = 0.55;
                        this.dodgeCooldown = 1.6;
                    } else {
                        this.dodgeCooldown = 0.8;
                    }
                    break;
                }
            }
        }

        // 2. Periodic heading / speed variation
        this.directionChangeTimer += dt;
        if (this.directionChangeTimer >= this.directionChangeDuration) {
            this.directionChangeTimer = 0;
            this.directionChangeDuration = 1.1 + Math.random() * 1.8;
            this.speed = this.config.baseSpeed + Math.random() * this.config.speedVariance;
            if (Math.random() < 0.25) {
                this.orbitDirection *= -1;
            }
        }

        // 3. Compute desired steering heading
        const radiusSq = pos.x * pos.x + pos.z * pos.z;
        const steerBackRadius = this.boundaryRadius * 0.85;

        if (radiusSq > steerBackRadius * steerBackRadius) {
            // Turn smoothly toward arena center
            this.targetHeading = Math.atan2(pos.x, pos.z);
        } else if (this.dodgeTimer > 0) {
            this.targetHeading = this.dodgeHeading;
        } else {
            let desiredX = -Math.sin(this.targetHeading);
            let desiredZ = -Math.cos(this.targetHeading);

            if (playerPos) {
                _toPlayer.subVectors(playerPos, pos);
                _toPlayer.y = 0;
                const distToPlayer = _toPlayer.length();

                if (distToPlayer > 0.1 && distToPlayer < 650) {
                    const pursuitHeading = Math.atan2(-_toPlayer.x, -_toPlayer.z);
                    let orbitOffset = 0;
                    if (this.archetype === 'bounty' && distToPlayer < 85) {
                        // Golden bounty supercar weaves & evades aggressively to make the chase thrilling
                        orbitOffset = this.orbitDirection * Math.PI * 0.72;
                    } else if (distToPlayer < this.config.preferredDistance) {
                        orbitOffset = this.orbitDirection * Math.PI * 0.44;
                    } else if (this.archetype === 'interceptor' && distToPlayer < 80) {
                        orbitOffset = this.orbitDirection * 0.24;
                    }
                    const h = pursuitHeading + orbitOffset;
                    desiredX = -Math.sin(h);
                    desiredZ = -Math.cos(h);
                }
            }

            // 4. Flocking separation so enemies don't stack on top of each other
            if (allEnemies && allEnemies.length > 1) {
                _sepVec.set(0, 0, 0);
                const sepRadius = 12.5;
                const sepRadiusSq = sepRadius * sepRadius;

                for (let i = 0; i < allEnemies.length; i++) {
                    const other = allEnemies[i];
                    if (!other || other === this || other.destroyed || !other.object) continue;

                    const dx = pos.x - other.object.position.x;
                    const dz = pos.z - other.object.position.z;
                    const dSq = dx * dx + dz * dz;
                    if (dSq > 0.001 && dSq < sepRadiusSq) {
                        const d = Math.sqrt(dSq);
                        const weight = (sepRadius - d) / sepRadius;
                        _sepVec.x += (dx / d) * weight * 2.2;
                        _sepVec.z += (dz / d) * weight * 2.2;
                    }
                }

                desiredX += _sepVec.x;
                desiredZ += _sepVec.z;
            }

            if (desiredX * desiredX + desiredZ * desiredZ > 0.0001) {
                this.targetHeading = Math.atan2(-desiredX, -desiredZ);
            }
        }

        // 5. Smooth heading turn + visual body roll
        const headingDelta = Math.atan2(
            Math.sin(this.targetHeading - this.object.rotation.y),
            Math.cos(this.targetHeading - this.object.rotation.y)
        );
        const activeTurnSpeed = this.dodgeTimer > 0 ? this.turnSpeed * 1.75 : this.turnSpeed;
        const maxTurn = activeTurnSpeed * dt;
        const appliedTurn = THREE.MathUtils.clamp(headingDelta, -maxTurn, maxTurn);
        this.object.rotation.y += appliedTurn;

        const targetRoll = THREE.MathUtils.clamp(-(appliedTurn / Math.max(dt, 0.001)) * 0.055, -0.16, 0.16);
        this.currentRoll += (targetRoll - this.currentRoll) * Math.min(1, dt * 10);
        this.modelContainer.rotation.z = this.currentRoll;

        // 6. Forward integration
        this.direction.set(-Math.sin(this.object.rotation.y), 0, -Math.cos(this.object.rotation.y));
        const activeSpeed = this.dodgeTimer > 0 ? this.speed * this.config.dodgeBoost : this.speed;
        _movement.copy(this.direction).multiplyScalar(activeSpeed * dt);
        pos.add(_movement);
        pos.y = 0;

        // Hard boundary clamp fallback
        if (!this.isWithinBoundary(pos)) {
            pos.copy(this.lastValidPosition);
            this.targetHeading = Math.atan2(pos.x, pos.z);
        }

        // Thruster/exhaust sparks when dodging, intercepting, or golden bounty / boss
        if (this.vfx && (this.dodgeTimer > 0 || this.archetype === 'interceptor' || this.archetype === 'bounty' || this.archetype === 'boss')) {
            this.exhaustTimer += dt;
            const interval = this.dodgeTimer > 0 ? 0.045 : (this.archetype === 'bounty' ? 0.065 : 0.11);
            if (this.exhaustTimer >= interval) {
                this.exhaustTimer = 0;
                _exhaustDir.copy(this.direction).negate();
                _exhaustPos.copy(pos).addScaledVector(_exhaustDir, 2.3 * this.config.scale);
                _exhaustPos.y = 0.45 * this.config.scale;
                this.vfx.emitExhaust(_exhaustPos, _exhaustDir, this.config.accentColor);
            }
        }
    }

    isWithinBoundary(position) {
        const r = this.boundaryRadius;
        return (position.x * position.x + position.z * position.z) < r * r;
    }

    checkCollision(pos, radius = 0) {
        if (this.destroyed || !pos) return false;
        const totalRadius = this.collisionRadius + radius;
        const dx = this.object.position.x - pos.x;
        const dy = (this.object.position.y + 0.8) - pos.y;
        const dz = this.object.position.z - pos.z;
        return (dx * dx + dy * dy + dz * dz) <= totalRadius * totalRadius;
    }

    /**
     * Apply damage to this enemy. Multi-HP enemies (e.g. Boss, HP=3) flash, emit
     * heavy sparks, and recoil until HP reaches 0. Returns true when destroyed.
     */
    takeDamage(amount = 1, hitPos = null, impulseDir = null) {
        if (this.destroyed) return false;

        this.hp = Math.max(0, this.hp - Math.max(1, amount));
        if (this.hp <= 0) {
            this.destroy(hitPos, impulseDir);
            return true;
        }

        // Survived hit: dramatic impact flash, recoil nudge & sparks (zero allocations)
        this.hitFlashTimer = this.hitFlashDuration;
        if (impulseDir) {
            _launchDir.set(impulseDir.x || 0, 0, impulseDir.z || 0);
            if (_launchDir.lengthSq() > 0.0001) {
                _launchDir.normalize();
                this.object.position.addScaledVector(_launchDir, 2.2);
            }
        }

        if (this.vfx) {
            const p = hitPos || this.object.position;
            this.vfx.spawnSparks(p, 18);
            this.vfx.emitDriftSmoke(p);
        }
        return false;
    }

    /**
     * Visceral takedown: launches enemy tumbling & spinning through the air for ~0.45s
     * trailing fire/smoke before a massive detonation (backwards-compatible with destroy(hitPos)).
     */
    destroy(hitPos = null, impulseDir = null) {
        if (this.destroyed) return;
        this.destroyed = true;
        this.hp = 0;
        this.explosionComplete = false;
        this.isTumbling = true;
        this.tumbleTimer = 0;
        this.tumbleTrailTimer = 0;
        this.tumbleDuration = this.archetype === 'boss' ? 0.52 : 0.45;
        this.hitFlashTimer = 0;
        this.modelContainer.scale.setScalar(1);

        if (this.underglowMesh) {
            this.underglowMesh.visible = false;
        }

        // Compute horizontal launch vector without allocating
        const pos = this.object.position;
        if (impulseDir && (impulseDir.x * impulseDir.x + impulseDir.z * impulseDir.z) > 0.0001) {
            _launchDir.set(impulseDir.x, 0, impulseDir.z).normalize();
        } else if (hitPos) {
            _launchDir.set(pos.x - hitPos.x, 0, pos.z - hitPos.z);
            if (_launchDir.lengthSq() > 0.01) {
                _launchDir.normalize();
            } else {
                _launchDir.copy(this.direction);
            }
        } else {
            _launchDir.copy(this.direction);
        }

        const massFactor = this.archetype === 'boss' ? 0.68 : (this.archetype === 'tank' ? 0.8 : 1.08);
        const horizSpeed = (24 + Math.random() * 10) * massFactor;
        const vertSpeed = (14 + Math.random() * 5) * massFactor;

        this.tumbleVel.set(_launchDir.x * horizSpeed, vertSpeed, _launchDir.z * horizSpeed);
        this.tumbleRotVel.set(
            (Math.random() < 0.5 ? -1 : 1) * (6.5 + Math.random() * 5.0),
            (Math.random() < 0.5 ? -1 : 1) * (5.0 + Math.random() * 4.5),
            (Math.random() < 0.5 ? -1 : 1) * (7.5 + Math.random() * 5.5)
        );

        // Immediate visceral impact hit-sparks on collision frame
        if (this.vfx) {
            const p = hitPos || pos;
            this.vfx.spawnSparks(p, 16);
        }
    }

    respawn(pos) {
        this.destroyed = false;
        this.explosionComplete = false;
        this.hp = this.maxHp;
        this.isTumbling = false;
        this.tumbleTimer = 0;
        this.tumbleTrailTimer = 0;
        this.hitFlashTimer = 0;
        this.dodgeTimer = 0;
        this.dodgeCooldown = 0;
        this.directionChangeTimer = 0;
        this.currentRoll = 0;
        this.modelContainer.rotation.set(0, 0, 0);
        this.modelContainer.scale.setScalar(1);

        if (this.underglowMesh) {
            this.underglowMesh.visible = true;
            this.underglowMesh.scale.setScalar(this.config.scale);
        }

        if (pos) {
            this.object.position.set(pos.x, 0, pos.z);
        }
        this.object.rotation.y = Math.random() * Math.PI * 2;
        this.targetHeading = this.object.rotation.y;
        this.speed = this.config.baseSpeed + Math.random() * this.config.speedVariance;
        this.lastValidPosition.copy(this.object.position);
        this.object.visible = true;
    }

    dispose() {
        this.scene.remove(this.object);
        if (this.glbModel) {
            this.modelContainer.remove(this.glbModel);
            this.glbModel = null;
        }
        if (this.placeholderMesh) {
            this.modelContainer.remove(this.placeholderMesh);
            this.placeholderMesh = null;
        }
    }
}
