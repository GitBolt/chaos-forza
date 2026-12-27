import * as THREE from 'three';

const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
    typeof navigator !== 'undefined' ? navigator.userAgent : ''
);

// Shared scratch objects (zero per-frame allocations)
const _color = new THREE.Color();
const _dummy = new THREE.Object3D();
const _zeroScale = new THREE.Vector3(0, 0, 0);
const _prewarmPos = new THREE.Vector3();
const _prewarmDir = new THREE.Vector3();

const PARTICLE_VERTEX_SHADER = `
    attribute float aSize;
    attribute float aAlpha;
    attribute vec3 aColor;
    varying float vAlpha;
    varying vec3 vColor;

    void main() {
        vAlpha = aAlpha;
        vColor = aColor;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        float dist = max(1.0, -mvPosition.z);
        gl_PointSize = clamp(aSize * (340.0 / dist), 1.0, 110.0);
        gl_Position = projectionMatrix * mvPosition;
    }
`;

const PARTICLE_FRAGMENT_SHADER = `
    uniform sampler2D uMap;
    varying float vAlpha;
    varying vec3 vColor;

    void main() {
        if (vAlpha <= 0.005) discard;
        vec4 tex = texture2D(uMap, gl_PointCoord);
        float alpha = tex.a * vAlpha;
        if (alpha <= 0.005) discard;
        gl_FragColor = vec4(vColor * tex.rgb, alpha);
    }
`;

function createRadialGlowTexture() {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    const grad = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
    grad.addColorStop(0.25, 'rgba(255, 245, 220, 0.92)');
    grad.addColorStop(0.55, 'rgba(255, 180, 90, 0.45)');
    grad.addColorStop(1.0, 'rgba(0, 0, 0, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);

    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
}

function createSmokePuffTexture() {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.85)');
    grad.addColorStop(0.45, 'rgba(235, 235, 240, 0.5)');
    grad.addColorStop(0.8, 'rgba(200, 200, 210, 0.15)');
    grad.addColorStop(1.0, 'rgba(180, 180, 190, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);

    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
}

class PooledPointsLayer {
    constructor(scene, capacity, texture, additive) {
        this.scene = scene;
        this.capacity = capacity;
        this.cursor = 0;
        this.activeCount = 0;

        this.positions = new Float32Array(capacity * 3);
        this.colors = new Float32Array(capacity * 3);
        this.sizes = new Float32Array(capacity);
        this.alphas = new Float32Array(capacity);

        // Physics & lifetime parallel typed arrays (zero GC)
        this.vx = new Float32Array(capacity);
        this.vy = new Float32Array(capacity);
        this.vz = new Float32Array(capacity);
        this.life = new Float32Array(capacity);
        this.maxLife = new Float32Array(capacity);
        this.sizeStart = new Float32Array(capacity);
        this.sizeEnd = new Float32Array(capacity);
        this.alphaStart = new Float32Array(capacity);
        this.gravity = new Float32Array(capacity);
        this.drag = new Float32Array(capacity);
        this.active = new Uint8Array(capacity);

        for (let i = 0; i < capacity; i++) {
            this.positions[i * 3 + 1] = -9999;
            this.alphas[i] = 0;
            this.sizes[i] = 0;
        }

        this.geometry = new THREE.BufferGeometry();
        this.posAttr = new THREE.BufferAttribute(this.positions, 3);
        this.colAttr = new THREE.BufferAttribute(this.colors, 3);
        this.sizeAttr = new THREE.BufferAttribute(this.sizes, 1);
        this.alphaAttr = new THREE.BufferAttribute(this.alphas, 1);

        this.posAttr.setUsage(THREE.DynamicDrawUsage);
        this.colAttr.setUsage(THREE.DynamicDrawUsage);
        this.sizeAttr.setUsage(THREE.DynamicDrawUsage);
        this.alphaAttr.setUsage(THREE.DynamicDrawUsage);

        this.geometry.setAttribute('position', this.posAttr);
        this.geometry.setAttribute('aColor', this.colAttr);
        this.geometry.setAttribute('aSize', this.sizeAttr);
        this.geometry.setAttribute('aAlpha', this.alphaAttr);

        this.material = new THREE.ShaderMaterial({
            uniforms: {
                uMap: { value: texture }
            },
            vertexShader: PARTICLE_VERTEX_SHADER,
            fragmentShader: PARTICLE_FRAGMENT_SHADER,
            transparent: true,
            depthWrite: false,
            blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending
        });

        this.points = new THREE.Points(this.geometry, this.material);
        this.points.frustumCulled = false;
        this.scene.add(this.points);
    }

    spawn(x, y, z, vx, vy, vz, r, g, b, sizeStart, sizeEnd, alphaStart, maxLife, gravity, drag) {
        const idx = this.cursor;
        this.cursor = (this.cursor + 1) % this.capacity;

        if (!this.active[idx]) {
            this.active[idx] = 1;
            this.activeCount++;
        }

        const i3 = idx * 3;
        this.positions[i3] = x;
        this.positions[i3 + 1] = y;
        this.positions[i3 + 2] = z;

        this.colors[i3] = r;
        this.colors[i3 + 1] = g;
        this.colors[i3 + 2] = b;

        this.vx[idx] = vx;
        this.vy[idx] = vy;
        this.vz[idx] = vz;

        this.life[idx] = 0;
        this.maxLife[idx] = maxLife;
        this.sizeStart[idx] = sizeStart;
        this.sizeEnd[idx] = sizeEnd;
        this.alphaStart[idx] = alphaStart;
        this.gravity[idx] = gravity;
        this.drag[idx] = drag;

        this.sizes[idx] = sizeStart;
        this.alphas[idx] = alphaStart;
    }

    update(dt) {
        if (this.activeCount === 0) return;

        const cap = this.capacity;
        for (let i = 0; i < cap; i++) {
            if (!this.active[i]) continue;

            const newLife = this.life[i] + dt;
            if (newLife >= this.maxLife[i]) {
                this.active[i] = 0;
                this.activeCount--;
                this.positions[i * 3 + 1] = -9999;
                this.alphas[i] = 0;
                this.sizes[i] = 0;
                continue;
            }

            this.life[i] = newLife;
            const t = newLife / this.maxLife[i];

            const damping = Math.max(0, 1 - this.drag[i] * dt);
            this.vx[i] *= damping;
            this.vy[i] = this.vy[i] * damping + this.gravity[i] * dt;
            this.vz[i] *= damping;

            const i3 = i * 3;
            this.positions[i3] += this.vx[i] * dt;
            let py = this.positions[i3 + 1] + this.vy[i] * dt;
            if (py < 0.08 && this.gravity[i] < 0) {
                py = 0.08;
                this.vy[i] *= -0.35;
                this.vx[i] *= 0.7;
                this.vz[i] *= 0.7;
            }
            this.positions[i3 + 1] = py;
            this.positions[i3 + 2] += this.vz[i] * dt;

            this.sizes[i] = this.sizeStart[i] + (this.sizeEnd[i] - this.sizeStart[i]) * t;
            const fade = 1 - t;
            this.alphas[i] = this.alphaStart[i] * fade * fade;
        }

        this.posAttr.needsUpdate = true;
        this.colAttr.needsUpdate = true;
        this.sizeAttr.needsUpdate = true;
        this.alphaAttr.needsUpdate = true;
    }

    resetAll() {
        this.activeCount = 0;
        this.cursor = 0;
        for (let i = 0; i < this.capacity; i++) {
            this.active[i] = 0;
            this.positions[i * 3 + 1] = -9999;
            this.alphas[i] = 0;
            this.sizes[i] = 0;
        }
        this.posAttr.needsUpdate = true;
        this.colAttr.needsUpdate = true;
        this.sizeAttr.needsUpdate = true;
        this.alphaAttr.needsUpdate = true;
    }

    dispose() {
        this.scene.remove(this.points);
        this.geometry.dispose();
        this.material.dispose();
    }
}

export class VFXManager {
    constructor(scene) {
        this.scene = scene;

        // Shared procedural textures (created once)
        this.glowTexture = createRadialGlowTexture();
        this.smokeTexture = createSmokePuffTexture();

        // Pooled GPU particle layers
        const glowCapacity = isMobile ? 360 : 720;
        const smokeCapacity = isMobile ? 160 : 320;
        this.glowLayer = new PooledPointsLayer(scene, glowCapacity, this.glowTexture, true);
        this.smokeLayer = new PooledPointsLayer(scene, smokeCapacity, this.smokeTexture, false);

        // Shared geometries for explosions & EMP waves
        this.fireballGeo = new THREE.IcosahedronGeometry(1, 2);
        this.coreGeo = new THREE.IcosahedronGeometry(1, 1);
        this.ringGeo = new THREE.RingGeometry(0.72, 1.0, 28);
        this.ringGeo.rotateX(-Math.PI / 2);
        this.empRingGeo = new THREE.RingGeometry(0.84, 1.0, 48);
        this.empRingGeo.rotateX(-Math.PI / 2);
        this.empDomeGeo = new THREE.SphereGeometry(1, 24, 14, 0, Math.PI * 2, 0, Math.PI * 0.5);

        // Pooled explosion fireballs + cores + shockwave rings
        const explosionPoolSize = isMobile ? 10 : 16;
        this.explosions = [];
        this.explosionCursor = 0;

        for (let i = 0; i < explosionPoolSize; i++) {
            const coreMat = new THREE.MeshBasicMaterial({
                color: 0xffffdd,
                transparent: true,
                opacity: 0,
                blending: THREE.AdditiveBlending,
                depthWrite: false
            });
            const coreMesh = new THREE.Mesh(this.coreGeo, coreMat);
            coreMesh.visible = false;
            coreMesh.frustumCulled = false;
            this.scene.add(coreMesh);

            const fireMat = new THREE.MeshBasicMaterial({
                color: 0xff6611,
                transparent: true,
                opacity: 0,
                blending: THREE.AdditiveBlending,
                depthWrite: false
            });
            const fireMesh = new THREE.Mesh(this.fireballGeo, fireMat);
            fireMesh.visible = false;
            fireMesh.frustumCulled = false;
            this.scene.add(fireMesh);

            const ringMat = new THREE.MeshBasicMaterial({
                color: 0xffaa44,
                transparent: true,
                opacity: 0,
                side: THREE.DoubleSide,
                blending: THREE.AdditiveBlending,
                depthWrite: false
            });
            const ringMesh = new THREE.Mesh(this.ringGeo, ringMat);
            ringMesh.visible = false;
            ringMesh.frustumCulled = false;
            this.scene.add(ringMesh);

            this.explosions.push({
                active: false,
                age: 0,
                duration: 0.65,
                scale: 1,
                coreMesh,
                coreMat,
                fireMesh,
                fireMat,
                ringMesh,
                ringMat
            });
        }

        // Pooled huge cyan EMP shockwaves
        const empPoolSize = isMobile ? 2 : 4;
        this.empWaves = [];
        this.empCursor = 0;

        for (let i = 0; i < empPoolSize; i++) {
            const outerRingMat = new THREE.MeshBasicMaterial({
                color: 0x00f0ff,
                transparent: true,
                opacity: 0,
                side: THREE.DoubleSide,
                blending: THREE.AdditiveBlending,
                depthWrite: false
            });
            const outerRingMesh = new THREE.Mesh(this.empRingGeo, outerRingMat);
            outerRingMesh.visible = false;
            outerRingMesh.frustumCulled = false;
            this.scene.add(outerRingMesh);

            const innerRingMat = new THREE.MeshBasicMaterial({
                color: 0xb8ffff,
                transparent: true,
                opacity: 0,
                side: THREE.DoubleSide,
                blending: THREE.AdditiveBlending,
                depthWrite: false
            });
            const innerRingMesh = new THREE.Mesh(this.ringGeo, innerRingMat);
            innerRingMesh.visible = false;
            innerRingMesh.frustumCulled = false;
            this.scene.add(innerRingMesh);

            const domeMat = new THREE.MeshBasicMaterial({
                color: 0x00c8ff,
                transparent: true,
                opacity: 0,
                side: THREE.DoubleSide,
                blending: THREE.AdditiveBlending,
                depthWrite: false
            });
            const domeMesh = new THREE.Mesh(this.empDomeGeo, domeMat);
            domeMesh.visible = false;
            domeMesh.frustumCulled = false;
            this.scene.add(domeMesh);

            this.empWaves.push({
                active: false,
                age: 0,
                duration: 0.65,
                maxRadius: 42,
                outerRingMesh,
                outerRingMat,
                innerRingMesh,
                innerRingMat,
                domeMesh,
                domeMat
            });
        }

        // Pooled dynamic flash lights: ALWAYS visible = true with intensity = 0 when idle
        // so NUM_POINT_LIGHTS in Three.js shaders NEVER changes (eliminates first-hit shader recompile stall!)
        this.flashLights = [];
        this.flashCursor = 0;
        const lightCount = isMobile ? 1 : 2;
        for (let i = 0; i < lightCount; i++) {
            const light = new THREE.PointLight(0xff8822, 0, 48, 1.6);
            light.position.set(0, -500, 0);
            light.visible = true;
            this.scene.add(light);
            this.flashLights.push({
                light,
                active: false,
                age: 0,
                duration: 0.28,
                peakIntensity: 18
            });
        }

        // Pooled flying fiery debris chunks (single InstancedMesh draw call)
        this.debrisCapacity = isMobile ? 80 : 160;
        this.debrisCursor = 0;
        this.debrisActiveCount = 0;

        this.debrisGeo = new THREE.DodecahedronGeometry(0.28, 0);
        this.debrisMat = new THREE.MeshStandardMaterial({
            color: 0xffffff,
            emissive: 0xff4400,
            emissiveIntensity: 0.85,
            roughness: 0.5,
            metalness: 0.35
        });
        this.debrisMesh = new THREE.InstancedMesh(this.debrisGeo, this.debrisMat, this.debrisCapacity);
        this.debrisMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this.debrisMesh.frustumCulled = false;

        this.debrisActive = new Uint8Array(this.debrisCapacity);
        this.debrisX = new Float32Array(this.debrisCapacity);
        this.debrisY = new Float32Array(this.debrisCapacity);
        this.debrisZ = new Float32Array(this.debrisCapacity);
        this.debrisVX = new Float32Array(this.debrisCapacity);
        this.debrisVY = new Float32Array(this.debrisCapacity);
        this.debrisVZ = new Float32Array(this.debrisCapacity);
        this.debrisRX = new Float32Array(this.debrisCapacity);
        this.debrisRY = new Float32Array(this.debrisCapacity);
        this.debrisRZ = new Float32Array(this.debrisCapacity);
        this.debrisVRX = new Float32Array(this.debrisCapacity);
        this.debrisVRY = new Float32Array(this.debrisCapacity);
        this.debrisScale = new Float32Array(this.debrisCapacity);
        this.debrisLife = new Float32Array(this.debrisCapacity);
        this.debrisMaxLife = new Float32Array(this.debrisCapacity);

        _dummy.position.set(0, -9999, 0);
        _dummy.scale.copy(_zeroScale);
        _dummy.updateMatrix();
        for (let i = 0; i < this.debrisCapacity; i++) {
            this.debrisMesh.setMatrixAt(i, _dummy.matrix);
            _color.setHex(i % 3 === 0 ? 0xffaa22 : (i % 3 === 1 ? 0xff4411 : 0x332824));
            this.debrisMesh.setColorAt(i, _color);
        }
        this.debrisMesh.instanceMatrix.needsUpdate = true;
        if (this.debrisMesh.instanceColor) {
            this.debrisMesh.instanceColor.needsUpdate = true;
        }
        this.scene.add(this.debrisMesh);
    }

    /**
     * Compile all VFX shaders & pipelines once at startup so the first explosion,
     * spark burst, debris chunk, or EMP shockwave causes ZERO frame stalls.
     */
    prewarm(renderer, camera) {
        if (!renderer || !camera) return;

        camera.getWorldDirection(_prewarmDir);
        _prewarmPos.copy(camera.position).addScaledVector(_prewarmDir, 12);

        // Temporarily enable 1 slot of each VFX pool at tiny scale in front of camera
        const ex = this.explosions[0];
        if (ex) {
            ex.coreMesh.position.copy(_prewarmPos);
            ex.coreMesh.scale.setScalar(0.001);
            ex.coreMat.opacity = 0.01;
            ex.coreMesh.visible = true;

            ex.fireMesh.position.copy(_prewarmPos);
            ex.fireMesh.scale.setScalar(0.001);
            ex.fireMat.opacity = 0.01;
            ex.fireMesh.visible = true;

            ex.ringMesh.position.copy(_prewarmPos);
            ex.ringMesh.scale.setScalar(0.001);
            ex.ringMat.opacity = 0.01;
            ex.ringMesh.visible = true;
        }

        const emp = this.empWaves[0];
        if (emp) {
            emp.outerRingMesh.position.copy(_prewarmPos);
            emp.outerRingMesh.scale.setScalar(0.001);
            emp.outerRingMat.opacity = 0.01;
            emp.outerRingMesh.visible = true;

            emp.innerRingMesh.position.copy(_prewarmPos);
            emp.innerRingMesh.scale.setScalar(0.001);
            emp.innerRingMat.opacity = 0.01;
            emp.innerRingMesh.visible = true;

            emp.domeMesh.position.copy(_prewarmPos);
            emp.domeMesh.scale.setScalar(0.001);
            emp.domeMat.opacity = 0.01;
            emp.domeMesh.visible = true;
        }

        // 1 tiny debris instance
        _dummy.position.copy(_prewarmPos);
        _dummy.scale.setScalar(0.001);
        _dummy.updateMatrix();
        this.debrisMesh.setMatrixAt(0, _dummy.matrix);
        this.debrisMesh.instanceMatrix.needsUpdate = true;

        // 1 tiny particle in each Points layer
        this.glowLayer.spawn(_prewarmPos.x, _prewarmPos.y, _prewarmPos.z, 0, 0, 0, 1, 1, 1, 0.01, 0.01, 0.01, 0.05, 0, 0);
        this.glowLayer.posAttr.needsUpdate = true;
        this.glowLayer.colAttr.needsUpdate = true;
        this.glowLayer.sizeAttr.needsUpdate = true;
        this.glowLayer.alphaAttr.needsUpdate = true;

        this.smokeLayer.spawn(_prewarmPos.x, _prewarmPos.y, _prewarmPos.z, 0, 0, 0, 1, 1, 1, 0.01, 0.01, 0.01, 0.05, 0, 0);
        this.smokeLayer.posAttr.needsUpdate = true;
        this.smokeLayer.colAttr.needsUpdate = true;
        this.smokeLayer.sizeAttr.needsUpdate = true;
        this.smokeLayer.alphaAttr.needsUpdate = true;

        // Compile all shaders in the scene with PointLights active in shader graph
        renderer.compile(this.scene, camera);

        // Reset all temporary prewarm slots cleanly to idle
        if (ex) {
            ex.coreMesh.visible = false;
            ex.coreMat.opacity = 0;
            ex.fireMesh.visible = false;
            ex.fireMat.opacity = 0;
            ex.ringMesh.visible = false;
            ex.ringMat.opacity = 0;
        }
        if (emp) {
            emp.outerRingMesh.visible = false;
            emp.outerRingMat.opacity = 0;
            emp.innerRingMesh.visible = false;
            emp.innerRingMat.opacity = 0;
            emp.domeMesh.visible = false;
            emp.domeMat.opacity = 0;
        }

        _dummy.position.set(0, -9999, 0);
        _dummy.scale.copy(_zeroScale);
        _dummy.updateMatrix();
        this.debrisMesh.setMatrixAt(0, _dummy.matrix);
        this.debrisMesh.instanceMatrix.needsUpdate = true;

        this.glowLayer.resetAll();
        this.smokeLayer.resetAll();
    }

    spawnEmpWave(pos, maxRadius = 42) {
        if (!pos) return;
        const px = pos.x;
        const py = Math.max(0.25, pos.y || 0.25);
        const pz = pos.z;

        const slot = this.empWaves[this.empCursor];
        this.empCursor = (this.empCursor + 1) % this.empWaves.length;

        slot.active = true;
        slot.age = 0;
        slot.duration = 0.68;
        slot.maxRadius = Math.max(12, maxRadius);

        slot.outerRingMesh.position.set(px, 0.32, pz);
        slot.outerRingMesh.scale.setScalar(1.2);
        slot.outerRingMat.opacity = 1.0;
        slot.outerRingMesh.visible = true;

        slot.innerRingMesh.position.set(px, 0.48, pz);
        slot.innerRingMesh.scale.setScalar(0.8);
        slot.innerRingMat.opacity = 0.92;
        slot.innerRingMesh.visible = true;

        slot.domeMesh.position.set(px, 0.05, pz);
        slot.domeMesh.scale.setScalar(1.0);
        slot.domeMat.opacity = 0.45;
        slot.domeMesh.visible = true;

        // Cyan flash light (never toggles visible)
        if (this.flashLights.length > 0) {
            const fl = this.flashLights[this.flashCursor];
            this.flashCursor = (this.flashCursor + 1) % this.flashLights.length;
            fl.active = true;
            fl.age = 0;
            fl.duration = 0.38;
            fl.peakIntensity = 26;
            fl.light.color.setHex(0x00e5ff);
            fl.light.position.set(px, py + 2.5, pz);
            fl.light.intensity = fl.peakIntensity;
        }

        // Electric cyan radial spark ring
        const sparkCount = isMobile ? 22 : 44;
        for (let i = 0; i < sparkCount; i++) {
            const theta = (i / sparkCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.12;
            const spd = 22 + Math.random() * 24;
            const vx = Math.cos(theta) * spd;
            const vy = 2 + Math.random() * 6;
            const vz = Math.sin(theta) * spd;

            const hot = Math.random() > 0.45;
            this.glowLayer.spawn(
                px + Math.cos(theta) * 1.5,
                py + 0.5 + Math.random() * 0.6,
                pz + Math.sin(theta) * 1.5,
                vx, vy, vz,
                hot ? 0.65 : 0.0,
                hot ? 0.98 : 0.92,
                1.0,
                1.4 + Math.random() * 1.0,
                0.2,
                1.0,
                0.35 + Math.random() * 0.35,
                -8,
                1.8
            );
        }
    }

    spawnExplosion(pos, scale = 1) {
        if (!pos) return;
        const s = Math.max(0.3, scale);
        const px = pos.x;
        const py = Math.max(0.5, pos.y);
        const pz = pos.z;

        // 1. Pooled fireball + core flash + ground shockwave ring
        const slot = this.explosions[this.explosionCursor];
        this.explosionCursor = (this.explosionCursor + 1) % this.explosions.length;

        slot.active = true;
        slot.age = 0;
        slot.duration = 0.58 + Math.min(0.35, s * 0.14);
        slot.scale = s;

        slot.coreMesh.position.set(px, py, pz);
        slot.coreMesh.scale.setScalar(0.5 * s);
        slot.coreMat.opacity = 1.0;
        slot.coreMesh.visible = true;

        slot.fireMesh.position.set(px, py, pz);
        slot.fireMesh.scale.setScalar(0.8 * s);
        slot.fireMat.color.setHex(0xff9922);
        slot.fireMat.opacity = 0.92;
        slot.fireMesh.visible = true;

        slot.ringMesh.position.set(px, 0.22, pz);
        slot.ringMesh.scale.setScalar(0.8 * s);
        slot.ringMat.opacity = 0.9;
        slot.ringMesh.visible = true;

        // 2. Pooled dynamic flash light (ALWAYS visible = true; only modulate intensity & color)
        if (this.flashLights.length > 0) {
            const fl = this.flashLights[this.flashCursor];
            this.flashCursor = (this.flashCursor + 1) % this.flashLights.length;
            fl.active = true;
            fl.age = 0;
            fl.duration = 0.28;
            fl.peakIntensity = 18 * s;
            fl.light.color.setHex(0xff8822);
            fl.light.position.set(px, py + 1.5, pz);
            fl.light.intensity = fl.peakIntensity;
        }

        // 3. Flying fiery debris chunks (InstancedMesh)
        const debrisCount = Math.round((isMobile ? 8 : 16) * Math.min(1.5, s));
        for (let i = 0; i < debrisCount; i++) {
            const idx = this.debrisCursor;
            this.debrisCursor = (this.debrisCursor + 1) % this.debrisCapacity;

            if (!this.debrisActive[idx]) {
                this.debrisActive[idx] = 1;
                this.debrisActiveCount++;
            }

            const theta = Math.random() * Math.PI * 2;
            const speed = (10 + Math.random() * 22) * Math.sqrt(s);

            this.debrisX[idx] = px + (Math.random() - 0.5) * 1.4 * s;
            this.debrisY[idx] = py + Math.random() * 1.0 * s;
            this.debrisZ[idx] = pz + (Math.random() - 0.5) * 1.4 * s;

            this.debrisVX[idx] = Math.cos(theta) * speed;
            this.debrisVY[idx] = (8 + Math.random() * 16) * Math.sqrt(s);
            this.debrisVZ[idx] = Math.sin(theta) * speed;

            this.debrisRX[idx] = Math.random() * Math.PI * 2;
            this.debrisRY[idx] = Math.random() * Math.PI * 2;
            this.debrisRZ[idx] = Math.random() * Math.PI * 2;
            this.debrisVRX[idx] = (Math.random() - 0.5) * 14;
            this.debrisVRY[idx] = (Math.random() - 0.5) * 14;

            this.debrisScale[idx] = (0.65 + Math.random() * 1.15) * Math.min(1.4, s);
            this.debrisLife[idx] = 0;
            this.debrisMaxLife[idx] = 0.75 + Math.random() * 0.7;
        }

        // 4. Fiery ember burst (glow layer)
        const emberCount = Math.round((isMobile ? 16 : 32) * Math.min(1.5, s));
        for (let i = 0; i < emberCount; i++) {
            const theta = Math.random() * Math.PI * 2;
            const elev = (Math.random() - 0.15) * Math.PI * 0.5;
            const spd = (12 + Math.random() * 26) * Math.sqrt(s);
            const vx = Math.cos(theta) * Math.cos(elev) * spd;
            const vy = Math.abs(Math.sin(elev)) * spd + 4;
            const vz = Math.sin(theta) * Math.cos(elev) * spd;

            const hot = Math.random();
            const r = 1.0;
            const g = hot > 0.5 ? 0.85 : 0.42;
            const b = hot > 0.75 ? 0.45 : 0.08;

            this.glowLayer.spawn(
                px + (Math.random() - 0.5) * s,
                py + Math.random() * 0.8 * s,
                pz + (Math.random() - 0.5) * s,
                vx, vy, vz,
                r, g, b,
                (1.1 + Math.random() * 1.4) * s,
                0.15,
                1.0,
                0.35 + Math.random() * 0.45,
                -22,
                1.6
            );
        }

        // 5. Billowing dark/warm smoke cloud (smoke layer)
        const smokeCount = Math.round((isMobile ? 6 : 12) * Math.min(1.5, s));
        for (let i = 0; i < smokeCount; i++) {
            const theta = Math.random() * Math.PI * 2;
            const rad = Math.random() * 2.2 * s;
            const spd = 2.5 + Math.random() * 5.5;
            const shade = 0.16 + Math.random() * 0.18;

            this.smokeLayer.spawn(
                px + Math.cos(theta) * rad,
                py + Math.random() * 1.2 * s,
                pz + Math.sin(theta) * rad,
                Math.cos(theta) * spd,
                3.5 + Math.random() * 5.0,
                Math.sin(theta) * spd,
                shade + 0.06, shade, shade,
                2.6 * s,
                7.2 * s,
                0.62,
                0.75 + Math.random() * 0.65,
                1.5,
                1.2
            );
        }
    }

    spawnSparks(pos, count = 12) {
        if (!pos) return;
        const n = isMobile ? Math.max(4, Math.ceil(count * 0.6)) : count;
        const px = pos.x;
        const py = pos.y;
        const pz = pos.z;

        for (let i = 0; i < n; i++) {
            const theta = Math.random() * Math.PI * 2;
            const spd = 8 + Math.random() * 18;
            const vx = Math.cos(theta) * spd;
            const vy = 4 + Math.random() * 11;
            const vz = Math.sin(theta) * spd;

            const bright = Math.random() > 0.4;
            this.glowLayer.spawn(
                px + (Math.random() - 0.5) * 0.4,
                py + (Math.random() - 0.5) * 0.4,
                pz + (Math.random() - 0.5) * 0.4,
                vx, vy, vz,
                1.0, bright ? 0.92 : 0.55, bright ? 0.55 : 0.12,
                0.75 + Math.random() * 0.55,
                0.1,
                1.0,
                0.22 + Math.random() * 0.28,
                -26,
                1.4
            );
        }
    }

    emitExhaust(pos, dir, colorHex = 0xff7722) {
        if (!pos) return;
        _color.setHex(colorHex);

        const dx = dir ? dir.x : 0;
        const dy = dir ? dir.y : 0;
        const dz = dir ? dir.z : 1;

        const spread = 1.8;
        const speed = 4.5 + Math.random() * 5.0;

        this.glowLayer.spawn(
            pos.x + (Math.random() - 0.5) * 0.22,
            pos.y + (Math.random() - 0.5) * 0.22,
            pos.z + (Math.random() - 0.5) * 0.22,
            dx * speed + (Math.random() - 0.5) * spread,
            dy * speed + (Math.random() - 0.5) * spread + 0.6,
            dz * speed + (Math.random() - 0.5) * spread,
            _color.r, _color.g, _color.b,
            0.95 + Math.random() * 0.55,
            2.1,
            0.9,
            0.18 + Math.random() * 0.16,
            1.2,
            3.2
        );
    }

    emitDriftSmoke(pos) {
        if (!pos) return;
        const shade = 0.72 + Math.random() * 0.18;

        this.smokeLayer.spawn(
            pos.x + (Math.random() - 0.5) * 0.5,
            Math.max(0.2, pos.y + 0.15),
            pos.z + (Math.random() - 0.5) * 0.5,
            (Math.random() - 0.5) * 2.2,
            1.4 + Math.random() * 1.8,
            (Math.random() - 0.5) * 2.2,
            shade, shade, shade + 0.04,
            1.1 + Math.random() * 0.5,
            3.8 + Math.random() * 1.4,
            0.42,
            0.48 + Math.random() * 0.35,
            0.8,
            1.8
        );
    }

    update(delta) {
        const dt = Math.min(delta || 0, 0.1);
        if (dt <= 0) return;

        // 1. Update explosion fireballs & shockwaves
        for (let i = 0; i < this.explosions.length; i++) {
            const ex = this.explosions[i];
            if (!ex.active) continue;

            ex.age += dt;
            const t = ex.age / ex.duration;
            if (t >= 1) {
                ex.active = false;
                ex.coreMesh.visible = false;
                ex.fireMesh.visible = false;
                ex.ringMesh.visible = false;
                continue;
            }

            const s = ex.scale;
            // Core flash expands fast and fades quickly
            const coreT = Math.min(1, t * 2.6);
            const coreScale = (0.6 + coreT * 4.2) * s;
            ex.coreMesh.scale.setScalar(coreScale);
            ex.coreMat.opacity = Math.max(0, (1 - coreT) * (1 - coreT));
            ex.coreMesh.visible = ex.coreMat.opacity > 0.01;

            // Outer fireball expands with ease-out and cools from orange to crimson
            const easeOut = 1 - (1 - t) * (1 - t);
            const fireScale = (0.9 + easeOut * 6.8) * s;
            ex.fireMesh.scale.setScalar(fireScale);
            ex.fireMesh.position.y += dt * 1.8 * s;
            ex.fireMat.opacity = Math.max(0, (1 - t) * 0.9);
            ex.fireMat.color.setRGB(1.0, Math.max(0.12, 0.65 * (1 - t)), Math.max(0.02, 0.18 * (1 - t * 1.5)));

            // Shockwave ring expands swiftly along ground
            const ringScale = (1.0 + easeOut * 14.5) * s;
            ex.ringMesh.scale.setScalar(ringScale);
            ex.ringMat.opacity = Math.max(0, (1 - t) * (1 - t) * 0.85);
        }

        // 1b. Update huge cyan EMP shockwaves
        for (let i = 0; i < this.empWaves.length; i++) {
            const emp = this.empWaves[i];
            if (!emp.active) continue;

            emp.age += dt;
            const t = emp.age / emp.duration;
            if (t >= 1) {
                emp.active = false;
                emp.outerRingMesh.visible = false;
                emp.innerRingMesh.visible = false;
                emp.domeMesh.visible = false;
                continue;
            }

            const easeOut = 1 - Math.pow(1 - t, 3);
            const outerR = 1.2 + easeOut * emp.maxRadius;
            emp.outerRingMesh.scale.setScalar(outerR);
            emp.outerRingMat.opacity = Math.max(0, (1 - t) * (1 - t) * 0.95);

            const innerR = 0.8 + easeOut * (emp.maxRadius * 0.72);
            emp.innerRingMesh.scale.setScalar(innerR);
            emp.innerRingMat.opacity = Math.max(0, (1 - t) * 0.7);

            const domeR = 1.0 + easeOut * (emp.maxRadius * 0.55);
            emp.domeMesh.scale.set(domeR, domeR * 0.35, domeR);
            emp.domeMat.opacity = Math.max(0, (1 - t) * (1 - t) * 0.32);
        }

        // 2. Update pooled flash lights (keep visible = true forever; zero intensity when done)
        for (let i = 0; i < this.flashLights.length; i++) {
            const fl = this.flashLights[i];
            if (!fl.active) continue;
            fl.age += dt;
            const t = fl.age / fl.duration;
            if (t >= 1) {
                fl.active = false;
                fl.light.intensity = 0;
                fl.light.position.set(0, -500, 0);
            } else {
                const inv = 1 - t;
                fl.light.intensity = fl.peakIntensity * inv * inv;
            }
        }

        // 3. Update flying fiery debris InstancedMesh
        if (this.debrisActiveCount > 0) {
            for (let i = 0; i < this.debrisCapacity; i++) {
                if (!this.debrisActive[i]) continue;

                const nl = this.debrisLife[i] + dt;
                if (nl >= this.debrisMaxLife[i]) {
                    this.debrisActive[i] = 0;
                    this.debrisActiveCount--;
                    _dummy.position.set(0, -9999, 0);
                    _dummy.scale.copy(_zeroScale);
                    _dummy.updateMatrix();
                    this.debrisMesh.setMatrixAt(i, _dummy.matrix);
                    continue;
                }

                this.debrisLife[i] = nl;
                const t = nl / this.debrisMaxLife[i];

                this.debrisVY[i] -= 28 * dt;
                this.debrisX[i] += this.debrisVX[i] * dt;
                let y = this.debrisY[i] + this.debrisVY[i] * dt;
                this.debrisZ[i] += this.debrisVZ[i] * dt;

                if (y < 0.22) {
                    y = 0.22;
                    this.debrisVY[i] *= -0.45;
                    this.debrisVX[i] *= 0.72;
                    this.debrisVZ[i] *= 0.72;
                }
                this.debrisY[i] = y;

                this.debrisRX[i] += this.debrisVRX[i] * dt;
                this.debrisRY[i] += this.debrisVRY[i] * dt;

                const curScale = this.debrisScale[i] * Math.max(0.01, 1 - t * t);
                _dummy.position.set(this.debrisX[i], y, this.debrisZ[i]);
                _dummy.rotation.set(this.debrisRX[i], this.debrisRY[i], this.debrisRZ[i]);
                _dummy.scale.setScalar(curScale);
                _dummy.updateMatrix();
                this.debrisMesh.setMatrixAt(i, _dummy.matrix);
            }
            this.debrisMesh.instanceMatrix.needsUpdate = true;
        }

        // 4. Update particle layers
        this.glowLayer.update(dt);
        this.smokeLayer.update(dt);
    }

    dispose() {
        this.glowLayer.dispose();
        this.smokeLayer.dispose();

        this.glowTexture.dispose();
        this.smokeTexture.dispose();

        this.fireballGeo.dispose();
        this.coreGeo.dispose();
        this.ringGeo.dispose();
        this.empRingGeo.dispose();
        this.empDomeGeo.dispose();

        for (const ex of this.explosions) {
            this.scene.remove(ex.coreMesh);
            this.scene.remove(ex.fireMesh);
            this.scene.remove(ex.ringMesh);
            ex.coreMat.dispose();
            ex.fireMat.dispose();
            ex.ringMat.dispose();
        }

        for (const emp of this.empWaves) {
            this.scene.remove(emp.outerRingMesh);
            this.scene.remove(emp.innerRingMesh);
            this.scene.remove(emp.domeMesh);
            emp.outerRingMat.dispose();
            emp.innerRingMat.dispose();
            emp.domeMat.dispose();
        }

        for (const fl of this.flashLights) {
            this.scene.remove(fl.light);
        }

        this.scene.remove(this.debrisMesh);
        this.debrisGeo.dispose();
        this.debrisMat.dispose();
    }
}
