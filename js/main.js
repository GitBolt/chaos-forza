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
const BASE_ARCHETYPES = ['cruiser', 'interceptor', 'tank', 'cruiser', 'interceptor', 'cruiser'];
const SHADOW_MAP_SIZE = isLowEndMobile ? 512 : (isMobile ? 1024 : 2048);
const SHADOW_FRUSTUM_HALF = 48;
const SHADOW_TEXEL_SIZE = (SHADOW_FRUSTUM_HALF * 2) / SHADOW_MAP_SIZE;

// =========================================================
// RENDERER, SCENE, CAMERA & BALANCED LIGHTING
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
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = !isLowEndMobile;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.5, 2500);
camera.position.set(0, 4.5, 11);

// Balanced sky/ground hemisphere fill + warm sun directional light (no over-bright double-lighting)
const hemiLight = new THREE.HemisphereLight(0xd8e8ff, 0x2a2e38, 0.68);
scene.add(hemiLight);

const sunOffset = new THREE.Vector3(38, 68, 32);
const directionalLight = new THREE.DirectionalLight(0xfff3de, 1.15);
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
directionalLight.shadow.normalBias = 0.04;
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

// Player car boots immediately with procedural wedge supercar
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
                obj.receiveShadow = false;
            }
        });
        if (typeof car.swapModel === 'function') {
            car.swapModel(model);
        }
        if (gltf.animations && gltf.animations.length > 0) {
            mixer = new THREE.AnimationMixer(model);
            mixer.clipAction(gltf.animations[0]).play();
        }
        // Compile newly attached car shaders once on swap
        renderer.compile(scene, camera);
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
    sound.unlock?.();
}
window.addEventListener('pointerdown', unlockAudioOnce, { passive: true });
window.addEventListener('keydown', unlockAudioOnce, { passive: true });
window.addEventListener('touchstart', unlockAudioOnce, { passive: true });

// Wire HUD mute button
hud.onMuteClick(() => {
    unlockAudioOnce();
    sound.toggleMute?.();
});

// =========================================================
// ENEMY POOL (INSTANT SPAWN + WAVE ESCALATION)
// =========================================================

const enemies = [];
const enemyRespawnTimers = [];
const enemyNearMissCooldown = [];

function createEnemySpawnPosition(minDistance = 95, maxDistance = 340) {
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
    const archetype = BASE_ARCHETYPES[i % BASE_ARCHETYPES.length];
    const spawnPos = createEnemySpawnPosition(90, 320);
    const enemy = new EnemyVehicle(scene, spawnPos, road, vfx, archetype);
    enemies.push(enemy);
    enemyRespawnTimers.push(0);
    enemyNearMissCooldown.push(0);
}

// =========================================================
// ZERO FIRST-HIT LAG: GPU PREWARM BEFORE FIRST FRAME
// =========================================================

camera.lookAt(0, 1.5, -10);
vfx.prewarm?.(renderer, camera);
renderer.compile(scene, camera);

// =========================================================
// GAMEPLAY STATE (WAVES, POWER-UPS, AMMO, COMBO, CAMERA)
// =========================================================

const MAX_AMMO = 3;
const AMMO_RECHARGE_TIME = 2.0;
const FIRE_DEBOUNCE = 0.24;
const OVERDRIVE_FIRE_DEBOUNCE = 0.16;
const OVERDRIVE_DURATION = 8.0;
const COMBO_DECAY_TIME = 4.2;
const LOCK_RANGE = 235;
const LOCK_MIN_DOT = 0.86;
const KILLS_PER_WAVE = 5;
const CHAIN_BLAST_RADIUS = 14;
const EMP_BLAST_RADIUS = 45;
const BOUNTY_SPAWN_INTERVAL = 28;

const gameState = {
    score: 0,
    kills: 0,
    wave: 1,
    combo: 1,
    comboTimer: 0,
    multiKillCount: 0,
    lastKillTime: -10,
    ammo: MAX_AMMO,
    ammoRecharge: 0,
    fireCooldown: 0,
    overdriveTimer: 0,
    bountySpawnTimer: 18,
    driftBank: 0,
    driftBankTimer: 0,
    lockedEnemy: null,
    prevMuteToggle: false,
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
const _vChainDir = new THREE.Vector3();
const _vEmpDir = new THREE.Vector3();
const _vProj = new THREE.Vector3();
const _vRearPos = new THREE.Vector3();
const _vBackDir = new THREE.Vector3();

// Reusable HUD data payloads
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
    wave: 1,
    overdriveTimer: 0,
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
// WAVE SCALING & SPECIAL ENEMY SPAWNERS
// =========================================================

function applyWaveScaling(enemy, wave) {
    if (!enemy) return;
    if (typeof enemy.setWaveDifficulty === 'function') {
        enemy.setWaveDifficulty(wave);
        return;
    }
    const mult = 1 + Math.min(0.65, (wave - 1) * 0.09);
    if (typeof enemy._baseMaxSpeed !== 'number' && typeof enemy.maxSpeed === 'number') {
        enemy._baseMaxSpeed = enemy.maxSpeed;
    }
    if (typeof enemy._baseMaxSpeed === 'number') {
        enemy.maxSpeed = enemy._baseMaxSpeed * mult;
    }
}

function spawnSpecialEnemy(archetype) {
    // Only allow one active boss or bounty at a time so arena stays readable
    for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i];
        if (e && !e.destroyed && e.archetype === archetype) return;
    }

    const spawnPos = createEnemySpawnPosition(85, 190);
    // Replace a destroyed slot first, otherwise add a special enemy up to ENEMY_COUNT + 2
    for (let i = 0; i < enemies.length; i++) {
        if (enemies[i] && enemies[i].destroyed) {
            if (enemies[i].object) scene.remove(enemies[i].object);
            const special = new EnemyVehicle(scene, spawnPos, road, vfx, archetype);
            applyWaveScaling(special, gameState.wave);
            enemies[i] = special;
            enemyRespawnTimers[i] = 0;
            enemyNearMissCooldown[i] = 0;
            return;
        }
    }

    if (enemies.length < ENEMY_COUNT + 2) {
        const special = new EnemyVehicle(scene, spawnPos, road, vfx, archetype);
        applyWaveScaling(special, gameState.wave);
        enemies.push(special);
        enemyRespawnTimers.push(0);
        enemyNearMissCooldown.push(0);
    }
}

function checkWaveProgression() {
    const targetWave = Math.floor(gameState.kills / KILLS_PER_WAVE) + 1;
    if (targetWave <= gameState.wave) return;

    gameState.wave = targetWave;
    sound.playWaveUp?.();
    hud.triggerImpactFlash('cyan');

    // Scale up existing enemies
    for (let i = 0; i < enemies.length; i++) {
        applyWaveScaling(enemies[i], gameState.wave);
    }

    if (gameState.wave % 2 === 0) {
        hud.pushEvent(`WAVE ${gameState.wave} · BOSS INCOMING`, 0, '#ff3358');
        spawnSpecialEnemy('boss');
    } else {
        hud.pushEvent(`WAVE ${gameState.wave}`, 0, '#00e5ff');
        if (gameState.wave >= 3) {
            spawnSpecialEnemy('bounty');
        }
    }
}

// =========================================================
// SCORING, DAMAGE, CHAIN EXPLOSIONS & PICKUPS
// =========================================================

function awardPoints(label, basePoints, color = '#00e5ff', bumpCombo = true) {
    if (bumpCombo) {
        const nextCombo = Math.min(10, gameState.combo + (gameState.comboTimer > 0 ? 1 : 0));
        if (nextCombo > gameState.combo) {
            gameState.combo = nextCombo;
            sound.playCombo?.(gameState.combo);
        } else if (gameState.comboTimer <= 0) {
            gameState.combo = 1;
        }
        gameState.comboTimer = COMBO_DECAY_TIME;
    }

    const total = Math.round(basePoints * gameState.combo);
    gameState.score += total;
    hud.pushEvent(label, total, color);
}

function triggerChainExplosion(originPos, sourceEnemy, chainDepth) {
    if (chainDepth >= 2) return;
    const radiusSq = CHAIN_BLAST_RADIUS * CHAIN_BLAST_RADIUS;

    for (let i = 0; i < enemies.length; i++) {
        const other = enemies[i];
        if (!other || other === sourceEnemy || other.destroyed || !other.object) continue;

        const oPos = other.object.position;
        const dx = oPos.x - originPos.x;
        const dz = oPos.z - originPos.z;
        const distSq = dx * dx + dz * dz;

        if (distSq <= radiusSq) {
            const dist = Math.sqrt(distSq) || 1;
            _vChainDir.set(dx / dist, 0.55, dz / dist).normalize();
            damageEnemy(other, 2, oPos, _vChainDir, 'chain', chainDepth + 1);
        }
    }
}

function damageEnemy(enemy, dmg, hitPos, impulseDir, source = 'rocket', chainDepth = 0) {
    if (!enemy || enemy.destroyed) return false;

    const pos = hitPos || enemy.object.position;
    const killed = enemy.takeDamage?.(dmg, pos, impulseDir) ?? (enemy.destroy(pos, impulseDir), true);

    const dist = car.object.position.distanceTo(pos);

    if (!killed) {
        // Armored enemy (e.g. Boss Juggernaut) survived the hit
        vfx.spawnSparks(pos, 14);
        sound.playExplosion?.(dist * 1.35);
        gameState.cameraShake = Math.min(1.0, gameState.cameraShake + 0.35);
        const hpLeft = typeof enemy.hp === 'number' ? enemy.hp : 1;
        hud.pushEvent(`BOSS ARMOR · ${hpLeft} HP`, 0, '#ffb300');
        return false;
    }

    // Enemy destroyed!
    gameState.kills++;
    gameState.hitstopTimer = source === 'emp' ? 0.025 : 0.038;
    gameState.cameraShake = Math.min(
        1.4,
        gameState.cameraShake + (enemy.archetype === 'boss' ? 1.15 : (source === 'ram' ? 0.95 : 0.68))
    );

    sound.playExplosion?.(dist);

    // Nitro & flash rewards
    if (enemy.archetype === 'bounty') {
        car.addNitro?.(100);
        hud.triggerImpactFlash('gold');
    } else if (enemy.archetype === 'boss') {
        car.addNitro?.(45);
        hud.triggerImpactFlash('gold');
    } else {
        car.addNitro?.(source === 'ram' ? 28 : 20);
        hud.triggerImpactFlash(source === 'ram' ? 'gold' : 'crimson');
    }

    // Multi-kill streak tracking
    if (gameState.elapsed - gameState.lastKillTime < 4.5) {
        gameState.multiKillCount++;
    } else {
        gameState.multiKillCount = 1;
    }
    gameState.lastKillTime = gameState.elapsed;

    // Score calculation & clean toast label
    let basePts = source === 'ram' ? 800 : 600;
    let label = source === 'ram' ? 'BOOST RAM' : (source === 'chain' ? 'CHAIN BLAST' : (source === 'emp' ? 'EMP KILL' : 'TAKEDOWN'));
    let color = source === 'ram' ? '#ffe066' : (source === 'emp' ? '#00e5ff' : '#ff3358');

    if (enemy.archetype === 'boss') {
        basePts = 1500;
        label = 'BOSS DESTROYED!';
        color = '#ffe066';
    } else if (enemy.archetype === 'bounty') {
        basePts = 1000;
        label = 'BOUNTY CLAIMED!';
        color = '#ffe066';
    } else {
        if (enemy.archetype === 'tank') basePts += 250;
        else if (enemy.archetype === 'interceptor') basePts += 100;

        if (source === 'chain') {
            basePts += 200;
            color = '#ffb300';
        } else if (gameState.multiKillCount === 2) {
            label = source === 'ram' ? 'DOUBLE RAM!' : 'DOUBLE KILL!';
            color = '#ffb300';
        } else if (gameState.multiKillCount === 3) {
            label = 'TRIPLE KILL!';
            color = '#ff7043';
        } else if (gameState.multiKillCount >= 4) {
            label = 'RAMPAGE!';
            color = '#ff3358';
        }
    }

    awardPoints(label, basePts, color, true);

    // Chain-reaction blast to nearby enemies within 14m
    triggerChainExplosion(pos, enemy, chainDepth);

    // Check wave advancement every 5 takedowns
    checkWaveProgression();

    return true;
}

function handlePickup(pickup) {
    if (!pickup || !pickup.type) return;
    const carPos = car.object.position;

    switch (pickup.type) {
        case 'nitro':
            car.addNitro?.(45);
            sound.playPickup?.('nitro');
            hud.triggerImpactFlash('cyan');
            awardPoints('NITRO ORB', 150, '#00e5ff', false);
            break;

        case 'speedring':
            _vImpulse.copy(_vForward).multiplyScalar(26);
            car.applyImpulse?.(_vImpulse);
            car.addNitro?.(25);
            sound.playPickup?.('speedring');
            hud.triggerImpactFlash('cyan');
            gameState.cameraShake = Math.min(1.0, gameState.cameraShake + 0.25);
            awardPoints('SPEED RING', 250, '#38ef7d', true);
            break;

        case 'overdrive':
            gameState.overdriveTimer = OVERDRIVE_DURATION;
            gameState.ammo = MAX_AMMO;
            gameState.ammoRecharge = 0;
            sound.playPickup?.('overdrive');
            hud.triggerImpactFlash('gold');
            awardPoints('OVERDRIVE!', 200, '#ffe066', false);
            break;

        case 'emp': {
            vfx.spawnEmpWave?.(carPos);
            sound.playEmp?.();
            hud.triggerImpactFlash('cyan');
            gameState.cameraShake = Math.min(1.4, gameState.cameraShake + 0.95);
            hud.pushEvent('EMP BLAST!', 0, '#00e5ff');

            const empRadiusSq = EMP_BLAST_RADIUS * EMP_BLAST_RADIUS;
            for (let i = 0; i < enemies.length; i++) {
                const enemy = enemies[i];
                if (!enemy || enemy.destroyed || !enemy.object) continue;
                const ePos = enemy.object.position;
                const dx = ePos.x - carPos.x;
                const dz = ePos.z - carPos.z;
                const distSq = dx * dx + dz * dz;
                if (distSq <= empRadiusSq) {
                    const dist = Math.sqrt(distSq) || 1;
                    _vEmpDir.set(dx / dist, 0.75, dz / dist).normalize();
                    damageEnemy(enemy, 3, ePos, _vEmpDir, 'emp', 0);
                }
            }
            break;
        }
    }
}

function onRocketHit(enemy, hitPos, _isDirect) {
    if (enemy && !enemy.destroyed) {
        const pos = hitPos || enemy.object.position;
        _vImpulse.subVectors(pos, car.object.position).setY(0.35).normalize();
        damageEnemy(enemy, 1, pos, _vImpulse, 'rocket', 0);
    } else if (hitPos) {
        const dist = car.object.position.distanceTo(hitPos);
        sound.playExplosion?.(dist);
        gameState.cameraShake = Math.min(1.2, gameState.cameraShake + 0.32);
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

        const priority = enemy.archetype === 'boss' ? 18 : (enemy.archetype === 'bounty' ? 14 : 0);
        const score = dot * 120 - dist * 0.25 + priority;
        if (score > bestScore) {
            bestScore = score;
            bestEnemy = enemy;
        }
    }

    if (bestEnemy && bestEnemy !== gameState.lockedEnemy) {
        sound.playLockOn?.();
    }
    gameState.lockedEnemy = bestEnemy;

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

    const targetSway = isDrifting ? THREE.MathUtils.clamp((telemetry.driftAngle || 0) * 3.2, -2.4, 2.4) : 0;
    camState.lateralSway = THREE.MathUtils.lerp(camState.lateralSway, targetSway, 1 - Math.exp(-6 * delta));

    const followDist = 9.2 + speedRatio * 1.6 + (isBoosting ? 1.4 : 0);
    const followHeight = 3.55 + (telemetry.isAirborne ? 0.6 : 0);

    _vDesiredCam.copy(carPos)
        .addScaledVector(forward, -followDist)
        .addScaledVector(right, camState.lateralSway);
    _vDesiredCam.y = Math.max(1.4, carPos.y + followHeight);

    const posAlpha = 1 - Math.exp(-10.5 * delta);
    camState.currentPos.lerp(_vDesiredCam, posAlpha);

    _vDesiredLook.copy(carPos)
        .addScaledVector(forward, 10 + speedRatio * 5)
        .addScaledVector(right, camState.lateralSway * 0.35);
    _vDesiredLook.y = carPos.y + 1.65;

    const lookAlpha = 1 - Math.exp(-14 * delta);
    camState.currentLook.lerp(_vDesiredLook, lookAlpha);

    camera.position.copy(camState.currentPos);
    if (gameState.cameraShake > 0.005) {
        const s = gameState.cameraShake * 0.55;
        camera.position.x += (Math.random() - 0.5) * s;
        camera.position.y += (Math.random() - 0.5) * s;
        camera.position.z += (Math.random() - 0.5) * s;
        gameState.cameraShake = Math.max(0, gameState.cameraShake - delta * 3.2);
    }

    camera.lookAt(camState.currentLook);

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

    // Rolling FPS measurement
    fpsFrames++;
    fpsAccum += rawDelta;
    if (fpsAccum >= 0.25) {
        currentFps = fpsFrames / fpsAccum;
        fpsFrames = 0;
        fpsAccum = 0;
    }

    // Micro-hitstop on takedowns
    let delta = rawDelta;
    if (gameState.hitstopTimer > 0) {
        gameState.hitstopTimer -= rawDelta;
        delta = rawDelta * 0.12;
    }

    // Unified input state
    const inputState = input.state || {
        throttle: input.keys['w'] || input.keys['arrowup'] ? 1 : 0,
        brake: input.keys['s'] || input.keys['arrowdown'] ? 1 : 0,
        steer: (input.keys['d'] || input.keys['arrowright'] ? 1 : 0) - (input.keys['a'] || input.keys['arrowleft'] ? 1 : 0),
        fire: !!input.keys[' '],
        boost: !!input.keys['shift'],
        drift: !!(input.keys['f'] || input.keys['c']),
        muteToggle: !!input.keys['m']
    };

    // Edge-detected mute toggle ('M')
    if (inputState.muteToggle && !gameState.prevMuteToggle) {
        unlockAudioOnce();
        sound.toggleMute?.();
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

    _vForward.set(0, 0, -1).applyQuaternion(car.object.quaternion).normalize();
    _vRight.set(1, 0, 0).applyQuaternion(car.object.quaternion).normalize();

    // Update road (animates pickups & speed rings) + check pickups
    road.update(car.object.position, delta);
    const pickup = road.checkPickups?.(car.object.position);
    if (pickup) {
        handlePickup(pickup);
    }

    updateShadowLight(car.object.position);

    if (mixer) mixer.update(delta);
    sound.updateEngine?.(telemetry);

    // Emit drift smoke & boost afterburner exhaust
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

    // 2. Drift, Drift-Boost & Big-Air scoring
    if (carEvents.driftBoost || carEvents.driftBoostTriggered) {
        awardPoints('DRIFT BOOST', 150, '#ffb300', true);
    }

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
        car.addNitro?.(18);
        gameState.cameraShake = Math.min(1.0, gameState.cameraShake + 0.35);
        vfx.spawnSparks(car.object.position, 10);
    }

    // 3. Overdrive timer, auto lock-on & rockets
    if (gameState.overdriveTimer > 0) {
        gameState.overdriveTimer = Math.max(0, gameState.overdriveTimer - rawDelta);
    }
    const isOverdrive = gameState.overdriveTimer > 0;

    updateLockOn(car.object.position, _vForward);

    if (gameState.fireCooldown > 0) gameState.fireCooldown -= rawDelta;
    if (isOverdrive) {
        gameState.ammo = MAX_AMMO;
        gameState.ammoRecharge = 0;
    } else if (gameState.ammo < MAX_AMMO) {
        gameState.ammoRecharge += rawDelta / AMMO_RECHARGE_TIME;
        if (gameState.ammoRecharge >= 1) {
            gameState.ammo++;
            gameState.ammoRecharge = gameState.ammo < MAX_AMMO ? (gameState.ammoRecharge - 1) : 0;
        }
    } else {
        gameState.ammoRecharge = 0;
    }

    if (inputState.fire && gameState.fireCooldown <= 0 && (isOverdrive || gameState.ammo > 0)) {
        _vRocketPos.copy(car.object.position).addScaledVector(_vForward, 2.2);
        _vRocketPos.y += 0.9;

        rockets.fire(
            _vRocketPos,
            _vForward,
            telemetry.speed || 0,
            !!telemetry.isAirborne,
            gameState.lockedEnemy,
            isOverdrive
        );

        if (!isOverdrive) gameState.ammo--;
        gameState.fireCooldown = isOverdrive ? OVERDRIVE_FIRE_DEBOUNCE : FIRE_DEBOUNCE;
        gameState.cameraShake = Math.min(1.0, gameState.cameraShake + (isOverdrive ? 0.18 : 0.12));
        sound.playRocket?.();
    }

    // 4. Update rockets & check hits
    rockets.update(delta, enemies, onRocketHit);
    const activeRockets = rockets.activeRockets || [];

    // 5. Periodic Golden Bounty spawn
    gameState.bountySpawnTimer -= rawDelta;
    if (gameState.bountySpawnTimer <= 0) {
        gameState.bountySpawnTimer = BOUNTY_SPAWN_INTERVAL;
        spawnSpecialEnemy('bounty');
        hud.pushEvent('GOLDEN BOUNTY SPOTTED!', 0, '#ffe066');
    }

    // 6. Update enemies, near-misses, boost-ram takedowns & smooth respawns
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
            const respawnDelay = (enemy.archetype === 'boss' || enemy.archetype === 'bounty') ? 6.0 : 3.2;
            if (enemyRespawnTimers[i] >= respawnDelay) {
                enemyRespawnTimers[i] = 0;
                // Boss/bounty slots revert to normal archetypes on standard respawn
                if (enemy.archetype === 'boss' || enemy.archetype === 'bounty') {
                    if (enemy.object) scene.remove(enemy.object);
                    const replacement = new EnemyVehicle(
                        scene,
                        createEnemySpawnPosition(110, 340),
                        road,
                        vfx,
                        BASE_ARCHETYPES[i % BASE_ARCHETYPES.length]
                    );
                    applyWaveScaling(replacement, gameState.wave);
                    enemies[i] = replacement;
                } else {
                    enemy.respawn(createEnemySpawnPosition(110, 340));
                    applyWaveScaling(enemy, gameState.wave);
                }
            }
            continue;
        }

        enemy.update(delta, car.object.position, enemies, activeRockets);

        const ePos = enemy.object.position;
        const dx = ePos.x - car.object.position.x;
        const dz = ePos.z - car.object.position.z;
        const distSq = dx * dx + dz * dz;

        // Direct vehicle collision / Boost-Ram takedown
        if (distSq < 25) {
            if (telemetry.isBoosting || playerSpeed > 38) {
                vfx.spawnSparks(ePos, 18);
                _vImpulse.set(dx, 2.2, dz).normalize();
                const ramDmg = enemy.archetype === 'boss' ? 2 : 3;
                damageEnemy(enemy, ramDmg, ePos, _vImpulse, 'ram', 0);
            } else {
                const dist = Math.sqrt(distSq) || 1;
                _vImpulse.set(-dx / dist, 0.15, -dz / dist).multiplyScalar(14);
                car.applyImpulse?.(_vImpulse);
                vfx.spawnSparks(ePos, 10);
                gameState.cameraShake = Math.min(1.0, gameState.cameraShake + 0.35);
            }
            enemyNearMissCooldown[i] = 2.5;
        } else if (distSq < 72 && playerSpeedKmh > 95 && enemyNearMissCooldown[i] <= 0) {
            enemyNearMissCooldown[i] = 3.0;
            awardPoints('NEAR MISS', 150, '#00e5ff', true);
            car.addNitro?.(12);
            sound.playNearMiss?.();
            hud.triggerImpactFlash('cyan');
        }
    }

    // 7. Combo decay timer
    if (gameState.comboTimer > 0) {
        gameState.comboTimer -= rawDelta;
        if (gameState.comboTimer <= 0) {
            gameState.comboTimer = 0;
            gameState.combo = 1;
        }
    }

    // 8. Update pooled VFX & sky
    vfx.update(delta);
    sky.updateSunPosition?.(0.5);

    // 9. Dynamic arcade camera
    updateDynamicCamera(rawDelta, telemetry, _vForward, _vRight);

    // 10. Speed vignette intensity
    const targetBoostVis = telemetry.isBoosting
        ? 1.0
        : THREE.MathUtils.clamp((playerSpeedKmh - 160) / 140, 0, 0.42);
    gameState.boostVisual = THREE.MathUtils.lerp(gameState.boostVisual, targetBoostVis, 1 - Math.exp(-8 * rawDelta));

    // 11. Update minimal HUD
    combatPayload.score = gameState.score;
    combatPayload.combo = gameState.combo;
    combatPayload.comboTimer = gameState.comboTimer;
    combatPayload.wave = gameState.wave;
    combatPayload.overdriveTimer = gameState.overdriveTimer;
    combatPayload.kills = gameState.kills;
    combatPayload.ammo = gameState.ammo;
    combatPayload.ammoRechargeProgress = gameState.ammoRecharge;
    combatPayload.muted = !!sound.muted;
    combatPayload.boostIntensity = gameState.boostVisual;

    hud.update(rawDelta, telemetry, combatPayload, null, lockScreenPayload, currentFps);

    // 12. Render frame
    renderer.render(scene, camera);
}

// Boot immediately on frame 0!
animate();
