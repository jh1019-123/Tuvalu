import * as THREE from 'three';
import { FishTier, FishingPhase } from '../types/game';

interface WaterSprayParticle {
  active: boolean;
  life: number;
  maxLife: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  gravity: number;
  baseSize: number;
  endScale: number;
  rot: number;
  rotSpeed: number;
  r: number;
  g: number;
  b: number;
  maxAlpha: number;
}

interface RippleRing {
  mesh: THREE.Mesh;
  active: boolean;
  age: number;
  maxAge: number;
  startScale: number;
  endScale: number;
  maxOpacity: number;
}

const SPRAY_VERT = `
  attribute float aSize;
  attribute float aAlpha;
  attribute float aRotation;
  attribute vec3 aColor;

  uniform float uPixelRatio;

  varying float vAlpha;
  varying float vRotation;
  varying vec3 vColor;

  void main() {
    vAlpha = aAlpha;
    vRotation = aRotation;
    vColor = aColor;

    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    float dist = max(0.8, -mvPosition.z);
    gl_PointSize = clamp(aSize * uPixelRatio * (340.0 / dist), 1.5, 96.0);
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const SPRAY_FRAG = `
  uniform sampler2D uMap;

  varying float vAlpha;
  varying float vRotation;
  varying vec3 vColor;

  void main() {
    if (vAlpha <= 0.005) discard;
    vec2 centered = gl_PointCoord - vec2(0.5);
    float c = cos(vRotation);
    float s = sin(vRotation);
    vec2 rotated = vec2(
      centered.x * c - centered.y * s,
      centered.x * s + centered.y * c
    ) + vec2(0.5);
    if (rotated.x < 0.0 || rotated.x > 1.0 || rotated.y < 0.0 || rotated.y > 1.0) discard;
    vec4 tex = texture2D(uMap, rotated);
    float alpha = tex.a * vAlpha;
    if (alpha <= 0.005) discard;
    gl_FragColor = vec4(tex.rgb * vColor, alpha);
  }
`;

function buildWaterDropletTexture(maxAniso: number): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.save();
  ctx.translate(size * 0.5, size * 0.54);
  ctx.beginPath();
  ctx.moveTo(0, -44);
  ctx.bezierCurveTo(18, -22, 34, 4, 30, 22);
  ctx.bezierCurveTo(26, 40, 12, 46, 0, 46);
  ctx.bezierCurveTo(-14, 46, -28, 38, -30, 20);
  ctx.bezierCurveTo(-32, 2, -16, -24, 0, -44);
  ctx.closePath();

  const grad = ctx.createRadialGradient(-8, 12, 4, 0, 10, 44);
  grad.addColorStop(0, 'rgba(255, 255, 255, 0.78)');
  grad.addColorStop(0.55, 'rgba(224, 242, 254, 0.9)');
  grad.addColorStop(0.88, 'rgba(255, 255, 255, 0.98)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.beginPath();
  ctx.ellipse(-10, 2, 7, 12, -0.35, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
  ctx.fill();
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

function buildRippleRingTexture(maxAniso: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const cx = size * 0.5;
  const cy = size * 0.5;

  const grad = ctx.createRadialGradient(cx, cy, size * 0.24, cx, cy, size * 0.49);
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 0)');
  grad.addColorStop(0.45, 'rgba(224, 242, 254, 0.15)');
  grad.addColorStop(0.72, 'rgba(255, 255, 255, 0.92)');
  grad.addColorStop(0.86, 'rgba(186, 230, 253, 0.45)');
  grad.addColorStop(1.0, 'rgba(255, 255, 255, 0)');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

export class FishingEffects {
  public readonly group = new THREE.Group();

  private readonly maxSpray = 120;
  private readonly sprayItems: WaterSprayParticle[] = [];
  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private readonly sizes: Float32Array;
  private readonly alphas: Float32Array;
  private readonly rotations: Float32Array;
  private readonly sprayGeo: THREE.BufferGeometry;
  private readonly sprayMat: THREE.ShaderMaterial;
  private readonly sprayPoints: THREE.Points;
  private readonly dropletTex: THREE.CanvasTexture;
  private readonly rippleTex: THREE.CanvasTexture;
  private sprayCursor = 0;

  private readonly rings: RippleRing[] = [];
  private readonly ringGeo: THREE.PlaneGeometry;
  private rippleSpawnAccum = 0;
  private reelSprayAccum = 0;

  constructor(maxAnisotropy: number, pixelRatio: number) {
    this.dropletTex = buildWaterDropletTexture(maxAnisotropy);
    this.rippleTex = buildRippleRingTexture(maxAnisotropy);

    for (let i = 0; i < this.maxSpray; i++) {
      this.sprayItems.push({
        active: false,
        life: 0,
        maxLife: 0.6,
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        gravity: -8.5,
        baseSize: 0.14,
        endScale: 0.5,
        rot: 0,
        rotSpeed: 0,
        r: 1,
        g: 1,
        b: 1,
        maxAlpha: 0.9,
      });
    }

    this.positions = new Float32Array(this.maxSpray * 3);
    this.colors = new Float32Array(this.maxSpray * 3);
    this.sizes = new Float32Array(this.maxSpray);
    this.alphas = new Float32Array(this.maxSpray);
    this.rotations = new Float32Array(this.maxSpray);
    for (let i = 0; i < this.maxSpray; i++) {
      this.positions[i * 3 + 1] = -999;
    }

    this.sprayGeo = new THREE.BufferGeometry();
    this.sprayGeo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.sprayGeo.setAttribute('aColor', new THREE.BufferAttribute(this.colors, 3));
    this.sprayGeo.setAttribute('aSize', new THREE.BufferAttribute(this.sizes, 1));
    this.sprayGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alphas, 1));
    this.sprayGeo.setAttribute('aRotation', new THREE.BufferAttribute(this.rotations, 1));

    this.sprayMat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: this.dropletTex },
        uPixelRatio: { value: pixelRatio },
      },
      vertexShader: SPRAY_VERT,
      fragmentShader: SPRAY_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });

    this.sprayPoints = new THREE.Points(this.sprayGeo, this.sprayMat);
    this.sprayPoints.frustumCulled = false;
    this.sprayPoints.renderOrder = 6;
    this.group.add(this.sprayPoints);

    this.ringGeo = new THREE.PlaneGeometry(1, 1);
    this.ringGeo.rotateX(-Math.PI / 2);

    for (let i = 0; i < 6; i++) {
      const mat = new THREE.MeshBasicMaterial({
        map: this.rippleTex,
        color: 0xe0f2fe,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });
      const mesh = new THREE.Mesh(this.ringGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 4;
      this.group.add(mesh);
      this.rings.push({
        mesh,
        active: false,
        age: 0,
        maxAge: 1.2,
        startScale: 0.4,
        endScale: 2.2,
        maxOpacity: 0.75,
      });
    }
  }

  public triggerWaterSplash(pos: THREE.Vector3, count = 18, strength = 1.0, tintHex = 0xe0f2fe): void {
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = (0.65 + Math.random() * 1.45) * strength;
      this.spawnSpray({
        x: pos.x + (Math.random() - 0.5) * 0.25,
        y: Math.max(0.06, pos.y + 0.06),
        z: pos.z + (Math.random() - 0.5) * 0.25,
        vx: Math.cos(ang) * spd,
        vy: (1.45 + Math.random() * 1.75) * strength,
        vz: Math.sin(ang) * spd,
        gravity: -8.6,
        maxLife: 0.42 + Math.random() * 0.28,
        baseSize: (0.12 + Math.random() * 0.1) * Math.min(1.4, 0.8 + strength * 0.2),
        endScale: 0.45,
        colorHex: Math.random() > 0.35 ? tintHex : 0xffffff,
        maxAlpha: 0.92,
      });
    }
    this.spawnRipple(pos.x, pos.z, 0.35, 1.85 + strength * 0.9, 1.15, 0.85, tintHex);
  }

  private spawnRipple(
    x: number,
    z: number,
    startScale: number,
    endScale: number,
    maxAge: number,
    maxOpacity: number,
    colorHex = 0xe0f2fe,
  ): void {
    const slot = this.rings.find((r) => !r.active) ?? this.rings[0];
    slot.active = true;
    slot.age = 0;
    slot.maxAge = maxAge;
    slot.startScale = startScale;
    slot.endScale = endScale;
    slot.maxOpacity = maxOpacity;
    slot.mesh.visible = true;
    slot.mesh.position.set(x, 0.11, z);
    slot.mesh.scale.setScalar(startScale);
    const mat = slot.mesh.material as THREE.MeshBasicMaterial;
    mat.color.setHex(colorHex);
    mat.opacity = maxOpacity;
  }

  private spawnSpray(opts: {
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    gravity: number;
    maxLife: number;
    baseSize: number;
    endScale: number;
    colorHex: number;
    maxAlpha: number;
  }): void {
    let slotIdx = -1;
    for (let i = 0; i < this.maxSpray; i++) {
      const idx = (this.sprayCursor + i) % this.maxSpray;
      if (!this.sprayItems[idx].active) {
        slotIdx = idx;
        break;
      }
    }
    if (slotIdx === -1) slotIdx = this.sprayCursor;
    this.sprayCursor = (slotIdx + 1) % this.maxSpray;

    const p = this.sprayItems[slotIdx];
    p.active = true;
    p.life = 0;
    p.maxLife = opts.maxLife;
    p.x = opts.x;
    p.y = opts.y;
    p.z = opts.z;
    p.vx = opts.vx;
    p.vy = opts.vy;
    p.vz = opts.vz;
    p.gravity = opts.gravity;
    p.baseSize = opts.baseSize;
    p.endScale = opts.endScale;
    p.rot = Math.random() * Math.PI * 2;
    p.rotSpeed = (Math.random() - 0.5) * 8;
    p.maxAlpha = opts.maxAlpha;

    const hex = opts.colorHex;
    p.r = ((hex >> 16) & 0xff) / 255;
    p.g = ((hex >> 8) & 0xff) / 255;
    p.b = (hex & 0xff) / 255;
  }

  public clear(): void {
    for (let i = 0; i < this.maxSpray; i++) {
      this.sprayItems[i].active = false;
      this.alphas[i] = 0;
      this.positions[i * 3 + 1] = -999;
    }
    (this.sprayGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.sprayGeo.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;

    for (const r of this.rings) {
      r.active = false;
      r.mesh.visible = false;
    }
  }

  public update(
    dt: number,
    phase: FishingPhase,
    bobberPos: THREE.Vector3,
    bobberVisible: boolean,
    hookedTier: FishTier,
    pixelRatio: number,
  ): void {
    this.sprayMat.uniforms.uPixelRatio.value = pixelRatio;

    const tierPower =
      hookedTier === 'mythic'
        ? 1.75
        : hookedTier === 'legendary'
          ? 1.5
          : hookedTier === 'epic'
            ? 1.3
            : hookedTier === 'uncommon'
              ? 1.12
              : 1.0;

    if (bobberVisible && (phase === 'waiting' || phase === 'biting' || phase === 'reeling')) {
      const rippleRate = phase === 'waiting' ? 1.1 : phase === 'biting' ? 4.4 : 3.2 * tierPower;
      this.rippleSpawnAccum += dt * rippleRate;
      if (this.rippleSpawnAccum >= 1) {
        this.rippleSpawnAccum -= 1;
        const endScale = phase === 'waiting' ? 1.5 : phase === 'biting' ? 2.4 : 2.1 * tierPower;
        const maxAge = phase === 'waiting' ? 1.35 : 0.78;
        const maxOpacity = phase === 'waiting' ? 0.55 : 0.85;
        this.spawnRipple(bobberPos.x, bobberPos.z, 0.35, endScale, maxAge, maxOpacity, 0xe0f2fe);
      }

      if (phase === 'biting' || phase === 'reeling') {
        const sprayRate = phase === 'biting' ? 20 : 14 * tierPower;
        this.reelSprayAccum += dt * sprayRate;
        while (this.reelSprayAccum >= 1) {
          this.reelSprayAccum -= 1;
          const ang = Math.random() * Math.PI * 2;
          const spd = (0.55 + Math.random() * 1.1) * tierPower;
          this.spawnSpray({
            x: bobberPos.x + (Math.random() - 0.5) * 0.2,
            y: 0.1,
            z: bobberPos.z + (Math.random() - 0.5) * 0.2,
            vx: Math.cos(ang) * spd,
            vy: (1.1 + Math.random() * 1.3) * tierPower,
            vz: Math.sin(ang) * spd,
            gravity: -8.2,
            maxLife: 0.36 + Math.random() * 0.2,
            baseSize: 0.1 + Math.random() * 0.08,
            endScale: 0.45,
            colorHex: Math.random() > 0.4 ? 0xe0f2fe : 0xffffff,
            maxAlpha: 0.88,
          });
        }
      }
    }

    // Update concentric ripple rings
    for (const r of this.rings) {
      if (!r.active) continue;
      r.age += dt;
      if (r.age >= r.maxAge) {
        r.active = false;
        r.mesh.visible = false;
        continue;
      }
      const u = r.age / r.maxAge;
      const easeOut = 1 - (1 - u) * (1 - u);
      const scale = r.startScale + (r.endScale - r.startScale) * easeOut;
      r.mesh.scale.setScalar(scale);
      (r.mesh.material as THREE.MeshBasicMaterial).opacity = r.maxOpacity * (1 - u) * (1 - u);
    }

    // Update water droplet spray particles
    let dirty = false;
    for (let i = 0; i < this.maxSpray; i++) {
      const p = this.sprayItems[i];
      if (!p.active) {
        if (this.alphas[i] !== 0) {
          this.alphas[i] = 0;
          this.positions[i * 3 + 1] = -999;
          dirty = true;
        }
        continue;
      }

      dirty = true;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        this.alphas[i] = 0;
        this.positions[i * 3 + 1] = -999;
        continue;
      }

      const u = p.life / p.maxLife;
      p.vy += p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.rot += p.rotSpeed * dt;

      const p3 = i * 3;
      this.positions[p3] = p.x;
      this.positions[p3 + 1] = p.y;
      this.positions[p3 + 2] = p.z;
      this.colors[p3] = p.r;
      this.colors[p3 + 1] = p.g;
      this.colors[p3 + 2] = p.b;
      this.sizes[i] = p.baseSize * (1 + (p.endScale - 1) * u);
      this.alphas[i] = p.maxAlpha * (1 - u * u);
      this.rotations[i] = p.rot;
    }

    if (dirty) {
      (this.sprayGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (this.sprayGeo.attributes.aColor as THREE.BufferAttribute).needsUpdate = true;
      (this.sprayGeo.attributes.aSize as THREE.BufferAttribute).needsUpdate = true;
      (this.sprayGeo.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
      (this.sprayGeo.attributes.aRotation as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  public dispose(): void {
    this.sprayGeo.dispose();
    this.sprayMat.dispose();
    this.dropletTex.dispose();
    this.ringGeo.dispose();
    this.rippleTex.dispose();
    for (const r of this.rings) {
      (r.mesh.material as THREE.MeshBasicMaterial).dispose();
    }
  }
}
