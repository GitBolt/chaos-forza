import * as THREE from 'three';

const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
const isLowEndMobile = isMobile && (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4);

const PADS_PER_SEGMENT = 4; // 2 jump pads + 2 boost pads per pooled highway segment

export class Road {
    constructor(scene) {
        this.scene = scene;
        this.segments = [];
        this.roadLength = 100;
        this.roadWidth = 22;
        this.totalSegments = 5;

        // Circular arena boundary properties
        this.boundaryRadius = 1000;
        this.boundaryHeight = 25;
        this.visibleDistance = 1200;

        this.boundaryWall = null;
        this.boundaryEdge = null;
        this.pillarInstances = null;
        this.boundaryLights = [];

        // Arena-wide jump pads, boost pads, mega ramps, speed rings & power-ups
        this.terrainBumps = [];
        this.megaRamps = [];
        this.speedRings = [];
        this.powerUps = [];
        this._animTime = 0;

        // Reusable scratch objects to guarantee ZERO per-frame allocations
        this._bumpNormal = new THREE.Vector3(0, 1, 0);
        this._bumpResult = { height: 0, normal: this._bumpNormal, isBoostPad: false, isMegaRamp: false };
        this._pickupPos = new THREE.Vector3();
        this._pickupResult = { type: 'nitro', pos: this._pickupPos };
        this._padDummy = new THREE.Object3D();

        this._createProceduralTextures();
        this._createMaterials();
        this._createSharedGeometries();
        this._createRoadSegments();
        this._createCircularBoundary();
        this._createArenaPads();
        this._createMegaRamps();
        this._createSpeedRings();
        this._createPowerUps();
    }

    // Crisp procedural canvas asphalt diffuse, normal, and roughness maps (zero network requests)
    _createProceduralTextures() {
        const size = isLowEndMobile ? 256 : 512;
        const heightSize = 256;

        // Deterministic fast hash for grain
        const heightField = new Float32Array(heightSize * heightSize);
        let seed = 1337;
        const rand = () => {
            seed = (seed * 16807) % 2147483647;
            return (seed - 1) / 2147483646;
        };

        for (let i = 0; i < heightField.length; i++) {
            heightField[i] = rand();
        }

        // 1. Asphalt Diffuse Canvas
        const diffCanvas = document.createElement('canvas');
        diffCanvas.width = size;
        diffCanvas.height = size;
        const dctx = diffCanvas.getContext('2d');

        dctx.fillStyle = '#26282e';
        dctx.fillRect(0, 0, size, size);

        // Subtle darker tire-wear tracks along the lane
        const trackGrad = dctx.createLinearGradient(0, 0, size, 0);
        trackGrad.addColorStop(0.0, 'rgba(12,14,18,0.18)');
        trackGrad.addColorStop(0.22, 'rgba(8,10,14,0.32)');
        trackGrad.addColorStop(0.35, 'rgba(40,44,52,0.08)');
        trackGrad.addColorStop(0.5, 'rgba(30,34,40,0.12)');
        trackGrad.addColorStop(0.65, 'rgba(40,44,52,0.08)');
        trackGrad.addColorStop(0.78, 'rgba(8,10,14,0.32)');
        trackGrad.addColorStop(1.0, 'rgba(12,14,18,0.18)');
        dctx.fillStyle = trackGrad;
        dctx.fillRect(0, 0, size, size);

        // Asphalt aggregate speckle
        const imgData = dctx.getImageData(0, 0, size, size);
        const data = imgData.data;
        const scale = heightSize / size;
        for (let y = 0; y < size; y++) {
            const hy = Math.floor(y * scale) % heightSize;
            for (let x = 0; x < size; x++) {
                const hx = Math.floor(x * scale) % heightSize;
                const n = heightField[hy * heightSize + hx];
                const fine = rand();
                const delta = (n * 0.6 + fine * 0.4 - 0.5) * 34;
                const idx = (y * size + x) * 4;
                data[idx] = Math.max(0, Math.min(255, data[idx] + delta));
                data[idx + 1] = Math.max(0, Math.min(255, data[idx + 1] + delta));
                data[idx + 2] = Math.max(0, Math.min(255, data[idx + 2] + delta + 1));
            }
        }
        dctx.putImageData(imgData, 0, 0);

        // Subtle tar seams
        dctx.strokeStyle = 'rgba(14, 15, 19, 0.35)';
        dctx.lineWidth = 2;
        for (let s = 0; s < 3; s++) {
            dctx.beginPath();
            const y0 = Math.floor((s + 0.5) * (size / 3));
            dctx.moveTo(0, y0);
            dctx.bezierCurveTo(size * 0.33, y0 + (s - 1) * 8, size * 0.66, y0 - (s - 1) * 6, size, y0);
            dctx.stroke();
        }

        this.diffuseMap = new THREE.CanvasTexture(diffCanvas);
        this.diffuseMap.wrapS = THREE.RepeatWrapping;
        this.diffuseMap.wrapT = THREE.RepeatWrapping;
        this.diffuseMap.repeat.set(2, 10);
        if ('colorSpace' in this.diffuseMap && THREE.SRGBColorSpace) {
            this.diffuseMap.colorSpace = THREE.SRGBColorSpace;
        }
        this.diffuseMap.anisotropy = isLowEndMobile ? 1 : (isMobile ? 4 : 8);

        // Arena ground asphalt variant (tiled grid/tarmac feel)
        const groundCanvas = document.createElement('canvas');
        groundCanvas.width = size;
        groundCanvas.height = size;
        const gctx = groundCanvas.getContext('2d');
        gctx.drawImage(diffCanvas, 0, 0);
        // Subtle expansion joint grid for crisp speed perception across the arena
        gctx.strokeStyle = 'rgba(70, 82, 100, 0.16)';
        gctx.lineWidth = 2;
        gctx.strokeRect(1, 1, size - 2, size - 2);
        gctx.beginPath();
        gctx.moveTo(size * 0.5, 0);
        gctx.lineTo(size * 0.5, size);
        gctx.moveTo(0, size * 0.5);
        gctx.lineTo(size, size * 0.5);
        gctx.stroke();

        this.groundDiffuseMap = new THREE.CanvasTexture(groundCanvas);
        this.groundDiffuseMap.wrapS = THREE.RepeatWrapping;
        this.groundDiffuseMap.wrapT = THREE.RepeatWrapping;
        this.groundDiffuseMap.repeat.set(64, 64);
        if ('colorSpace' in this.groundDiffuseMap && THREE.SRGBColorSpace) {
            this.groundDiffuseMap.colorSpace = THREE.SRGBColorSpace;
        }
        this.groundDiffuseMap.anisotropy = isLowEndMobile ? 1 : (isMobile ? 4 : 8);

        // 2. Procedural Normal Map from heightField
        const normCanvas = document.createElement('canvas');
        normCanvas.width = heightSize;
        normCanvas.height = heightSize;
        const nctx = normCanvas.getContext('2d');
        const nImg = nctx.createImageData(heightSize, heightSize);
        const nd = nImg.data;
        const strength = 2.0;

        for (let y = 0; y < heightSize; y++) {
            const ym = (y - 1 + heightSize) % heightSize;
            const yp = (y + 1) % heightSize;
            for (let x = 0; x < heightSize; x++) {
                const xm = (x - 1 + heightSize) % heightSize;
                const xp = (x + 1) % heightSize;

                const dx = (heightField[y * heightSize + xp] - heightField[y * heightSize + xm]) * strength;
                const dy = (heightField[yp * heightSize + x] - heightField[ym * heightSize + x]) * strength;
                const dz = 1.0;
                const invLen = 1.0 / Math.sqrt(dx * dx + dy * dy + dz * dz);

                const idx = (y * heightSize + x) * 4;
                nd[idx] = Math.floor((-dx * invLen * 0.5 + 0.5) * 255);
                nd[idx + 1] = Math.floor((-dy * invLen * 0.5 + 0.5) * 255);
                nd[idx + 2] = Math.floor((dz * invLen * 0.5 + 0.5) * 255);
                nd[idx + 3] = 255;
            }
        }
        nctx.putImageData(nImg, 0, 0);

        this.normalMap = new THREE.CanvasTexture(normCanvas);
        this.normalMap.wrapS = THREE.RepeatWrapping;
        this.normalMap.wrapT = THREE.RepeatWrapping;
        this.normalMap.repeat.set(8, 32);
        this.normalMap.anisotropy = isLowEndMobile ? 1 : 4;

        // 3. Procedural Roughness Map
        const roughCanvas = document.createElement('canvas');
        roughCanvas.width = heightSize;
        roughCanvas.height = heightSize;
        const rctx = roughCanvas.getContext('2d');
        const rImg = rctx.createImageData(heightSize, heightSize);
        const rd = rImg.data;

        for (let y = 0; y < heightSize; y++) {
            const u = y / heightSize;
            for (let x = 0; x < heightSize; x++) {
                const v = x / heightSize;
                // Slightly smoother along wheel tracks for realistic specular sheen
                const trackFactor = Math.exp(-Math.pow((v - 0.25) * 7, 2)) + Math.exp(-Math.pow((v - 0.75) * 7, 2));
                const grain = heightField[y * heightSize + x];
                const roughVal = Math.max(85, Math.min(245, Math.floor((0.72 + grain * 0.2 - trackFactor * 0.16 + Math.sin(u * Math.PI * 2) * 0.02) * 255)));
                const idx = (y * heightSize + x) * 4;
                rd[idx] = roughVal;
                rd[idx + 1] = roughVal;
                rd[idx + 2] = roughVal;
                rd[idx + 3] = 255;
            }
        }
        rctx.putImageData(rImg, 0, 0);

        this.roughnessMap = new THREE.CanvasTexture(roughCanvas);
        this.roughnessMap.wrapS = THREE.RepeatWrapping;
        this.roughnessMap.wrapT = THREE.RepeatWrapping;
        this.roughnessMap.repeat.set(4, 16);

        // 4. Glowing Chevron Texture for Jump-Pads, Boost-Pads & Mega Ramps
        this.jumpPadTexture = this._createPadChevronTexture('#00e5ff', '#004b6b', '#a8f9ff');
        this.boostPadTexture = this._createPadChevronTexture('#ff9900', '#5c2200', '#fff0a6');
        this.megaRampTexture = this._createPadChevronTexture('#ff2a85', '#3b0722', '#ffe0f0');
    }

    _createPadChevronTexture(primary, bg, highlight) {
        const c = document.createElement('canvas');
        c.width = 256;
        c.height = 256;
        const ctx = c.getContext('2d');

        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, 256, 256);

        // Glowing border rails
        ctx.fillStyle = primary;
        ctx.fillRect(0, 0, 18, 256);
        ctx.fillRect(238, 0, 18, 256);

        // Three bold forward chevrons
        ctx.strokeStyle = highlight;
        ctx.lineWidth = 22;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (let i = 0; i < 3; i++) {
            const y = 72 + i * 72;
            ctx.beginPath();
            ctx.moveTo(46, y + 36);
            ctx.lineTo(128, y - 16);
            ctx.lineTo(210, y + 36);
            ctx.stroke();
        }

        const tex = new THREE.CanvasTexture(c);
        if ('colorSpace' in tex && THREE.SRGBColorSpace) {
            tex.colorSpace = THREE.SRGBColorSpace;
        }
        tex.anisotropy = isLowEndMobile ? 1 : 4;
        return tex;
    }

    _createMaterials() {
        this.roadMaterial = new THREE.MeshStandardMaterial({
            map: this.diffuseMap,
            normalMap: this.normalMap,
            normalScale: new THREE.Vector2(0.35, 0.35),
            roughnessMap: isLowEndMobile ? null : this.roughnessMap,
            roughness: 0.72,
            metalness: 0.14,
            envMapIntensity: isLowEndMobile ? 0.45 : 0.9,
            side: THREE.FrontSide
        });

        this.roadSurfaceMaterial = new THREE.MeshStandardMaterial({
            map: this.groundDiffuseMap,
            normalMap: isLowEndMobile ? null : this.normalMap,
            normalScale: new THREE.Vector2(0.18, 0.18),
            color: 0x3b3f47,
            roughness: 0.85,
            metalness: 0.08,
            envMapIntensity: isLowEndMobile ? 0.3 : 0.6,
            side: THREE.FrontSide
        });

        this.markingMaterial = new THREE.MeshStandardMaterial({
            color: 0xf4f7ff,
            emissive: 0x3a4a66,
            emissiveIntensity: 0.45,
            roughness: 0.35,
            metalness: 0.05,
            side: THREE.FrontSide
        });

        this.edgeLineMaterial = new THREE.MeshStandardMaterial({
            color: 0x00d4ff,
            emissive: 0x0099ff,
            emissiveIntensity: 0.65,
            roughness: 0.3,
            metalness: 0.2,
            side: THREE.FrontSide
        });

        this.jumpPadMaterial = new THREE.MeshStandardMaterial({
            map: this.jumpPadTexture,
            emissiveMap: this.jumpPadTexture,
            emissive: 0x00e5ff,
            emissiveIntensity: 1.35,
            roughness: 0.25,
            metalness: 0.4,
            side: THREE.FrontSide
        });

        this.boostPadMaterial = new THREE.MeshStandardMaterial({
            map: this.boostPadTexture,
            emissiveMap: this.boostPadTexture,
            emissive: 0xff8800,
            emissiveIntensity: 1.45,
            roughness: 0.25,
            metalness: 0.4,
            side: THREE.FrontSide
        });

        this.megaRampMaterial = new THREE.MeshStandardMaterial({
            map: this.megaRampTexture,
            emissiveMap: this.megaRampTexture,
            emissive: 0xff2a85,
            emissiveIntensity: 1.15,
            roughness: 0.28,
            metalness: 0.35,
            side: THREE.FrontSide
        });

        this.speedRingOuterMaterial = new THREE.MeshStandardMaterial({
            color: 0x00e5ff,
            emissive: 0x00c8ff,
            emissiveIntensity: 1.6,
            roughness: 0.2,
            metalness: 0.6
        });

        this.speedRingInnerMaterial = new THREE.MeshBasicMaterial({
            color: 0xffe66d,
            transparent: true,
            opacity: 0.85,
            blending: THREE.AdditiveBlending,
            depthWrite: false
        });

        this.nitroOrbMaterial = new THREE.MeshStandardMaterial({
            color: 0x00f0ff,
            emissive: 0x00c8ff,
            emissiveIntensity: 1.8,
            roughness: 0.15,
            metalness: 0.4
        });

        this.overdriveCrateMaterial = new THREE.MeshStandardMaterial({
            color: 0xff5500,
            emissive: 0xff2a00,
            emissiveIntensity: 1.7,
            roughness: 0.22,
            metalness: 0.45
        });

        this.empOrbMaterial = new THREE.MeshStandardMaterial({
            color: 0xd06bff,
            emissive: 0xa200ff,
            emissiveIntensity: 1.8,
            roughness: 0.15,
            metalness: 0.4
        });

        this.powerUpHaloMaterial = new THREE.MeshBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.72,
            blending: THREE.AdditiveBlending,
            depthWrite: false
        });
    }

    _createSharedGeometries() {
        // Shared pooled geometries — created ONCE, never recreated on segment recycle
        this.sharedRoadGeo = new THREE.PlaneGeometry(this.roadWidth, this.roadLength, 1, 1);
        this.sharedCenterLineGeo = new THREE.PlaneGeometry(0.4, this.roadLength, 1, 1);
        this.sharedEdgeLineGeo = new THREE.PlaneGeometry(0.32, this.roadLength, 1, 1);
        this.sharedDashGeo = new THREE.PlaneGeometry(0.28, 5, 1, 1);

        this.jumpPadGeo = new THREE.BoxGeometry(1, 0.38, 1);
        this.boostPadGeo = new THREE.BoxGeometry(1, 0.09, 1);

        // Big angled Mega Ramp wedge (11m wide, 18m long, 3.8m launch lip)
        const wedgeShape = new THREE.Shape();
        wedgeShape.moveTo(-9, 0);
        wedgeShape.lineTo(9, 0);
        wedgeShape.lineTo(9, 3.8);
        wedgeShape.lineTo(-9, 0.15);
        wedgeShape.closePath();

        this.megaRampGeo = new THREE.ExtrudeGeometry(wedgeShape, {
            depth: 11,
            bevelEnabled: false
        });
        // Center width along X, slope along Z
        this.megaRampGeo.translate(0, 0, -5.5);
        this.megaRampGeo.rotateY(Math.PI / 2);

        // Glowing Speed Ring / Boost Gate shared geometries
        this.speedRingOuterGeo = new THREE.TorusGeometry(6.6, 0.44, 10, 28);
        this.speedRingInnerGeo = new THREE.TorusGeometry(5.6, 0.2, 8, 24);

        // Floating Power-Up shared geometries
        this.nitroOrbGeo = new THREE.OctahedronGeometry(1.35, 0);
        this.overdriveCrateGeo = new THREE.BoxGeometry(2.05, 2.05, 2.05);
        this.empOrbGeo = new THREE.IcosahedronGeometry(1.4, 0);
        this.powerUpHaloGeo = new THREE.TorusGeometry(2.25, 0.14, 8, 20);
    }

    _createRoadSegments() {
        for (let i = 0; i < this.totalSegments; i++) {
            this._createSegment(-i * this.roadLength);
        }
    }

    _createSegment(zPosition) {
        const segment = {
            meshes: [],
            position: new THREE.Vector3(0, 0, zPosition),
            wasRecycled: false,
            bumpMap: [],
            jumpPadMesh: null,
            boostPadMesh: null
        };

        // Main highway asphalt deck (shared geometry, zero per-segment alloc)
        const road = new THREE.Mesh(this.sharedRoadGeo, this.roadMaterial);
        road.rotation.x = -Math.PI / 2;
        road.position.set(0, 0.02, zPosition);
        road.receiveShadow = true;
        this.scene.add(road);
        segment.meshes.push(road);

        // Glowing cyan highway shoulder lines
        const leftEdge = new THREE.Mesh(this.sharedEdgeLineGeo, this.edgeLineMaterial);
        leftEdge.rotation.x = -Math.PI / 2;
        leftEdge.position.set(-this.roadWidth * 0.5 + 0.5, 0.035, zPosition);
        this.scene.add(leftEdge);
        segment.meshes.push(leftEdge);

        const rightEdge = new THREE.Mesh(this.sharedEdgeLineGeo, this.edgeLineMaterial);
        rightEdge.rotation.x = -Math.PI / 2;
        rightEdge.position.set(this.roadWidth * 0.5 - 0.5, 0.035, zPosition);
        this.scene.add(rightEdge);
        segment.meshes.push(rightEdge);

        // Center line
        const centerLine = new THREE.Mesh(this.sharedCenterLineGeo, this.markingMaterial);
        centerLine.rotation.x = -Math.PI / 2;
        centerLine.position.set(0, 0.035, zPosition);
        this.scene.add(centerLine);
        segment.meshes.push(centerLine);

        // Pooled instanced dashed lane dividers
        const dashLength = 5;
        const dashGap = 5;
        const dashesPerSide = Math.floor(this.roadLength / (dashLength + dashGap));
        const dashOffset = (this.roadLength - (dashesPerSide * (dashLength + dashGap) - dashGap)) * 0.5;

        const dashInstances = new THREE.InstancedMesh(
            this.sharedDashGeo,
            this.markingMaterial,
            dashesPerSide * 2
        );
        const dummy = this._padDummy;
        dummy.scale.set(1, 1, 1);
        dummy.rotation.set(-Math.PI / 2, 0, 0);

        for (let i = 0; i < dashesPerSide; i++) {
            const localDashZ = -this.roadLength * 0.5 + dashOffset + i * (dashLength + dashGap) + dashLength * 0.5;

            dummy.position.set(-this.roadWidth * 0.25, 0.035, localDashZ);
            dummy.updateMatrix();
            dashInstances.setMatrixAt(i * 2, dummy.matrix);

            dummy.position.x = this.roadWidth * 0.25;
            dummy.updateMatrix();
            dashInstances.setMatrixAt(i * 2 + 1, dummy.matrix);
        }
        dashInstances.position.z = zPosition;
        dashInstances.instanceMatrix.needsUpdate = true;
        this.scene.add(dashInstances);
        segment.meshes.push(dashInstances);

        // Pre-allocated pooled InstancedMeshes for segment jump-pads & boost-pads
        const halfPads = PADS_PER_SEGMENT / 2;
        const jumpPadMesh = new THREE.InstancedMesh(this.jumpPadGeo, this.jumpPadMaterial, halfPads);
        jumpPadMesh.position.z = zPosition;
        jumpPadMesh.castShadow = false;
        jumpPadMesh.receiveShadow = false;
        this.scene.add(jumpPadMesh);
        segment.meshes.push(jumpPadMesh);
        segment.jumpPadMesh = jumpPadMesh;

        const boostPadMesh = new THREE.InstancedMesh(this.boostPadGeo, this.boostPadMaterial, halfPads);
        boostPadMesh.position.z = zPosition;
        boostPadMesh.castShadow = false;
        boostPadMesh.receiveShadow = false;
        this.scene.add(boostPadMesh);
        segment.meshes.push(boostPadMesh);
        segment.boostPadMesh = boostPadMesh;

        // Pre-allocate bumpMap entries so recycling mutates in-place (zero GC)
        for (let i = 0; i < PADS_PER_SEGMENT; i++) {
            segment.bumpMap.push({
                x: 0,
                z: 0,
                radius: 3.0,
                height: 1.0,
                isBoostPad: i >= halfPads
            });
        }

        this._populateSegmentPads(segment);

        this.segments.push(segment);
        return segment;
    }

    _populateSegmentPads(segment) {
        const halfPads = PADS_PER_SEGMENT / 2;
        const dummy = this._padDummy;
        let jumpIdx = 0;
        let boostIdx = 0;

        for (let i = 0; i < segment.bumpMap.length; i++) {
            const pad = segment.bumpMap[i];
            const isBoost = i >= halfPads;
            pad.isBoostPad = isBoost;

            // Spread pads cleanly along the segment length and across lanes
            const lane = (Math.random() < 0.5 ? -1 : 1) * (this.roadWidth * 0.24 + (Math.random() - 0.5) * 2.5);
            const localZ = ((i + 0.5) / PADS_PER_SEGMENT - 0.5) * (this.roadLength - 14) + (Math.random() - 0.5) * 8;

            pad.x = lane;
            pad.z = localZ;

            if (isBoost) {
                pad.radius = 3.2;
                pad.height = 0.08;
                dummy.position.set(pad.x, 0.06, pad.z);
                dummy.rotation.set(0, 0, 0);
                dummy.scale.set(4.2, 1.0, 9.5);
                dummy.updateMatrix();
                segment.boostPadMesh.setMatrixAt(boostIdx++, dummy.matrix);
            } else {
                pad.radius = 3.4;
                pad.height = 1.25;
                dummy.position.set(pad.x, 0.22, pad.z);
                dummy.rotation.set(0.14, 0, 0);
                dummy.scale.set(4.8, 1.15, 7.2);
                dummy.updateMatrix();
                segment.jumpPadMesh.setMatrixAt(jumpIdx++, dummy.matrix);
            }
        }

        segment.jumpPadMesh.instanceMatrix.needsUpdate = true;
        segment.boostPadMesh.instanceMatrix.needsUpdate = true;
    }

    _createCircularBoundary() {
        const groundGeometry = new THREE.CircleGeometry(this.boundaryRadius, 96);
        const boundaryRoadSurface = new THREE.Mesh(groundGeometry, this.roadSurfaceMaterial);
        boundaryRoadSurface.rotation.x = -Math.PI / 2;
        boundaryRoadSurface.position.y = -0.02;
        boundaryRoadSurface.receiveShadow = true;
        this.scene.add(boundaryRoadSurface);

        this._createBoundaryWall();
        this._createInstancedPillars();
    }

    _createBoundaryWall() {
        const textureLoader = new THREE.TextureLoader();
        const wallTexture = textureLoader.load('textures/wall.webp');
        wallTexture.wrapS = THREE.RepeatWrapping;
        wallTexture.wrapT = THREE.RepeatWrapping;
        wallTexture.repeat.set(16, 2);
        if ('colorSpace' in wallTexture && THREE.SRGBColorSpace) {
            wallTexture.colorSpace = THREE.SRGBColorSpace;
        }

        const wallMaterial = new THREE.MeshStandardMaterial({
            map: wallTexture,
            color: 0xffffff,
            roughness: 0.7,
            metalness: 0.25,
            side: THREE.DoubleSide
        });

        const wallGeometry = new THREE.CylinderGeometry(
            this.boundaryRadius,
            this.boundaryRadius + 10,
            this.boundaryHeight,
            64,
            1,
            true,
            0,
            Math.PI * 2
        );

        const wall = new THREE.Mesh(wallGeometry, wallMaterial);
        wall.position.y = this.boundaryHeight * 0.5;
        wall.castShadow = false;
        wall.receiveShadow = false;
        this.scene.add(wall);
        this.boundaryWall = wall;

        // Glowing neon arena rim
        const edgeGeometry = new THREE.TorusGeometry(this.boundaryRadius, 1.1, 12, 64);
        const edgeMaterial = new THREE.MeshStandardMaterial({
            color: 0x00ccff,
            emissive: 0x0088ff,
            emissiveIntensity: 1.1,
            roughness: 0.25,
            metalness: 0.7
        });

        const edge = new THREE.Mesh(edgeGeometry, edgeMaterial);
        edge.rotation.x = Math.PI / 2;
        edge.position.y = this.boundaryHeight;
        this.scene.add(edge);
        this.boundaryEdge = edge;
    }

    _createInstancedPillars() {
        const pillarCount = 32;
        const pillarHeight = 26;
        const pillarRadius = 4.5;
        const pillarDistance = this.boundaryRadius - 2;

        const pillarGeometry = new THREE.CylinderGeometry(
            pillarRadius,
            pillarRadius * 1.4,
            pillarHeight,
            8,
            1
        );

        const pillarMaterial = new THREE.MeshStandardMaterial({
            color: 0x6f7888,
            roughness: 0.55,
            metalness: 0.45
        });

        this.pillarInstances = new THREE.InstancedMesh(pillarGeometry, pillarMaterial, pillarCount);
        this.pillarInstances.castShadow = false;
        this.pillarInstances.receiveShadow = false;

        const dummy = this._padDummy;
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);

        for (let i = 0; i < pillarCount; i++) {
            const angle = (i / pillarCount) * Math.PI * 2;
            dummy.position.set(
                Math.cos(angle) * pillarDistance,
                pillarHeight * 0.5,
                Math.sin(angle) * pillarDistance
            );
            dummy.updateMatrix();
            this.pillarInstances.setMatrixAt(i, dummy.matrix);
        }

        this.pillarInstances.instanceMatrix.needsUpdate = true;
        this.scene.add(this.pillarInstances);

        this._createBoundaryLights(pillarCount, pillarDistance, pillarHeight);
    }

    _createBoundaryLights(pillarCount, pillarDistance, pillarHeight) {
        const lightCount = Math.min(4, Math.floor(pillarCount / 8));
        this.boundaryLights = [];

        for (let i = 0; i < lightCount; i++) {
            const pillarIndex = i * 8;
            const angle = (pillarIndex / pillarCount) * Math.PI * 2;
            const x = Math.cos(angle) * pillarDistance;
            const z = Math.sin(angle) * pillarDistance;

            const light = new THREE.PointLight(0x00aaff, 0.8, 120);
            light.position.set(x, pillarHeight + 1, z);
            light.visible = false;
            this.scene.add(light);

            this.boundaryLights.push({
                light,
                angle,
                x,
                z
            });
        }
    }

    // Sleek glowing instanced jump-pads & boost-pads scattered across the arena
    _createArenaPads() {
        const numJumpPads = 64;
        const numBoostPads = 36;
        this.terrainBumps = [];

        const jumpInstances = new THREE.InstancedMesh(this.jumpPadGeo, this.jumpPadMaterial, numJumpPads);
        const boostInstances = new THREE.InstancedMesh(this.boostPadGeo, this.boostPadMaterial, numBoostPads);
        const dummy = this._padDummy;

        for (let i = 0; i < numJumpPads; i++) {
            const angle = Math.random() * Math.PI * 2;
            const dist = Math.random() * (this.boundaryRadius * 0.92 - 55) + 55;
            const x = Math.cos(angle) * dist;
            const z = Math.sin(angle) * dist;
            const yaw = Math.random() * Math.PI * 2;
            const radius = 3.2 + Math.random() * 1.4;
            const height = 1.0 + Math.random() * 0.65;

            this.terrainBumps.push({
                x,
                z,
                radius,
                height,
                isBoostPad: false
            });

            dummy.position.set(x, 0.22, z);
            dummy.rotation.set(0.14, yaw, 0);
            dummy.scale.set(radius * 1.4, 1.15, radius * 2.0);
            dummy.updateMatrix();
            jumpInstances.setMatrixAt(i, dummy.matrix);
        }

        for (let i = 0; i < numBoostPads; i++) {
            const angle = Math.random() * Math.PI * 2;
            const dist = Math.random() * (this.boundaryRadius * 0.9 - 45) + 45;
            const x = Math.cos(angle) * dist;
            const z = Math.sin(angle) * dist;
            const yaw = Math.random() * Math.PI * 2;
            const radius = 3.6;

            this.terrainBumps.push({
                x,
                z,
                radius,
                height: 0.08,
                isBoostPad: true
            });

            dummy.position.set(x, 0.05, z);
            dummy.rotation.set(0, yaw, 0);
            dummy.scale.set(4.4, 1.0, 10.0);
            dummy.updateMatrix();
            boostInstances.setMatrixAt(i, dummy.matrix);
        }

        jumpInstances.instanceMatrix.needsUpdate = true;
        boostInstances.instanceMatrix.needsUpdate = true;
        this.scene.add(jumpInstances);
        this.scene.add(boostInstances);
    }

    // Big angled Mega Ramps for huge airtime stunts
    _createMegaRamps() {
        const presets = [
            { x: 18, z: -105, yaw: 0 },
            { x: -18, z: -225, yaw: 0 },
            { x: 110, z: -90, yaw: 0.7 },
            { x: -120, z: -110, yaw: -0.8 },
            { x: 190, z: 65, yaw: 2.1 },
            { x: -185, z: 95, yaw: -2.2 },
            { x: 280, z: -210, yaw: 0.5 },
            { x: -290, z: -240, yaw: -0.6 },
            { x: 65, z: 240, yaw: Math.PI },
            { x: -85, z: 310, yaw: Math.PI + 0.3 }
        ];

        const rampInstances = new THREE.InstancedMesh(this.megaRampGeo, this.megaRampMaterial, presets.length);
        rampInstances.castShadow = false;
        rampInstances.receiveShadow = false;

        const dummy = this._padDummy;
        this.megaRamps = [];

        for (let i = 0; i < presets.length; i++) {
            const p = presets[i];
            this.megaRamps.push({
                x: p.x,
                z: p.z,
                yaw: p.yaw,
                radius: 8.8,
                height: 1.95,
                isBoostPad: true,
                isMegaRamp: true
            });

            dummy.position.set(p.x, 0.02, p.z);
            dummy.rotation.set(0, p.yaw, 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            rampInstances.setMatrixAt(i, dummy.matrix);
        }

        rampInstances.instanceMatrix.needsUpdate = true;
        this.scene.add(rampInstances);
        this.megaRampInstances = rampInstances;
    }

    // Glowing Speed Rings / Boost Gates across highway & arena
    _createSpeedRings() {
        const ringDefs = [
            { x: 0, z: -65, yaw: 0 },
            { x: 0, z: -180, yaw: 0 },
            { x: 0, z: -320, yaw: 0 },
            { x: 85, z: -40, yaw: 0.65 },
            { x: -85, z: -55, yaw: -0.65 },
            { x: 155, z: -170, yaw: 0.4 },
            { x: -160, z: -185, yaw: -0.45 },
            { x: 220, z: 20, yaw: 1.45 },
            { x: -220, z: 30, yaw: -1.45 },
            { x: 140, z: 175, yaw: 2.35 },
            { x: -145, z: 180, yaw: -2.35 },
            { x: 0, z: 160, yaw: Math.PI },
            { x: 320, z: -90, yaw: 1.1 },
            { x: -320, z: -110, yaw: -1.1 }
        ];

        const count = ringDefs.length;
        this.speedRingOuterInstances = new THREE.InstancedMesh(this.speedRingOuterGeo, this.speedRingOuterMaterial, count);
        this.speedRingInnerInstances = new THREE.InstancedMesh(this.speedRingInnerGeo, this.speedRingInnerMaterial, count);
        this.speedRingOuterInstances.castShadow = false;
        this.speedRingInnerInstances.castShadow = false;

        const dummy = this._padDummy;
        this.speedRings = [];

        for (let i = 0; i < count; i++) {
            const def = ringDefs[i];
            const ring = {
                x: def.x,
                z: def.z,
                y: 4.6,
                yaw: def.yaw,
                radius: 7.4,
                cooldown: 0,
                maxCooldown: 4.0,
                phase: i * 0.7
            };
            this.speedRings.push(ring);

            dummy.position.set(ring.x, ring.y, ring.z);
            dummy.rotation.set(0, ring.yaw, 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            this.speedRingOuterInstances.setMatrixAt(i, dummy.matrix);
            this.speedRingInnerInstances.setMatrixAt(i, dummy.matrix);
        }

        this.speedRingOuterInstances.instanceMatrix.needsUpdate = true;
        this.speedRingInnerInstances.instanceMatrix.needsUpdate = true;
        this.scene.add(this.speedRingOuterInstances);
        this.scene.add(this.speedRingInnerInstances);
    }

    // Floating Arena Power-Ups ('nitro' orb, 'overdrive' rocket crate, 'emp' blast orb)
    _createPowerUps() {
        const types = ['nitro', 'overdrive', 'emp'];
        const perType = 9;
        const total = types.length * perType;

        // Starter power-ups right near the initial corridor + radial arena spread
        const starterCoords = [
            { type: 'nitro', x: -13, z: -42 },
            { type: 'overdrive', x: 13, z: -88 },
            { type: 'emp', x: 0, z: -135 }
        ];

        this.powerUps = [];
        const typeCounts = { nitro: 0, overdrive: 0, emp: 0 };

        for (let i = 0; i < starterCoords.length; i++) {
            const s = starterCoords[i];
            this.powerUps.push({
                type: s.type,
                typeIndex: typeCounts[s.type]++,
                globalIndex: this.powerUps.length,
                x: s.x,
                z: s.z,
                baseY: 2.15,
                phase: i * 1.4,
                cooldown: 0,
                maxCooldown: 10.0,
                scale: 1
            });
        }

        let seed = 4242;
        const rand = () => {
            seed = (seed * 16807) % 2147483647;
            return (seed - 1) / 2147483646;
        };

        while (this.powerUps.length < total) {
            const type = types[this.powerUps.length % types.length];
            if (typeCounts[type] >= perType) continue;

            const idx = this.powerUps.length;
            const angle = (idx / total) * Math.PI * 2 + (rand() - 0.5) * 0.45;
            const dist = 75 + rand() * 420;
            this.powerUps.push({
                type,
                typeIndex: typeCounts[type]++,
                globalIndex: idx,
                x: Math.cos(angle) * dist,
                z: Math.sin(angle) * dist,
                baseY: 2.15,
                phase: rand() * Math.PI * 2,
                cooldown: 0,
                maxCooldown: 12.0,
                scale: 1
            });
        }

        this.powerUpMeshes = {
            nitro: new THREE.InstancedMesh(this.nitroOrbGeo, this.nitroOrbMaterial, perType),
            overdrive: new THREE.InstancedMesh(this.overdriveCrateGeo, this.overdriveCrateMaterial, perType),
            emp: new THREE.InstancedMesh(this.empOrbGeo, this.empOrbMaterial, perType)
        };
        this.powerUpHaloInstances = new THREE.InstancedMesh(this.powerUpHaloGeo, this.powerUpHaloMaterial, total);

        this.powerUpMeshes.nitro.castShadow = false;
        this.powerUpMeshes.overdrive.castShadow = false;
        this.powerUpMeshes.emp.castShadow = false;
        this.powerUpHaloInstances.castShadow = false;

        this.scene.add(this.powerUpMeshes.nitro);
        this.scene.add(this.powerUpMeshes.overdrive);
        this.scene.add(this.powerUpMeshes.emp);
        this.scene.add(this.powerUpHaloInstances);

        this._updatePowerUpTransforms(0);
    }

    _updatePowerUpTransforms(dt) {
        const t = this._animTime;
        const dummy = this._padDummy;

        for (let i = 0; i < this.powerUps.length; i++) {
            const p = this.powerUps[i];
            if (p.cooldown > 0) {
                p.cooldown = Math.max(0, p.cooldown - dt);
                p.scale = 0;
            } else if (p.scale < 1) {
                p.scale = Math.min(1, p.scale + dt * 4.5);
            }

            const s = p.scale;
            const bobY = p.baseY + Math.sin(t * 2.8 + p.phase) * 0.45;

            if (s <= 0.001) {
                dummy.position.set(p.x, -50, p.z);
                dummy.rotation.set(0, 0, 0);
                dummy.scale.set(0.0001, 0.0001, 0.0001);
                dummy.updateMatrix();
                this.powerUpMeshes[p.type].setMatrixAt(p.typeIndex, dummy.matrix);
                this.powerUpHaloInstances.setMatrixAt(p.globalIndex, dummy.matrix);
                continue;
            }

            // Core mesh spin & bob
            dummy.position.set(p.x, bobY, p.z);
            dummy.rotation.set(t * 1.1 + p.phase, t * 2.2 + p.phase, t * 0.7);
            dummy.scale.set(s, s, s);
            dummy.updateMatrix();
            this.powerUpMeshes[p.type].setMatrixAt(p.typeIndex, dummy.matrix);

            // Halo ring tilted counter-spin
            dummy.rotation.set(Math.PI * 0.35 + Math.sin(t * 1.8 + p.phase) * 0.25, -t * 2.6 + p.phase, 0);
            const haloPulse = s * (0.94 + Math.sin(t * 4.2 + p.phase) * 0.08);
            dummy.scale.set(haloPulse, haloPulse, haloPulse);
            dummy.updateMatrix();
            this.powerUpHaloInstances.setMatrixAt(p.globalIndex, dummy.matrix);
        }

        this.powerUpMeshes.nitro.instanceMatrix.needsUpdate = true;
        this.powerUpMeshes.overdrive.instanceMatrix.needsUpdate = true;
        this.powerUpMeshes.emp.instanceMatrix.needsUpdate = true;
        this.powerUpHaloInstances.instanceMatrix.needsUpdate = true;
    }

    _updateSpeedRings(dt) {
        if (!this.speedRings.length) return;
        const t = this._animTime;
        const dummy = this._padDummy;

        for (let i = 0; i < this.speedRings.length; i++) {
            const ring = this.speedRings[i];
            if (ring.cooldown > 0) {
                ring.cooldown = Math.max(0, ring.cooldown - dt);
            }

            dummy.position.set(ring.x, ring.y, ring.z);
            if (ring.cooldown > 0) {
                dummy.rotation.set(0, ring.yaw, 0);
                dummy.scale.set(0.0001, 0.0001, 0.0001);
            } else {
                const pulse = 0.95 + Math.sin(t * 5.0 + ring.phase) * 0.06;
                dummy.rotation.set(0, ring.yaw, t * 2.4 + ring.phase);
                dummy.scale.set(pulse, pulse, pulse);
            }
            dummy.updateMatrix();
            this.speedRingInnerInstances.setMatrixAt(i, dummy.matrix);
        }

        this.speedRingInnerInstances.instanceMatrix.needsUpdate = true;
    }

    // Check if the player car collected a power-up or drove through a Speed Ring (zero allocations)
    checkPickups(carPos) {
        if (!carPos) return null;

        // 1. Check floating arena power-ups
        const powerUpRadiusSq = 4.6 * 4.6;
        for (let i = 0; i < this.powerUps.length; i++) {
            const p = this.powerUps[i];
            if (p.cooldown > 0) continue;

            const dx = carPos.x - p.x;
            const dz = carPos.z - p.z;
            if (dx * dx + dz * dz < powerUpRadiusSq && carPos.y < 7.5) {
                p.cooldown = p.maxCooldown;
                p.scale = 0;
                this._pickupPos.set(p.x, p.baseY, p.z);
                this._pickupResult.type = p.type;
                return this._pickupResult;
            }
        }

        // 2. Check glowing Speed Rings / Boost Gates
        for (let i = 0; i < this.speedRings.length; i++) {
            const r = this.speedRings[i];
            if (r.cooldown > 0) continue;

            const dx = carPos.x - r.x;
            const dz = carPos.z - r.z;
            if (dx * dx + dz * dz < r.radius * r.radius && carPos.y < 11.5) {
                r.cooldown = r.maxCooldown;
                this._pickupPos.set(r.x, r.y, r.z);
                this._pickupResult.type = 'speedring';
                return this._pickupResult;
            }
        }

        return null;
    }

    isWithinBoundary(position) {
        const distSq = position.x * position.x + position.z * position.z;
        const limit = this.boundaryRadius - 5;
        return distSq < limit * limit;
    }

    update(carPosition, delta = 0.016) {
        const dt = Math.min(Math.max(delta || 0.016, 0), 0.1);
        this._animTime += dt;
        this._updatePowerUpTransforms(dt);
        this._updateSpeedRings(dt);

        if (!carPosition) return;

        // Recycle pooled highway segments with ZERO allocations or geometry disposal
        for (let i = 0; i < this.segments.length; i++) {
            const segment = this.segments[i];
            segment.wasRecycled = false;

            if (carPosition.z < segment.position.z - this.roadLength * 1.5) {
                let minZ = this.segments[0].position.z;
                for (let j = 1; j < this.segments.length; j++) {
                    if (this.segments[j].position.z < minZ) {
                        minZ = this.segments[j].position.z;
                    }
                }

                const newZ = minZ - this.roadLength;
                segment.position.z = newZ;

                for (let m = 0; m < segment.meshes.length; m++) {
                    segment.meshes[m].position.z = newZ;
                }

                segment.wasRecycled = true;
                this._populateSegmentPads(segment);
            } else if (carPosition.z > segment.position.z + this.roadLength * 2.5) {
                // Support driving in +Z direction as well
                let maxZ = this.segments[0].position.z;
                for (let j = 1; j < this.segments.length; j++) {
                    if (this.segments[j].position.z > maxZ) {
                        maxZ = this.segments[j].position.z;
                    }
                }

                const newZ = maxZ + this.roadLength;
                segment.position.z = newZ;

                for (let m = 0; m < segment.meshes.length; m++) {
                    segment.meshes[m].position.z = newZ;
                }

                segment.wasRecycled = true;
                this._populateSegmentPads(segment);
            }
        }

        this._updateBoundaryLights(carPosition);
    }

    _updateBoundaryLights(carPosition) {
        if (!this.boundaryLights.length) return;
        const carAngle = Math.atan2(carPosition.z, carPosition.x);
        const maxDistSq = this.visibleDistance * this.visibleDistance;

        for (let i = 0; i < this.boundaryLights.length; i++) {
            const lightData = this.boundaryLights[i];
            let angleDiff = Math.abs(lightData.angle - carAngle);
            if (angleDiff > Math.PI) angleDiff = Math.PI * 2 - angleDiff;

            const dx = carPosition.x - lightData.x;
            const dz = carPosition.z - lightData.z;
            lightData.light.visible = (angleDiff < Math.PI) && (dx * dx + dz * dz < maxDistSq);
        }
    }

    // Shared Interface Contract: returns { height, normal, isBoostPad, isMegaRamp } | null (zero allocations)
    getBumpAtPosition(position) {
        const megaBump = this._getMegaRampAtPosition(position);
        if (megaBump) return megaBump;
        const roadBump = this._getRoadBumpAtPosition(position);
        if (roadBump) return roadBump;
        return this._getArenaBumpAtPosition(position);
    }

    _getMegaRampAtPosition(position) {
        const carContactRadius = 2.0;
        const ramps = this.megaRamps;

        for (let i = 0; i < ramps.length; i++) {
            const ramp = ramps[i];
            const dx = position.x - ramp.x;
            const dz = position.z - ramp.z;
            const maxR = ramp.radius + carContactRadius;
            const distSq = dx * dx + dz * dz;

            if (distSq < maxR * maxR) {
                const distance = Math.sqrt(distSq);
                const falloff = 1 - (distance / maxR);
                const bumpEffect = ramp.height * (0.45 + 0.55 * falloff);
                const invDist = distance > 1e-5 ? 1 / distance : 0;

                this._bumpNormal.set(
                    dx * invDist * falloff * 0.4,
                    1,
                    dz * invDist * falloff * 0.4
                ).normalize();

                this._bumpResult.height = bumpEffect;
                this._bumpResult.isBoostPad = true;
                this._bumpResult.isMegaRamp = true;
                return this._bumpResult;
            }
        }

        return null;
    }

    _getRoadBumpAtPosition(position) {
        const halfLen = this.roadLength * 0.5;
        let segment = null;

        for (let i = 0; i < this.segments.length; i++) {
            const seg = this.segments[i];
            if (position.z >= seg.position.z - halfLen && position.z <= seg.position.z + halfLen) {
                segment = seg;
                break;
            }
        }

        if (!segment) return null;

        const localX = position.x;
        const localZ = position.z - segment.position.z;
        const carContactRadius = 1.6;
        const bumps = segment.bumpMap;

        for (let i = 0; i < bumps.length; i++) {
            const bump = bumps[i];
            const dx = localX - bump.x;
            const dz = localZ - bump.z;
            const maxR = bump.radius + carContactRadius;
            const distSq = dx * dx + dz * dz;

            if (distSq < maxR * maxR) {
                const distance = Math.sqrt(distSq);
                const falloff = 1 - (distance / maxR);
                const bumpEffect = bump.height * falloff * falloff;
                const invDist = distance > 1e-5 ? 1 / distance : 0;

                this._bumpNormal.set(
                    dx * invDist * falloff,
                    1,
                    dz * invDist * falloff
                ).normalize();

                this._bumpResult.height = bumpEffect;
                this._bumpResult.isBoostPad = bump.isBoostPad;
                this._bumpResult.isMegaRamp = false;
                return this._bumpResult;
            }
        }

        return null;
    }

    _getArenaBumpAtPosition(position) {
        const carContactRadius = 1.6;
        const bumps = this.terrainBumps;

        for (let i = 0; i < bumps.length; i++) {
            const bump = bumps[i];
            const dx = position.x - bump.x;
            const dz = position.z - bump.z;
            const maxR = bump.radius + carContactRadius;
            const distSq = dx * dx + dz * dz;

            if (distSq < maxR * maxR) {
                const distance = Math.sqrt(distSq);
                const falloff = 1 - (distance / maxR);
                const bumpEffect = bump.height * falloff * falloff;
                const invDist = distance > 1e-5 ? 1 / distance : 0;

                this._bumpNormal.set(
                    dx * invDist * falloff,
                    1,
                    dz * invDist * falloff
                ).normalize();

                this._bumpResult.height = bumpEffect;
                this._bumpResult.isBoostPad = bump.isBoostPad;
                this._bumpResult.isMegaRamp = false;
                return this._bumpResult;
            }
        }

        return null;
    }
}
