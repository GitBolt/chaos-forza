// Legacy shim: exhaust & explosion particles are now handled by the pooled,
// zero-GC VFXManager in ./vfx.js. Kept for backwards compatibility if imported.
export { VFXManager } from './vfx.js';

export class RocketParticles {
    constructor(scene, vfx = null) {
        this.scene = scene;
        this.vfx = vfx;
    }

    emitParticles(position, direction, count = 3, colorHex = 0xff7722) {
        if (!this.vfx || !position) return;
        const n = Math.min(count, 6);
        for (let i = 0; i < n; i++) {
            this.vfx.emitExhaust(position, direction, colorHex);
        }
    }

    update() {
        // Driven centrally by VFXManager.update(delta)
    }

    dispose() {}
}
