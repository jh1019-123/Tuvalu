import * as THREE from 'three';
import { CookingStage } from '../types/game';

interface SimParticle {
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
  drag: number;
  turbulence: number;
  turbulenceFreq: number;
  phase: number;
  baseSize: number;
  endScale: number;
  rot: number;
  rotSpeed: number;
  r: number;
  g: number;
  b: number;
  maxAlpha: number;
  fadeInFrac: number;
}

interface LayerSpec {
  maxCount: number;
  texture: THREE.CanvasTexture;
  blending: THREE.Blending;
  softness: number;
}

const VERTEX_SHADER = `
  attribute float aSize;
  attribute float aAlpha;
  attribute float aRotation;
  attribute vec3 aColor;

  uniform float uPixelRatio;
  uniform float uPerspectiveScale;

  varying float vAlpha;
  varying float vRotation;
  varying vec3 vColor;

  void main() {
    vAlpha = aAlpha;
    vRotation = aRotation;
    vColor = aColor;

    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    float dist = max(0.6, -mvPosition.z);
    gl_PointSize = clamp(aSize * uPixelRatio * (uPerspectiveScale / dist), 1.5, 110.0);
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const FRAGMENT_SHADER = `
  uniform sampler2D uMap;

  varying float vAlpha;
  varying float vRotation;
  varying vec3 vColor;

  void main() {
    if (vAlpha <= 0.004) discard;

    vec2 centered = gl_PointCoord - vec2(0.5);
    float c = cos(vRotation);
    float s = sin(vRotation);
    vec2 rotated = vec2(
      centered.x * c - centered.y * s,
      centered.x * s + centered.y * c
    ) + vec2(0.5);

    if (rotated.x < 0.0 || rotated.x > 1.0 || rotated.y < 0.0 || rotated.y > 1.0) {
      discard;
    }

    vec4 tex = texture2D(uMap, rotated);
    float alpha = tex.a * vAlpha;
    if (alpha <= 0.004) discard;

    gl_FragColor = vec4(tex.rgb * vColor, alpha);
  }
`;

function createCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  return [canvas, ctx];
}

function hash2D(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function valueNoise2D(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2D(ix, iy);
  const b = hash2D(ix + 1, iy);
  const c = hash2D(ix, iy + 1);
  const d = hash2D(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm2D(x: number, y: number, octaves = 4): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    value += amp * valueNoise2D(x * freq, y * freq);
    freq *= 2.04;
    amp *= 0.5;
  }
  return value;
}

function buildSteamWispTexture(maxAniso: number): THREE.CanvasTexture {
  const size = 192;
  const [canvas, ctx] = createCanvas(size);
  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const nx = (px / size) * 2 - 1;
      const ny = (py / size) * 2 - 1;
      const dist = Math.hypot(nx, ny);

      // Curl-warped multi-octave fBm for billowing realistic steam wisps
      const warpX = fbm2D(nx * 2.2 + 3.1, ny * 2.2 + 1.7, 3) * 0.85;
      const warpY = fbm2D(nx * 2.2 + 8.4, ny * 2.2 + 5.2, 3) * 0.85;
      const densityNoise = fbm2D(nx * 2.6 + warpX, ny * 2.6 + warpY, 4);

      const radial = Math.max(0, 1 - dist);
      const radialFalloff = Math.pow(radial, 1.55);
      const wisp = Math.max(0, Math.min(1, (densityNoise - 0.16) * 1.45)) * radialFalloff;

      // Subtle warm-to-cool luminance variation inside cloud puffs
      const shade = Math.round(234 + densityNoise * 21);
      const idx = (py * size + px) * 4;
      data[idx] = shade;
      data[idx + 1] = Math.min(255, shade + 2);
      data[idx + 2] = 255;
      data[idx + 3] = Math.round(Math.min(1, wisp * 1.15) * 255);
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

function buildLiquidDropletTexture(maxAniso: number): THREE.CanvasTexture {
  const size = 128;
  const [canvas, ctx] = createCanvas(size);
  ctx.clearRect(0, 0, size, size);

  // Organic teardrop / splashed oil-or-water silhouette
  ctx.save();
  ctx.translate(size * 0.5, size * 0.54);
  ctx.beginPath();
  ctx.moveTo(0, -44);
  ctx.bezierCurveTo(18, -22, 36, 2, 32, 22);
  ctx.bezierCurveTo(28, 40, 14, 48, 0, 48);
  ctx.bezierCurveTo(-16, 48, -32, 38, -32, 20);
  ctx.bezierCurveTo(-34, 0, -16, -24, 0, -44);
  ctx.closePath();

  // Translucent glossy liquid body with bright Fresnel rim
  const bodyGrad = ctx.createRadialGradient(-8, 12, 4, 0, 10, 46);
  bodyGrad.addColorStop(0, 'rgba(255, 255, 255, 0.85)');
  bodyGrad.addColorStop(0.45, 'rgba(245, 248, 255, 0.92)');
  bodyGrad.addColorStop(0.84, 'rgba(255, 255, 255, 0.98)');
  bodyGrad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
  ctx.fillStyle = bodyGrad;
  ctx.fill();

  // Crisp specular reflection catchlight
  ctx.beginPath();
  ctx.ellipse(-11, 2, 7.5, 13, -0.35, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
  ctx.fill();

  // Secondary micro glint
  ctx.beginPath();
  ctx.arc(10, 26, 4.2, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
  ctx.fill();
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

function buildFoamBubbleTexture(maxAniso: number): THREE.CanvasTexture {
  const size = 128;
  const [canvas, ctx] = createCanvas(size);
  const cx = size * 0.5;
  const cy = size * 0.5;
  const r = size * 0.4;

  // Delicate translucent soap/broth bubble film
  const filmGrad = ctx.createRadialGradient(cx, cy, r * 0.15, cx, cy, r);
  filmGrad.addColorStop(0, 'rgba(255, 255, 255, 0.05)');
  filmGrad.addColorStop(0.65, 'rgba(235, 250, 255, 0.16)');
  filmGrad.addColorStop(0.88, 'rgba(255, 255, 255, 0.82)');
  filmGrad.addColorStop(0.96, 'rgba(220, 245, 255, 0.95)');
  filmGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = filmGrad;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();

  // Thin curved upper-left highlight arc
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
  ctx.lineWidth = 4.2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.74, Math.PI * 1.08, Math.PI * 1.48);
  ctx.stroke();

  // Small opposite rim bounce reflection
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.6)';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.78, Math.PI * 0.15, Math.PI * 0.36);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

function buildHerbSpiceFlakeTexture(maxAniso: number): THREE.CanvasTexture {
  const size = 128;
  const [canvas, ctx] = createCanvas(size);
  ctx.save();
  ctx.translate(size * 0.5, size * 0.5);

  // Irregular serrated organic chopped herb / seasoning flake shape
  ctx.beginPath();
  const points = 14;
  for (let i = 0; i < points; i++) {
    const a = (i / points) * Math.PI * 2;
    const rad =
      (i % 2 === 0 ? 38 : 26) *
      (0.8 + 0.35 * Math.sin(i * 2.3 + 0.6)) *
      (Math.abs(Math.cos(a)) * 0.35 + 0.72);
    const px = Math.cos(a) * rad;
    const py = Math.sin(a) * rad * 0.72;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();

  const flakeGrad = ctx.createLinearGradient(-34, -22, 34, 24);
  flakeGrad.addColorStop(0, '#ffffff');
  flakeGrad.addColorStop(0.55, '#e2e8f0');
  flakeGrad.addColorStop(1, '#94a3b8');
  ctx.fillStyle = flakeGrad;
  ctx.fill();

  // Organic center leaf vein / texture ridge
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(-26, 2);
  ctx.quadraticCurveTo(0, -6, 28, 1);
  ctx.stroke();
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

function buildEmberSparkTexture(maxAniso: number): THREE.CanvasTexture {
  const size = 128;
  const [canvas, ctx] = createCanvas(size);
  const cx = size * 0.5;
  const cy = size * 0.5;

  // Soft incandescent bloom
  const glow = ctx.createRadialGradient(cx, cy, 2, cx, cy, 56);
  glow.addColorStop(0, 'rgba(255, 255, 248, 1)');
  glow.addColorStop(0.18, 'rgba(255, 232, 165, 0.92)');
  glow.addColorStop(0.45, 'rgba(255, 160, 60, 0.42)');
  glow.addColorStop(0.75, 'rgba(234, 88, 12, 0.12)');
  glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, size, size);

  // Micro anisotropic spark streak
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-0.4);
  const streak = ctx.createLinearGradient(-40, 0, 40, 0);
  streak.addColorStop(0, 'rgba(255, 240, 200, 0)');
  streak.addColorStop(0.5, 'rgba(255, 250, 230, 0.85)');
  streak.addColorStop(1, 'rgba(255, 240, 200, 0)');
  ctx.fillStyle = streak;
  ctx.fillRect(-40, -2.5, 80, 5);
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

class ParticleLayer {
  public readonly points: THREE.Points;
  private readonly maxCount: number;
  private readonly items: SimParticle[];
  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private readonly sizes: Float32Array;
  private readonly alphas: Float32Array;
  private readonly rotations: Float32Array;
  private readonly material: THREE.ShaderMaterial;
  private readonly geometry: THREE.BufferGeometry;
  private readonly texture: THREE.CanvasTexture;
  private cursor = 0;

  constructor(spec: LayerSpec, pixelRatio: number) {
    this.maxCount = spec.maxCount;
    this.texture = spec.texture;
    this.items = Array.from({ length: spec.maxCount }, () => ({
      active: false,
      life: 0,
      maxLife: 1,
      x: 0,
      y: -999,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      gravity: 0,
      drag: 0,
      turbulence: 0,
      turbulenceFreq: 2,
      phase: 0,
      baseSize: 1,
      endScale: 1,
      rot: 0,
      rotSpeed: 0,
      r: 1,
      g: 1,
      b: 1,
      maxAlpha: 0.7,
      fadeInFrac: 0.15,
    }));

    this.positions = new Float32Array(spec.maxCount * 3);
    this.colors = new Float32Array(spec.maxCount * 3);
    this.sizes = new Float32Array(spec.maxCount);
    this.alphas = new Float32Array(spec.maxCount);
    this.rotations = new Float32Array(spec.maxCount);

    for (let i = 0; i < spec.maxCount; i++) {
      this.positions[i * 3 + 1] = -999;
    }

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('aColor', new THREE.BufferAttribute(this.colors, 3));
    this.geometry.setAttribute('aSize', new THREE.BufferAttribute(this.sizes, 1));
    this.geometry.setAttribute('aAlpha', new THREE.BufferAttribute(this.alphas, 1));
    this.geometry.setAttribute('aRotation', new THREE.BufferAttribute(this.rotations, 1));

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: spec.texture },
        uPixelRatio: { value: pixelRatio },
        uPerspectiveScale: { value: 360.0 },
      },
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: spec.blending,
    });

    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = spec.blending === THREE.AdditiveBlending ? 6 : 5;
  }

  public spawn(opts: {
    x: number;
    y: number;
    z: number;
    vx: number;
    vy: number;
    vz: number;
    maxLife: number;
    baseSize: number;
    endScale: number;
    colorHex: number;
    maxAlpha: number;
    gravity?: number;
    drag?: number;
    turbulence?: number;
    turbulenceFreq?: number;
    rot?: number;
    rotSpeed?: number;
    fadeInFrac?: number;
  }): void {
    // Prefer inactive slot, otherwise recycle oldest circular cursor slot
    let slotIdx = -1;
    for (let i = 0; i < this.maxCount; i++) {
      const idx = (this.cursor + i) % this.maxCount;
      if (!this.items[idx].active) {
        slotIdx = idx;
        break;
      }
    }
    if (slotIdx === -1) {
      slotIdx = this.cursor;
    }
    this.cursor = (slotIdx + 1) % this.maxCount;

    const p = this.items[slotIdx];
    p.active = true;
    p.life = 0;
    p.maxLife = opts.maxLife;
    p.x = opts.x;
    p.y = opts.y;
    p.z = opts.z;
    p.vx = opts.vx;
    p.vy = opts.vy;
    p.vz = opts.vz;
    p.gravity = opts.gravity ?? 0;
    p.drag = opts.drag ?? 0;
    p.turbulence = opts.turbulence ?? 0;
    p.turbulenceFreq = opts.turbulenceFreq ?? 2.5;
    p.phase = Math.random() * Math.PI * 2;
    p.baseSize = opts.baseSize;
    p.endScale = opts.endScale;
    p.rot = opts.rot ?? Math.random() * Math.PI * 2;
    p.rotSpeed = opts.rotSpeed ?? 0;
    p.maxAlpha = opts.maxAlpha;
    p.fadeInFrac = opts.fadeInFrac ?? 0.14;

    const hex = opts.colorHex;
    p.r = ((hex >> 16) & 0xff) / 255;
    p.g = ((hex >> 8) & 0xff) / 255;
    p.b = (hex & 0xff) / 255;
  }

  public update(dt: number, elapsed: number, windDriftX: number, pixelRatio: number): void {
    this.material.uniforms.uPixelRatio.value = pixelRatio;
    let anyDirty = false;

    for (let i = 0; i < this.maxCount; i++) {
      const p = this.items[i];
      if (!p.active) {
        if (this.alphas[i] !== 0) {
          this.alphas[i] = 0;
          this.positions[i * 3 + 1] = -999;
          anyDirty = true;
        }
        continue;
      }

      anyDirty = true;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        this.alphas[i] = 0;
        this.positions[i * 3 + 1] = -999;
        continue;
      }

      const u = p.life / p.maxLife;
      p.vy += p.gravity * dt;
      if (p.drag > 0) {
        const damp = Math.exp(-p.drag * dt);
        p.vx *= damp;
        p.vz *= damp;
      }

      if (p.turbulence > 0) {
        const swirl = Math.sin(elapsed * p.turbulenceFreq + p.phase + u * 4.0) * p.turbulence;
        const swirlZ = Math.cos(elapsed * p.turbulenceFreq * 0.85 + p.phase) * p.turbulence;
        p.x += (p.vx + swirl + windDriftX * u) * dt;
        p.z += (p.vz + swirlZ) * dt;
      } else {
        p.x += (p.vx + windDriftX * u * 0.35) * dt;
        p.z += p.vz * dt;
      }
      p.y += p.vy * dt;
      p.rot += p.rotSpeed * dt;

      const fadeIn = p.fadeInFrac > 0 ? Math.min(1, u / p.fadeInFrac) : 1;
      const fadeOut = 1 - u * u;
      const alpha = p.maxAlpha * fadeIn * fadeOut;

      const p3 = i * 3;
      this.positions[p3] = p.x;
      this.positions[p3 + 1] = p.y;
      this.positions[p3 + 2] = p.z;
      this.colors[p3] = p.r;
      this.colors[p3 + 1] = p.g;
      this.colors[p3 + 2] = p.b;
      this.sizes[i] = p.baseSize * (1 + (p.endScale - 1) * u);
      this.alphas[i] = alpha;
      this.rotations[i] = p.rot;
    }

    if (anyDirty) {
      (this.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (this.geometry.attributes.aColor as THREE.BufferAttribute).needsUpdate = true;
      (this.geometry.attributes.aSize as THREE.BufferAttribute).needsUpdate = true;
      (this.geometry.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
      (this.geometry.attributes.aRotation as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  public clear(): void {
    for (let i = 0; i < this.maxCount; i++) {
      this.items[i].active = false;
      this.alphas[i] = 0;
      this.positions[i * 3 + 1] = -999;
    }
    (this.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.geometry.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }
}

export interface CookingParticleAnchors {
  sinkPos: THREE.Vector3;
  boardPos: THREE.Vector3;
  potLiquidPos: THREE.Vector3;
  emberPos: THREE.Vector3;
  playerPlatePos: THREE.Vector3;
  rivalPlatePos: THREE.Vector3;
}

export class CookingParticleSystem {
  public readonly group = new THREE.Group();

  private readonly steamLayer: ParticleLayer;
  private readonly dropletLayer: ParticleLayer;
  private readonly bubbleLayer: ParticleLayer;
  private readonly herbLayer: ParticleLayer;
  private readonly emberLayer: ParticleLayer;

  private steamAccum = 0;
  private oilAccum = 0;
  private bubbleAccum = 0;
  private emberAccum = 0;
  private washAccum = 0;
  private prepAccum = 0;
  private plateSteamAccum = 0;

  constructor(maxAnisotropy: number, pixelRatio: number) {
    this.steamLayer = new ParticleLayer(
      {
        maxCount: 140,
        texture: buildSteamWispTexture(maxAnisotropy),
        blending: THREE.NormalBlending,
        softness: 1.0,
      },
      pixelRatio,
    );

    this.dropletLayer = new ParticleLayer(
      {
        maxCount: 150,
        texture: buildLiquidDropletTexture(maxAnisotropy),
        blending: THREE.NormalBlending,
        softness: 0.7,
      },
      pixelRatio,
    );

    this.bubbleLayer = new ParticleLayer(
      {
        maxCount: 90,
        texture: buildFoamBubbleTexture(maxAnisotropy),
        blending: THREE.NormalBlending,
        softness: 0.9,
      },
      pixelRatio,
    );

    this.herbLayer = new ParticleLayer(
      {
        maxCount: 80,
        texture: buildHerbSpiceFlakeTexture(maxAnisotropy),
        blending: THREE.NormalBlending,
        softness: 0.4,
      },
      pixelRatio,
    );

    this.emberLayer = new ParticleLayer(
      {
        maxCount: 110,
        texture: buildEmberSparkTexture(maxAnisotropy),
        blending: THREE.AdditiveBlending,
        softness: 1.0,
      },
      pixelRatio,
    );

    this.group.add(
      this.steamLayer.points,
      this.bubbleLayer.points,
      this.dropletLayer.points,
      this.herbLayer.points,
      this.emberLayer.points,
    );
  }

  public clear(): void {
    this.steamLayer.clear();
    this.dropletLayer.clear();
    this.bubbleLayer.clear();
    this.herbLayer.clear();
    this.emberLayer.clear();
  }

  public triggerStageBurst(
    stage: 'wash' | 'prep' | 'cook' | 'judging',
    anchors: CookingParticleAnchors,
    colorHex: number,
  ): void {
    if (stage === 'wash') {
      // Energetic sink water splash + iridescent soap bubbles
      const origin = anchors.sinkPos;
      for (let i = 0; i < 16; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 0.7 + Math.random() * 1.45;
        this.dropletLayer.spawn({
          x: origin.x + (Math.random() - 0.5) * 0.48,
          y: origin.y + 0.05,
          z: origin.z + (Math.random() - 0.5) * 0.34,
          vx: Math.cos(ang) * spd,
          vy: 1.3 + Math.random() * 1.6,
          vz: Math.sin(ang) * spd,
          gravity: -6.8,
          drag: 0.8,
          maxLife: 0.45 + Math.random() * 0.3,
          baseSize: 0.14 + Math.random() * 0.11,
          endScale: 0.5,
          colorHex: Math.random() > 0.3 ? 0xe0f2fe : 0x7dd3fc,
          maxAlpha: 0.9,
          fadeInFrac: 0.05,
        });
      }
      for (let i = 0; i < 9; i++) {
        this.bubbleLayer.spawn({
          x: origin.x + (Math.random() - 0.5) * 0.65,
          y: origin.y + 0.06,
          z: origin.z + (Math.random() - 0.5) * 0.4,
          vx: (Math.random() - 0.5) * 0.45,
          vy: 0.65 + Math.random() * 0.8,
          vz: (Math.random() - 0.5) * 0.45,
          gravity: 0.12,
          turbulence: 0.35,
          maxLife: 0.9 + Math.random() * 0.55,
          baseSize: 0.17 + Math.random() * 0.13,
          endScale: 1.35,
          colorHex: Math.random() > 0.5 ? 0xf0f9ff : 0xbae6fd,
          maxAlpha: 0.85,
          fadeInFrac: 0.1,
        });
      }
    } else if (stage === 'prep') {
      // Crisp chopped herb flakes + fresh citrus/fish mist droplets
      const origin = anchors.boardPos;
      for (let i = 0; i < 14; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 0.55 + Math.random() * 1.25;
        this.herbLayer.spawn({
          x: origin.x + (Math.random() - 0.5) * 0.44,
          y: origin.y + 0.06,
          z: origin.z + (Math.random() - 0.5) * 0.28,
          vx: Math.cos(ang) * spd,
          vy: 1.15 + Math.random() * 1.25,
          vz: Math.sin(ang) * spd,
          gravity: -5.4,
          drag: 1.2,
          rotSpeed: (Math.random() - 0.5) * 14,
          maxLife: 0.55 + Math.random() * 0.3,
          baseSize: 0.16 + Math.random() * 0.1,
          endScale: 0.75,
          colorHex: i % 3 === 0 ? colorHex : i % 2 === 0 ? 0x4ade80 : 0xfde047,
          maxAlpha: 0.94,
          fadeInFrac: 0.04,
        });
      }
      for (let i = 0; i < 8; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 0.6 + Math.random() * 1.1;
        this.dropletLayer.spawn({
          x: origin.x + (Math.random() - 0.5) * 0.38,
          y: origin.y + 0.05,
          z: origin.z + (Math.random() - 0.5) * 0.24,
          vx: Math.cos(ang) * spd,
          vy: 0.9 + Math.random() * 1.1,
          vz: Math.sin(ang) * spd,
          gravity: -5.8,
          maxLife: 0.4 + Math.random() * 0.25,
          baseSize: 0.11 + Math.random() * 0.08,
          endScale: 0.5,
          colorHex: 0xfef9c3,
          maxAlpha: 0.8,
          fadeInFrac: 0.05,
        });
      }
    } else if (stage === 'cook') {
      // Pot splatter + rising dense steam puff
      this.triggerPotDropSplash(anchors, colorHex);
    } else {
      // Judging savory aroma + celebration shimmer
      const origin = anchors.playerPlatePos;
      for (let i = 0; i < 10; i++) {
        this.emberLayer.spawn({
          x: origin.x + (Math.random() - 0.5) * 0.6,
          y: origin.y + 0.15,
          z: origin.z + (Math.random() - 0.5) * 0.6,
          vx: (Math.random() - 0.5) * 0.9,
          vy: 0.8 + Math.random() * 1.2,
          vz: (Math.random() - 0.5) * 0.9,
          gravity: -1.4,
          maxLife: 0.85 + Math.random() * 0.45,
          baseSize: 0.22 + Math.random() * 0.14,
          endScale: 0.25,
          colorHex,
          maxAlpha: 0.9,
          fadeInFrac: 0.08,
        });
      }
    }
  }

  public triggerPotDropSplash(anchors: CookingParticleAnchors, colorHex: number): void {
    const pot = anchors.potLiquidPos;

    // Hot golden oil & broth splatter arcing from the pot
    for (let i = 0; i < 18; i++) {
      const ang = Math.random() * Math.PI * 2;
      const radial = 0.08 + Math.random() * 0.28;
      const spd = 0.8 + Math.random() * 1.55;
      this.dropletLayer.spawn({
        x: pot.x + Math.cos(ang) * radial,
        y: pot.y + 0.04,
        z: pot.z + Math.sin(ang) * radial,
        vx: Math.cos(ang) * spd,
        vy: 1.5 + Math.random() * 1.8,
        vz: Math.sin(ang) * spd,
        gravity: -7.4,
        drag: 0.5,
        maxLife: 0.42 + Math.random() * 0.28,
        baseSize: 0.14 + Math.random() * 0.11,
        endScale: 0.45,
        colorHex: i % 4 === 0 ? colorHex : i % 2 === 0 ? 0xfbbf24 : 0xfef08a,
        maxAlpha: 0.94,
        fadeInFrac: 0.04,
      });
    }

    // Immediate sizzle steam plume
    for (let i = 0; i < 9; i++) {
      this.steamLayer.spawn({
        x: pot.x + (Math.random() - 0.5) * 0.42,
        y: pot.y + 0.1,
        z: pot.z + (Math.random() - 0.5) * 0.42,
        vx: (Math.random() - 0.5) * 0.4,
        vy: 0.85 + Math.random() * 0.65,
        vz: (Math.random() - 0.5) * 0.4,
        turbulence: 0.35,
        turbulenceFreq: 2.4,
        rotSpeed: (Math.random() - 0.5) * 0.9,
        maxLife: 1.25 + Math.random() * 0.55,
        baseSize: 0.42 + Math.random() * 0.22,
        endScale: 2.35,
        colorHex: 0xf8fafc,
        maxAlpha: 0.42,
        fadeInFrac: 0.16,
      });
    }
  }

  public triggerFanGust(anchors: CookingParticleAnchors, heatLevel: number): void {
    const ember = anchors.emberPos;
    const pot = anchors.potLiquidPos;

    // Swirling glowing charcoal embers surging around the pot
    for (let i = 0; i < 16; i++) {
      const ang = Math.random() * Math.PI * 2;
      const r = 0.36 + Math.random() * 0.28;
      this.emberLayer.spawn({
        x: ember.x + Math.cos(ang) * r,
        y: ember.y + 0.06,
        z: ember.z + Math.sin(ang) * r,
        vx: Math.cos(ang + 1.1) * (0.5 + Math.random() * 0.85),
        vy: 1.3 + heatLevel * 1.1 + Math.random() * 1.1,
        vz: Math.sin(ang + 1.1) * (0.5 + Math.random() * 0.85),
        gravity: -0.6,
        drag: 0.9,
        turbulence: 0.55,
        turbulenceFreq: 4.5,
        maxLife: 0.6 + Math.random() * 0.45,
        baseSize: 0.18 + Math.random() * 0.16,
        endScale: 0.22,
        colorHex: Math.random() > 0.35 ? 0xfb923c : 0xfef08a,
        maxAlpha: 0.96,
        fadeInFrac: 0.06,
      });
    }

    // Extra sizzling oil droplets popping from sudden heat surge
    for (let i = 0; i < 8; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 0.65 + Math.random() * 1.15;
      this.dropletLayer.spawn({
        x: pot.x + (Math.random() - 0.5) * 0.35,
        y: pot.y + 0.05,
        z: pot.z + (Math.random() - 0.5) * 0.35,
        vx: Math.cos(ang) * spd,
        vy: 1.25 + heatLevel * 1.1 + Math.random() * 0.9,
        vz: Math.sin(ang) * spd,
        gravity: -7.2,
        maxLife: 0.4 + Math.random() * 0.25,
        baseSize: 0.12 + Math.random() * 0.09,
        endScale: 0.45,
        colorHex: Math.random() > 0.4 ? 0xfbbf24 : 0xfde68a,
        maxAlpha: 0.92,
        fadeInFrac: 0.04,
      });
    }

    // Thick gust of curling steam kicked up from pot
    for (let i = 0; i < 4; i++) {
      this.steamLayer.spawn({
        x: pot.x + (Math.random() - 0.5) * 0.38,
        y: pot.y + 0.12,
        z: pot.z + (Math.random() - 0.5) * 0.38,
        vx: (Math.random() - 0.5) * 0.35,
        vy: 1.05 + heatLevel * 0.8 + Math.random() * 0.45,
        vz: (Math.random() - 0.5) * 0.35,
        turbulence: 0.48,
        turbulenceFreq: 3.1,
        rotSpeed: (Math.random() - 0.5) * 1.2,
        maxLife: 1.2 + Math.random() * 0.5,
        baseSize: 0.46 + Math.random() * 0.2,
        endScale: 2.5,
        colorHex: 0xffffff,
        maxAlpha: 0.38,
        fadeInFrac: 0.15,
      });
    }
  }

  public update(
    dt: number,
    elapsed: number,
    stage: CookingStage,
    heatLevel: number,
    windStrength: number,
    anchors: CookingParticleAnchors,
    pixelRatio: number,
    inKitchen = false,
  ): void {
    // 1. Always emit realistic ambient steam/aroma & sizzling oil from the cooking pot while inside the kitchen
    if (stage !== 'none' || inKitchen) {
      const pot = anchors.potLiquidPos;
      const ember = anchors.emberPos;

      const isHotCook = stage === 'cook' || stage === 'waiting_opponent';
      const activeHeat = isHotCook
        ? heatLevel
        : stage === 'prep'
          ? 0.42
          : stage === 'wash'
            ? 0.28
            : stage === 'none'
              ? 0.18
              : 0.34;

      // Soft curling steam wisps rising from the pot in every stage (scaling sharply from wash -> prep -> cook)
      const steamRate = isHotCook
        ? 14 + activeHeat * 26
        : stage === 'prep'
          ? 8.5
          : stage === 'wash'
            ? 6.0
            : stage === 'none'
              ? 3.6
              : 6.5;
      this.steamAccum += dt * steamRate;
      while (this.steamAccum >= 1) {
        this.steamAccum -= 1;
        const r = Math.random() * 0.38;
        const ang = Math.random() * Math.PI * 2;
        this.steamLayer.spawn({
          x: pot.x + Math.cos(ang) * r,
          y: pot.y + 0.06,
          z: pot.z + Math.sin(ang) * r,
          vx: (Math.random() - 0.5) * 0.16,
          vy: (isHotCook ? 0.72 + activeHeat * 0.8 : 0.48 + activeHeat * 0.35) + Math.random() * 0.28,
          vz: (Math.random() - 0.5) * 0.16,
          turbulence: isHotCook ? 0.3 + activeHeat * 0.25 : 0.18,
          turbulenceFreq: 2.0 + Math.random() * 1.1,
          rotSpeed: (Math.random() - 0.5) * 0.9,
          maxLife: isHotCook ? 1.4 + Math.random() * 0.7 : 1.5 + Math.random() * 0.65,
          baseSize: (isHotCook ? 0.38 + activeHeat * 0.18 : 0.31) + Math.random() * 0.16,
          endScale: isHotCook ? 2.45 + activeHeat * 0.65 : 2.0,
          colorHex: isHotCook && activeHeat > 0.65 ? 0xfffbeb : 0xf1f5f9,
          maxAlpha: isHotCook ? 0.26 + activeHeat * 0.18 : 0.19,
          fadeInFrac: 0.18,
        });
      }

      // Pot simmering/boiling bubbles & hot sizzling oil splatters (subtle during wash, warmer during prep, intense during cook)
      const oilRate = isHotCook
        ? 12 + activeHeat * 28
        : stage === 'prep'
          ? 5.2
          : stage === 'wash'
            ? 2.6
            : stage === 'none'
              ? 1.1
              : 2.4;
      this.oilAccum += dt * oilRate;
      while (this.oilAccum >= 1) {
        this.oilAccum -= 1;
        const r = Math.random() * 0.38;
        const ang = Math.random() * Math.PI * 2;
        const outSpd = (isHotCook ? 0.52 + activeHeat * 1.05 : 0.32 + activeHeat * 0.35) * (0.5 + Math.random() * 0.85);
        this.dropletLayer.spawn({
          x: pot.x + Math.cos(ang) * r,
          y: pot.y + 0.04,
          z: pot.z + Math.sin(ang) * r,
          vx: Math.cos(ang) * outSpd,
          vy: (isHotCook ? 1.05 + activeHeat * 1.45 : 0.72 + activeHeat * 0.45) + Math.random() * 0.68,
          vz: Math.sin(ang) * outSpd,
          gravity: -7.5,
          drag: 0.4,
          maxLife: 0.36 + Math.random() * 0.24,
          baseSize: (isHotCook ? 0.12 + activeHeat * 0.055 : 0.09) + Math.random() * 0.05,
          endScale: 0.5,
          colorHex: Math.random() > 0.35 ? 0xfbbf24 : Math.random() > 0.5 ? 0xfde68a : 0xf59e0b,
          maxAlpha: isHotCook ? 0.94 : 0.72,
          fadeInFrac: 0.04,
        });

        // Micro oil sizzle pop spark at high heat
        if ((isHotCook && Math.random() < 0.4 + activeHeat * 0.42) || (stage === 'prep' && Math.random() < 0.22)) {
          this.emberLayer.spawn({
            x: pot.x + Math.cos(ang) * r,
            y: pot.y + 0.06,
            z: pot.z + Math.sin(ang) * r,
            vx: Math.cos(ang) * outSpd * 0.7,
            vy: 0.85 + Math.random() * 0.95,
            vz: Math.sin(ang) * outSpd * 0.7,
            gravity: -4.2,
            maxLife: 0.22 + Math.random() * 0.16,
            baseSize: 0.12 + Math.random() * 0.08,
            endScale: 0.2,
            colorHex: 0xfef08a,
            maxAlpha: 0.88,
            fadeInFrac: 0.05,
          });
        }
      }

      // Boiling broth surface bubbles inside the pot
      const bubbleRate = isHotCook ? 9 + activeHeat * 20 : stage === 'prep' ? 4.5 : 2.8;
      this.bubbleAccum += dt * bubbleRate;
      while (this.bubbleAccum >= 1) {
        this.bubbleAccum -= 1;
        const r = Math.random() * 0.41;
        const ang = Math.random() * Math.PI * 2;
        this.bubbleLayer.spawn({
          x: pot.x + Math.cos(ang) * r,
          y: pot.y + 0.03,
          z: pot.z + Math.sin(ang) * r,
          vx: (Math.random() - 0.5) * 0.08,
          vy: 0.15 + Math.random() * 0.22,
          vz: (Math.random() - 0.5) * 0.08,
          maxLife: 0.28 + Math.random() * 0.25,
          baseSize: 0.095 + Math.random() * 0.09,
          endScale: 1.55,
          colorHex: 0xfef3c7,
          maxAlpha: isHotCook ? 0.85 : 0.55,
          fadeInFrac: 0.12,
        });
      }

      // Rising glowing charcoal embers from beneath the pot
      const emberRate = isHotCook ? 8 + activeHeat * 20 : stage === 'prep' ? 4.0 : 2.4;
      this.emberAccum += dt * emberRate;
      while (this.emberAccum >= 1) {
        this.emberAccum -= 1;
        const ang = Math.random() * Math.PI * 2;
        const rad = 0.34 + Math.random() * 0.24;
        this.emberLayer.spawn({
          x: ember.x + Math.cos(ang) * rad,
          y: ember.y + 0.04,
          z: ember.z + Math.sin(ang) * rad,
          vx: Math.cos(ang + 1.2) * (0.18 + Math.random() * 0.24),
          vy: (isHotCook ? 0.78 + activeHeat * 0.85 : 0.48) + Math.random() * 0.45,
          vz: Math.sin(ang + 1.2) * (0.18 + Math.random() * 0.24),
          turbulence: 0.26,
          turbulenceFreq: 3.4,
          maxLife: 0.75 + Math.random() * 0.55,
          baseSize: 0.12 + Math.random() * 0.11,
          endScale: 0.25,
          colorHex: Math.random() > 0.35 ? 0xf97316 : 0xfde047,
          maxAlpha: isHotCook ? 0.92 : 0.55,
          fadeInFrac: 0.1,
        });
      }
    }

    // 2. Stage-specific Station VFX
    if (stage === 'wash') {
      // Continuous running faucet mist & glistening soap bubbles at Washing Sink
      this.washAccum += dt * 15;
      while (this.washAccum >= 1) {
        this.washAccum -= 1;
        const sink = anchors.sinkPos;
        if (Math.random() < 0.65) {
          this.dropletLayer.spawn({
            x: sink.x + (Math.random() - 0.5) * 0.36,
            y: sink.y + 0.05,
            z: sink.z + (Math.random() - 0.5) * 0.24,
            vx: (Math.random() - 0.5) * 0.65,
            vy: 0.75 + Math.random() * 0.7,
            vz: (Math.random() - 0.5) * 0.65,
            gravity: -6.2,
            maxLife: 0.38 + Math.random() * 0.22,
            baseSize: 0.09 + Math.random() * 0.07,
            endScale: 0.5,
            colorHex: Math.random() > 0.4 ? 0xe0f2fe : 0x7dd3fc,
            maxAlpha: 0.82,
            fadeInFrac: 0.06,
          });
        } else {
          this.bubbleLayer.spawn({
            x: sink.x + (Math.random() - 0.5) * 0.55,
            y: sink.y + 0.04,
            z: sink.z + (Math.random() - 0.5) * 0.34,
            vx: (Math.random() - 0.5) * 0.22,
            vy: 0.45 + Math.random() * 0.5,
            vz: (Math.random() - 0.5) * 0.22,
            turbulence: 0.22,
            maxLife: 0.85 + Math.random() * 0.5,
            baseSize: 0.13 + Math.random() * 0.11,
            endScale: 1.35,
            colorHex: 0xe0f2fe,
            maxAlpha: 0.78,
            fadeInFrac: 0.12,
          });
        }
      }
    } else if (stage === 'prep') {
      // Gentle seasoning & fresh herb aroma motes over the Cutting Board
      this.prepAccum += dt * 7;
      while (this.prepAccum >= 1) {
        this.prepAccum -= 1;
        const board = anchors.boardPos;
        this.herbLayer.spawn({
          x: board.x + (Math.random() - 0.5) * 0.5,
          y: board.y + 0.08,
          z: board.z + (Math.random() - 0.5) * 0.3,
          vx: (Math.random() - 0.5) * 0.35,
          vy: 0.45 + Math.random() * 0.45,
          vz: (Math.random() - 0.5) * 0.35,
          gravity: -1.8,
          rotSpeed: (Math.random() - 0.5) * 6,
          maxLife: 0.65 + Math.random() * 0.35,
          baseSize: 0.11 + Math.random() * 0.07,
          endScale: 0.8,
          colorHex: Math.random() > 0.45 ? 0x4ade80 : 0xfef08a,
          maxAlpha: 0.72,
          fadeInFrac: 0.1,
        });
      }
    } else if (stage === 'judging' || stage === 'result') {
      // Hot freshly-plated aroma wisps rising off both Judge Table plates
      this.plateSteamAccum += dt * 7;
      while (this.plateSteamAccum >= 1) {
        this.plateSteamAccum -= 1;
        const plate = Math.random() > 0.5 ? anchors.playerPlatePos : anchors.rivalPlatePos;
        this.steamLayer.spawn({
          x: plate.x + (Math.random() - 0.5) * 0.28,
          y: plate.y + 0.12,
          z: plate.z + (Math.random() - 0.5) * 0.28,
          vx: (Math.random() - 0.5) * 0.1,
          vy: 0.45 + Math.random() * 0.25,
          vz: (Math.random() - 0.5) * 0.1,
          turbulence: 0.15,
          turbulenceFreq: 1.8,
          rotSpeed: (Math.random() - 0.5) * 0.6,
          maxLife: 1.35 + Math.random() * 0.45,
          baseSize: 0.24 + Math.random() * 0.12,
          endScale: 1.9,
          colorHex: 0xfffbeb,
          maxAlpha: 0.2,
          fadeInFrac: 0.2,
        });
      }
    }

    const windDriftX = (windStrength - 1.0) * 0.22;
    this.steamLayer.update(dt, elapsed, windDriftX, pixelRatio);
    this.bubbleLayer.update(dt, elapsed, windDriftX * 0.5, pixelRatio);
    this.dropletLayer.update(dt, elapsed, windDriftX * 0.3, pixelRatio);
    this.herbLayer.update(dt, elapsed, windDriftX * 0.4, pixelRatio);
    this.emberLayer.update(dt, elapsed, windDriftX * 0.6, pixelRatio);
  }

  public dispose(): void {
    this.steamLayer.dispose();
    this.dropletLayer.dispose();
    this.bubbleLayer.dispose();
    this.herbLayer.dispose();
    this.emberLayer.dispose();
  }
}
