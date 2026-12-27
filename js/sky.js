import * as THREE from 'three';
import { RGBELoader } from 'https://unpkg.com/three@0.154.0/examples/jsm/loaders/RGBELoader.js';

export class SkyDome {
    constructor(scene, renderer = null) {
        this.scene = scene;
        this.renderer = renderer;
        this.envMap = null;
        this.sun = new THREE.Vector3(0.35, 0.42, -0.84).normalize();
        this._pmremGenerator = null;
        this._proceduralBgTex = null;
        this._proceduralEnvTarget = null;
        this._envTarget = null;

        // Tasteful environment intensity for Three.js r163+ (r154 is balanced directly in HDR pixel data)
        if ('environmentIntensity' in this.scene) {
            this.scene.environmentIntensity = 0.9;
        }

        // Instant t=0ms boot: balanced procedural sky + smooth env map
        this._initProceduralSky();

        // Asynchronously stream compressed WebP skybox + 512x256 HDR reflections
        this._loadUpgradedAssets();
    }

    _getPMREMGenerator() {
        if (!this.renderer) return null;
        if (!this._pmremGenerator) {
            this._pmremGenerator = new THREE.PMREMGenerator(this.renderer);
            this._pmremGenerator.compileEquirectangularShader();
        }
        return this._pmremGenerator;
    }

    /**
     * Soft-compress extreme HDR sun spikes (e.g. >50,000 luminance in raw sky_env.hdr)
     * and lift deep nadir shadows slightly so PMREM reflections on metallic/clearcoat
     * car paint are silky, natural, and free of blown-out white blotches or dark bands.
     */
    _balanceHdrEnvironment(hdrTex) {
        const img = hdrTex && hdrTex.image;
        const data = img && img.data;
        if (!data || !img.width || !img.height) return;

        const w = img.width;
        const h = img.height;
        const knee = 2.2;
        const shoulder = 5.8; // Smoothly asymptotes peak sun luminance below ~8.0
        const exposure = 0.78;

        for (let y = 0; y < h; y++) {
            // Smooth ground-bounce ramp across lower hemisphere to prevent dark flank bands
            const v = y / (h - 1);
            const groundBlend = v > 0.46 ? Math.min(1, (v - 0.46) / 0.18) : 0;
            const bounceR = groundBlend * 0.085;
            const bounceG = groundBlend * 0.095;
            const bounceB = groundBlend * 0.115;

            const rowOffset = y * w * 4;
            for (let x = 0; x < w; x++) {
                const idx = rowOffset + x * 4;
                let r = data[idx];
                let g = data[idx + 1];
                let b = data[idx + 2];

                if (!Number.isFinite(r) || r < 0) r = 0;
                if (!Number.isFinite(g) || g < 0) g = 0;
                if (!Number.isFinite(b) || b < 0) b = 0;

                const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                if (lum > knee) {
                    const excess = lum - knee;
                    const compressed = knee + (shoulder * excess) / (shoulder + excess);
                    const scale = compressed / lum;
                    r *= scale;
                    g *= scale;
                    b *= scale;
                }

                data[idx] = r * exposure + bounceR;
                data[idx + 1] = g * exposure + bounceG;
                data[idx + 2] = b * exposure + bounceB;
            }
        }

        hdrTex.needsUpdate = true;
    }

    _initProceduralSky() {
        const canvas = document.createElement('canvas');
        canvas.width = 512;
        canvas.height = 256;
        const ctx = canvas.getContext('2d');

        // Smooth sunlit coastal/arena sky gradient with soft ground bounce (no harsh dark horizon band)
        const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
        grad.addColorStop(0.0, '#162d54');   // Deep zenith blue
        grad.addColorStop(0.28, '#325f96');  // Mid sky
        grad.addColorStop(0.45, '#72a4d6');  // Lower sky
        grad.addColorStop(0.495, '#cfe3f8'); // Soft horizon haze
        grad.addColorStop(0.53, '#586a82');  // Soft horizon reflection
        grad.addColorStop(0.68, '#313c4f');  // Balanced asphalt ground bounce
        grad.addColorStop(1.0, '#1c2330');   // Soft nadir
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        // Soft warm sun lobe (avoids clipped white blotches on clearcoat)
        const sunX = canvas.width * 0.6;
        const sunY = canvas.height * 0.36;
        const sunGlow = ctx.createRadialGradient(sunX, sunY, 4, sunX, sunY, 96);
        sunGlow.addColorStop(0.0, 'rgba(255, 248, 232, 0.88)');
        sunGlow.addColorStop(0.2, 'rgba(255, 232, 192, 0.65)');
        sunGlow.addColorStop(0.5, 'rgba(185, 215, 250, 0.22)');
        sunGlow.addColorStop(1.0, 'rgba(185, 215, 250, 0.0)');
        ctx.fillStyle = sunGlow;
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        // Subtle horizon warmth
        const horizonGlow = ctx.createRadialGradient(sunX, canvas.height * 0.5, 6, sunX, canvas.height * 0.5, 145);
        horizonGlow.addColorStop(0.0, 'rgba(255, 244, 220, 0.55)');
        horizonGlow.addColorStop(0.5, 'rgba(165, 205, 248, 0.18)');
        horizonGlow.addColorStop(1.0, 'rgba(165, 205, 248, 0.0)');
        ctx.fillStyle = horizonGlow;
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const procTex = new THREE.CanvasTexture(canvas);
        procTex.mapping = THREE.EquirectangularReflectionMapping;
        if ('colorSpace' in procTex && THREE.SRGBColorSpace) {
            procTex.colorSpace = THREE.SRGBColorSpace;
        }
        procTex.needsUpdate = true;
        this._proceduralBgTex = procTex;

        // Apply immediately for frame-1 rendering
        this.scene.background = procTex;

        const pmrem = this._getPMREMGenerator();
        if (pmrem) {
            this._proceduralEnvTarget = pmrem.fromEquirectangular(procTex);
            this.envMap = this._proceduralEnvTarget.texture;
            this.scene.environment = this.envMap;
        } else {
            this.envMap = procTex;
            this.scene.environment = procTex;
        }
    }

    _loadUpgradedAssets() {
        // 1. Load tone-mapped 2048x1024 WebP skybox (~18 KB)
        const texLoader = new THREE.TextureLoader();
        texLoader.load(
            'textures/sky.webp',
            (skyTex) => {
                skyTex.mapping = THREE.EquirectangularReflectionMapping;
                if ('colorSpace' in skyTex && THREE.SRGBColorSpace) {
                    skyTex.colorSpace = THREE.SRGBColorSpace;
                }
                skyTex.minFilter = THREE.LinearFilter;
                skyTex.magFilter = THREE.LinearFilter;
                skyTex.generateMipmaps = false;
                skyTex.needsUpdate = true;

                this.scene.background = skyTex;

                if (this._proceduralBgTex && this.scene.environment !== this._proceduralBgTex) {
                    this._proceduralBgTex.dispose();
                    this._proceduralBgTex = null;
                }
            },
            undefined,
            () => {
                // Keep procedural sky silently if texture fails to load
            }
        );

        // 2. Load 512x256 Radiance HDR in FloatType so we can soft-clamp extreme sun spikes before PMREM
        const rgbeLoader = new RGBELoader();
        rgbeLoader.setDataType(THREE.FloatType);
        rgbeLoader.load(
            'textures/sky_env.hdr',
            (hdrTex) => {
                hdrTex.mapping = THREE.EquirectangularReflectionMapping;
                this._balanceHdrEnvironment(hdrTex);

                const pmrem = this._getPMREMGenerator();
                if (pmrem) {
                    const envRT = pmrem.fromEquirectangular(hdrTex);
                    hdrTex.dispose();

                    if (this._proceduralEnvTarget) {
                        this._proceduralEnvTarget.dispose();
                        this._proceduralEnvTarget = null;
                    }
                    if (this._envTarget) {
                        this._envTarget.dispose();
                    }
                    this._envTarget = envRT;
                    this.envMap = envRT.texture;
                } else {
                    this.envMap = hdrTex;
                }

                this.scene.environment = this.envMap;

                if (this._proceduralBgTex && this.scene.background !== this._proceduralBgTex) {
                    this._proceduralBgTex.dispose();
                    this._proceduralBgTex = null;
                }
            },
            undefined,
            () => {
                // Keep procedural environment silently if HDR fails to load
            }
        );
    }

    // Kept for backward compatibility
    updateSunPosition(_timeOfDay) {
        // Environment lighting is driven by the balanced equirectangular HDR sky
    }

    dispose() {
        if (this._proceduralBgTex) {
            this._proceduralBgTex.dispose();
            this._proceduralBgTex = null;
        }
        if (this._proceduralEnvTarget) {
            this._proceduralEnvTarget.dispose();
            this._proceduralEnvTarget = null;
        }
        if (this._envTarget) {
            this._envTarget.dispose();
            this._envTarget = null;
        }
        if (this._pmremGenerator) {
            this._pmremGenerator.dispose();
            this._pmremGenerator = null;
        }
    }
}
