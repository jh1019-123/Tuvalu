import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  FISH_CATALOG,
  FISH_TIERS,
  INGREDIENT_CATALOG,
  OUTER_ISLANDS,
  WEATHER_CATALOG,
} from '../data/tuvaluData';
import {
  CookingStage,
  FishSpecies,
  FishTier,
  FishingPhase,
  IslandId,
  MapZone,
  RivalChef,
  WeatherId,
} from '../types/game';
import {
  buildBoatDockGroup,
  buildBoatGroup,
  buildCharacterGroup,
  buildCoastalBoulderCluster,
  buildFishCrateStackGroup,
  buildFishMesh,
  buildGatherNodeGroup,
  buildKitchenFaleGroup,
  buildLookoutLightTowerGroup,
  buildPalmTreeGroup,
  buildPierGroup,
  buildSeaStackGroup,
  buildWoodenBenchGroup,
  CharacterRig,
  KitchenBuildingRefs,
} from './models';
import { createProceduralTextures, ProceduralTextureSet } from './textures';
import { CookingParticleAnchors, CookingParticleSystem } from './cookingParticles';
import { FishingEffects } from './fishingEffects';

const _vec3A = new THREE.Vector3();
const _vec3B = new THREE.Vector3();
const _camTargetPos = new THREE.Vector3();
const _camTargetLook = new THREE.Vector3();
const _rayMouse = new THREE.Vector2();

const FUNAFUTI_DOCK_BOAT_POS = new THREE.Vector3(34.6, 0, -5.5);
const BOAT_SPEED = 5.8; // ~175u / 5.8 = ~30s sail to outer islands

interface ParticleItem {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  active: boolean;
}

export interface SailingTelemetry {
  target: IslandId;
  distance: number;
  etaSeconds: number;
  arrivedIsland: IslandId | null;
}

export interface TuvaluWorldCallbacks {
  onZoneAutoSwitch?: (zone: MapZone) => void;
  onStationClick?: (action: string) => void;
  onNearStationChange?: (station: string | null) => void;
  onCanCastChange?: (canCast: boolean) => void;
  onSailingUpdate?: (info: SailingTelemetry) => void;
  onAutoBoardBoat?: (target: IslandId) => void;
}

export type BattleOutcomeMotion = 'none' | 'won' | 'lost' | 'draw';

export class TuvaluWorld {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private textures: ProceduralTextureSet;
  private isSoftwareGl: boolean;
  private pixelRatio: number;

  private frameId = 0;
  private disposed = false;
  private clock = new THREE.Clock();
  private elapsed = 0;

  // Input state
  private heldKeys = new Set<string>();
  private virtualMoveX = 0;
  private virtualMoveZ = 0;
  private raycaster = new THREE.Raycaster();
  private callbacks: TuvaluWorldCallbacks;

  // World Actors & Refs
  private player: CharacterRig;
  private playerShadow: THREE.Mesh;
  private judgeNpc: CharacterRig;
  private rivalNpc: CharacterRig;
  private kitchen: KitchenBuildingRefs;
  private palmTrees: THREE.Group[] = [];
  private gatherNodes: {
    group: THREE.Group;
    ring: THREE.Object3D | null;
    islandId: Exclude<IslandId, 'funafuti'>;
    ingredientId: string;
    worldX: number;
    worldZ: number;
  }[] = [];
  private gatherCooldownActive: Record<string, boolean> = {};
  private ambientFishes: { group: THREE.Group; angle: number; radius: number; speed: number; depth: number }[] = [];
  private lookoutBeaconHead: THREE.Group | null = null;
  private seaFoamRings: THREE.Mesh[] = [];
  private seaStackColliders: { x: number; z: number; r: number }[] = [];
  private islandPropColliders: { x: number; z: number; r: number }[] = [];
  private jumpingFishes: {
    group: THREE.Group;
    startX: number;
    startZ: number;
    endX: number;
    endZ: number;
    phase: 'wait' | 'leap';
    timer: number;
    waitDur: number;
    leapDur: number;
    peakY: number;
    exitSplashed: boolean;
    enterSplashed: boolean;
  }[] = [];

  // Boat, Boarding & Sailing state
  private boat: { root: THREE.Group; seatAnchor: THREE.Object3D };
  private boatYaw = Math.PI / 2;
  private currentIsland: IslandId = 'funafuti';
  private sailingTarget: IslandId = 'nanumea';
  private autoSail = false;
  private sailingElapsed = 0;
  private sailingEmitTimer = 0;
  private boarding: {
    active: boolean;
    t: number;
    duration: number;
    startPos: THREE.Vector3;
    targetIsland: IslandId;
  } | null = null;

  // Player Jump Physics & Extra Action Motions
  private playerVy = 0;
  private isGrounded = true;
  private gatheringActive = false;
  private gatherSwingTimer = 0;
  private battleOutcome: BattleOutcomeMotion = 'none';
  private battleOutcomeTimer = 0;

  // Fishing visuals
  private bobber: THREE.Group;
  private fishingLine: THREE.Line;
  private readonly linePointCount = 13;
  private linePositions = new Float32Array(13 * 3);
  private castOrigin = new THREE.Vector3();
  private castTarget = new THREE.Vector3(0, 0.04, 17.5);
  private bobberBaseX = 0;
  private bobberBaseZ = 17.5;
  private fishingPhaseTimer = 0;
  private fishingEffects!: FishingEffects;
  private caughtFishShowcase: THREE.Group | null = null;
  private boardFishMesh: THREE.Group | null = null;
  private platePlayerItems: THREE.Object3D[] = [];
  private plateRivalItems: THREE.Object3D[] = [];
  private potDropItems: { mesh: THREE.Object3D; t: number; startX: number; colorHex: number }[] = [];
  private introShowcaseItems: {
    group: THREE.Group;
    basePos: THREE.Vector3;
    colorHex: number;
    state: 'hover' | 'dropping' | 'done';
    t: number;
  }[] = [];
  private potDropTimer = 0;
  private fanSwingTimer = 0;

  // Water shader uniform
  private waterUniforms = { uTime: { value: 0 } };

  // Camera & state sync
  private screenMode: 'title' | 'playing' = 'title';
  private zone: MapZone = 'fishing';
  private fishingPhase: FishingPhase = 'idle';
  private hookedTier: FishTier = 'common';
  private reelSplashTimer = 0;
  private cookingStage: CookingStage = 'none';
  private heatLevel = 0.5;
  private cameraLookCurrent = new THREE.Vector3(0, 1.4, 2);
  private cameraOrbitYaw = 0;
  private cameraOrbitPitch = 0;
  private cameraDrag: {
    pointerId: number;
    lastX: number;
    lastY: number;
    totalDist: number;
    allowOrbit: boolean;
  } | null = null;
  private shakeIntensity = 0;
  private nearStation: string | null = null;
  private lastCanCast = true;
  private stationCheckTimer = 0;

  // Dynamic Weather & Judge Evaluation Animation
  private hemiLight!: THREE.HemisphereLight;
  private sunLight!: THREE.DirectionalLight;
  private kitchenFillLight!: THREE.PointLight;
  private currentWeather: WeatherId = 'sunny';
  private weatherWindStrength = 1.0;
  private skyTargetColor = new THREE.Color(0x7be0ef);
  private fogTargetColor = new THREE.Color(0x7be0ef);
  private sunTargetColor = new THREE.Color(0xfff1d6);
  private hemiTargetColor = new THREE.Color(0xa5f3fc);
  private rainLines: THREE.LineSegments | null = null;
  private rainPositions: Float32Array | null = null;
  private rainCount = 160;
  private judgingTone: 'impressed' | 'good' | 'critical' = 'good';
  private judgingAnimTimer = 0;

  // Pooled Particles
  private particles: ParticleItem[] = [];
  private particleGroup = new THREE.Group();
  private cookingParticles: CookingParticleSystem;
  private particleAnchors: CookingParticleAnchors = {
    sinkPos: new THREE.Vector3(-3.4, 1.98, -12.1),
    boardPos: new THREE.Vector3(0, 2.17, -12.1),
    potLiquidPos: new THREE.Vector3(3.4, 2.55, -12.1),
    emberPos: new THREE.Vector3(3.4, 1.93, -12.1),
    playerPlatePos: new THREE.Vector3(0.75, 1.95, -7.7),
    rivalPlatePos: new THREE.Vector3(2.05, 1.95, -7.7),
  };

  // Interactive meshes for click raycasting
  private clickTargets: { object: THREE.Object3D; action: string }[] = [];

  constructor(container: HTMLElement, callbacks: TuvaluWorldCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;

    this.isSoftwareGl = (() => {
      const probe = document.createElement('canvas').getContext('webgl2');
      if (!probe) return true;
      const ext = probe.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : probe.RENDERER;
      const gpu = String(probe.getParameter(param));
      probe.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.pixelRatio = this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 1.5);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.domElement.style.touchAction = 'none';
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    const skyColor = new THREE.Color(0x7be0ef);
    this.scene.background = skyColor;
    this.scene.fog = new THREE.FogExp2(0x7be0ef, 0.003);

    const aspect = (container.clientWidth || window.innerWidth) / (container.clientHeight || window.innerHeight);
    this.camera = new THREE.PerspectiveCamera(48, aspect, 0.2, 460);
    this.camera.position.set(14, 9.5, 19);
    this.camera.lookAt(this.cameraLookCurrent);

    // Mandatory studio environment map on every device
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.textures = createProceduralTextures(maxAniso);

    this.setupLighting();
    this.buildEnvironment();
    this.buildOuterIslands();

    this.kitchen = buildKitchenFaleGroup(this.textures);
    this.kitchen.group.position.set(0, 0.38, -8.5);
    this.scene.add(this.kitchen.group);

    this.kitchen.stationInteractables.forEach((s) => {
      this.clickTargets.push({ object: s.mesh, action: s.action });
    });
    this.clickTargets.push({ object: this.kitchen.doorTrigger, action: 'enter_kitchen' });

    // Boat moored at East Boat Dock
    this.boat = buildBoatGroup();
    this.boat.root.position.copy(FUNAFUTI_DOCK_BOAT_POS);
    this.boat.root.rotation.y = this.boatYaw;
    this.scene.add(this.boat.root);
    this.clickTargets.push({ object: this.boat.root, action: 'board_boat' });

    // Player Character
    this.player = buildCharacterGroup({
      skinColor: 0xb07348,
      shirtColor: 0x0d9488,
      lavalavaColor: 0x1e3a8a,
      hasStrawHat: true,
      withRod: true,
    });
    this.player.root.position.set(0, 0.94, 13.0);
    this.player.root.rotation.y = 0;
    this.scene.add(this.player.root);

    this.playerShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1.3, 1.3),
      new THREE.MeshBasicMaterial({
        map: this.textures.contactShadow,
        transparent: true,
        depthWrite: false,
        opacity: 0.45,
      }),
    );
    this.playerShadow.rotation.x = -Math.PI / 2;
    this.playerShadow.position.set(0, 0.96, 13.0);
    this.scene.add(this.playerShadow);

    // Judge NPC inside Kitchen
    this.judgeNpc = buildCharacterGroup({
      skinColor: 0x8d5524,
      shirtColor: 0xfef3c7,
      lavalavaColor: 0xb45309,
      hasFlowerCrown: true,
      crownColor: 0xfacc15,
    });
    this.judgeNpc.root.position.set(1.4, 0.91, -9.2);
    this.judgeNpc.root.rotation.y = 0;
    this.scene.add(this.judgeNpc.root);

    // Rival Chef NPC inside Kitchen
    this.rivalNpc = buildCharacterGroup({
      skinColor: 0xa06438,
      shirtColor: 0xe11d48,
      lavalavaColor: 0x1e293b,
      hasChefHat: true,
    });
    this.rivalNpc.root.position.set(3.4, 0.91, -6.2);
    this.rivalNpc.root.rotation.y = Math.PI;
    this.scene.add(this.rivalNpc.root);

    // Bobber & Line
    this.bobber = new THREE.Group();
    const bobTop = new THREE.Mesh(
      new THREE.SphereGeometry(0.14, 12, 10, 0, Math.PI * 2, 0, Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.3 }),
    );
    const bobBot = new THREE.Mesh(
      new THREE.SphereGeometry(0.14, 12, 10, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 }),
    );
    const bobStem = new THREE.Mesh(
      new THREE.CylinderGeometry(0.012, 0.016, 0.24, 6),
      new THREE.MeshStandardMaterial({ color: 0xfef08a, emissive: 0xfacc15, emissiveIntensity: 0.25, roughness: 0.3 }),
    );
    bobStem.position.y = 0.22;
    this.bobber.add(bobTop, bobBot, bobStem);
    this.bobber.visible = false;
    this.scene.add(this.bobber);

    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.BufferAttribute(this.linePositions, 3));
    this.fishingLine = new THREE.Line(
      lineGeo,
      new THREE.LineBasicMaterial({ color: 0xe2e8f0, transparent: true, opacity: 0.88 }),
    );
    this.fishingLine.frustumCulled = false;
    this.fishingLine.visible = false;
    this.scene.add(this.fishingLine);

    // Pooled Particles & Procedural Cooking/Fishing Shader Particle Systems
    this.initParticlePool();
    this.scene.add(this.particleGroup);

    this.cookingParticles = new CookingParticleSystem(maxAniso, this.pixelRatio);
    this.scene.add(this.cookingParticles.group);
    this.fishingEffects = new FishingEffects(maxAniso, this.pixelRatio);
    this.scene.add(this.fishingEffects.group);
    this.scene.updateMatrixWorld(true);
    this.refreshKitchenParticleAnchors();

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    this.bindEvents();
    this.tick();
  }

  private setupLighting() {
    this.hemiLight = new THREE.HemisphereLight(0xa5f3fc, 0x0e7490, 0.9);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff1d6, 2.0);
    const sun = this.sunLight;
    sun.position.set(22, 34, 18);
    sun.castShadow = true;
    const shadowRes = window.innerWidth < 768 ? 768 : 1024;
    sun.shadow.mapSize.width = shadowRes;
    sun.shadow.mapSize.height = shadowRes;
    const d = 32;
    sun.shadow.camera.left = -d;
    sun.shadow.camera.right = d;
    sun.shadow.camera.top = d;
    sun.shadow.camera.bottom = -d;
    sun.shadow.camera.near = 2;
    sun.shadow.camera.far = 95;
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.02;
    this.scene.add(sun);

    const rim = new THREE.DirectionalLight(0x67e8f9, 0.65);
    rim.position.set(-18, 12, -20);
    this.scene.add(rim);

    this.kitchenFillLight = new THREE.PointLight(0xffedd5, 1.4, 16, 1.2);
    this.kitchenFillLight.position.set(0, 4.2, -8.5);
    this.kitchenFillLight.visible = false;
    this.scene.add(this.kitchenFillLight);

    // Lightweight pooled 3D rain streak system for Tropical Squall weather
    const posArr = new Float32Array(this.rainCount * 6);
    for (let i = 0; i < this.rainCount; i++) {
      const rx = (Math.random() - 0.5) * 44;
      const ry = Math.random() * 20;
      const rz = (Math.random() - 0.5) * 44;
      const idx = i * 6;
      posArr[idx] = rx;
      posArr[idx + 1] = ry;
      posArr[idx + 2] = rz;
      posArr[idx + 3] = rx - 0.18;
      posArr[idx + 4] = ry - 0.9;
      posArr[idx + 5] = rz + 0.08;
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    const rainMat = new THREE.LineBasicMaterial({
      color: 0xdbeafe,
      transparent: true,
      opacity: 0.55,
    });
    this.rainPositions = posArr;
    this.rainLines = new THREE.LineSegments(rainGeo, rainMat);
    this.rainLines.frustumCulled = false;
    this.rainLines.visible = false;
    this.scene.add(this.rainLines);
  }

  private buildEnvironment() {
    // 1. Wide Animated Turquoise Lagoon Ocean (560x560) - lightweight MeshStandardMaterial for smooth 60fps
    const oceanGeo = new THREE.PlaneGeometry(560, 560, 56, 56);
    oceanGeo.rotateX(-Math.PI / 2);
    const oceanMat = new THREE.MeshStandardMaterial({
      color: 0x06b6d4,
      roughness: 0.16,
      metalness: 0.18,
      envMapIntensity: 1.25,
      transparent: true,
      opacity: 0.9,
    });
    oceanMat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.waterUniforms.uTime;
      shader.vertexShader = `uniform float uTime;\n` + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        `
        #include <begin_vertex>
        float waveA = sin(transformed.x * 0.24 + uTime * 1.4) * 0.12;
        float waveB = cos(transformed.z * 0.28 + uTime * 1.1) * 0.10;
        transformed.y += waveA + waveB;
        `,
      );
    };
    const ocean = new THREE.Mesh(oceanGeo, oceanMat);
    ocean.position.y = 0;
    ocean.receiveShadow = false;
    this.scene.add(ocean);

    // 2. Sandy Seabed underneath shallow translucent lagoon
    const seabed = new THREE.Mesh(
      new THREE.PlaneGeometry(540, 540),
      new THREE.MeshStandardMaterial({ color: 0x164e63, roughness: 0.95 }),
    );
    seabed.rotation.x = -Math.PI / 2;
    seabed.position.y = -1.6;
    this.scene.add(seabed);

    // 3. Expanded Funafuti Coral Sand Atoll Island
    const islandGeo = new THREE.CylinderGeometry(22.5, 28, 1.4, 42, 4);
    const pos = islandGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vz = pos.getZ(i);
      const ang = Math.atan2(vz, vx);
      const wobble = 1 + Math.sin(ang * 3) * 0.06 + Math.cos(ang * 5) * 0.04;
      pos.setX(i, vx * wobble * 1.18);
      pos.setZ(i, vz * wobble * 0.86);
    }
    islandGeo.computeVertexNormals();
    const islandMat = new THREE.MeshStandardMaterial({
      map: this.textures.sandColor,
      roughness: 0.92,
      metalness: 0.0,
    });
    const island = new THREE.Mesh(islandGeo, islandMat);
    island.position.set(0, -0.25, -13.5);
    island.receiveShadow = true;
    this.scene.add(island);

    // 4. South Fishing Pier extending into Lagoon
    const pier = buildPierGroup(this.textures);
    pier.position.set(0, 0, 2.5);
    this.scene.add(pier);

    const fishTrigger = new THREE.Mesh(
      new THREE.BoxGeometry(3.6, 2.4, 4.0),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    fishTrigger.position.set(0, 1.2, 12.2);
    this.scene.add(fishTrigger);
    this.clickTargets.push({ object: fishTrigger, action: 'cast_or_fish' });

    // 5. East Boat Dock (선착장) extending along +X from shore into deep lagoon
    const dock = buildBoatDockGroup(this.textures);
    dock.position.set(21.5, 0, -5.5);
    this.scene.add(dock);

    const dockTrigger = new THREE.Mesh(
      new THREE.BoxGeometry(4.2, 3.0, 4.4),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    dockTrigger.position.set(30.5, 1.4, -5.5);
    this.scene.add(dockTrigger);
    this.clickTargets.push({ object: dockTrigger, action: 'board_boat' });

    // 6. Expanded Palm Tree Grove framing Funafuti naturally
    const palmCoords: [number, number, number, number][] = [
      [-14.5, 0.35, -3.5, 0.95],
      [-18.2, 0.35, -12.5, 1.12],
      [-15.8, 0.35, -22.5, 0.96],
      [-6.5, 0.35, -26.8, 1.08],
      [7.2, 0.35, -26.5, 1.0],
      [15.2, 0.35, -21.5, 1.05],
      [16.5, 0.35, -12.5, 0.94],
      [13.8, 0.35, -1.2, 1.02],
      [-10.2, 0.35, 0.5, 0.92],
    ];
    palmCoords.forEach(([px, py, pz, sc], idx) => {
      const palm = buildPalmTreeGroup();
      palm.position.set(px, py, pz);
      palm.rotation.y = idx * 1.3;
      palm.scale.setScalar(sc);
      this.palmTrees.push(palm);
      this.scene.add(palm);
    });

    // 7. Instanced Coral Rocks around Funafuti reef
    const rockGeo = new THREE.DodecahedronGeometry(0.85, 1);
    const rockMat = new THREE.MeshStandardMaterial({ roughness: 0.88, metalness: 0.04 });
    const rockCount = 28;
    const rocks = new THREE.InstancedMesh(rockGeo, rockMat, rockCount);
    const dummy = new THREE.Object3D();
    const tint = new THREE.Color();
    for (let i = 0; i < rockCount; i++) {
      const ang = (i / rockCount) * Math.PI * 2;
      const rad = i < 18 ? 27 + (i % 3) * 2.5 : 44 + (i % 4) * 6;
      dummy.position.set(Math.cos(ang) * rad * 1.15, -0.15, -13.5 + Math.sin(ang) * rad * 0.92);
      dummy.rotation.set(i * 0.5, i * 1.1, 0);
      const sx = 0.85 + (i % 5) * 0.38;
      dummy.scale.set(sx * 1.3, sx * 0.7, sx);
      dummy.updateMatrix();
      rocks.setMatrixAt(i, dummy.matrix);
      tint.setHSL(0.08 + (i % 4) * 0.04, 0.25, 0.55 + (i % 3) * 0.08);
      rocks.setColorAt(i, tint);
    }
    rocks.instanceMatrix.needsUpdate = true;
    if (rocks.instanceColor) rocks.instanceColor.needsUpdate = true;
    rocks.computeBoundingSphere();
    this.scene.add(rocks);

    // 8. Ambient Swimming Lagoon Fish beneath the Pier
    for (let i = 0; i < 6; i++) {
      const sp = FISH_CATALOG[i % FISH_CATALOG.length];
      const fMesh = buildFishMesh(sp);
      fMesh.scale.multiplyScalar(0.75);
      fMesh.traverse((child) => {
        child.castShadow = false;
      });
      this.scene.add(fMesh);
      this.ambientFishes.push({
        group: fMesh,
        angle: (i / 6) * Math.PI * 2,
        radius: 3.5 + (i % 3) * 2.2,
        speed: 0.35 + (i % 2) * 0.18,
        depth: -0.45 - (i % 3) * 0.2,
      });
    }

    // 9. Funafuti Island Props (well-spaced across North-West, South Pier, East Dock, South-East Overlook & Coast)
    const tower = buildLookoutLightTowerGroup(this.textures);
    tower.group.position.set(-15.5, 0.45, -18.5);
    tower.group.rotation.y = 0.55;
    this.scene.add(tower.group);
    this.lookoutBeaconHead = tower.beaconHead;
    this.islandPropColliders.push({ x: -15.5, z: -18.5, r: 1.65 });

    const cratePlacements: { x: number; z: number; rot: number; offset: number }[] = [
      { x: -4.2, z: 1.2, rot: -0.42, offset: 3 },
      { x: 17.8, z: -3.2, rot: -0.82, offset: 5 },
    ];
    cratePlacements.forEach((cp) => {
      const sample = [
        FISH_CATALOG[cp.offset % FISH_CATALOG.length],
        FISH_CATALOG[(cp.offset + 2) % FISH_CATALOG.length],
        FISH_CATALOG[(cp.offset + 4) % FISH_CATALOG.length],
      ];
      const crates = buildFishCrateStackGroup(this.textures, sample);
      crates.position.set(cp.x, 0.45, cp.z);
      crates.rotation.y = cp.rot;
      this.scene.add(crates);
      this.islandPropColliders.push({ x: cp.x, z: cp.z, r: 1.1 });
    });

    const benchPlacements: { x: number; z: number; rot: number }[] = [
      { x: 9.2, z: 0.4, rot: -0.28 },
    ];
    benchPlacements.forEach((bp) => {
      const bench = buildWoodenBenchGroup(this.textures);
      bench.position.set(bp.x, 0.45, bp.z);
      bench.rotation.y = bp.rot;
      this.scene.add(bench);
      this.islandPropColliders.push({ x: bp.x, z: bp.z, r: 1.0 });
    });

    const boulderPlacements: { x: number; z: number; rot: number; scale: number; variant: number }[] = [
      { x: 12.5, z: -22.0, rot: 1.7, scale: 1.15, variant: 1 },
      { x: -19.5, z: -9.5, rot: 0.8, scale: 1.1, variant: 2 },
      { x: 0.5, z: -26.2, rot: -0.6, scale: 1.05, variant: 0 },
    ];
    boulderPlacements.forEach((rp) => {
      const cluster = buildCoastalBoulderCluster(rp.variant);
      cluster.position.set(rp.x, 0.45, rp.z);
      cluster.rotation.y = rp.rot;
      cluster.scale.setScalar(rp.scale);
      this.scene.add(cluster);
      this.islandPropColliders.push({ x: rp.x, z: rp.z, r: 1.05 * rp.scale });
    });

    // 10. Emergent Sea Stacks & Reef Outcrops in the Lagoon
    const seaStackSpecs: { x: number; z: number; scale: number; beacon: boolean; r: number; rot: number }[] = [
      { x: -16, z: 14, scale: 1.15, beacon: false, r: 2.5, rot: 0.4 },
      { x: -24, z: 4, scale: 0.95, beacon: false, r: 2.1, rot: 1.6 },
      { x: -31, z: 20, scale: 1.4, beacon: true, r: 2.9, rot: 2.3 },
      { x: 18, z: 16, scale: 1.25, beacon: true, r: 2.7, rot: -0.9 },
      { x: 27, z: 11, scale: 1.0, beacon: false, r: 2.2, rot: 1.1 },
      { x: 11, z: 27, scale: 1.35, beacon: false, r: 2.8, rot: 2.8 },
      { x: -28, z: -32, scale: 1.5, beacon: false, r: 3.1, rot: 0.2 },
      { x: 26, z: -34, scale: 1.35, beacon: true, r: 2.8, rot: -1.4 },
      { x: -43, z: -12, scale: 1.6, beacon: false, r: 3.3, rot: 2.1 },
    ];
    seaStackSpecs.forEach((ss) => {
      const stack = buildSeaStackGroup(ss.scale, ss.beacon);
      stack.group.position.set(ss.x, 0, ss.z);
      stack.group.rotation.y = ss.rot;
      this.scene.add(stack.group);
      this.seaFoamRings.push(stack.foamRing);
      this.seaStackColliders.push({ x: ss.x, z: ss.z, r: ss.r });
    });

    // 11. Animated Leaping Ocean Fish arcing in and out of the Lagoon
    const jumpSpecs: { sx: number; sz: number; ex: number; ez: number; peakY: number; fishIdx: number; delay: number }[] = [
      { sx: -7.5, sz: 15.5, ex: -11.2, ez: 18.4, peakY: 1.9, fishIdx: 0, delay: 0.4 },
      { sx: 8.0, sz: 16.5, ex: 11.8, ez: 13.8, peakY: 2.1, fishIdx: 2, delay: 1.3 },
      { sx: -3.5, sz: 21.5, ex: 1.5, ez: 23.2, peakY: 2.3, fishIdx: 4, delay: 2.1 },
      { sx: -14.0, sz: 9.5, ex: -18.5, ez: 11.2, peakY: 1.85, fishIdx: 1, delay: 0.9 },
      { sx: 14.5, sz: 10.5, ex: 19.2, ez: 12.2, peakY: 2.0, fishIdx: 3, delay: 2.8 },
      { sx: 25.5, sz: 1.5, ex: 29.8, ez: 3.5, peakY: 1.95, fishIdx: 5, delay: 1.7 },
      { sx: 27.5, sz: -12.5, ex: 31.8, ez: -15.0, peakY: 2.1, fishIdx: 6, delay: 3.2 },
      { sx: -20.5, sz: 17.5, ex: -24.2, ez: 14.5, peakY: 2.2, fishIdx: 7, delay: 0.6 },
      { sx: 22.5, sz: 19.0, ex: 25.8, ez: 16.2, peakY: 2.0, fishIdx: 2, delay: 2.4 },
      { sx: 22.0, sz: -28.0, ex: 26.2, ez: -25.0, peakY: 2.35, fishIdx: 8, delay: 1.9 },
    ];
    jumpSpecs.forEach((js, idx) => {
      const sp = FISH_CATALOG[js.fishIdx % FISH_CATALOG.length];
      const fMesh = buildFishMesh(sp);
      fMesh.scale.multiplyScalar(0.95);
      fMesh.rotation.order = 'YXZ';
      fMesh.position.set(js.sx, -0.7, js.sz);
      fMesh.visible = false;
      this.scene.add(fMesh);
      this.jumpingFishes.push({
        group: fMesh,
        startX: js.sx,
        startZ: js.sz,
        endX: js.ex,
        endZ: js.ez,
        phase: 'wait',
        timer: js.delay,
        waitDur: 1.6 + (idx % 4) * 0.7,
        leapDur: 1.15 + (idx % 3) * 0.14,
        peakY: js.peakY,
        exitSplashed: false,
        enterSplashed: false,
      });
    });
  }

  private buildOuterIslands() {
    const sandMat = new THREE.MeshStandardMaterial({
      map: this.textures.sandColor,
      roughness: 0.92,
      metalness: 0.0,
    });

    OUTER_ISLANDS.forEach((isl) => {
      const cx = isl.position.x;
      const cz = isl.position.z;

      // Sandy Coral Island Mound
      const islGeo = new THREE.CylinderGeometry(14.5, 19.0, 1.35, 30, 2);
      const islMesh = new THREE.Mesh(islGeo, sandMat);
      islMesh.position.set(cx, -0.22, cz);
      islMesh.receiveShadow = true;
      this.scene.add(islMesh);

      // Decorative Theme Coral Reef Ring Marker
      const reefMarker = new THREE.Mesh(
        new THREE.TorusGeometry(15.2, 0.22, 6, 32),
        new THREE.MeshStandardMaterial({
          color: isl.themeColor,
          emissive: isl.themeColor,
          emissiveIntensity: 0.25,
          roughness: 0.5,
        }),
      );
      reefMarker.rotation.x = Math.PI / 2;
      reefMarker.position.set(cx, -0.08, cz);
      this.scene.add(reefMarker);

      // Return Wooden Dock extending +Z (11..21.5 relative to island center)
      const retDock = buildBoatDockGroup(this.textures);
      retDock.rotation.y = -Math.PI / 2;
      retDock.position.set(cx, 0, cz + 11.0);
      this.scene.add(retDock);

      const retDockTrigger = new THREE.Mesh(
        new THREE.BoxGeometry(4.4, 3.0, 4.4),
        new THREE.MeshBasicMaterial({ visible: false }),
      );
      retDockTrigger.position.set(cx, 1.4, cz + 19.8);
      this.scene.add(retDockTrigger);
      this.clickTargets.push({ object: retDockTrigger, action: 'board_boat' });

      // Palm Trees framing the outer island
      const outerPalms: [number, number, number][] = [
        [-8.5, -7.2, 1.05],
        [8.5, -6.8, 0.96],
        [-9.2, 3.8, 1.0],
        [9.0, 3.4, 0.92],
        [0, -10.4, 1.12],
      ];
      outerPalms.forEach(([ox, oz, sc], idx) => {
        const palm = buildPalmTreeGroup();
        palm.position.set(cx + ox, 0.35, cz + oz);
        palm.rotation.y = idx * 1.4 + 0.5;
        palm.scale.setScalar(sc);
        this.palmTrees.push(palm);
        this.scene.add(palm);
      });

      // 2 Rare Ingredient Gather Nodes per Outer Island
      const nodeOffsets: [number, number][] = [
        [-4.8, -3.2],
        [4.8, -4.2],
      ];
      isl.rareIngredientIds.forEach((ingId, idx) => {
        const [ox, oz] = nodeOffsets[idx] ?? [0, -4];
        const ing = INGREDIENT_CATALOG.find((i) => i.id === ingId);
        const colHex = ing ? parseInt(ing.colorHex.replace('#', ''), 16) : isl.floraColor;
        const node = buildGatherNodeGroup(colHex);
        node.position.set(cx + ox, 0.45, cz + oz);
        this.scene.add(node);

        const ring = node.children[node.children.length - 1] ?? null;

        this.gatherNodes.push({
          group: node,
          ring,
          islandId: isl.id,
          ingredientId: ingId,
          worldX: cx + ox,
          worldZ: cz + oz,
        });
        this.clickTargets.push({
          object: node,
          action: `gather_node:${isl.id}:${ingId}`,
        });
      });
    });
  }

  private initParticlePool() {
    const geo = new THREE.SphereGeometry(0.11, 6, 6);
    for (let i = 0; i < 48; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.visible = false;
      this.particleGroup.add(mesh);
      this.particles.push({
        mesh,
        vel: new THREE.Vector3(),
        life: 0,
        maxLife: 0.7,
        active: false,
      });
    }
  }

  public spawnBurst(pos: THREE.Vector3, colorHex: number, count = 12, upwardSpeed = 4.2) {
    let spawned = 0;
    for (const p of this.particles) {
      if (!p.active) {
        p.active = true;
        p.life = 0;
        p.maxLife = 0.55 + Math.random() * 0.35;
        p.mesh.visible = true;
        p.mesh.position.copy(pos);
        p.mesh.scale.setScalar(0.8 + Math.random() * 0.7);
        (p.mesh.material as THREE.MeshBasicMaterial).color.setHex(colorHex);
        (p.mesh.material as THREE.MeshBasicMaterial).opacity = 0.95;
        p.vel.set(
          (Math.random() - 0.5) * 3.4,
          upwardSpeed * (0.6 + Math.random() * 0.6),
          (Math.random() - 0.5) * 3.4,
        );
        spawned++;
        if (spawned >= count) break;
      }
    }
  }

  public triggerShake(amount = 0.25) {
    this.shakeIntensity = Math.min(0.6, this.shakeIntensity + amount);
  }

  public triggerJump() {
    if (
      this.screenMode !== 'playing' ||
      this.cookingStage !== 'none' ||
      this.fishingPhase !== 'idle' ||
      this.zone === 'sailing' ||
      this.boarding?.active ||
      this.gatheringActive
    ) {
      return;
    }
    if (this.isGrounded) {
      this.playerVy = 7.4;
      this.isGrounded = false;
      if (this.zone !== 'kitchen') {
        this.spawnBurst(this.player.root.position, 0xfef3c7, 6, 2.2);
      }
    }
  }

  // --- Gather & Outcome Motion APIs ---
  public setGatherCooldowns(cooldownActiveMap: Record<string, boolean>) {
    this.gatherCooldownActive = cooldownActiveMap;
    for (const gn of this.gatherNodes) {
      const onCd = Boolean(cooldownActiveMap[gn.ingredientId]);
      if (gn.ring) gn.ring.visible = !onCd;
      gn.group.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.isMesh && mesh.material && !Array.isArray(mesh.material)) {
          const mat = mesh.material as THREE.MeshPhysicalMaterial | THREE.MeshStandardMaterial;
          if ('emissiveIntensity' in mat && typeof mat.emissiveIntensity === 'number') {
            if (obj === gn.ring) {
              mat.emissiveIntensity = onCd ? 0.05 : 0.85;
            } else if (mat.emissive && mat.emissive.getHex() !== 0) {
              mat.emissiveIntensity = onCd ? 0.06 : 0.48;
            }
          }
        }
      });
    }
  }

  public setGatheringActive(active: boolean, ingredientId?: string) {
    this.gatheringActive = active;
    if (active && ingredientId) {
      const gn = this.gatherNodes.find((n) => n.ingredientId === ingredientId);
      if (gn) {
        this.player.root.rotation.y = Math.atan2(
          gn.worldX - this.player.root.position.x,
          gn.worldZ - this.player.root.position.z,
        );
      }
    }
    if (!active) {
      this.player.root.rotation.x = 0;
      this.player.head.rotation.x = 0;
      this.gatherSwingTimer = 0;
    }
  }

  public triggerGatherHitBurst(ingredientId: string) {
    this.gatherSwingTimer = 0.45;
    const gn = this.gatherNodes.find((n) => n.ingredientId === ingredientId);
    if (gn) {
      _vec3A.set(gn.worldX, 1.1, gn.worldZ);
      this.spawnBurst(_vec3A, 0xfbbf24, 12, 3.8);
    }
  }

  public setBattleOutcome(outcome: BattleOutcomeMotion) {
    this.battleOutcome = outcome;
    this.battleOutcomeTimer = 0;
    if (outcome === 'none') {
      this.resetActorPoses();
    }
  }

  private resetActorPoses() {
    this.player.root.rotation.x = 0;
    this.player.root.rotation.z = 0;
    this.player.head.rotation.x = 0;
    this.player.head.rotation.y = 0;
    this.player.leftArm.rotation.set(0, 0, 0);
    this.player.rightArm.rotation.set(0, 0, 0);
    this.player.leftLeg.rotation.set(0, 0, 0);
    this.player.rightLeg.rotation.set(0, 0, 0);
    if (this.player.rodGroup) this.player.rodGroup.rotation.set(Math.PI * 0.35, 0, 0);
    if (this.player.rodMidPivot) this.player.rodMidPivot.rotation.set(0, 0, 0);
    if (this.player.rodTipPivot) this.player.rodTipPivot.rotation.set(0, 0, 0);

    this.rivalNpc.root.rotation.x = 0;
    this.rivalNpc.head.rotation.x = 0;
    this.rivalNpc.leftArm.rotation.set(0, 0, 0);
    this.rivalNpc.rightArm.rotation.set(0, 0, 0);

    this.judgeNpc.leftArm.rotation.set(0, 0, 0);
    this.judgeNpc.rightArm.rotation.set(0, 0, 0);
  }

  // --- Public State Setters from React ---
  public setScreenMode(mode: 'title' | 'playing') {
    this.screenMode = mode;
  }

  public setZone(zone: MapZone) {
    this.zone = zone;
    this.boarding = null;
    this.gatheringActive = false;
    this.playerVy = 0;
    this.isGrounded = true;
    this.resetActorPoses();

    if (zone === 'fishing') {
      this.currentIsland = 'funafuti';
      this.boat.root.position.copy(FUNAFUTI_DOCK_BOAT_POS);
      this.boat.root.rotation.y = Math.PI / 2;
      this.player.root.position.set(0, 0.94, 13.0);
      this.player.root.rotation.y = 0;
      if (this.player.rodGroup) this.player.rodGroup.visible = true;
    } else if (zone === 'kitchen') {
      this.currentIsland = 'funafuti';
      this.player.root.position.set(-1.3, 0.91, -6.3);
      this.player.root.rotation.y = Math.PI;
      if (this.player.rodGroup) this.player.rodGroup.visible = false;
    } else if (zone === 'sailing') {
      if (this.player.rodGroup) this.player.rodGroup.visible = false;
    } else if (zone === 'island') {
      if (this.player.rodGroup) this.player.rodGroup.visible = false;
    }
  }

  public startSailing(target: IslandId) {
    this.sailingTarget = target;
    this.sailingElapsed = 0;
    this.autoSail = false;
    this.gatheringActive = false;
    this.resetActorPoses();

    // Place boat cleanly at current island's dock mooring
    if (this.currentIsland === 'funafuti') {
      this.boat.root.position.copy(FUNAFUTI_DOCK_BOAT_POS);
      // If player clicked quick-button from across the island, place at dock tip for smooth boarding leap
      const dToDock = Math.hypot(
        this.player.root.position.x - 30.6,
        this.player.root.position.z - (-5.5),
      );
      if (dToDock > 8.5) {
        this.player.root.position.set(30.4, 0.94, -5.5);
      }
    } else {
      const isl = OUTER_ISLANDS.find((i) => i.id === this.currentIsland);
      if (isl) {
        this.boat.root.position.set(isl.position.x, 0, isl.position.z + 24.4);
        const dToDock = Math.hypot(
          this.player.root.position.x - isl.position.x,
          this.player.root.position.z - (isl.position.z + 19.8),
        );
        if (dToDock > 8.5) {
          this.player.root.position.set(isl.position.x, 0.94, isl.position.z + 19.6);
        }
      }
    }

    const dest = this.getIslandDockTarget(target);
    this.boatYaw = Math.atan2(
      dest.x - this.boat.root.position.x,
      dest.z - this.boat.root.position.z,
    );
    this.boat.root.rotation.y = this.boatYaw;

    // Trigger smooth parabolic boarding animation onto the boat!
    this.boarding = {
      active: true,
      t: 0,
      duration: 0.68,
      startPos: this.player.root.position.clone(),
      targetIsland: target,
    };
    this.player.root.rotation.y = Math.atan2(
      this.boat.root.position.x - this.player.root.position.x,
      this.boat.root.position.z - this.player.root.position.z,
    );

    this.zone = 'sailing';
    this.playerVy = 0;
    this.isGrounded = true;
    if (this.player.rodGroup) this.player.rodGroup.visible = false;
    this.emitSailingTelemetry(null);
  }

  public setSailingTarget(target: IslandId) {
    this.sailingTarget = target;
    this.emitSailingTelemetry(null);
  }

  public setAutoSail(enabled: boolean) {
    this.autoSail = enabled;
  }

  public disembarkAtIsland(islandId: IslandId) {
    this.autoSail = false;
    this.boarding = null;
    this.playerVy = 0;
    this.isGrounded = true;
    this.resetActorPoses();

    if (islandId === 'funafuti') {
      this.currentIsland = 'funafuti';
      this.zone = 'fishing';
      this.boat.root.position.copy(FUNAFUTI_DOCK_BOAT_POS);
      this.boat.root.rotation.y = Math.PI / 2;
      this.player.root.position.set(28.8, 0.94, -5.5);
      this.player.root.rotation.y = -Math.PI / 2;
      if (this.player.rodGroup) this.player.rodGroup.visible = true;
    } else {
      const isl = OUTER_ISLANDS.find((i) => i.id === islandId);
      if (!isl) return;
      this.currentIsland = islandId;
      this.zone = 'island';
      this.boat.root.position.set(isl.position.x, 0, isl.position.z + 24.4);
      this.boat.root.rotation.y = 0;
      this.player.root.position.set(isl.position.x, 0.94, isl.position.z + 17.2);
      this.player.root.rotation.y = Math.PI;
      if (this.player.rodGroup) this.player.rodGroup.visible = false;
    }
  }

  public getCurrentIsland(): IslandId {
    return this.currentIsland;
  }

  private getIslandDockTarget(target: IslandId): THREE.Vector3 {
    if (target === 'funafuti') return FUNAFUTI_DOCK_BOAT_POS;
    const isl = OUTER_ISLANDS.find((i) => i.id === target);
    if (isl) {
      return _vec3A.set(isl.position.x, 0, isl.position.z + 24.4);
    }
    return FUNAFUTI_DOCK_BOAT_POS;
  }

  private isWaterAt(x: number, z: number): boolean {
    // 1. Funafuti coral sand island & shallow beach perimeter (exact wobble match)
    const ux = x / 1.18;
    const uz = (z + 13.5) / 0.86;
    const ang = Math.atan2(uz, ux);
    const wobble = 1 + Math.sin(ang * 3) * 0.06 + Math.cos(ang * 5) * 0.04;
    if (Math.hypot(ux, uz) <= 24.6 * wobble) return false;

    // 2. South Fishing Pier wooden deck
    if (Math.abs(x) <= 2.15 && z >= 1.8 && z <= 14.35) return false;

    // 3. East Boat Dock wooden deck
    if (x >= 20.5 && x <= 32.35 && Math.abs(z - (-5.5)) <= 2.35) return false;

    // 4. Moored boat hull
    if (Math.hypot(x - this.boat.root.position.x, z - this.boat.root.position.z) < 2.35) return false;

    // 5. Emergent sea stacks in lagoon
    for (const ss of this.seaStackColliders) {
      if (Math.hypot(x - ss.x, z - ss.z) <= ss.r + 0.45) return false;
    }

    // 6. Outer islands & return docks
    for (const isl of OUTER_ISLANDS) {
      const dx = x - isl.position.x;
      const dz = z - isl.position.z;
      if (Math.hypot(dx, dz) <= 20.6) return false;
      if (Math.abs(dx) <= 2.75 && dz >= 10.5 && dz <= 22.1) return false;
    }
    return true;
  }

  public checkFishingCastSpot(): { valid: boolean; targetX?: number; targetZ?: number; reason?: string } {
    if (this.zone !== 'fishing') {
      return { valid: false, reason: '외부 낚시터 바다 근처에서만 찌를 던질 수 있습니다.' };
    }

    const px = this.player.root.position.x;
    const pz = this.player.root.position.z;
    const yaw = this.player.root.rotation.y;
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);

    // Prevent casting across the Kitchen building
    for (let s = 1.2; s <= 4.0; s += 1.4) {
      const mx = px + fx * s;
      const mz = pz + fz * s;
      if (Math.abs(mx) < 6.0 && mz > -14.2 && mz < -2.8) {
        return { valid: false, reason: '건물이나 육지 쪽으로는 찌를 던질 수 없습니다! 바다를 향해 서세요.' };
      }
    }

    const distances = [4.5, 5.1, 5.7];
    for (const d of distances) {
      const tx = px + fx * d;
      const tz = pz + fz * d;
      if (this.isWaterAt(tx, tz) && this.isWaterAt(px + fx * (d + 0.6), pz + fz * (d + 0.6))) {
        return { valid: true, targetX: tx, targetZ: tz };
      }
    }

    const onPierOrDock =
      (pz >= 2.0 && Math.abs(px) <= 1.8) || (px >= 20.6 && Math.abs(pz - (-5.5)) <= 2.2);
    if (onPierOrDock) {
      return {
        valid: false,
        reason: '부두 위나 육지 방향으로는 던질 수 없습니다! 바다 쪽을 바라보고 찌를 던지세요.',
      };
    }

    return {
      valid: false,
      reason: '땅 위에는 찌를 던질 수 없습니다! 낚시터 다리나 해변 물가로 이동해 바다를 향해 던지세요.',
    };
  }

  public setFishingPhase(phase: FishingPhase, caughtSpecies?: FishSpecies, hookedTier?: FishTier) {
    this.fishingPhase = phase;
    this.fishingPhaseTimer = 0;
    if (hookedTier) {
      this.hookedTier = hookedTier;
    }
    if (phase === 'idle') {
      this.hookedTier = 'common';
      this.reelSplashTimer = 0;
      this.bobber.visible = false;
      this.bobber.rotation.set(0, 0, 0);
      this.fishingLine.visible = false;
      this.fishingEffects.clear();
      this.clearShowcaseFish();
      this.resetActorPoses();
    } else if (phase === 'casting' || phase === 'waiting' || phase === 'biting' || phase === 'reeling') {
      this.clearShowcaseFish();
      this.bobber.visible = true;
      this.fishingLine.visible = true;

      if (phase === 'casting') {
        const spot = this.checkFishingCastSpot();
        if (spot.valid && spot.targetX !== undefined && spot.targetZ !== undefined) {
          this.bobberBaseX = spot.targetX;
          this.bobberBaseZ = spot.targetZ;
        } else {
          const fx = Math.sin(this.player.root.rotation.y);
          const fz = Math.cos(this.player.root.rotation.y);
          this.bobberBaseX = this.player.root.position.x + fx * 4.8;
          this.bobberBaseZ = this.player.root.position.z + fz * 4.8;
        }
        this.castTarget.set(this.bobberBaseX, 0.04, this.bobberBaseZ);
        if (this.player.rodTip) {
          this.player.rodTip.getWorldPosition(this.castOrigin);
        } else {
          this.castOrigin.copy(this.player.root.position).add(new THREE.Vector3(0, 2.2, 0));
        }
        this.bobber.position.copy(this.castOrigin);
        this.bobber.rotation.set(0, 0, 0);
      } else {
        this.bobber.position.set(this.bobberBaseX, 0.04, this.bobberBaseZ);
        if (phase === 'waiting') {
          this.fishingEffects.triggerWaterSplash(this.bobber.position, 22, 1.05, 0xe0f2fe);
        } else if (phase === 'biting' && hookedTier) {
          const tierCol = parseInt(FISH_TIERS[hookedTier].colorHex.replace('#', ''), 16);
          const burstCount = hookedTier === 'mythic' ? 30 : hookedTier === 'legendary' ? 24 : hookedTier === 'epic' ? 18 : 14;
          const strength = hookedTier === 'mythic' ? 1.65 : hookedTier === 'legendary' ? 1.4 : 1.15;
          this.fishingEffects.triggerWaterSplash(this.bobber.position, burstCount, strength, tierCol);
        } else if (phase === 'reeling') {
          this.fishingEffects.triggerWaterSplash(this.bobber.position, 18, 1.25, 0xe0f2fe);
        }
      }
    } else if (phase === 'caught' && caughtSpecies) {
      this.bobber.visible = false;
      this.bobber.rotation.set(0, 0, 0);
      this.fishingLine.visible = false;
      this.showCaughtFish(caughtSpecies);
    }
  }

  private showCaughtFish(species: FishSpecies) {
    this.clearShowcaseFish();
    const fish = buildFishMesh(species);
    fish.position.set(
      this.player.root.position.x,
      this.player.root.position.y + 2.35,
      this.player.root.position.z + 1.2,
    );
    this.scene.add(fish);
    this.caughtFishShowcase = fish;
    const tierCol = parseInt(FISH_TIERS[species.tier].colorHex.replace('#', ''), 16);
    this.spawnBurst(fish.position, tierCol, 18, 4.8);
  }

  private clearShowcaseFish() {
    if (this.caughtFishShowcase) {
      this.scene.remove(this.caughtFishShowcase);
      this.caughtFishShowcase = null;
    }
  }

  public setCookingStage(
    stage: CookingStage,
    species?: FishSpecies,
    heatLevel = 0.5,
    playerIngredientIds: string[] = [],
    rival?: RivalChef,
  ) {
    this.cookingStage = stage;
    this.heatLevel = heatLevel;
    this.playerVy = 0;
    this.isGrounded = true;

    if (stage === 'intro') {
      this.battleOutcome = 'none';
      this.resetActorPoses();
      this.setCuttingBoardFish(null);
      this.clearPlatedDishes();
      this.player.root.position.set(3.4, 0.91, -10.3);
      this.player.root.rotation.y = Math.PI;
      this.buildIntroShowcase(species ?? FISH_CATALOG[0], playerIngredientIds);
    } else if (stage === 'wash') {
      this.clearIntroShowcase();
      this.battleOutcome = 'none';
      this.resetActorPoses();
      this.player.root.position.set(-3.4, 0.91, -10.7);
      this.player.root.rotation.y = Math.PI;
    } else if (stage === 'prep') {
      this.clearIntroShowcase();
      this.player.root.position.set(0, 0.91, -10.7);
      this.player.root.rotation.y = Math.PI;
      this.setCuttingBoardFish(species ?? null);
    } else if (stage === 'cook' || stage === 'waiting_opponent') {
      this.clearIntroShowcase();
      this.setCuttingBoardFish(null);
      this.player.root.position.set(3.4, 0.91, -10.7);
      this.player.root.rotation.y = Math.PI;
    } else if (stage === 'judging' || stage === 'result') {
      this.clearIntroShowcase();
      this.setCuttingBoardFish(null);
      this.player.root.position.set(0.3, 0.91, -6.2);
      this.player.root.rotation.y = Math.PI;
      if (stage === 'judging') {
        this.judgingAnimTimer = 0;
      }
      this.showPlatedDishes(species ?? FISH_CATALOG[0], playerIngredientIds, rival);
    } else {
      this.clearIntroShowcase();
      this.battleOutcome = 'none';
      this.resetActorPoses();
      this.setCuttingBoardFish(null);
      this.clearPlatedDishes();
      this.cookingParticles.clear();
    }
  }

  private refreshKitchenParticleAnchors() {
    this.particleAnchors.sinkPos.set(-3.4, 1.98, -12.1);
    this.kitchen.cuttingBoardFishAnchor.getWorldPosition(this.particleAnchors.boardPos);
    this.kitchen.potLiquid.getWorldPosition(this.particleAnchors.potLiquidPos);
    this.kitchen.emberMesh.getWorldPosition(this.particleAnchors.emberPos);
    this.kitchen.playerPlate.getWorldPosition(this.particleAnchors.playerPlatePos);
    this.kitchen.rivalPlate.getWorldPosition(this.particleAnchors.rivalPlatePos);
  }

  public setWeather(weather: WeatherId) {
    if (this.currentWeather === weather) return;
    this.currentWeather = weather;
    const meta = WEATHER_CATALOG[weather];
    this.skyTargetColor.setHex(meta.skyHex);
    this.fogTargetColor.setHex(meta.fogHex);
    this.sunTargetColor.setHex(meta.sunHex);
    this.hemiTargetColor.setHex(meta.hemiSkyHex);
    this.weatherWindStrength = meta.windStrength;
    if (this.rainLines) {
      this.rainLines.visible = meta.hasRain;
    }
  }

  public setJudgingTone(tone: 'impressed' | 'good' | 'critical') {
    this.judgingTone = tone;
    this.judgingAnimTimer = 0;
  }

  public setHeatLevel(heat: number) {
    this.heatLevel = heat;
  }

  public setVirtualMove(x: number, z: number) {
    this.virtualMoveX = THREE.MathUtils.clamp(x, -1, 1);
    this.virtualMoveZ = THREE.MathUtils.clamp(z, -1, 1);
  }

  public triggerKitchenBurst(station: 'wash' | 'prep' | 'cook' | 'judging', colorHex = 0x38bdf8) {
    this.refreshKitchenParticleAnchors();
    this.cookingParticles.triggerStageBurst(station, this.particleAnchors, colorHex);
  }

  public triggerPotDrop(colorHex: number, kind: 'fish' | 'meat' | 'vegetable' | 'salt' | 'spice' = 'spice') {
    const startX = 3.4 + (Math.random() - 0.5) * 0.28;
    const geom =
      kind === 'fish'
        ? new THREE.CapsuleGeometry(0.11, 0.26, 4, 8)
        : kind === 'meat'
          ? new THREE.BoxGeometry(0.22, 0.14, 0.18)
          : kind === 'salt'
            ? new THREE.OctahedronGeometry(0.14, 0)
            : new THREE.SphereGeometry(0.15, 10, 10);
    const mesh = new THREE.Mesh(
      geom,
      new THREE.MeshStandardMaterial({
        color: colorHex,
        emissive: colorHex,
        emissiveIntensity: 0.25,
        roughness: 0.35,
      }),
    );
    mesh.position.set(startX, 3.45, -12.1);
    this.scene.add(mesh);
    this.potDropItems.push({ mesh, t: 0, startX, colorHex });
    this.potDropTimer = 0.42;
  }

  public triggerFanStroke() {
    this.fanSwingTimer = 0.24;
    this.refreshKitchenParticleAnchors();
    this.cookingParticles.triggerFanGust(this.particleAnchors, this.heatLevel);
  }

  public triggerIntroItemIntoPot(index: number) {
    const item = this.introShowcaseItems[index];
    if (!item || item.state !== 'hover') return;
    item.state = 'dropping';
    item.t = 0;
    this.potDropTimer = 0.42;
  }

  private clearIntroShowcase() {
    for (const item of this.introShowcaseItems) {
      this.scene.remove(item.group);
      item.group.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          (obj as THREE.Mesh).geometry.dispose();
          const m = (obj as THREE.Mesh).material;
          if (Array.isArray(m)) m.forEach((mat) => mat.dispose());
          else m.dispose();
        }
      });
    }
    this.introShowcaseItems = [];
  }

  private buildIntroShowcase(species: FishSpecies, ingredientIds: string[]) {
    this.clearIntroShowcase();

    const entries: { group: THREE.Group; colorHex: number }[] = [];

    // 1. Selected Fish 3D mesh
    const fishGroup = new THREE.Group();
    const fishMesh = buildFishMesh(species);
    fishMesh.scale.multiplyScalar(0.55);
    fishGroup.add(fishMesh);
    const fishCol = parseInt(FISH_TIERS[species.tier].colorHex.replace('#', ''), 16);
    const halo = new THREE.Mesh(
      new THREE.TorusGeometry(0.46, 0.03, 8, 24),
      new THREE.MeshBasicMaterial({ color: fishCol, transparent: true, opacity: 0.7 }),
    );
    halo.rotation.x = Math.PI / 2;
    halo.position.y = -0.22;
    fishGroup.add(halo);
    entries.push({ group: fishGroup, colorHex: fishCol });

    // 2. Selected Ingredients 3D icons
    ingredientIds.forEach((id) => {
      const ing = INGREDIENT_CATALOG.find((i) => i.id === id);
      if (!ing) return;
      const colHex = parseInt(ing.colorHex.replace('#', ''), 16);
      const g = new THREE.Group();
      const mat = new THREE.MeshStandardMaterial({
        color: colHex,
        emissive: colHex,
        emissiveIntensity: 0.25,
        roughness: 0.32,
      });

      if (ing.category === 'meat') {
        const cut = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.24, 0.34), mat);
        g.add(cut);
        const bone = new THREE.Mesh(
          new THREE.CylinderGeometry(0.06, 0.06, 0.18, 8),
          new THREE.MeshStandardMaterial({ color: 0xfef3c7, roughness: 0.5 }),
        );
        bone.rotation.z = Math.PI / 2;
        bone.position.set(0.24, 0.04, 0);
        g.add(bone);
      } else if (ing.category === 'vegetable') {
        const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 12), mat);
        bulb.scale.set(1, 0.88, 1);
        g.add(bulb);
        const leaf = new THREE.Mesh(
          new THREE.ConeGeometry(0.14, 0.28, 6),
          new THREE.MeshStandardMaterial({ color: 0x22c55e, roughness: 0.5 }),
        );
        leaf.position.y = 0.24;
        g.add(leaf);
      } else if (ing.category === 'salt') {
        const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.26, 0), mat);
        g.add(crystal);
      } else {
        const pod = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.44, 10), mat);
        pod.rotation.z = 0.35;
        g.add(pod);
        const cap = new THREE.Mesh(
          new THREE.SphereGeometry(0.12, 8, 8),
          new THREE.MeshStandardMaterial({ color: 0xfef08a, roughness: 0.4 }),
        );
        cap.position.set(-0.08, 0.2, 0);
        g.add(cap);
      }

      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.36, 0.025, 8, 20),
        new THREE.MeshBasicMaterial({ color: colHex, transparent: true, opacity: 0.65 }),
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.y = -0.24;
      g.add(ring);

      entries.push({ group: g, colorHex: colHex });
    });

    const total = entries.length;
    const spacing = Math.min(1.05, 3.6 / Math.max(1, total - 1));
    entries.forEach((entry, i) => {
      const offsetX = total === 1 ? 0 : (i - (total - 1) / 2) * spacing;
      const archY = 2.95 + Math.cos((offsetX / 2.2) * Math.PI * 0.5) * 0.32;
      const pos = new THREE.Vector3(3.4 + offsetX, archY, -11.45);
      entry.group.position.copy(pos);
      this.scene.add(entry.group);
      this.introShowcaseItems.push({
        group: entry.group,
        basePos: pos,
        colorHex: entry.colorHex,
        state: 'hover',
        t: 0,
      });
    });
  }

  private setCuttingBoardFish(species: FishSpecies | null) {
    if (this.boardFishMesh) {
      this.kitchen.cuttingBoardFishAnchor.remove(this.boardFishMesh);
      this.boardFishMesh = null;
    }
    if (species) {
      const m = buildFishMesh(species);
      m.scale.multiplyScalar(0.82);
      m.rotation.x = Math.PI / 2;
      this.kitchen.cuttingBoardFishAnchor.add(m);
      this.boardFishMesh = m;
    }
  }

  private add3DGarnishes(plate: THREE.Group, ingredientIds: string[], targetArr: THREE.Object3D[]) {
    ingredientIds.forEach((id, idx) => {
      const ing = INGREDIENT_CATALOG.find((i) => i.id === id);
      if (!ing) return;
      const colHex = parseInt(ing.colorHex.replace('#', ''), 16);
      const angle = (idx / Math.max(1, ingredientIds.length)) * Math.PI * 2 + 0.4;
      const rad = 0.24;
      const prop = new THREE.Mesh(
        ing.category === 'meat'
          ? new THREE.BoxGeometry(0.14, 0.08, 0.11)
          : ing.category === 'salt'
            ? new THREE.OctahedronGeometry(0.06, 0)
            : new THREE.SphereGeometry(0.075, 8, 8),
        new THREE.MeshStandardMaterial({ color: colHex, roughness: 0.4 }),
      );
      prop.position.set(Math.cos(angle) * rad, 0.09, Math.sin(angle) * rad);
      plate.add(prop);
      targetArr.push(prop);
    });
  }

  private showPlatedDishes(species: FishSpecies, playerIngredientIds: string[], rival?: RivalChef) {
    this.clearPlatedDishes();

    const pFish = buildFishMesh(species);
    pFish.scale.multiplyScalar(0.5);
    pFish.rotation.x = Math.PI / 2;
    pFish.position.y = 0.14;
    this.kitchen.playerPlate.add(pFish);
    this.platePlayerItems.push(pFish);
    this.add3DGarnishes(this.kitchen.playerPlate, playerIngredientIds, this.platePlayerItems);

    const rivalSpecies =
      (rival ? FISH_CATALOG.find((f) => f.id === rival.specialtyFishId) : undefined) ?? FISH_CATALOG[5];
    const rFish = buildFishMesh(rivalSpecies);
    rFish.scale.multiplyScalar(0.46);
    rFish.rotation.x = Math.PI / 2;
    rFish.position.y = 0.14;
    this.kitchen.rivalPlate.add(rFish);
    this.plateRivalItems.push(rFish);
    if (rival) {
      this.add3DGarnishes(this.kitchen.rivalPlate, rival.specialtyIngredientIds, this.plateRivalItems);
    }
  }

  private clearPlatedDishes() {
    this.platePlayerItems.forEach((obj) => this.kitchen.playerPlate.remove(obj));
    this.platePlayerItems = [];
    this.plateRivalItems.forEach((obj) => this.kitchen.rivalPlate.remove(obj));
    this.plateRivalItems = [];
  }

  // --- Events ---
  private onKeyDown = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight'
    ) {
      e.preventDefault();
    }
    this.heldKeys.add(e.code);
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.heldKeys.delete(e.code);
  };

  private onBlur = () => {
    this.heldKeys.clear();
    this.cameraDrag = null;
  };

  private onResize = () => {
    if (this.disposed) return;
    const w = this.container.clientWidth || window.innerWidth;
    const h = this.container.clientHeight || window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.pixelRatio = this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 1.5);
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(w, h);
  };

  private handleCanvasTap(clientX: number, clientY: number) {
    if (this.screenMode !== 'playing' || this.cookingStage !== 'none' || this.boarding?.active) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    _rayMouse.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    _rayMouse.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(_rayMouse, this.camera);
    const meshes = this.clickTargets.map((t) => t.object);
    const hits = this.raycaster.intersectObjects(meshes, true);
    if (hits.length > 0) {
      const hitObj = hits[0].object;
      const match = this.clickTargets.find((t) => t.object === hitObj || this.isDescendant(hitObj, t.object));
      if (match) {
        this.callbacks.onStationClick?.(match.action);
      }
    }
  }

  private onPointerDown = (e: PointerEvent) => {
    if (this.screenMode !== 'playing' || this.cookingStage !== 'none' || this.boarding?.active) return;
    if (this.cameraDrag) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const allowOrbit = e.pointerType !== 'touch' || localX >= rect.width * 0.42;
    this.cameraDrag = {
      pointerId: e.pointerId,
      lastX: e.clientX,
      lastY: e.clientY,
      totalDist: 0,
      allowOrbit,
    };
    if (allowOrbit) {
      try {
        this.renderer.domElement.setPointerCapture(e.pointerId);
      } catch {
        // ignore if pointer capture is unavailable
      }
    }
  };

  private onPointerMove = (e: PointerEvent) => {
    if (!this.cameraDrag || this.cameraDrag.pointerId !== e.pointerId) return;
    const dx = e.clientX - this.cameraDrag.lastX;
    const dy = e.clientY - this.cameraDrag.lastY;
    this.cameraDrag.lastX = e.clientX;
    this.cameraDrag.lastY = e.clientY;
    this.cameraDrag.totalDist += Math.hypot(dx, dy);

    if (this.cameraDrag.allowOrbit && this.screenMode === 'playing' && this.cookingStage === 'none') {
      this.cameraOrbitYaw -= dx * 0.0068;
      this.cameraOrbitPitch = THREE.MathUtils.clamp(this.cameraOrbitPitch + dy * 0.0048, -0.36, 0.62);
    }
  };

  private onPointerUp = (e: PointerEvent) => {
    if (!this.cameraDrag || this.cameraDrag.pointerId !== e.pointerId) return;
    const wasTap = this.cameraDrag.totalDist < 10;
    this.cameraDrag = null;
    try {
      if (this.renderer.domElement.hasPointerCapture(e.pointerId)) {
        this.renderer.domElement.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    if (wasTap) {
      this.handleCanvasTap(e.clientX, e.clientY);
    }
  };

  private onPointerCancel = (e: PointerEvent) => {
    if (this.cameraDrag && this.cameraDrag.pointerId === e.pointerId) {
      this.cameraDrag = null;
    }
  };

  private isDescendant(child: THREE.Object3D, parent: THREE.Object3D): boolean {
    let curr: THREE.Object3D | null = child;
    while (curr) {
      if (curr === parent) return true;
      curr = curr.parent;
    }
    return false;
  }

  private bindEvents() {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('resize', this.onResize);
    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDown);
    this.renderer.domElement.addEventListener('pointermove', this.onPointerMove);
    this.renderer.domElement.addEventListener('pointerup', this.onPointerUp);
    this.renderer.domElement.addEventListener('pointercancel', this.onPointerCancel);
  }

  private getGroundY(x: number, z: number): number {
    if (this.zone === 'kitchen') return 0.91;
    if (this.zone === 'fishing') {
      if (Math.abs(x) <= 1.55 && z >= 2.0 && z <= 13.6) return 0.94;
      if (x >= 20.5 && x <= 32.2 && z >= -7.7 && z <= -3.3) return 0.94;
      return 0.45;
    }
    if (this.zone === 'island') {
      const isl = OUTER_ISLANDS.find((i) => i.id === this.currentIsland);
      if (isl) {
        const dx = x - isl.position.x;
        const dz = z - isl.position.z;
        if (Math.abs(dx) <= 2.1 && dz >= 10.5 && dz <= 21.6) return 0.94;
      }
      return 0.45;
    }
    return 0.78;
  }

  private emitSailingTelemetry(arrivedIsland: IslandId | null) {
    const dest = this.getIslandDockTarget(this.sailingTarget);
    const dist = Math.hypot(
      dest.x - this.boat.root.position.x,
      dest.z - this.boat.root.position.z,
    );
    this.callbacks.onSailingUpdate?.({
      target: this.sailingTarget,
      distance: dist,
      etaSeconds: dist / BOAT_SPEED,
      arrivedIsland,
    });
  }

  // --- Per-frame Simulation ---
  private updateSimulation(dt: number) {
    this.elapsed += dt;
    this.waterUniforms.uTime.value = this.elapsed;

    // Smooth atmospheric weather transitions
    const wMeta = WEATHER_CATALOG[this.currentWeather];
    const lerpRate = Math.min(1, dt * 1.8);
    if (this.scene.background instanceof THREE.Color) {
      this.scene.background.lerp(this.skyTargetColor, lerpRate);
    }
    if (this.scene.fog instanceof THREE.FogExp2) {
      this.scene.fog.color.lerp(this.fogTargetColor, lerpRate);
      this.scene.fog.density = THREE.MathUtils.damp(this.scene.fog.density, wMeta.fogDensity, 2.5, dt);
    }
    if (this.sunLight) {
      this.sunLight.color.lerp(this.sunTargetColor, lerpRate);
      this.sunLight.intensity = THREE.MathUtils.damp(this.sunLight.intensity, wMeta.sunIntensity, 2.5, dt);
    }
    if (this.hemiLight) {
      this.hemiLight.color.lerp(this.hemiTargetColor, lerpRate);
      this.hemiLight.intensity = THREE.MathUtils.damp(this.hemiLight.intensity, wMeta.hemiIntensity, 2.5, dt);
    }

    // Active 3D tropical rain streak animation around camera target
    if (this.rainLines && this.rainLines.visible && this.rainPositions) {
      const cx = this.cameraLookCurrent.x;
      const cz = this.cameraLookCurrent.z;
      const pos = this.rainPositions;
      for (let i = 0; i < this.rainCount; i++) {
        const idx = i * 6;
        pos[idx] -= 3.2 * dt;
        pos[idx + 1] -= 23.0 * dt;
        pos[idx + 2] += 1.2 * dt;
        if (pos[idx + 1] < 0) {
          pos[idx] = cx + (Math.random() - 0.5) * 38;
          pos[idx + 1] = 16 + Math.random() * 8;
          pos[idx + 2] = cz + (Math.random() - 0.5) * 38;
        }
        pos[idx + 3] = pos[idx] - 0.22;
        pos[idx + 4] = pos[idx + 1] - 0.95;
        pos[idx + 5] = pos[idx + 2] + 0.08;
      }
      this.rainLines.geometry.attributes.position.needsUpdate = true;
    }

    if (this.cookingStage === 'none') {
      // Palm tree breeze (amplified during Gale / Squall)
      const windFreq = 0.9 * (0.85 + this.weatherWindStrength * 0.45);
      const windAmp = 0.035 * this.weatherWindStrength;
      for (let i = 0; i < this.palmTrees.length; i++) {
        this.palmTrees[i].rotation.z = Math.sin(this.elapsed * windFreq + i) * windAmp;
      }

      // Gather node crystal gentle rotation (only when visiting outer islands)
      if (this.zone === 'island') {
        for (let i = 0; i < this.gatherNodes.length; i++) {
          const gn = this.gatherNodes[i];
          const onCd = Boolean(this.gatherCooldownActive[gn.ingredientId]);
          gn.group.rotation.y += dt * (onCd ? 0.15 : 0.95);
        }
      }

      // Ambient lagoon fish & sea props (skip when inside kitchen interior)
      if (this.zone !== 'kitchen') {
        for (const f of this.ambientFishes) {
          f.angle += dt * f.speed;
          const cx = Math.cos(f.angle) * f.radius;
          const cz = 12.5 + Math.sin(f.angle) * (f.radius * 0.85);
          f.group.position.set(cx, f.depth + Math.sin(this.elapsed * 2 + f.angle) * 0.08, cz);
          f.group.rotation.y = -f.angle + Math.PI / 2;
        }

        if (this.lookoutBeaconHead) {
          this.lookoutBeaconHead.rotation.y += dt * 0.72;
        }

        for (let i = 0; i < this.seaFoamRings.length; i++) {
          const ring = this.seaFoamRings[i];
          const pulse = Math.sin(this.elapsed * 2.1 + i * 1.15);
          const s = 1 + pulse * 0.06;
          ring.scale.set(s, s, 1);
          const mat = ring.material as THREE.MeshBasicMaterial;
          mat.opacity = 0.24 + (pulse * 0.5 + 0.5) * 0.16;
        }

        const allowFishSplashes = this.fishingPhase !== 'biting' && this.fishingPhase !== 'reeling';
        for (let i = 0; i < this.jumpingFishes.length; i++) {
          const jf = this.jumpingFishes[i];
          if (jf.phase === 'wait') {
            jf.timer -= dt;
            if (jf.timer <= 0) {
              jf.phase = 'leap';
              jf.timer = 0;
              jf.exitSplashed = false;
              jf.enterSplashed = false;
              jf.group.visible = true;
            }
          } else {
            jf.timer += dt;
            const u = Math.min(1, jf.timer / jf.leapDur);
            const fx = THREE.MathUtils.lerp(jf.startX, jf.endX, u);
            const fz = THREE.MathUtils.lerp(jf.startZ, jf.endZ, u);
            const arcH = jf.peakY + 0.65;
            const fy = -0.65 + Math.sin(u * Math.PI) * arcH;

            jf.group.position.set(fx, fy, fz);

            const dx = (jf.endX - jf.startX) / jf.leapDur;
            const dz = (jf.endZ - jf.startZ) / jf.leapDur;
            const vy = ((Math.cos(u * Math.PI) * Math.PI) / jf.leapDur) * arcH;
            const horizSpeed = Math.max(0.01, Math.hypot(dx, dz));

            jf.group.rotation.y = Math.atan2(-dz, dx);
            jf.group.rotation.z = Math.atan2(vy, horizSpeed);
            jf.group.rotation.x = Math.sin(u * Math.PI * 5) * 0.14;

            if (allowFishSplashes) {
              const camDistSq = this.camera.position.distanceToSquared(jf.group.position);
              if (camDistSq < 2500) {
                if (!jf.exitSplashed && u > 0.08 && fy >= 0) {
                  jf.exitSplashed = true;
                  _vec3B.set(fx, 0.04, fz);
                  this.fishingEffects.triggerWaterSplash(_vec3B, 10, 0.72, 0xe0f2fe);
                } else if (!jf.enterSplashed && u > 0.72 && fy <= 0.06) {
                  jf.enterSplashed = true;
                  _vec3B.set(fx, 0.04, fz);
                  this.fishingEffects.triggerWaterSplash(_vec3B, 12, 0.85, 0xe0f2fe);
                }
              }
            }

            if (u >= 1) {
              jf.phase = 'wait';
              jf.timer = jf.waitDur + Math.random() * 1.4;
              jf.group.visible = false;
            }
          }
        }
      }
    }

    // Boat bobbing on water when moored
    if (this.zone !== 'sailing' && this.zone !== 'kitchen' && this.cookingStage === 'none') {
      this.boat.root.position.y = Math.sin(this.elapsed * 2.2) * 0.06;
      this.boat.root.rotation.z = Math.sin(this.elapsed * 1.7) * 0.035;
    }

    // Arrow keys rotate camera view (instead of moving the player/boat)
    if (this.screenMode === 'playing' && this.cookingStage === 'none') {
      const camYawSpeed = 2.05;
      const camPitchSpeed = 1.25;
      if (this.heldKeys.has('ArrowLeft')) this.cameraOrbitYaw += camYawSpeed * dt;
      if (this.heldKeys.has('ArrowRight')) this.cameraOrbitYaw -= camYawSpeed * dt;
      if (this.heldKeys.has('ArrowUp')) this.cameraOrbitPitch -= camPitchSpeed * dt;
      if (this.heldKeys.has('ArrowDown')) this.cameraOrbitPitch += camPitchSpeed * dt;
      this.cameraOrbitPitch = THREE.MathUtils.clamp(this.cameraOrbitPitch, -0.36, 0.62);
    }

    let moving = false;

    if (this.screenMode === 'playing' && this.zone === 'sailing') {
      if (this.boarding && this.boarding.active) {
        this.updateBoarding(dt);
      } else {
        this.updateSailing(dt);
      }
    } else if (
      this.screenMode === 'playing' &&
      this.fishingPhase === 'idle' &&
      this.cookingStage === 'none' &&
      !this.gatheringActive
    ) {
      let mx = this.virtualMoveX;
      let mz = this.virtualMoveZ;
      if (this.heldKeys.has('KeyW')) mz -= 1;
      if (this.heldKeys.has('KeyS')) mz += 1;
      if (this.heldKeys.has('KeyA')) mx -= 1;
      if (this.heldKeys.has('KeyD')) mx += 1;

      if (Math.hypot(mx, mz) > 0.08) {
        moving = true;
        const len = Math.max(1, Math.hypot(mx, mz));
        mx /= len;
        mz /= len;
        // Align movement direction with current camera horizontal orbit
        if (Math.abs(this.cameraOrbitYaw) > 0.0001) {
          const c = Math.cos(this.cameraOrbitYaw);
          const s = Math.sin(this.cameraOrbitYaw);
          const rmx = mx * c + mz * s;
          const rmz = -mx * s + mz * c;
          mx = rmx;
          mz = rmz;
        }
        const speed = 6.2;
        const px = this.player.root.position.x;
        const pz = this.player.root.position.z;
        let nx = px + mx * speed * dt;
        let nz = pz + mz * speed * dt;

        if (this.zone === 'fishing') {
          const currentlyOnPier = pz >= 2.2 && Math.abs(px) <= 1.7;
          const enteringPier = Math.abs(nx) <= 1.38 && nz >= 2.0;
          const currentlyOnDock = px >= 20.6 && Math.abs(pz - (-5.5)) <= 2.2;
          const enteringDock = nx >= 20.6 && Math.abs(nz - (-5.5)) <= 1.75;

          if (currentlyOnPier || enteringPier) {
            nx = THREE.MathUtils.clamp(nx, -1.35, 1.35);
            nz = THREE.MathUtils.clamp(nz, 1.8, 13.4);
          } else if (currentlyOnDock || enteringDock) {
            nz = THREE.MathUtils.clamp(nz, -7.1, -3.9);
            if (nx >= 30.8) {
              // Walked right up to the end of the dock -> board the boat smoothly!
              this.player.root.position.set(30.8, 0.94, nz);
              const nextTarget: IslandId = 'nanumea';
              this.startSailing(nextTarget);
              this.callbacks.onAutoBoardBoat?.(nextTarget);
              return;
            }
          } else {
            // Free exploration across expanded Funafuti island sandy plateau
            const ex = nx / 24.0;
            const ez = (nz + 13.5) / 17.8;
            const d2 = ex * ex + ez * ez;
            if (d2 > 1.0) {
              const s = 1 / Math.sqrt(d2);
              nx *= s;
              nz = -13.5 + (nz + 13.5) * s;
            }
            // Kitchen doorway / building wall collision
            if (Math.abs(nx) < 5.75 && nz > -13.8 && nz < -3.2) {
              if (Math.abs(nx) < 1.5 && nz < -3.1 && nz > -5.2) {
                this.callbacks.onZoneAutoSwitch?.('kitchen');
              } else {
                if (pz >= -3.2) nz = -3.2;
                else if (pz <= -13.8) nz = -13.8;
                else if (px <= -5.75) nx = -5.75;
                else if (px >= 5.75) nx = 5.75;
              }
            }
            // Island props smooth circular pushout (crates, tower, benches, boulders)
            for (let i = 0; i < this.islandPropColliders.length; i++) {
              const obs = this.islandPropColliders[i];
              const odx = nx - obs.x;
              const odz = nz - obs.z;
              const dist = Math.hypot(odx, odz);
              if (dist < obs.r) {
                if (dist > 0.0001) {
                  nx = obs.x + (odx / dist) * obs.r;
                  nz = obs.z + (odz / dist) * obs.r;
                } else {
                  nz = obs.z + obs.r;
                }
              }
            }
          }
        } else if (this.zone === 'kitchen') {
          nx = THREE.MathUtils.clamp(nx, -4.2, 4.2);
          nz = THREE.MathUtils.clamp(nz, -12.2, -4.2);
          if (Math.abs(nx) < 1.4 && nz > -4.3) {
            this.callbacks.onZoneAutoSwitch?.('fishing');
          }
        } else if (this.zone === 'island') {
          const isl = OUTER_ISLANDS.find((i) => i.id === this.currentIsland);
          if (isl) {
            const pdx = px - isl.position.x;
            const pdz = pz - isl.position.z;
            const dx = nx - isl.position.x;
            const dz = nz - isl.position.z;
            const currentlyOnRetDock = pdz >= 10.6 && Math.abs(pdx) <= 2.1;
            const enteringRetDock = dz >= 10.6 && Math.abs(dx) <= 1.75;

            if (currentlyOnRetDock || enteringRetDock) {
              nx = isl.position.x + THREE.MathUtils.clamp(dx, -1.7, 1.7);
              if (dz >= 20.0) {
                // Walked onto end of outer island return dock -> board boat smoothly!
                this.player.root.position.set(nx, 0.94, isl.position.z + 20.0);
                this.startSailing('funafuti');
                this.callbacks.onAutoBoardBoat?.('funafuti');
                return;
              }
            } else {
              const dist = Math.hypot(dx, dz);
              if (dist > 14.0) {
                const s = 14.0 / dist;
                nx = isl.position.x + dx * s;
                nz = isl.position.z + dz * s;
              }
            }
          }
        }

        this.player.root.position.x = nx;
        this.player.root.position.z = nz;
        const targetYaw = Math.atan2(mx, mz);
        let diff = targetYaw - this.player.root.rotation.y;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        this.player.root.rotation.y += diff * Math.min(1, dt * 12);
      }

      // Vertical Jump & Ground Physics
      const groundY = this.getGroundY(this.player.root.position.x, this.player.root.position.z);
      if (!this.isGrounded) {
        this.playerVy -= 19.5 * dt;
        this.player.root.position.y += this.playerVy * dt;
        if (this.player.root.position.y <= groundY) {
          this.player.root.position.y = groundY;
          this.playerVy = 0;
          this.isGrounded = true;
        }
      } else {
        this.player.root.position.y = THREE.MathUtils.damp(this.player.root.position.y, groundY, 16, dt);
      }
    }

    // Contact shadow grounded directly beneath player
    const shadowY =
      this.zone === 'sailing'
        ? this.boat.root.position.y + 0.78
        : this.getGroundY(this.player.root.position.x, this.player.root.position.z) + 0.02;
    const heightAbove = Math.max(0, this.player.root.position.y - shadowY);
    const shadowScale = Math.max(0.55, 1 - heightAbove * 0.16);
    this.playerShadow.visible = this.zone !== 'sailing';
    this.playerShadow.scale.setScalar(shadowScale);
    this.playerShadow.position.set(this.player.root.position.x, shadowY, this.player.root.position.z);

    if (this.fishingPhase !== 'idle') {
      this.fishingPhaseTimer += dt;
    }

    // Rich Character & NPC Animations
    this.updateCharacterAnimations(dt, moving);

    // Bobber & curved fishing line animation (parabolic cast arc, bite plunge, reeling fight)
    if (this.bobber.visible && this.player.rodTip) {
      const tierPower =
        this.hookedTier === 'mythic'
          ? 2.2
          : this.hookedTier === 'legendary'
            ? 1.8
            : this.hookedTier === 'epic'
              ? 1.45
              : this.hookedTier === 'uncommon'
                ? 1.15
                : 1.0;

      this.player.rodTip.getWorldPosition(_vec3A);

      if (this.fishingPhase === 'casting') {
        const u = Math.min(1, this.fishingPhaseTimer / 0.35);
        if (u < 0.32) {
          // Bobber hangs near rod tip during wind-up backswing
          this.bobber.position.set(_vec3A.x, Math.max(0.4, _vec3A.y - 0.35), _vec3A.z);
          this.bobber.rotation.set(-0.4, 0, 0);
        } else {
          // Parabolic cast flight from rod tip out to validated water target
          const f = (u - 0.32) / 0.68;
          const easeOut = 1 - (1 - f) * (1 - f);
          const bx = THREE.MathUtils.lerp(_vec3A.x, this.castTarget.x, easeOut);
          const bz = THREE.MathUtils.lerp(_vec3A.z, this.castTarget.z, easeOut);
          const by = THREE.MathUtils.lerp(_vec3A.y - 0.25, 0.04, f * f) + Math.sin(f * Math.PI) * 2.1;
          this.bobber.position.set(bx, by, bz);
          this.bobber.rotation.x = (0.5 - f) * 1.4;
        }
      } else if (this.fishingPhase === 'waiting') {
        const wave = Math.sin(this.elapsed * 3.2) * 0.055;
        this.bobber.position.set(this.bobberBaseX, 0.03 + wave, this.bobberBaseZ);
        this.bobber.rotation.x = Math.sin(this.elapsed * 2.4) * 0.14;
        this.bobber.rotation.z = Math.cos(this.elapsed * 2.0) * 0.12;
      } else if (this.fishingPhase === 'biting') {
        const plunge = Math.sin(this.elapsed * 22 * tierPower) * (0.14 * tierPower) - 0.11;
        this.bobber.position.set(
          this.bobberBaseX + Math.sin(this.elapsed * 18) * 0.12,
          0.01 + plunge,
          this.bobberBaseZ + Math.cos(this.elapsed * 16) * 0.12,
        );
        this.bobber.rotation.x = Math.sin(this.elapsed * 22) * 0.62;
        this.bobber.rotation.z = Math.cos(this.elapsed * 19) * 0.55;
      } else if (this.fishingPhase === 'reeling') {
        const dartX = Math.sin(this.elapsed * 4.4 * tierPower) * 1.05;
        const dartZ = Math.cos(this.elapsed * 3.1 * tierPower) * 0.42;
        const candX = this.bobberBaseX + dartX;
        const candZ = this.bobberBaseZ + dartZ;
        if (this.isWaterAt(candX, candZ)) {
          this.bobber.position.x = candX;
          this.bobber.position.z = candZ;
        }
        this.bobber.position.y = -0.02 + Math.sin(this.elapsed * 16 * tierPower) * 0.11;
        this.bobber.rotation.x = -0.45 + Math.sin(this.elapsed * 14) * 0.38;
        this.bobber.rotation.z = Math.cos(this.elapsed * 13) * 0.45;
      }

      // 13-vertex curved catenary / taut fishing line
      const sagAmp =
        this.fishingPhase === 'waiting'
          ? 0.48
          : this.fishingPhase === 'casting'
            ? 0.32
            : 0.03;
      const vibAmp = this.fishingPhase === 'reeling' || this.fishingPhase === 'biting' ? 0.018 * tierPower : 0;
      const bx = this.bobber.position.x;
      const by = this.bobber.position.y + 0.08;
      const bz = this.bobber.position.z;

      for (let i = 0; i < this.linePointCount; i++) {
        const t = i / (this.linePointCount - 1);
        const arc = Math.sin(t * Math.PI);
        const vib = vibAmp > 0 ? Math.sin(this.elapsed * 42 + t * 9) * vibAmp * arc : 0;
        const lx = THREE.MathUtils.lerp(_vec3A.x, bx, t) + vib;
        const lz = THREE.MathUtils.lerp(_vec3A.z, bz, t);
        const rawY = THREE.MathUtils.lerp(_vec3A.y, by, t) - arc * sagAmp;
        const ly = Math.max(0.05, rawY);
        const idx = i * 3;
        this.linePositions[idx] = lx;
        this.linePositions[idx + 1] = ly;
        this.linePositions[idx + 2] = lz;
      }
      this.fishingLine.geometry.attributes.position.needsUpdate = true;
    }

    this.fishingEffects.update(
      dt,
      this.fishingPhase,
      this.bobber.position,
      this.bobber.visible,
      this.hookedTier,
      this.pixelRatio,
    );

    // Caught fish showcase spin
    if (this.caughtFishShowcase) {
      this.caughtFishShowcase.rotation.y += dt * 1.8;
      this.caughtFishShowcase.position.y = this.player.root.position.y + 2.35 + Math.sin(this.elapsed * 3.2) * 0.12;
    }

    // Roof & Front Wall cutaway transition + toggle interior point lights only when indoors
    const showInterior = this.zone === 'kitchen' || this.cookingStage !== 'none';
    const targetRoofY = showInterior ? 12.5 : 4.6;
    this.kitchen.roofGroup.position.y = THREE.MathUtils.damp(this.kitchen.roofGroup.position.y, targetRoofY, 7, dt);
    this.kitchen.roofGroup.visible = this.kitchen.roofGroup.position.y < 11.2;
    this.kitchen.frontWallGroup.visible = !showInterior;
    this.kitchenFillLight.visible = showInterior;
    this.kitchen.hearthGlow.visible = showInterior;

    // Kitchen hearth ember & pot boiling surface animation (skip outdoors)
    if (showInterior) {
      const targetIntensity = this.cookingStage === 'cook' ? 1.2 + this.heatLevel * 4.4 : 1.8 + Math.sin(this.elapsed * 5) * 0.25;
      this.kitchen.hearthGlow.intensity = THREE.MathUtils.damp(this.kitchen.hearthGlow.intensity, targetIntensity, 8, dt);
      const boilRate = this.cookingStage === 'cook' ? 12 + this.heatLevel * 6 : 4;
      this.kitchen.potLiquid.position.y = 0.54 + Math.sin(this.elapsed * boilRate) * 0.018;
      const potPulse = 1 + Math.sin(this.elapsed * (boilRate * 0.9)) * (this.cookingStage === 'cook' ? 0.025 : 0.008);
      this.kitchen.potLiquid.scale.set(potPulse, potPulse, 1);
      const potLiquidMat = this.kitchen.potLiquid.material as THREE.MeshStandardMaterial;
      potLiquidMat.emissiveIntensity =
        0.32 + (this.cookingStage === 'cook' ? this.heatLevel * 0.65 : 0.08) + Math.sin(this.elapsed * 9) * 0.06;
    }

    // Pre-battle intro 3D fish & ingredient icons floating & diving into pot
    for (let i = 0; i < this.introShowcaseItems.length; i++) {
      const item = this.introShowcaseItems[i];
      if (item.state === 'done') continue;
      if (item.state === 'hover') {
        item.group.position.y = item.basePos.y + Math.sin(this.elapsed * 3.2 + i * 0.9) * 0.1;
        item.group.rotation.y += dt * 1.4;
      } else if (item.state === 'dropping') {
        item.t += dt * 1.95;
        if (item.t >= 1) {
          item.state = 'done';
          item.group.visible = false;
          this.refreshKitchenParticleAnchors();
          this.cookingParticles.triggerPotDropSplash(this.particleAnchors, item.colorHex);
        } else {
          const u = item.t;
          const arcLift = Math.sin(u * Math.PI) * 0.7;
          item.group.position.x = THREE.MathUtils.lerp(item.basePos.x, 3.4, u);
          item.group.position.z = THREE.MathUtils.lerp(item.basePos.z, -12.1, u);
          item.group.position.y = THREE.MathUtils.lerp(item.basePos.y, 2.45, u * u) + arcLift;
          item.group.rotation.y += dt * 6;
          item.group.scale.setScalar(1 - u * 0.45);
        }
      }
    }

    // Falling ingredients into the pot cutscene animation
    for (let i = this.potDropItems.length - 1; i >= 0; i--) {
      const item = this.potDropItems[i];
      item.t += dt * 2.15;
      if (item.t >= 1) {
        this.refreshKitchenParticleAnchors();
        this.cookingParticles.triggerPotDropSplash(this.particleAnchors, item.colorHex);
        this.scene.remove(item.mesh);
        if ((item.mesh as THREE.Mesh).isMesh) {
          (item.mesh as THREE.Mesh).geometry.dispose();
          ((item.mesh as THREE.Mesh).material as THREE.Material).dispose();
        }
        this.potDropItems.splice(i, 1);
      } else {
        const dropEase = item.t * item.t;
        item.mesh.position.x = THREE.MathUtils.lerp(item.startX, 3.4, item.t);
        item.mesh.position.y = THREE.MathUtils.lerp(3.45, 2.45, dropEase);
        item.mesh.rotation.x += dt * 7;
        item.mesh.rotation.z += dt * 5;
      }
    }

    // Proximity station detection throttled at ~10Hz
    this.stationCheckTimer += dt;
    if (this.stationCheckTimer >= 0.1) {
      this.stationCheckTimer = 0;
      this.detectNearbyStation();
    }

    // Update outdoor pooled particles
    for (const p of this.particles) {
      if (!p.active) continue;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        p.mesh.visible = false;
        continue;
      }
      p.vel.y -= 7.8 * dt;
      p.mesh.position.addScaledVector(p.vel, dt);
      const t = p.life / p.maxLife;
      (p.mesh.material as THREE.MeshBasicMaterial).opacity = 1 - t;
      p.mesh.scale.setScalar(Math.max(0.1, (1 - t * 0.5) * 1.1));
    }

    // Update realistic shader-based kitchen particle VFX
    if (showInterior) {
      this.refreshKitchenParticleAnchors();
    }
    this.cookingParticles.update(
      dt,
      this.elapsed,
      this.cookingStage,
      this.heatLevel,
      this.weatherWindStrength,
      this.particleAnchors,
      this.pixelRatio,
      showInterior,
    );

    // Smooth camera tracking
    this.updateCamera(dt);
  }

  private updateCharacterAnimations(dt: number, moving: boolean) {
    if (this.gatherSwingTimer > 0) {
      this.gatherSwingTimer = Math.max(0, this.gatherSwingTimer - dt);
    }

    if (this.boarding && this.boarding.active) {
      // Boarding leap motion handled cleanly
      const arc = Math.sin(this.boarding.t * Math.PI);
      this.player.leftArm.rotation.x = -1.25 * arc;
      this.player.rightArm.rotation.x = -1.25 * arc;
      this.player.leftLeg.rotation.x = 0.55 * arc;
      this.player.rightLeg.rotation.x = -0.35 * arc;
      return;
    }

    if (this.gatheringActive) {
      // Energetic foraging / crystal harvesting motion
      const fast = this.gatherSwingTimer > 0 ? 18 : 7.5;
      const scoop = Math.sin(this.elapsed * fast);
      this.player.root.rotation.x = THREE.MathUtils.damp(this.player.root.rotation.x, 0.24, 10, dt);
      this.player.head.rotation.x = 0.2;
      this.player.leftArm.rotation.x = -0.85 + scoop * 0.55;
      this.player.rightArm.rotation.x = -0.85 - scoop * 0.55;
      this.player.leftLeg.rotation.x = -0.18;
      this.player.rightLeg.rotation.x = 0.18;
      return;
    }

    if (this.cookingStage === 'result' && this.battleOutcome !== 'none') {
      this.battleOutcomeTimer += dt;
      if (this.battleOutcome === 'won') {
        // Player Victory Celebration: joyful jumps + raised waving arms!
        const hop = Math.abs(Math.sin(this.battleOutcomeTimer * 6.5)) * 0.42;
        this.player.root.position.y = 0.91 + hop;
        this.player.root.rotation.x = 0;
        this.player.head.rotation.x = -0.12;
        this.player.leftArm.rotation.x = -2.45 + Math.sin(this.battleOutcomeTimer * 11) * 0.35;
        this.player.rightArm.rotation.x = -2.45 - Math.sin(this.battleOutcomeTimer * 11) * 0.35;
        this.player.leftArm.rotation.z = 0.3;
        this.player.rightArm.rotation.z = -0.3;
        this.player.leftLeg.rotation.x = Math.sin(this.battleOutcomeTimer * 6.5) * 0.25;
        this.player.rightLeg.rotation.x = -Math.sin(this.battleOutcomeTimer * 6.5) * 0.25;

        // Rival slumps in defeat
        this.rivalNpc.root.rotation.x = 0.22;
        this.rivalNpc.head.rotation.x = 0.42;
        this.rivalNpc.leftArm.rotation.x = 0.15;
        this.rivalNpc.rightArm.rotation.x = 0.15;

        // Judge claps happily
        this.judgeNpc.head.rotation.x = Math.sin(this.battleOutcomeTimer * 8) * 0.12;
        this.judgeNpc.leftArm.rotation.x = -0.9;
        this.judgeNpc.rightArm.rotation.x = -0.9;
        this.judgeNpc.leftArm.rotation.z = -0.35 + Math.sin(this.battleOutcomeTimer * 14) * 0.2;
        this.judgeNpc.rightArm.rotation.z = 0.35 - Math.sin(this.battleOutcomeTimer * 14) * 0.2;
      } else if (this.battleOutcome === 'lost') {
        // Player Defeat Slump: bowed head, drooping shoulders & arms
        this.player.root.position.y = 0.91;
        this.player.root.rotation.x = THREE.MathUtils.damp(this.player.root.rotation.x, 0.24, 8, dt);
        this.player.head.rotation.x = 0.42 + Math.sin(this.battleOutcomeTimer * 2.5) * 0.05;
        this.player.leftArm.rotation.x = 0.15 + Math.sin(this.battleOutcomeTimer * 2) * 0.06;
        this.player.rightArm.rotation.x = 0.15 - Math.sin(this.battleOutcomeTimer * 2) * 0.06;
        this.player.leftLeg.rotation.x = 0;
        this.player.rightLeg.rotation.x = 0;

        // Rival celebrates triumph!
        this.rivalNpc.root.rotation.x = 0;
        this.rivalNpc.head.rotation.x = -0.1;
        this.rivalNpc.leftArm.rotation.x = -2.4 + Math.sin(this.battleOutcomeTimer * 9) * 0.3;
        this.rivalNpc.rightArm.rotation.x = -2.4 - Math.sin(this.battleOutcomeTimer * 9) * 0.3;
      } else {
        // Draw: respectful bow / applause
        const bow = Math.sin(this.battleOutcomeTimer * 3.5) * 0.16 + 0.12;
        this.player.root.rotation.x = bow;
        this.player.leftArm.rotation.x = -0.6;
        this.player.rightArm.rotation.x = -0.6;
        this.rivalNpc.root.rotation.x = bow;
        this.rivalNpc.leftArm.rotation.x = -0.6;
        this.rivalNpc.rightArm.rotation.x = -0.6;
      }
      return;
    }

    // Normal walking, jumping, fishing & cooking motions
    if (this.fishingPhase === 'idle' || this.cookingStage !== 'none') {
      this.player.root.rotation.x = THREE.MathUtils.damp(this.player.root.rotation.x, 0, 10, dt);
      this.player.root.rotation.z = THREE.MathUtils.damp(this.player.root.rotation.z, 0, 10, dt);
      this.player.head.rotation.x = THREE.MathUtils.damp(this.player.head.rotation.x, 0, 10, dt);
      this.player.head.rotation.y = THREE.MathUtils.damp(this.player.head.rotation.y, 0, 10, dt);
      this.player.leftArm.rotation.z = THREE.MathUtils.damp(this.player.leftArm.rotation.z, 0, 10, dt);
      this.player.rightArm.rotation.z = THREE.MathUtils.damp(this.player.rightArm.rotation.z, 0, 10, dt);
      if (this.player.rodGroup) {
        this.player.rodGroup.rotation.x = THREE.MathUtils.damp(this.player.rodGroup.rotation.x, Math.PI * 0.35, 10, dt);
      }
      if (this.player.rodMidPivot) {
        this.player.rodMidPivot.rotation.x = THREE.MathUtils.damp(this.player.rodMidPivot.rotation.x, 0, 12, dt);
      }
      if (this.player.rodTipPivot) {
        this.player.rodTipPivot.rotation.x = THREE.MathUtils.damp(this.player.rodTipPivot.rotation.x, 0, 12, dt);
      }
    }

    if (!this.isGrounded && this.zone !== 'sailing') {
      this.player.leftArm.rotation.x = -0.85;
      this.player.rightArm.rotation.x = -0.85;
      this.player.leftLeg.rotation.x = 0.35;
      this.player.rightLeg.rotation.x = -0.35;
    } else if (moving && this.zone !== 'sailing') {
      const swing = Math.sin(this.elapsed * 12) * 0.55;
      this.player.leftLeg.rotation.x = swing;
      this.player.rightLeg.rotation.x = -swing;
      this.player.leftArm.rotation.x = -swing * 0.6;
      this.player.rightArm.rotation.x = swing * 0.6;
    } else if (this.fishingPhase === 'casting') {
      const u = Math.min(1, this.fishingPhaseTimer / 0.35);
      if (u < 0.35) {
        // Beat 1: Wind-up backswing with torso lean & rod loading back
        const w = u / 0.35;
        this.player.root.rotation.x = THREE.MathUtils.lerp(0, -0.22, w);
        this.player.root.rotation.z = THREE.MathUtils.lerp(0, -0.06, w);
        this.player.head.rotation.x = THREE.MathUtils.lerp(0, -0.14, w);
        this.player.rightArm.rotation.x = THREE.MathUtils.lerp(-0.4, -2.62, w);
        this.player.rightArm.rotation.z = -0.15 * w;
        this.player.leftArm.rotation.x = THREE.MathUtils.lerp(0, -0.5, w);
        this.player.leftLeg.rotation.x = -0.24 * w;
        this.player.rightLeg.rotation.x = 0.24 * w;
        if (this.player.rodMidPivot) this.player.rodMidPivot.rotation.x = -0.34 * w;
        if (this.player.rodTipPivot) this.player.rodTipPivot.rotation.x = -0.46 * w;
      } else {
        // Beat 2: Energetic forward whip & follow-through
        const f = (u - 0.35) / 0.65;
        const snap = Math.sin(Math.min(1, f * 1.35) * Math.PI * 0.5);
        const whipRebound = Math.sin(f * Math.PI * 2) * 0.25 * (1 - f);
        this.player.root.rotation.x = THREE.MathUtils.lerp(-0.22, 0.22, snap);
        this.player.root.rotation.z = THREE.MathUtils.lerp(-0.06, 0.04, snap);
        this.player.head.rotation.x = THREE.MathUtils.lerp(-0.14, 0.16, snap);
        this.player.rightArm.rotation.x = THREE.MathUtils.lerp(-2.62, -0.62, snap);
        this.player.rightArm.rotation.z = -0.06;
        this.player.leftArm.rotation.x = THREE.MathUtils.lerp(-0.5, 0.28, snap);
        this.player.leftLeg.rotation.x = 0.22 * snap;
        this.player.rightLeg.rotation.x = -0.22 * snap;
        if (this.player.rodMidPivot) this.player.rodMidPivot.rotation.x = 0.38 * Math.sin(f * Math.PI) + whipRebound;
        if (this.player.rodTipPivot) this.player.rodTipPivot.rotation.x = 0.55 * Math.sin(f * Math.PI) + whipRebound * 1.3;
      }
    } else if (this.fishingPhase === 'waiting') {
      // Steady two-handed rod stance watching the bobber
      const breath = Math.sin(this.elapsed * 2.1);
      this.player.root.rotation.x = THREE.MathUtils.damp(this.player.root.rotation.x, 0.07 + breath * 0.02, 8, dt);
      this.player.root.rotation.z = THREE.MathUtils.damp(this.player.root.rotation.z, 0, 8, dt);
      this.player.head.rotation.x = THREE.MathUtils.damp(this.player.head.rotation.x, 0.14 + breath * 0.035, 8, dt);
      this.player.head.rotation.y = Math.sin(this.elapsed * 0.9) * 0.06;
      this.player.leftLeg.rotation.x = -0.1;
      this.player.rightLeg.rotation.x = 0.1;
      this.player.rightArm.rotation.x = THREE.MathUtils.damp(this.player.rightArm.rotation.x, -0.92 + breath * 0.03, 9, dt);
      this.player.rightArm.rotation.z = THREE.MathUtils.damp(this.player.rightArm.rotation.z, -0.08, 9, dt);
      this.player.leftArm.rotation.x = THREE.MathUtils.damp(this.player.leftArm.rotation.x, -0.78 + breath * 0.03, 9, dt);
      this.player.leftArm.rotation.z = THREE.MathUtils.damp(this.player.leftArm.rotation.z, 0.28, 9, dt);
      if (this.player.rodGroup) {
        this.player.rodGroup.rotation.x = THREE.MathUtils.damp(this.player.rodGroup.rotation.x, Math.PI * 0.32, 9, dt);
      }
      if (this.player.rodMidPivot) {
        this.player.rodMidPivot.rotation.x = THREE.MathUtils.damp(this.player.rodMidPivot.rotation.x, 0.06 + breath * 0.02, 10, dt);
      }
      if (this.player.rodTipPivot) {
        this.player.rodTipPivot.rotation.x = THREE.MathUtils.damp(this.player.rodTipPivot.rotation.x, 0.1 + Math.sin(this.elapsed * 3.5) * 0.04, 10, dt);
      }
    } else if (this.fishingPhase === 'biting') {
      // Sharp hookset alert reaction with violently trembling bent rod
      const tierForce =
        this.hookedTier === 'mythic'
          ? 1.55
          : this.hookedTier === 'legendary'
            ? 1.35
            : this.hookedTier === 'epic'
              ? 1.2
              : 1.0;
      const tremor = Math.sin(this.elapsed * 26 * tierForce);
      this.player.root.rotation.x = THREE.MathUtils.damp(this.player.root.rotation.x, -0.15, 14, dt);
      this.player.root.rotation.z = Math.sin(this.elapsed * 14) * 0.05;
      this.player.head.rotation.x = -0.12;
      this.player.head.rotation.y = 0;
      this.player.leftLeg.rotation.x = -0.26;
      this.player.rightLeg.rotation.x = 0.26;
      this.player.rightArm.rotation.x = -1.45 + tremor * 0.16 * tierForce;
      this.player.rightArm.rotation.z = -0.12;
      this.player.leftArm.rotation.x = -1.12 + tremor * 0.1;
      this.player.leftArm.rotation.z = 0.28;
      if (this.player.rodGroup) {
        this.player.rodGroup.rotation.x = Math.PI * 0.25;
      }
      if (this.player.rodMidPivot) {
        this.player.rodMidPivot.rotation.x = 0.34 * tierForce + tremor * 0.12;
      }
      if (this.player.rodTipPivot) {
        this.player.rodTipPivot.rotation.x = 0.54 * tierForce + Math.cos(this.elapsed * 28) * 0.18;
      }
    } else if (this.fishingPhase === 'reeling') {
      // Full-body tug-of-war: leaning back, pumping rod, left hand cranking spinning reel!
      const tierForce =
        this.hookedTier === 'mythic'
          ? 1.65
          : this.hookedTier === 'legendary'
            ? 1.42
            : this.hookedTier === 'epic'
              ? 1.22
              : 1.0;
      const pullWave = Math.sin(this.elapsed * 5.2) * 0.16;
      const struggleShake = Math.sin(this.elapsed * 22 * tierForce) * 0.07 * tierForce;

      this.player.root.rotation.x = THREE.MathUtils.damp(
        this.player.root.rotation.x,
        -0.18 - 0.08 * tierForce + pullWave * 0.4,
        12,
        dt,
      );
      this.player.root.rotation.z = Math.sin(this.elapsed * 3.8) * 0.06 * tierForce;
      this.player.head.rotation.x = -0.08 + pullWave * 0.2;
      this.player.head.rotation.y = Math.sin(this.elapsed * 4.4) * 0.08;
      this.player.leftLeg.rotation.x = -0.25 * tierForce;
      this.player.rightLeg.rotation.x = 0.25 * tierForce;

      this.player.rightArm.rotation.x = -1.26 + pullWave + struggleShake;
      this.player.rightArm.rotation.z = -0.1;
      this.player.leftArm.rotation.x = -0.92 + Math.cos(this.elapsed * 15) * 0.2;
      this.player.leftArm.rotation.z = 0.34 + Math.sin(this.elapsed * 15) * 0.14;

      if (this.player.reelCrank) {
        this.player.reelCrank.rotation.x -= dt * 16 * tierForce;
      }
      if (this.player.rodGroup) {
        this.player.rodGroup.rotation.x = THREE.MathUtils.damp(this.player.rodGroup.rotation.x, Math.PI * 0.22, 12, dt);
      }
      if (this.player.rodMidPivot) {
        this.player.rodMidPivot.rotation.x = 0.38 * tierForce + Math.abs(pullWave) * 0.3 + struggleShake;
      }
      if (this.player.rodTipPivot) {
        this.player.rodTipPivot.rotation.x = 0.56 * tierForce + Math.abs(pullWave) * 0.45 + struggleShake * 1.4;
      }
    } else if (this.fishingPhase === 'caught') {
      // Celebratory victory hop & raised arms admiring the trophy fish
      const hopU = Math.min(1, this.fishingPhaseTimer / 0.55);
      const hop = hopU < 1 ? Math.sin(hopU * Math.PI) * 0.45 : Math.abs(Math.sin(this.elapsed * 5.2)) * 0.08;
      const baseGround = this.getGroundY(this.player.root.position.x, this.player.root.position.z);
      this.player.root.position.y = baseGround + hop;
      this.player.root.rotation.x = THREE.MathUtils.damp(this.player.root.rotation.x, 0, 12, dt);
      this.player.root.rotation.z = THREE.MathUtils.damp(this.player.root.rotation.z, 0, 12, dt);
      this.player.head.rotation.x = -0.25;
      this.player.head.rotation.y = Math.sin(this.elapsed * 3) * 0.1;
      this.player.leftLeg.rotation.x = Math.sin(this.elapsed * 8) * 0.12;
      this.player.rightLeg.rotation.x = -Math.sin(this.elapsed * 8) * 0.12;
      this.player.leftArm.rotation.x = -2.15 + Math.sin(this.elapsed * 8) * 0.16;
      this.player.rightArm.rotation.x = -2.15 - Math.sin(this.elapsed * 8) * 0.16;
      this.player.leftArm.rotation.z = 0.24;
      this.player.rightArm.rotation.z = -0.24;
      if (this.player.rodMidPivot) this.player.rodMidPivot.rotation.x = 0.08;
      if (this.player.rodTipPivot) this.player.rodTipPivot.rotation.x = 0.12;
    } else if (this.cookingStage === 'intro') {
      if (this.potDropTimer > 0) {
        this.potDropTimer = Math.max(0, this.potDropTimer - dt);
        const p = 1 - this.potDropTimer / 0.42;
        this.player.rightArm.rotation.x = -1.7 + Math.sin(p * Math.PI) * 0.65;
        this.player.leftArm.rotation.x = -0.8;
      } else {
        this.player.leftArm.rotation.x = -0.5 + Math.sin(this.elapsed * 3.5) * 0.12;
        this.player.rightArm.rotation.x = -0.5 - Math.sin(this.elapsed * 3.5) * 0.12;
      }
    } else if (this.cookingStage === 'wash') {
      this.player.leftArm.rotation.x = -0.65 + Math.sin(this.elapsed * 13) * 0.28;
      this.player.rightArm.rotation.x = -0.65 - Math.sin(this.elapsed * 13) * 0.28;
    } else if (this.cookingStage === 'prep') {
      this.player.rightArm.rotation.x = -0.75 + Math.abs(Math.sin(this.elapsed * 11)) * 0.55;
      this.player.leftArm.rotation.x = -0.45;
    } else if (this.cookingStage === 'cook') {
      if (this.potDropTimer > 0) {
        this.potDropTimer = Math.max(0, this.potDropTimer - dt);
        const p = 1 - this.potDropTimer / 0.42;
        this.player.rightArm.rotation.x = -1.6 + Math.sin(p * Math.PI) * 0.7;
        this.player.leftArm.rotation.x = -0.65;
      } else if (this.fanSwingTimer > 0) {
        this.fanSwingTimer = Math.max(0, this.fanSwingTimer - dt);
        const f = Math.sin((this.fanSwingTimer / 0.24) * Math.PI * 2);
        this.player.rightArm.rotation.x = -1.05 + f * 0.75;
        this.player.rightArm.rotation.z = -0.35 + f * 0.35;
        this.player.leftArm.rotation.x = -0.55;
      } else {
        this.player.leftArm.rotation.x = -0.6 + Math.sin(this.elapsed * 6) * 0.16;
        this.player.rightArm.rotation.x = -0.6 + Math.cos(this.elapsed * 6) * 0.16;
      }
    } else if (this.zone === 'sailing') {
      // Balanced paddling / steering posture in boat
      this.player.leftLeg.rotation.x = -0.45;
      this.player.rightLeg.rotation.x = -0.45;
      this.player.leftArm.rotation.x = -0.45 + Math.sin(this.elapsed * 3) * 0.08;
      this.player.rightArm.rotation.x = -0.45 - Math.sin(this.elapsed * 3) * 0.08;
    } else {
      this.player.leftLeg.rotation.x = THREE.MathUtils.damp(this.player.leftLeg.rotation.x, 0, 10, dt);
      this.player.rightLeg.rotation.x = THREE.MathUtils.damp(this.player.rightLeg.rotation.x, 0, 10, dt);
      this.player.leftArm.rotation.x = THREE.MathUtils.damp(this.player.leftArm.rotation.x, Math.sin(this.elapsed * 2) * 0.05, 8, dt);
      this.player.rightArm.rotation.x = THREE.MathUtils.damp(this.player.rightArm.rotation.x, -Math.sin(this.elapsed * 2) * 0.05, 8, dt);
    }

    // Judge NPC animated tasting & situational reaction sequence
    if (this.cookingStage === 'judging') {
      this.judgingAnimTimer += dt;
      if (this.judgingAnimTimer < 1.35) {
        // Beat 1: Lean forward toward plates, lift spoon/hand to taste & savor aroma
        const chew = Math.sin(this.judgingAnimTimer * 10);
        this.judgeNpc.root.rotation.x = THREE.MathUtils.damp(this.judgeNpc.root.rotation.x, 0.14, 8, dt);
        this.judgeNpc.head.rotation.x = 0.18 + chew * 0.1;
        this.judgeNpc.head.rotation.y = Math.sin(this.judgingAnimTimer * 3.2) * 0.12;
        this.judgeNpc.rightArm.rotation.x = -1.35 + Math.sin(this.judgingAnimTimer * 5.5) * 0.25;
        this.judgeNpc.rightArm.rotation.z = -0.35;
        this.judgeNpc.leftArm.rotation.x = -0.35;
      } else {
        // Beat 2: React emotionally based on dish outcome
        const t2 = this.judgingAnimTimer - 1.35;
        this.judgeNpc.root.rotation.x = THREE.MathUtils.damp(this.judgeNpc.root.rotation.x, 0, 8, dt);
        if (this.judgingTone === 'impressed') {
          this.judgeNpc.head.rotation.x = Math.sin(t2 * 9) * 0.16;
          this.judgeNpc.head.rotation.y = 0;
          this.judgeNpc.leftArm.rotation.x = -1.1;
          this.judgeNpc.rightArm.rotation.x = -1.1;
          this.judgeNpc.leftArm.rotation.z = -0.35 + Math.sin(t2 * 14) * 0.22;
          this.judgeNpc.rightArm.rotation.z = 0.35 - Math.sin(t2 * 14) * 0.22;
        } else if (this.judgingTone === 'critical') {
          this.judgeNpc.head.rotation.x = 0.12;
          this.judgeNpc.head.rotation.y = Math.sin(t2 * 6.5) * 0.24;
          this.judgeNpc.rightArm.rotation.x = -0.95;
          this.judgeNpc.rightArm.rotation.z = -0.25;
          this.judgeNpc.leftArm.rotation.x = -0.45;
          this.judgeNpc.leftArm.rotation.z = 0.2;
        } else {
          this.judgeNpc.head.rotation.x = Math.sin(t2 * 5.5) * 0.12;
          this.judgeNpc.head.rotation.y = Math.sin(t2 * 2.2) * 0.08;
          this.judgeNpc.rightArm.rotation.x = -0.75 + Math.sin(t2 * 4) * 0.12;
          this.judgeNpc.rightArm.rotation.z = -0.1;
          this.judgeNpc.leftArm.rotation.x = -0.3;
          this.judgeNpc.leftArm.rotation.z = 0;
        }
      }
    } else if (this.cookingStage !== 'result') {
      this.judgeNpc.root.rotation.x = THREE.MathUtils.damp(this.judgeNpc.root.rotation.x, 0, 8, dt);
      this.judgeNpc.head.rotation.y = THREE.MathUtils.damp(this.judgeNpc.head.rotation.y, 0, 8, dt);
      this.judgeNpc.head.rotation.x = Math.sin(this.elapsed * 1.8) * 0.04;
      this.judgeNpc.leftArm.rotation.x = THREE.MathUtils.damp(this.judgeNpc.leftArm.rotation.x, 0, 8, dt);
      this.judgeNpc.rightArm.rotation.x = THREE.MathUtils.damp(this.judgeNpc.rightArm.rotation.x, 0, 8, dt);
      this.judgeNpc.leftArm.rotation.z = THREE.MathUtils.damp(this.judgeNpc.leftArm.rotation.z, 0, 8, dt);
      this.judgeNpc.rightArm.rotation.z = THREE.MathUtils.damp(this.judgeNpc.rightArm.rotation.z, 0, 8, dt);
    }
  }

  private updateBoarding(dt: number) {
    if (!this.boarding) return;
    this.boarding.t += dt / this.boarding.duration;
    const t = Math.min(1, this.boarding.t);

    this.boat.root.position.y = Math.sin(this.elapsed * 2.8) * 0.06;
    this.boat.seatAnchor.getWorldPosition(_vec3A);

    const smoothT = t * t * (3 - 2 * t);
    this.player.root.position.x = THREE.MathUtils.lerp(this.boarding.startPos.x, _vec3A.x, smoothT);
    this.player.root.position.z = THREE.MathUtils.lerp(this.boarding.startPos.z, _vec3A.z, smoothT);
    this.player.root.position.y =
      THREE.MathUtils.lerp(this.boarding.startPos.y, _vec3A.y, smoothT) + Math.sin(t * Math.PI) * 1.45;

    if (t >= 1) {
      this.boarding = null;
      this.sailingElapsed = 0;
      this.spawnBurst(this.boat.root.position, 0xe0f2fe, 10, 2.6);
    }
  }

  /**
   * Resolves solid collision between the boat and all islands/piers/docks
   * so the boat can never pass through land or wooden piers.
   */
  private resolveBoatCollisions(bx: number, bz: number): [number, number] {
    let x = bx;
    let z = bz;

    // 1. Funafuti main island ellipse: center (0, -13.5), rx = 29.5, rz = 23.0
    const fdx = x / 29.5;
    const fdz = (z + 13.5) / 23.0;
    const fNorm = Math.hypot(fdx, fdz);
    if (fNorm < 1.0 && fNorm > 0.0001) {
      x = (fdx / fNorm) * 29.6;
      z = -13.5 + (fdz / fNorm) * 23.1;
    }

    // 2. Funafuti South Fishing Pier box: x in [-2.8, 2.8], z in [1.5, 14.8]
    if (x > -2.8 && x < 2.8 && z > 1.5 && z < 14.8) {
      const pushLeft = Math.abs(x - -2.8);
      const pushRight = Math.abs(2.8 - x);
      const pushBottom = Math.abs(14.8 - z);
      if (pushBottom <= pushLeft && pushBottom <= pushRight) z = 14.85;
      else if (pushLeft < pushRight) x = -2.85;
      else x = 2.85;
    }

    // 3. Funafuti East Boat Dock wooden deck: x in [21.0, 32.3], z in [-7.8, -3.2]
    if (x > 21.0 && x < 32.3 && z > -7.8 && z < -3.2) {
      const dTop = Math.abs(z - -7.8);
      const dBot = Math.abs(-3.2 - z);
      const dEnd = Math.abs(32.3 - x);
      if (dEnd <= dTop && dEnd <= dBot) x = 32.35;
      else if (dTop < dBot) z = -7.85;
      else z = -3.15;
    }

    // 4. Outer Islands solid shoreline circles (R = 20.0) & return dock decks
    for (const isl of OUTER_ISLANDS) {
      const ox = isl.position.x;
      const oz = isl.position.z;
      const dx = x - ox;
      const dz = z - oz;
      const d = Math.hypot(dx, dz);
      const minRad = 20.0;
      if (d < minRad && d > 0.0001) {
        x = ox + (dx / d) * (minRad + 0.08);
        z = oz + (dz / d) * (minRad + 0.08);
      }

      // Return dock deck barrier: x in [ox - 2.7, ox + 2.7], z in [oz + 10.5, oz + 22.0]
      if (x > ox - 2.7 && x < ox + 2.7 && z > oz + 10.5 && z < oz + 22.0) {
        const dL = Math.abs(x - (ox - 2.7));
        const dR = Math.abs(ox + 2.7 - x);
        const dS = Math.abs(oz + 22.0 - z);
        if (dS <= dL && dS <= dR) z = oz + 22.05;
        else if (dL < dR) x = ox - 2.75;
        else x = ox + 2.75;
      }
    }

    // 5. Lagoon emergent sea stacks collision
    for (const ss of this.seaStackColliders) {
      const dx = x - ss.x;
      const dz = z - ss.z;
      const d = Math.hypot(dx, dz);
      const minRad = ss.r + 1.45;
      if (d < minRad && d > 0.0001) {
        x = ss.x + (dx / d) * (minRad + 0.06);
        z = ss.z + (dz / d) * (minRad + 0.06);
      }
    }

    return [x, z];
  }

  /**
   * Computes a smooth collision-free target heading for Auto-Sail,
   * steering tangentially around any island that lies along the straight path.
   */
  private computeAutoSailYaw(bx: number, bz: number, destX: number, destZ: number): number {
    const dirX = destX - bx;
    const dirZ = destZ - bz;
    const totalDist = Math.hypot(dirX, dirZ);
    if (totalDist < 0.1) return this.boatYaw;

    const ux = dirX / totalDist;
    const uz = dirZ / totalDist;

    const obstacles: { x: number; z: number; r: number }[] = [
      { x: 0, z: -13.5, r: 33.0 },
      ...OUTER_ISLANDS.map((i) => ({ x: i.position.x, z: i.position.z, r: 23.8 })),
      ...this.seaStackColliders.map((s) => ({ x: s.x, z: s.z, r: s.r + 2.6 })),
    ];

    let steerX = ux;
    let steerZ = uz;
    let nearestHitDist = totalDist;

    for (const obs of obstacles) {
      const toObsX = obs.x - bx;
      const toObsZ = obs.z - bz;
      const proj = toObsX * ux + toObsZ * uz;
      if (proj <= 0 || proj >= totalDist) continue;

      const closestX = bx + ux * proj;
      const closestZ = bz + uz * proj;
      const perpX = closestX - obs.x;
      const perpZ = closestZ - obs.z;
      const perpDist = Math.hypot(perpX, perpZ);

      if (perpDist < obs.r && proj < nearestHitDist) {
        nearestHitDist = proj;
        // Tangent side around obstacle (choose side closest to perpendicular offset, or right-hand rule if dead-center)
        const cross = ux * toObsZ - uz * toObsX;
        const side = cross >= 0 ? -1 : 1;
        const distToObs = Math.max(obs.r + 1, Math.hypot(toObsX, toObsZ));
        const tx = obs.x + (side * -uz) * (obs.r + 4.5);
        const tz = obs.z + (side * ux) * (obs.r + 4.5);
        // Aim toward tangent waypoint around the island perimeter
        const wx = tx - bx;
        const wz = tz - bz;
        const wl = Math.max(0.01, Math.hypot(wx, wz));
        steerX = wx / wl;
        steerZ = wz / wl;

        // If very close to obstacle edge, add radial repulsion
        if (distToObs < obs.r + 2.5) {
          const rx = (bx - obs.x) / distToObs;
          const rz = (bz - obs.z) / distToObs;
          steerX += rx * 0.7;
          steerZ += rz * 0.7;
        }
      }
    }

    return Math.atan2(steerX, steerZ);
  }

  private updateSailing(dt: number) {
    this.sailingElapsed += dt;
    this.sailingEmitTimer += dt;

    let forwardInput = 0;
    let steerInput = 0;

    if (this.heldKeys.has('KeyW')) forwardInput += 1;
    if (this.heldKeys.has('KeyS')) forwardInput -= 0.5;
    if (this.heldKeys.has('KeyA')) steerInput += 1;
    if (this.heldKeys.has('KeyD')) steerInput -= 1;

    const dest = this.getIslandDockTarget(this.sailingTarget);
    const hasManualStick = Math.hypot(this.virtualMoveX, this.virtualMoveZ) > 0.12;

    if (hasManualStick) {
      this.autoSail = false;
      const stickUp = -this.virtualMoveZ;
      const stickRight = this.virtualMoveX;
      this.boatYaw += -stickRight * 2.1 * dt;
      if (stickUp >= -0.2) {
        forwardInput = Math.min(1, Math.max(stickUp, Math.abs(stickRight) * 0.65));
      } else {
        forwardInput = stickUp * 0.6;
      }
    } else if (this.autoSail) {
      const desiredYaw = this.computeAutoSailYaw(
        this.boat.root.position.x,
        this.boat.root.position.z,
        dest.x,
        dest.z,
      );
      let diff = desiredYaw - this.boatYaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.boatYaw += diff * Math.min(1, dt * 4.2);
      forwardInput = 1;
    } else {
      this.boatYaw += steerInput * 1.85 * dt;
    }

    const activeSpeed = forwardInput * BOAT_SPEED;
    if (Math.abs(activeSpeed) > 0.1) {
      let nx = this.boat.root.position.x + Math.sin(this.boatYaw) * activeSpeed * dt;
      let nz = this.boat.root.position.z + Math.cos(this.boatYaw) * activeSpeed * dt;
      nx = THREE.MathUtils.clamp(nx, -250, 250);
      nz = THREE.MathUtils.clamp(nz, -250, 250);

      const [rx, rz] = this.resolveBoatCollisions(nx, nz);
      this.boat.root.position.x = rx;
      this.boat.root.position.z = rz;

      if (Math.random() < 0.35) {
        _vec3B.set(
          rx - Math.sin(this.boatYaw) * 1.9,
          0.12,
          rz - Math.cos(this.boatYaw) * 1.9,
        );
        this.spawnBurst(_vec3B, 0xe0f2fe, 2, 1.4);
      }
    }

    this.boat.root.position.y = Math.sin(this.elapsed * 2.8) * 0.08;
    this.boat.root.rotation.y = this.boatYaw;
    this.boat.root.rotation.z = Math.sin(this.elapsed * 2.1) * 0.04;

    this.boat.seatAnchor.getWorldPosition(_vec3A);
    this.player.root.position.copy(_vec3A);
    this.player.root.rotation.y = this.boatYaw;

    // Dock-only landing arrival check (cannot disembark on raw beaches!)
    let arrived: IslandId | null = null;
    if (this.sailingElapsed > 2.2) {
      const funafutiDist = Math.hypot(
        FUNAFUTI_DOCK_BOAT_POS.x - this.boat.root.position.x,
        FUNAFUTI_DOCK_BOAT_POS.z - this.boat.root.position.z,
      );
      if (funafutiDist < 5.0 && (this.sailingTarget === 'funafuti' || this.sailingElapsed > 6.0)) {
        arrived = 'funafuti';
      } else {
        for (const isl of OUTER_ISLANDS) {
          const dIslDock = Math.hypot(
            isl.position.x - this.boat.root.position.x,
            isl.position.z + 24.4 - this.boat.root.position.z,
          );
          if (dIslDock < 5.2) {
            arrived = isl.id;
            break;
          }
        }
      }
    }

    if (arrived || this.sailingEmitTimer >= 0.15) {
      this.sailingEmitTimer = 0;
      this.emitSailingTelemetry(arrived);
      if (arrived) {
        this.disembarkAtIsland(arrived);
      }
    }
  }

  private detectNearbyStation() {
    let next: string | null = null;
    if (this.screenMode === 'playing' && this.cookingStage === 'none' && !this.boarding?.active) {
      const px = this.player.root.position.x;
      const pz = this.player.root.position.z;
      if (this.zone === 'fishing') {
        if (pz > 10.5 && Math.abs(px) < 2.2) next = 'fishing_pier';
        else if (px > 26.5 && Math.abs(pz - (-5.5)) < 2.8) next = 'boat_dock';
        else if (pz < -1.0 && pz > -5.5 && Math.abs(px) < 2.6) next = 'kitchen_door';
      } else if (this.zone === 'kitchen') {
        if (px < -1.8 && pz > -9.2) next = 'market_stall';
        else if (pz < -9.5) next = 'cooking_battle';
        else if (px > 0.2 && pz > -9.0) next = 'cooking_battle';
      } else if (this.zone === 'island') {
        const isl = OUTER_ISLANDS.find((i) => i.id === this.currentIsland);
        if (isl) {
          if (Math.abs(px - isl.position.x) < 2.6 && pz > isl.position.z + 16.5) {
            next = 'boat_dock';
          } else {
            for (const gn of this.gatherNodes) {
              if (gn.islandId === this.currentIsland) {
                const d = Math.hypot(px - gn.worldX, pz - gn.worldZ);
                if (d < 2.8) {
                  next = `gather_node:${gn.islandId}:${gn.ingredientId}`;
                  break;
                }
              }
            }
          }
        }
      }
    }
    if (next !== this.nearStation) {
      this.nearStation = next;
      this.callbacks.onNearStationChange?.(next);
    }

    const canCast =
      this.screenMode === 'playing' &&
      this.zone === 'fishing' &&
      this.cookingStage === 'none' &&
      !this.boarding?.active &&
      this.checkFishingCastSpot().valid;
    if (canCast !== this.lastCanCast) {
      this.lastCanCast = canCast;
      this.callbacks.onCanCastChange?.(canCast);
    }
  }

  private updateCamera(dt: number) {
    if (this.screenMode === 'title') {
      const ang = this.elapsed * 0.16;
      _camTargetPos.set(Math.sin(ang) * 21, 10.2, 6 + Math.cos(ang) * 16);
      _camTargetLook.set(0, 1.8, -2.5);
    } else if (this.cookingStage === 'intro') {
      _camTargetPos.set(3.4, 3.85, -7.8);
      _camTargetLook.set(3.4, 2.25, -11.9);
    } else if (this.cookingStage === 'wash') {
      _camTargetPos.set(-3.4, 3.7, -8.1);
      _camTargetLook.set(-3.1, 1.75, -12.1);
    } else if (this.cookingStage === 'prep') {
      _camTargetPos.set(0.15, 3.7, -8.1);
      _camTargetLook.set(0.55, 1.85, -12.1);
    } else if (this.cookingStage === 'cook' || this.cookingStage === 'waiting_opponent') {
      _camTargetPos.set(3.4, 3.85, -7.8);
      _camTargetLook.set(3.4, 2.35, -12.1);
    } else if (this.cookingStage === 'judging' || this.cookingStage === 'result') {
      _camTargetPos.set(1.4, 3.8, -4.4);
      _camTargetLook.set(1.4, 1.55, -8.1);
    } else if (this.zone === 'kitchen') {
      const baseOx = this.player.root.position.x * 0.4;
      const baseOz = 7.6;
      const dist = Math.hypot(baseOx, baseOz);
      const baseAz = Math.atan2(baseOx, baseOz);
      const az = baseAz + this.cameraOrbitYaw;
      const camY = THREE.MathUtils.clamp(8.6 + this.cameraOrbitPitch * 5.2, 4.8, 12.5);
      _camTargetPos.set(Math.sin(az) * dist, camY, -8.8 + Math.cos(az) * dist);
      _camTargetLook.set(0, 1.4, -8.8);
    } else if (this.zone === 'sailing') {
      const bx = this.boat.root.position.x;
      const bz = this.boat.root.position.z;
      const sailDist = 12.5;
      const sailElev = THREE.MathUtils.clamp(0.46 + this.cameraOrbitPitch * 0.85, 0.16, 1.05);
      const sailHoriz = sailDist * Math.cos(sailElev);
      const camAz = this.boatYaw + Math.PI + this.cameraOrbitYaw;
      _camTargetPos.set(
        bx + Math.sin(camAz) * sailHoriz,
        1.2 + sailDist * Math.sin(sailElev),
        bz + Math.cos(camAz) * sailHoriz,
      );
      const lookAz = this.boatYaw + this.cameraOrbitYaw;
      _camTargetLook.set(
        bx + Math.sin(lookAz) * 4.5,
        1.2,
        bz + Math.cos(lookAz) * 4.5,
      );
    } else if (this.zone === 'fishing' && this.fishingPhase !== 'idle') {
      const px = this.player.root.position.x;
      const py = this.player.root.position.y;
      const pz = this.player.root.position.z;
      const fx = Math.sin(this.player.root.rotation.y);
      const fz = Math.cos(this.player.root.rotation.y);
      const rx = fz;
      const rz = -fx;

      if (this.fishingPhase === 'caught') {
        _camTargetPos.set(px + fx * 2.5 + rx * 4.8, py + 3.2, pz + fz * 2.5 + rz * 4.8);
        _camTargetLook.set(px, py + 1.05, pz);
      } else {
        const bx = this.bobber.visible ? this.bobber.position.x : this.bobberBaseX;
        const bz = this.bobber.visible ? this.bobber.position.z : this.bobberBaseZ;
        const baseOx = -fx * 4.6 + rx * 5.2;
        const baseOz = -fz * 4.6 + rz * 5.2;
        const c = Math.cos(this.cameraOrbitYaw);
        const s = Math.sin(this.cameraOrbitYaw);
        const ox = baseOx * c + baseOz * s;
        const oz = -baseOx * s + baseOz * c;
        const camY = THREE.MathUtils.clamp(py + 4.4 + this.cameraOrbitPitch * 4.2, py + 1.9, py + 8.5);
        _camTargetPos.set(px + ox, camY, pz + oz);
        _camTargetLook.set(px * 0.58 + bx * 0.42, 1.05 + py * 0.25, pz * 0.58 + bz * 0.42);
      }
    } else {
      const px = this.player.root.position.x;
      const py = this.player.root.position.y;
      const pz = this.player.root.position.z;
      const orbitDist = 12.92;
      const baseAz = Math.atan2(6.2, 9.4);
      const baseElev = Math.atan2(6.3, Math.hypot(6.2, 9.4));
      const az = baseAz + this.cameraOrbitYaw;
      const elev = THREE.MathUtils.clamp(baseElev + this.cameraOrbitPitch, 0.15, 1.12);
      const horizR = orbitDist * Math.cos(elev);
      _camTargetPos.set(
        px + horizR * Math.sin(az),
        1.3 + py * 0.35 + orbitDist * Math.sin(elev),
        pz + horizR * Math.cos(az),
      );
      _camTargetLook.set(px, 1.3 + py * 0.3, pz + 0.3);
    }

    const dampSpeed = this.zone === 'sailing' ? 4.8 : 5.8;
    this.camera.position.x = THREE.MathUtils.damp(this.camera.position.x, _camTargetPos.x, dampSpeed, dt);
    this.camera.position.y = THREE.MathUtils.damp(this.camera.position.y, _camTargetPos.y, dampSpeed, dt);
    this.camera.position.z = THREE.MathUtils.damp(this.camera.position.z, _camTargetPos.z, dampSpeed, dt);

    this.cameraLookCurrent.x = THREE.MathUtils.damp(this.cameraLookCurrent.x, _camTargetLook.x, 6.5, dt);
    this.cameraLookCurrent.y = THREE.MathUtils.damp(this.cameraLookCurrent.y, _camTargetLook.y, 6.5, dt);
    this.cameraLookCurrent.z = THREE.MathUtils.damp(this.cameraLookCurrent.z, _camTargetLook.z, 6.5, dt);

    if (this.shakeIntensity > 0.002) {
      _vec3B.set(
        (Math.random() - 0.5) * this.shakeIntensity,
        (Math.random() - 0.5) * this.shakeIntensity,
        (Math.random() - 0.5) * this.shakeIntensity,
      );
      this.camera.position.add(_vec3B);
      this.shakeIntensity = THREE.MathUtils.damp(this.shakeIntensity, 0, 14, dt);
    }

    this.camera.lookAt(this.cameraLookCurrent);
  }

  private afterDraw(cb: () => void) {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private tick = () => {
    if (this.disposed) return;
    const rawDt = this.clock.getDelta();
    const dt = Math.min(rawDt, 0.05);
    this.updateSimulation(dt);
    this.renderer.render(this.scene, this.camera);
    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else {
      this.frameId = requestAnimationFrame(this.tick);
    }
  };

  public dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('resize', this.onResize);
    this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDown);
    this.renderer.domElement.removeEventListener('pointermove', this.onPointerMove);
    this.renderer.domElement.removeEventListener('pointerup', this.onPointerUp);
    this.renderer.domElement.removeEventListener('pointercancel', this.onPointerCancel);

    this.scene.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh || (obj as THREE.LineSegments).isLineSegments) {
        const renderable = obj as THREE.Mesh | THREE.LineSegments;
        renderable.geometry?.dispose();
        if (Array.isArray(renderable.material)) {
          renderable.material.forEach((m) => m.dispose());
        } else {
          renderable.material?.dispose();
        }
      }
    });
    this.cookingParticles.dispose();
    this.fishingEffects.dispose();
    this.textures.disposeAll();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
