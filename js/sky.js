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

        // Instant t=0ms boot: vibrant procedural sky + lightweight env map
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

    _initProceduralSky() {
        const canvas = document.createElement('canvas');
        canvas.width = 512;
        canvas.height = 256;
        const ctx = canvas.getContext('2d');

        // Crisp Forza-style sunlit coastal/arena sky gradient
        const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
        grad.addColorStop(0.0, '#102447');   // Deep zenith blue
        grad.addColorStop(0.28, '#2b558c');  // Mid sky
        grad.addColorStop(0.45, '#689cd2');  // Lower sky
        grad.addColorStop(0.495, '#d8ecff'); // Horizon haze
        grad.addColorStop(0.51, '#3b4a62');  // Horizon reflection
        grad.addColorStop(0.62, '#1d2636');  // Ground hemisphere
        grad.addColorStop(1.0, '#0d1118');   // Nadir
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        // Bright sun glow on the horizon-right
        const sunX = canvas.width * 0.6;
        const sunY = canvas.height * 0.36;
        const sunGlow = ctx.createRadialGradient(sunX, sunY, 2, sunX, sunY, 90);
        sunGlow.addColorStop(0.0, 'rgba(255, 252, 240, 1.0)');
        sunGlow.addColorStop(0.15, 'rgba(255, 236, 195, 0.85)');
        sunGlow.addColorStop(0.45, 'rgba(180, 215, 255, 0.25)');
        sunGlow.addColorStop(1.0, 'rgba(180, 215, 255, 0.0)');
        ctx.fillStyle = sunGlow;
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        // Subtle horizon flare band
        const horizonGlow = ctx.createRadialGradient(sunX, canvas.height * 0.5, 4, sunX, canvas.height * 0.5, 140);
        horizonGlow.addColorStop(0.0, 'rgba(255, 248, 225, 0.75)');
        horizonGlow.addColorStop(0.5, 'rgba(160, 205, 255, 0.2)');
        horizonGlow.addColorStop(1.0, 'rgba(160, 205, 255, 0.0)');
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

        // 2. Load 512x256 Radiance HDR for crisp PBR reflections (~278 KB)
        const rgbeLoader = new RGBELoader();
        rgbeLoader.load(
            'textures/sky_env.hdr',
            (hdrTex) => {
                hdrTex.mapping = THREE.EquirectangularReflectionMapping;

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
        // Environment lighting is driven by the equirectangular HDR sky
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
