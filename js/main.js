import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { Car } from './car.js';
import { Road } from './road.js';
import { InputHandler } from './input.js';
import { SkyDome } from './sky.js';
import { SoundManager } from './soundManager.js';
import { VFXManager } from './vfx.js';
import { RocketManager } from './rocket.js';
import { EnemyVehicle } from './enemyVehicle.js';
import { HUD } from './hud.js';

// Enable Three.js in-memory asset cache
THREE.Cache.enabled = true;

// Smart device detection (no Retina Mac misclassification)
const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
const cpuCores = navigator.hardwareConcurrency || 4;
const isLowEndMobile = isMobile && cpuCores <= 4;

const ENEMY_COUNT = isLowEndMobile ? 8 : (isMobile ? 10 : 12);
const ARCHETYPES = ['cruiser', 'interceptor', 'tank', 'cruiser', 'interceptor', 'cruiser'];
const SHADOW_MAP_SIZE = isLowEndMobile ? 512 : (isMobile ? 1024 : 2048);
const SHADOW_FRUSTUM_HALF = 48;
const SHADOW_TEXEL_SIZE = (SHADOW_FRUSTUM_HALF * 2) / SHADOW_MAP_SIZE;

// =========================================================
// RENDERER, SCENE, CAMERA & TEXEL-SNAPPED SHADOW LIGHT
// =========================================================

const container = document.getElementById('container');

const renderer = new THREE.WebGLRenderer({
    antialias: !isLowEndMobile,
    powerPreference: 'high-performance',
    stencil: false,
    depth: true
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobile ? 1.5 : 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.85;
renderer.shadowMap.enabled = !isLowEndMobile;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.5, 2500);
camera.position.set(0, 4.5, 11);

// Subtle hemisphere fill + player-following directional sun
const hemiLight = new THREE.HemisphereLight(0xdceeff, 0x262a36, 0.65);
scene.add(hemiLight);

const sunOffset = new THREE.Vector3(38, 68, 32);
const directionalLight = new THREE.DirectionalLight(0xfff5e4, 1.35);
directionalLight.position.copy(sunOffset);
directionalLight.castShadow = !isLowEndMobile;
directionalLight.shadow.mapSize.width = SHADOW_MAP_SIZE;
directionalLight.shadow.mapSize.height = SHADOW_MAP_SIZE;
directionalLight.shadow.camera.near = 2;
directionalLight.shadow.camera.far = 180;
directionalLight.shadow.camera.left = -SHADOW_FRUSTUM_HALF;
directionalLight.shadow.camera.right = SHADOW_FRUSTUM_HALF;
directionalLight.shadow.camera.top = SHADOW_FRUSTUM_HALF;
directionalLight.shadow.camera.bottom = -SHADOW_FRUSTUM_HALF;
directionalLight.shadow.bias = -0.0005;
scene.add(directionalLight);
scene.add(directionalLight.target);

// =========================================================
// INSTANT T=0ms SUBSYSTEM BOOT (ZERO LOADING SCREEN)
// =========================================================

const sky = new SkyDome(scene, renderer);
const road = new Road(scene);
const vfx = new VFXManager(scene);
const sound = new SoundManager();
const input = new InputHandler();
const hud = new HUD();
const rockets = new RocketManager(scene, vfx);

// Player car boots immediately with procedural wedge supercar (modelOrNull = null)
const carObject = new THREE.Object3D();
scene.add(carObject);
const car = new Car(carObject, null);
car.boundaryRadius = (road.boundaryRadius || 480) - 8;

let mixer = null;

// Asynchronously stream & hot-swap real car.glb without interrupting gameplay
const dracoLoader = new DRACOLoader();
dracoLoader.setDecoderPath('https://unpkg.com/three@0.154.0/examples/jsm/libs/draco/');

const gltfLoader = new GLTFLoader();
gltfLoader.setDRACOLoader(dracoLoader);
gltfLoader.load(
    'car.glb',
    (gltf) => {
        const model = gltf.scene;
        model.traverse((obj) => {
            if (obj.isMesh) {
                obj.castShadow = !isLowEndMobile;
                obj.receiveShadow = !isLowEndMobile;
            }
        });
        if (typeof car.swapModel === 'function') {
            car.swapModel(model);
        }
        if (gltf.animations && gltf.animations.length > 0) {
            mixer = new THREE.AnimationMixer(model);
            mixer.clipAction(gltf.animations[0]).play();
        }
    },
    undefined,
    (err) => {
        console.warn('car.glb async load failed, keeping procedural supercar:', err);
    }
);

// Unlock Web Audio on first user gesture
let audioUnlocked = false;
function unlockAudioOnce() {
    if (audioUnlocked) return;
    audioUnlocked = true;
    if (typeof sound.unlock === 'function') sound.unlock();
}
window.addEventListener('pointerdown', unlockAudioOnce, { passive: true });
window.addEventListener('keydown', unlockAudioOnce, { passive: true });
window.addEventListener('touchstart', unlockAudioOnce, { passive: true });

// Wire HUD mute button
hud.onMuteClick(() => {
    unlockAudioOnce();
    if (typeof sound.toggleMute === 'function') sound.toggleMute();
});

// =========================================================
// ENEMY POOL (INSTANT SPAWN + SMOOTH RESPAWN)
// =========================================================

const enemies = [];
const enemyRespawnTimers = [];
const enemyNearMissCooldown = [];

function createEnemySpawnPosition(minDistance = 95, maxDistance = 360) {
    const angle = Math.random() * Math.PI * 2;
    const distance = minDistance + Math.random() * (maxDistance - minDistance);
    const origin = car.object.position;
    const pos = new THREE.Vector3(
        origin.x + Math.cos(angle) * distance,
        0,
        origin.z + Math.sin(angle) * distance
    );
    const maxR = (road.boundaryRadius || 480) * 0.82;
    const r = Math.hypot(pos.x, pos.z);
    if (r > maxR) {
        const s = maxR / r;
        pos.x *= s;
        pos.z *= s;
    }
    return pos;
}

for (let i = 0; i < ENEMY_COUNT; i++) {
    const archetype = ARCHETYPES[i % ARCHETYPES.length];
    const spawnPos = createEnemySpawnPosition(90, 340);
    const enemy = new EnemyVehicle(scene, spawnPos, road, vfx, archetype);
    enemies.push(enemy);
    enemyRespawnTimers.push(0);
    enemyNearMissCooldown.push(0);
}

// =========================================================
// GAMEPLAY STATE (AMMO, COMBO, SCORING, CAMERA FEEL)
// =========================================================

const MAX_AMMO = 3;
const AMMO_RECHARGE_TIME = 2.1;
const FIRE_DEBOUNCE = 0.24;
const COMBO_DECAY_TIME = 4.0;
const LOCK_RANGE = 230;
const LOCK_MIN_DOT = 0.86; // ~30 deg half-angle cone

const gameState = {
    score: 0,
    kills: 0,
    combo: 1,
    comboTimer: 0,
    multiKillCount: 0,
    lastKillTime: -10,
    ammo: MAX_AMMO,
    ammoRecharge: 0,
    fireCooldown: 0,
    driftBank: 0,
    driftBankTimer: 0,
    lockedEnemy: null,
    prevMuteToggle: false,
    prevFire: false,
    hitstopTimer: 0,
    cameraShake: 0,
    boostVisual: 0,
    elapsed: 0
};

// Dynamic arcade camera state
const camState = {
    currentPos: new THREE.Vector3(0, 4.5, 11),
    currentLook: new THREE.Vector3(0, 1.5, -10),
    currentFov: 62,
    lateralSway: 0
};

// Reusable scratch vectors (zero per-frame GC)
const _vForward = new THREE.Vector3();
const _vRight = new THREE.Vector3();
const _vToEnemy = new THREE.Vector3();
const _vDesiredCam = new THREE.Vector3();
const _vDesiredLook = new THREE.Vector3();
const _vRocketPos = new THREE.Vector3();
const _vImpulse = new THREE.Vector3();
const _vProj = new THREE.Vector3();
const _vRearPos = new THREE.Vector3();
const _vBackDir = new THREE.Vector3();

// Reusable HUD data payloads
const radarEnemiesPayload = [];
const radarPayload = {
    playerPos: car.object.position,
    playerHeading: 0,
    arenaRadius: road.boundaryRadius || 480,
    enemies: radarEnemiesPayload,
    lockedEnemy: null
};
const lockScreenPayload = {
    visible: false,
    x: 0,
    y: 0,
    distance: 0,
    archetype: ''
};
const combatPayload = {
    score: 0,
    combo: 1,
    comboTimer: 0,
    comboMaxTime: COMBO_DECAY_TIME,
    kills: 0,
    ammo: MAX_AMMO,
    maxAmmo: MAX_AMMO,
    ammoRechargeProgress: 0,
    muted: false,
    boostIntensity: 0
};

// FPS rolling tracker
let fpsFrames = 0;
let fpsAccum = 0;
let currentFps = 60;

// =========================================================
// SCORING & COMBAT HELPERS
// =========================================================

function awardPoints(label, basePoints, color = '#00e5ff', bumpCombo = true) {
    if (bumpCombo) {
        const nextCombo = Math.min(10, gameState.combo + (gameState.comboTimer > 0 ? 1 : 0));
        if (nextCombo > gameState.combo) {
            gameState.combo = nextCombo;
            if (typeof sound.playCombo === 'function') sound.playCombo(gameState.combo);
        } else if (gameState.comboTimer <= 0) {
            gameState.combo = 1;
        }
        gameState.comboTimer = COMBO_DECAY_TIME;
    }

    const total = Math.round(basePoints * gameState.combo);
    gameState.score += total;
    hud.pushEvent(label, total, color);
}

function registerTakedown(enemy, hitPos, isBoostRam = false) {
    if (!enemy || enemy.destroyed) return;

    enemy.destroy(hitPos);
    gameState.kills++;
    gameState.hitstopTimer = 0.04; // 40ms micro-hitstop
    gameState.cameraShake = Math.min(1.4, gameState.cameraShake + (isBoostRam ? 1.0 : 0.72));

    const dist = car.object.position.distanceTo(hitPos);
    if (typeof sound.playExplosion === 'function') sound.playExplosion(dist);
    if (typeof car.addNitro === 'function') car.addNitro(isBoostRam ? 28 : 20);
    hud.triggerImpactFlash(isBoostRam ? 'gold' : 'crimson');

    // Multi-kill streak tracking
    if (gameState.elapsed - gameState.lastKillTime < 4.5) {
        gameState.multiKillCount++;
    } else {
        gameState.multiKillCount = 1;
    }
    gameState.lastKillTime = gameState.elapsed;

    const archetypeBonus = enemy.archetype === 'tank' ? 250 : (enemy.archetype === 'interceptor' ? 100 : 0);
    const basePts = (isBoostRam ? 800 : 600) + archetypeBonus;

    let label = isBoostRam ? 'BOOST RAM' : 'TAKEDOWN';
    let color = isBoostRam ? '#ffe066' : '#ff2a55';

    if (gameState.multiKillCount === 2) {
        label = isBoostRam ? 'DOUBLE RAM!' : 'DOUBLE KILL!';
        color = '#ffb300';
    } else if (gameState.multiKillCount === 3) {
        label = 'TRIPLE KILL!';
        color = '#ff6e40';
    } else if (gameState.multiKillCount >= 4) {
        label = 'RAMPAGE!';
        color = '#ff2a55';
    }

    awardPoints(label, basePts, color, true);
}

function onRocketHit(enemy, hitPos, isDirect) {
    if (enemy && !enemy.destroyed) {
        registerTakedown(enemy, hitPos || enemy.object.position, false);
    } else if (hitPos) {
        const dist = car.object.position.distanceTo(hitPos);
        if (typeof sound.playExplosion === 'function') sound.playExplosion(dist);
        gameState.cameraShake = Math.min(1.2, gameState.cameraShake + 0.35);
    }
}

function updateLockOn(carPos, forward) {
    let bestEnemy = null;
    let bestScore = -Infinity;

    for (let i = 0; i < enemies.length; i++) {
        const enemy = enemies[i];
        if (!enemy || enemy.destroyed || !enemy.object) continue;

        _vToEnemy.subVectors(enemy.object.position, carPos);
        const dist = _vToEnemy.length();
        if (dist > LOCK_RANGE || dist < 6) continue;

        _vToEnemy.divideScalar(dist);
        const dot = forward.dot(_vToEnemy);
        if (dot < LOCK_MIN_DOT) continue;

        // Favor enemies tightly centered in front cone and closer
        const score = dot * 120 - dist * 0.25;
        if (score > bestScore) {
            bestScore = score;
            bestEnemy = enemy;
        }
    }

    if (bestEnemy && bestEnemy !== gameState.lockedEnemy) {
        if (typeof sound.playLockOn === 'function') sound.playLockOn();
    }
    gameState.lockedEnemy = bestEnemy;

    // Project locked enemy into 2D screen space for HUD reticle
    if (bestEnemy && bestEnemy.object) {
        _vProj.copy(bestEnemy.object.position);
        _vProj.y += 1.8;
        _vProj.project(camera);

        if (_vProj.z < 1 && _vProj.x >= -1.05 && _vProj.x <= 1.05 && _vProj.y >= -1.05 && _vProj.y <= 1.05) {
            lockScreenPayload.visible = true;
            lockScreenPayload.x = (_vProj.x * 0.5 + 0.5) * window.innerWidth;
            lockScreenPayload.y = (-_vProj.y * 0.5 + 0.5) * window.innerHeight;
            lockScreenPayload.distance = carPos.distanceTo(bestEnemy.object.position);
            lockScreenPayload.archetype = bestEnemy.archetype || 'TARGET';
            return;
        }
    }

    lockScreenPayload.visible = false;
}

function updateShadowLight(carPos) {
    if (!directionalLight.castShadow) return;
    // Texel-snapped shadow target follows the player car cleanly without shimmer
    const snapX = Math.round(carPos.x / SHADOW_TEXEL_SIZE) * SHADOW_TEXEL_SIZE;
    const snapZ = Math.round(carPos.z / SHADOW_TEXEL_SIZE) * SHADOW_TEXEL_SIZE;
    directionalLight.target.position.set(snapX, 0, snapZ);
    directionalLight.position.set(snapX + sunOffset.x, sunOffset.y, snapZ + sunOffset.z);
}

function updateDynamicCamera(delta, telemetry, forward, right) {
    const carPos = car.object.position;
    const speedRatio = Math.min(1.5, Math.abs(telemetry.speed || 0) / Math.max(1, telemetry.maxSpeed || 45));
    const isBoosting = !!telemetry.isBoosting;
    const isDrifting = !!telemetry.isDrifting;

    // Subtle drift lateral sway so power-slides feel cinematic
    const targetSway = isDrifting ? THREE.MathUtils.clamp((telemetry.driftAngle || 0) * 3.2, -2.4, 2.4) : 0;
    camState.lateralSway = THREE.MathUtils.lerp(camState.lateralSway, targetSway, 1 - Math.exp(-6 * delta));

    // Follow distance pulls back slightly at high speed / boost
    const followDist = 9.2 + speedRatio * 1.6 + (isBoosting ? 1.4 : 0);
    const followHeight = 3.55 + (telemetry.isAirborne ? 0.6 : 0);

    _vDesiredCam.copy(carPos)
        .addScaledVector(forward, -followDist)
        .addScaledVector(right, camState.lateralSway);
    _vDesiredCam.y = Math.max(1.4, carPos.y + followHeight);

    const posAlpha = 1 - Math.exp(-10.5 * delta);
    camState.currentPos.lerp(_vDesiredCam, posAlpha);

    // Look ahead of the car
    _vDesiredLook.copy(carPos)
        .addScaledVector(forward, 10 + speedRatio * 5)
        .addScaledVector(right, camState.lateralSway * 0.35);
    _vDesiredLook.y = carPos.y + 1.65;

    const lookAlpha = 1 - Math.exp(-14 * delta);
    camState.currentLook.lerp(_vDesiredLook, lookAlpha);

    // Apply decaying screen shake
    camera.position.copy(camState.currentPos);
    if (gameState.cameraShake > 0.005) {
        const s = gameState.cameraShake * 0.55;
        camera.position.x += (Math.random() - 0.5) * s;
        camera.position.y += (Math.random() - 0.5) * s;
        camera.position.z += (Math.random() - 0.5) * s;
        gameState.cameraShake = Math.max(0, gameState.cameraShake - delta * 3.2);
    }

    camera.lookAt(camState.currentLook);

    // Dynamic FOV: 62 deg cruise -> 74 deg fast -> 84 deg Nitro Boost
    const targetFov = isBoosting ? 84 : (62 + Math.min(1, speedRatio) * 12);
    camState.currentFov = THREE.MathUtils.lerp(camState.currentFov, targetFov, 1 - Math.exp(-7 * delta));
    if (Math.abs(camera.fov - camState.currentFov) > 0.05) {
        camera.fov = camState.currentFov;
        camera.updateProjectionMatrix();
    }
}

// =========================================================
// RESIZE HANDLER
// =========================================================

window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
});

// =========================================================
// MAIN 60FPS ANIMATION LOOP (STARTS IMMEDIATELY AT T=0ms)
// =========================================================

const clock = new THREE.Clock();
clock.start();

function animate() {
    requestAnimationFrame(animate);

    const rawDelta = Math.min(clock.getDelta(), 0.05);
    gameState.elapsed += rawDelta;

    // Rolling FPS measurement (updates every 0.25s)
    fpsFrames++;
    fpsAccum += rawDelta;
    if (fpsAccum >= 0.25) {
        currentFps = fpsFrames / fpsAccum;
        fpsFrames = 0;
        fpsAccum = 0;
    }

    // 40ms micro-hitstop on takedowns (pauses simulation briefly while keeping VFX/render crisp)
    let delta = rawDelta;
    if (gameState.hitstopTimer > 0) {
        gameState.hitstopTimer -= rawDelta;
        delta = rawDelta * 0.12;
    }

    // Read unified input state
    const inputState = input.state || {
        throttle: input.keys['w'] || input.keys['arrowup'] ? 1 : 0,
        brake: input.keys['s'] || input.keys['arrowdown'] ? 1 : 0,
        steer: (input.keys['a'] || input.keys['arrowleft'] ? 1 : 0) - (input.keys['d'] || input.keys['arrowright'] ? 1 : 0),
        fire: !!input.keys[' '],
        boost: !!input.keys['shift'],
        drift: !!(input.keys['f'] || input.keys['c']),
        muteToggle: !!input.keys['m']
    };

    // Edge-detected mute toggle ('M')
    if (inputState.muteToggle && !gameState.prevMuteToggle) {
        unlockAudioOnce();
        if (typeof sound.toggleMute === 'function') sound.toggleMute();
    }
    gameState.prevMuteToggle = !!inputState.muteToggle;

    // 1. Update player car
    const carEvents = car.update(delta, inputState, road) || {};
    const telemetry = typeof car.getTelemetry === 'function'
        ? car.getTelemetry()
        : {
            speed: car.speed || 0,
            speedKmh: Math.abs(car.speed || 0) * 4.2,
            maxSpeed: 45,
            rpm: Math.min(1, Math.abs(car.speed || 0) / 45),
            gear: 1,
            nitro: 100,
            isBoosting: false,
            isDrifting: false,
            driftAngle: 0,
            isAirborne: false,
            position: car.object.position,
            heading: car.object.rotation.y
        };

    // Forward and right vectors from player car orientation
    _vForward.set(0, 0, -1).applyQuaternion(car.object.quaternion).normalize();
    _vRight.set(1, 0, 0).applyQuaternion(car.object.quaternion).normalize();

    // Update road & texel-snapped shadow light
    road.update(car.object.position);
    updateShadowLight(car.object.position);

    // Update animated car GLB mixer if present
    if (mixer) mixer.update(delta);

    // Update Web Audio engine synth
    if (typeof sound.updateEngine === 'function') sound.updateEngine(telemetry);

    // Emit drift smoke & boost afterburner exhaust via VFXManager
    if (telemetry.isDrifting && !telemetry.isAirborne && Math.abs(telemetry.speed) > 12) {
        _vRearPos.copy(car.object.position).addScaledVector(_vForward, -2.1);
        _vRearPos.y += 0.25;
        vfx.emitDriftSmoke(_vRearPos);
    }
    if (telemetry.isBoosting) {
        _vRearPos.copy(car.object.position).addScaledVector(_vForward, -2.35);
        _vRearPos.y += 0.45;
        _vBackDir.copy(_vForward).negate();
        vfx.emitExhaust(_vRearPos, _vBackDir, 0x00e5ff);
    }

    // 2. Drift & Big-Air scoring
    if (carEvents.driftScoreDelta && carEvents.driftScoreDelta > 0) {
        gameState.driftBank += carEvents.driftScoreDelta;
        gameState.driftBankTimer += delta;
        if (gameState.driftBankTimer >= 1.25 && gameState.driftBank >= 50) {
            awardPoints('DRIFT', Math.round(gameState.driftBank), '#ffb300', true);
            gameState.driftBank = 0;
            gameState.driftBankTimer = 0;
        }
    } else if (gameState.driftBank >= 45) {
        awardPoints('DRIFT', Math.round(gameState.driftBank), '#ffb300', true);
        gameState.driftBank = 0;
        gameState.driftBankTimer = 0;
    } else if (!telemetry.isDrifting) {
        gameState.driftBank = 0;
        gameState.driftBankTimer = 0;
    }

    if (carEvents.landed && carEvents.airTime && carEvents.airTime > 0.65) {
        const airPts = Math.round(250 + carEvents.airTime * 180);
        awardPoints('BIG AIR', airPts, '#00e5ff', true);
        if (typeof car.addNitro === 'function') car.addNitro(18);
        gameState.cameraShake = Math.min(1.0, gameState.cameraShake + 0.35);
        vfx.spawnSparks(car.object.position, 10);
    }

    // 3. Auto lock-on & 3-charge regenerating rockets
    updateLockOn(car.object.position, _vForward);

    if (gameState.fireCooldown > 0) gameState.fireCooldown -= rawDelta;
    if (gameState.ammo < MAX_AMMO) {
        gameState.ammoRecharge += rawDelta / AMMO_RECHARGE_TIME;
        if (gameState.ammoRecharge >= 1) {
            gameState.ammo++;
            gameState.ammoRecharge = gameState.ammo < MAX_AMMO ? (gameState.ammoRecharge - 1) : 0;
        }
    } else {
        gameState.ammoRecharge = 0;
    }

    const wantFire = !!inputState.fire;
    if (wantFire && gameState.fireCooldown <= 0 && gameState.ammo > 0) {
        _vRocketPos.copy(car.object.position).addScaledVector(_vForward, 2.2);
        _vRocketPos.y += 0.9;

        rockets.fire(
            _vRocketPos,
            _vForward,
            telemetry.speed || 0,
            !!telemetry.isAirborne,
            gameState.lockedEnemy
        );

        gameState.ammo--;
        gameState.fireCooldown = FIRE_DEBOUNCE;
        gameState.cameraShake = Math.min(1.0, gameState.cameraShake + 0.14);
        if (typeof sound.playRocket === 'function') sound.playRocket();
    }
    gameState.prevFire = wantFire;

    // 4. Update rockets & check hits
    rockets.update(delta, enemies, onRocketHit);
    const activeRockets = rockets.activeRockets || [];

    // 5. Update enemies, near-misses, boost-ram takedowns & smooth respawns
    radarEnemiesPayload.length = 0;
    const playerSpeed = Math.abs(telemetry.speed || 0);
    const playerSpeedKmh = telemetry.speedKmh || 0;

    for (let i = 0; i < enemies.length; i++) {
        const enemy = enemies[i];
        if (!enemy) continue;

        if (enemyNearMissCooldown[i] > 0) {
            enemyNearMissCooldown[i] -= rawDelta;
        }

        if (enemy.destroyed) {
            enemy.update(delta, car.object.position, enemies, activeRockets);
            enemyRespawnTimers[i] += rawDelta;
            if (enemyRespawnTimers[i] >= 3.5) {
                enemyRespawnTimers[i] = 0;
                enemy.respawn(createEnemySpawnPosition(110, 360));
            }
            continue;
        }

        enemy.update(delta, car.object.position, enemies, activeRockets);

        const ePos = enemy.object.position;
        radarEnemiesPayload.push({
            x: ePos.x,
            z: ePos.z,
            archetype: enemy.archetype || 'cruiser',
            isLocked: enemy === gameState.lockedEnemy
        });

        const dx = ePos.x - car.object.position.x;
        const dz = ePos.z - car.object.position.z;
        const distSq = dx * dx + dz * dz;

        // Direct vehicle collision / Boost-Ram takedown
        if (distSq < 25) { // 5.0m radius
            if (telemetry.isBoosting || playerSpeed > 40) {
                vfx.spawnSparks(ePos, 18);
                registerTakedown(enemy, ePos, true);
            } else {
                // Arcade bump impulse
                const dist = Math.sqrt(distSq) || 1;
                _vImpulse.set(-dx / dist, 0.15, -dz / dist).multiplyScalar(14);
                if (typeof car.applyImpulse === 'function') car.applyImpulse(_vImpulse);
                vfx.spawnSparks(ePos, 10);
                gameState.cameraShake = Math.min(1.0, gameState.cameraShake + 0.35);
            }
            enemyNearMissCooldown[i] = 2.5;
        } else if (distSq < 72 && playerSpeedKmh > 95 && enemyNearMissCooldown[i] <= 0) {
            // Near miss (< 8.5m at high speed)
            enemyNearMissCooldown[i] = 3.0;
            awardPoints('NEAR MISS', 150, '#00e5ff', true);
            if (typeof car.addNitro === 'function') car.addNitro(12);
            if (typeof sound.playNearMiss === 'function') sound.playNearMiss();
            hud.triggerImpactFlash('cyan');
        }
    }

    // 6. Combo decay timer
    if (gameState.comboTimer > 0) {
        gameState.comboTimer -= rawDelta;
        if (gameState.comboTimer <= 0) {
            gameState.comboTimer = 0;
            gameState.combo = 1;
        }
    }

    // 7. Update pooled VFX & sky
    vfx.update(delta);
    if (sky && typeof sky.updateSunPosition === 'function') {
        sky.updateSunPosition(0.5);
    }

    // 8. Dynamic arcade camera
    updateDynamicCamera(rawDelta, telemetry, _vForward, _vRight);

    // 9. Speed vignette intensity (ramps with Nitro Boost & high speed)
    const targetBoostVis = telemetry.isBoosting
        ? 1.0
        : THREE.MathUtils.clamp((playerSpeedKmh - 160) / 140, 0, 0.45);
    gameState.boostVisual = THREE.MathUtils.lerp(gameState.boostVisual, targetBoostVis, 1 - Math.exp(-8 * rawDelta));

    // 10. Update HUD
    radarPayload.playerPos = car.object.position;
    radarPayload.playerHeading = telemetry.heading !== undefined ? telemetry.heading : car.object.rotation.y;
    radarPayload.arenaRadius = road.boundaryRadius || 480;
    radarPayload.lockedEnemy = gameState.lockedEnemy;

    combatPayload.score = gameState.score;
    combatPayload.combo = gameState.combo;
    combatPayload.comboTimer = gameState.comboTimer;
    combatPayload.kills = gameState.kills;
    combatPayload.ammo = gameState.ammo;
    combatPayload.ammoRechargeProgress = gameState.ammoRecharge;
    combatPayload.muted = !!sound.muted;
    combatPayload.boostIntensity = gameState.boostVisual;

    hud.update(rawDelta, telemetry, combatPayload, radarPayload, lockScreenPayload, currentFps);

    // 11. Render frame
    renderer.render(scene, camera);
}

// Boot immediately on frame 0!
animate();
