"use client";
import { useEffect, useRef, useState } from "react";
import { STREET_CONTENT, TRACK_HALF_LENGTH, DOWNTOWN_HALF_LENGTH } from "@/lib/streetContent";
import { NET_KEEPALIVE_INTERVAL_MS } from "@/lib/streetPresence/staleness";
import {
  generateBuildings,
  STREET_HALF_WIDTH,
  getBuildingId,
  getStreetFace,
  faceSpanFor,
  faceUVRectToWorld,
  getStreetSlotSpacing,
  type Building,
  type Box3D,
} from "./snowCrashCity/buildings";
import { generateFillerBuildings, getFillerBuildingId, isFillerUploadEligibleFace, FILLER_MAX_IMAGE_FRACTION } from "./snowCrashCity/fillerBuildings";
import { createGhostAssets, disposeGhostAssets, disposeGhostAvatars, updateGhosts, type GhostAvatar } from "./snowCrashCity/ghosts";
import { createTrainSystem, disposeTrainSystem, updateTrainSystem, getTrainPosition, TRAIN_SPEED_DEFAULT, type RiderSlot } from "./snowCrashCity/train";
import { getCitySessionId, connectPresence, type PresenceConnection, type PresenceRow, type RiderState } from "./snowCrashCity/presence";
import { fetchBuildingImages, type BuildingImageRow } from "./snowCrashCity/buildingImages";
import { createCityImageMesh, reconcileCityImageMeshes, disposeCityImageMesh } from "./snowCrashCity/cityImageMeshes";
import BuildingFaceEditor from "./snowCrashCity/BuildingFaceEditor";
import { fetchStreet3DObjects, reconcilePlazaObjects, pedestalPosition, PEDESTAL_SPACING, type PlacedObject } from "./snowCrashCity/objectPlaza";
import ObjectUploadPanel from "./snowCrashCity/ObjectUploadPanel";
import { createStreetFiller, createMatrixRain } from "./snowCrashCity/atmosphere";
import {
  MOVE_SPEED,
  BOARD_THRESHOLD,
  createKeyHandlers,
  updateLook,
  computeWalkVector,
  applyWalkMovement,
  type MoveState,
  type LookState,
  type PadState,
} from "./snowCrashCity/playerControls";
import type * as THREE from "three";
import type { CSS3DObject as CSS3DObjectType } from "three/examples/jsm/renderers/CSS3DRenderer.js";

// THE STREET: every page on the site, live-embedded on the street-facing wall
// of its own content building. Visitor image uploads go on the wireframe
// filler skyline instead (any of their 4 side faces - see fillerBuildings.ts)
// - content buildings' non-street walls no longer accept new placements,
// though any image placed there before that change keeps rendering.
// Multiplayer (PartyKit presence/ghosts) and the train ride/dismount/board
// mechanic are unchanged from the original SnowCrashCity widget - this is
// that same system, now full-screen and carrying the whole site plus a
// perpendicular plaza (past the far end of the buildings) where visitors can
// upload their own .glb models.

const FOG_COLOR = 0x05010f;
// Shared with scene.fog's FogExp2 density below AND the embed opacity fade
// in virtualizeEmbeds - CSS3DRenderer's DOM layer sits on top of the WebGL
// canvas and is never affected by THREE.Fog (fog only dims WebGL fragments),
// so a mounted iframe stays at full brightness at any distance unless its
// opacity is faded out by hand using this same falloff.
const FOG_DENSITY = 0.0215;
const RIDE_EYE_HEIGHT = 1.9;
const WALK_EYE_HEIGHT = 1.7;
const DOM_WIDTH = 1000;
// DOWNTOWN_HALF_LENGTH (imported above, shared with app/api/city-images/
// route.ts) marks where the 26 real content buildings cluster tightly
// around z=0 (buildings.ts's STREET_SLOT_SPACING) - filler buildings stay
// outside this zone so they never overlap the real "downtown" core.
const SLOT_SPACING = getStreetSlotSpacing();
// Walking is slow enough that a fixed distance gives plenty of lead time to
// finish loading before a building comes into view. Riding the train (140
// u/s vs. 9 u/s walking - see MOVE_SPEED/TRAIN_SPEED_DEFAULT) covers that
// same distance in a fraction of a second, so pages were visibly still
// loading by the time they scrolled past. Scale the mount threshold by how
// fast the camera is actually moving instead of a fixed distance, so the
// lead time (not the distance) stays roughly constant either way.
const WALK_LOAD_DISTANCE = SLOT_SPACING * 1.6;
// Asymmetric, direction-aware lead time: almost all of the lookahead budget
// goes to whatever's ahead of current travel direction, not behind (a train
// rider never needs to re-see what they just passed nearly as urgently as
// what's coming up), so the same mounted-count budget buys roughly double
// the effective forward runway.
const LOAD_LEAD_SECONDS_AHEAD = 9;
const LOAD_LEAD_SECONDS_BEHIND = 1.5;
// Mounted embeds are never unmounted by distance. Instead each mounted
// iframe is told a frame-rate tier over postMessage (see lib/streetLod.ts):
// full rate while it's near enough to actually see, ~10fps at the fog
// fringe, and 0 (parked) beyond - scene fog (FogExp2 0.0215) attenuates a
// building's pixel contribution below one 8-bit LSB past ~110 world units,
// so a parked page's frozen last frame is literally indistinguishable from
// a live one. Hydration is therefore paid once per building per session
// instead of on every downtown pass (measured: each pass cost ~2s of
// 100-300ms main-thread stalls and dropped the ride to ~38fps).
// Promote/demote bands overlap (hysteresis) so a building sitting right at
// a boundary doesn't flap between tiers and spam messages.
const LOD_FULL_ENTER = 130;
const LOD_FULL_EXIT = 160;
const LOD_AMBIENT_ENTER = 260;
const LOD_AMBIENT_EXIT = 320;
// Baseline rate an embed assumes before its first tier message (must match
// lib/streetLod.ts's default so parent bookkeeping starts in sync).
const LOD_DEFAULT_FPS = 10;
// While riding, every embed tier is capped here: the train never stops, so
// a rider can't inspect a page anyway, and at 140 u/s a 10fps page still
// updates every ~14 world units of travel - imperceptible through fog and
// motion. Hopping off recomputes tiers next frame, so the building you
// dismount at snaps to full rate immediately. Measured before this cap:
// crossing downtown on the train held a stable ~30fps (INTERACTIVE-tier
// pages like /geneseo running at 60 pushed the frame just over one vsync);
// capped, that headroom comes back.
const LOD_RIDING_FPS = 10;
// At most this many iframes may be loading (mounted but not yet `load`ed)
// at once - Next.js hydration of ~24 pages landing together is what caused
// the measured 100-300ms long-task stalls. Nearest-first mounting means the
// buildings the visitor is actually approaching still load first.
const MAX_CONCURRENT_LOADS = 2;
// Safety valve, not a working set: several embedded pages are themselves
// WebGL scenes, and browsers hard-limit concurrent WebGL contexts (commonly
// ~16 - exceeding it silently kills the oldest context). All 25 renderable
// manifest entries fit under this cap, so in practice nothing is ever
// evicted; it exists so a future larger manifest degrades by evicting the
// farthest embeds instead of losing WebGL contexts.
const MAX_MOUNTED_EMBEDS = 30;

// Plaza: a single row of pedestals perpendicular to the street, branching off
// past the far (+Z) end of the buildings.
const PLAZA_ORIGIN_Z = TRACK_HALF_LENGTH + 140;
const PLAZA_ORIGIN_X = -3 * PEDESTAL_SPACING;
const PLAZA_HALF_WIDTH = 140;
const PLAZA_MAX_Z = PLAZA_ORIGIN_Z + 60;
const PLAZA_POLL_INTERVAL = 20000;
const KIOSK_POSITION = { x: PLAZA_ORIGIN_X - PEDESTAL_SPACING, y: 1.2, z: PLAZA_ORIGIN_Z };

function embedSrc(path: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}embed=street`;
}

export default function TheStreet() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [isTouch, setIsTouch] = useState(false);
  const [hasInteracted, setHasInteracted] = useState(false);
  const [warping, setWarping] = useState(false);
  const [editorTarget, setEditorTarget] = useState<{
    buildingId: string;
    face: number;
    aspectRatio: number;
    maxWidthFraction: number;
    maxHeightFraction: number;
  } | null>(null);
  const [uploadPanelOpen, setUploadPanelOpen] = useState(false);
  const [citySessionId] = useState(() => getCitySessionId());

  const moveJoystick = useRef<PadState>({ active: false, dx: 0, dy: 0 });
  const lookPad = useRef<PadState>({ active: false, dx: 0, dy: 0 });
  const moveTouchId = useRef<number | null>(null);
  const lookTouchId = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const triggerWarpRef = useRef<() => void>(() => {});
  const toggleRideRef = useRef<() => void>(() => {});
  const [nearBoardLineUi, setNearBoardLineUi] = useState(false);
  const [ridingUi, setRidingUi] = useState(true);
  const openEditorRef = useRef<(buildingId: string, face: number, aspectRatio: number, maxWidthFraction: number, maxHeightFraction: number) => void>(() => {});
  const editorOpenRef = useRef(false);
  const uploadPanelOpenRef = useRef(false);
  const addPlacedImageRef = useRef<(row: BuildingImageRow) => void>(() => {});
  const addPlacedObjectRef = useRef<(row: import("@/lib/street3DObjects").Street3DObjectRow) => void>(() => {});
  const openUploadPanelRef = useRef<() => void>(() => {});

  openEditorRef.current = (buildingId, face, aspectRatio, maxWidthFraction, maxHeightFraction) =>
    setEditorTarget({ buildingId, face, aspectRatio, maxWidthFraction, maxHeightFraction });
  openUploadPanelRef.current = () => setUploadPanelOpen(true);
  useEffect(() => {
    editorOpenRef.current = !!editorTarget;
  }, [editorTarget]);
  useEffect(() => {
    uploadPanelOpenRef.current = uploadPanelOpen;
  }, [uploadPanelOpen]);

  useEffect(() => {
    setIsTouch("ontouchstart" in window || navigator.maxTouchPoints > 0);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    triggerWarpRef.current = () => {
      if (!mountedRef.current) return;
      setWarping(true);
      setTimeout(() => {
        if (mountedRef.current) setWarping(false);
      }, 650);
    };
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!containerRef.current) return;
    const container = containerRef.current;
    let cleanupFns: Array<() => void> = [];
    let disposed = false;

    const initScene = async () => {
      const THREE = await import("three");
      const BufferGeometryUtils = await import("three/examples/jsm/utils/BufferGeometryUtils.js");
      const { CSS3DRenderer, CSS3DObject } = await import("three/examples/jsm/renderers/CSS3DRenderer.js");
      const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");

      const sessionId = getCitySessionId();

      const scene = new THREE.Scene();
      scene.background = new THREE.Color(FOG_COLOR);
      // Density tuned so visibility (99%-obscured point) lands around 100m -
      // keeps effective render/notify distance short for performance.
      scene.fog = new THREE.FogExp2(FOG_COLOR, FOG_DENSITY);

      const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.1, 3200);
      camera.rotation.order = "YXZ";
      let yaw = 0;
      let pitch = -0.05;
      // Riders spawn on the train, and the train's position is a deterministic
      // function of wall-clock time (not always near z=0) - prime the camera to
      // the real spawn point up front so the initial virtualization pass (below,
      // before the first animate() tick) mounts the buildings actually nearby.
      const initialTrainZ = getTrainPosition(Date.now() / 1000, TRACK_HALF_LENGTH, TRAIN_SPEED_DEFAULT);
      camera.position.set(0, RIDE_EYE_HEIGHT, initialTrainZ);

      const renderer = new THREE.WebGLRenderer({ antialias: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      renderer.setSize(window.innerWidth, window.innerHeight);
      renderer.setClearColor(FOG_COLOR);
      Object.assign(renderer.domElement.style, { position: "absolute", top: "0", left: "0" });
      container.appendChild(renderer.domElement);

      const cssScene = new THREE.Scene();
      const cssRenderer = new CSS3DRenderer();
      cssRenderer.setSize(window.innerWidth, window.innerHeight);
      // CSS3DRenderer's own root container is a plain full-viewport div with
      // no pointer-events override (only its internal transform-wrapper
      // child opts out) - left at the CSS default (auto), that root div
      // itself becomes the hit-test target over every pixel that isn't
      // covered by an actual CSS3DObject, silently swallowing clicks meant
      // for the WebGL canvas beneath it (raycasting for side-face image
      // uploads and the plaza kiosk never even fires). Individual
      // CSS3DObjects (embeds, labels, the kiosk label) already set their own
      // element to pointer-events:auto in three.js's CSS3DObject constructor,
      // so this only affects the empty space between them.
      cssRenderer.domElement.style.pointerEvents = "none";
      Object.assign(cssRenderer.domElement.style, { position: "absolute", top: "0", left: "0" });
      container.appendChild(cssRenderer.domElement);

      // --- Ground / the Street ---
      const groundSpan = TRACK_HALF_LENGTH * 2 + 1200;
      const groundGeo = new THREE.PlaneGeometry(groundSpan, groundSpan);
      groundGeo.rotateX(-Math.PI / 2);
      const ground = new THREE.Mesh(groundGeo, new THREE.MeshBasicMaterial({ color: 0x02010a }));
      scene.add(ground);

      // --- Atmosphere: wireframe filler buildings (the paste-an-image
      // targets - see the click handler below) + occasional Matrix rain ---
      const fillerBuildings = generateFillerBuildings(TRACK_HALF_LENGTH, DOWNTOWN_HALF_LENGTH);
      const streetFiller = createStreetFiller(THREE, BufferGeometryUtils, fillerBuildings);
      scene.add(streetFiller.group);
      const matrixRain = createMatrixRain(THREE);
      scene.add(matrixRain.group);

      const lineGeo = new THREE.PlaneGeometry(0.25, TRACK_HALF_LENGTH * 2);
      lineGeo.rotateX(-Math.PI / 2);
      const centerLine = new THREE.Mesh(lineGeo, new THREE.MeshBasicMaterial({ color: 0x00fff2, transparent: true, opacity: 0.35 }));
      centerLine.position.y = 0.03;
      scene.add(centerLine);

      const plazaLineGeo = new THREE.PlaneGeometry(PLAZA_HALF_WIDTH * 2 + 60, 0.25);
      plazaLineGeo.rotateX(-Math.PI / 2);
      const plazaLine = new THREE.Mesh(plazaLineGeo, new THREE.MeshBasicMaterial({ color: 0xffe15a, transparent: true, opacity: 0.35 }));
      plazaLine.position.set(0, 0.03, PLAZA_ORIGIN_Z);
      scene.add(plazaLine);

      // --- Buildings: one per manifest entry, varied size/shape, multicolored ---
      const buildings = generateBuildings(STREET_CONTENT);
      // Box3D, not Building/FillerBuilding: this map feeds cityImageMeshes.ts's
      // reconciliation, which only needs x/y/z/width/height/depth. Content
      // buildings are included so any image placed there before uploads
      // moved to filler buildings keeps rendering; filler buildings are the
      // current upload target (see the click handler below).
      const buildingsById = new Map<string, Box3D>();
      buildings.forEach((b) => buildingsById.set(getBuildingId(b), b));
      fillerBuildings.forEach((fb) => buildingsById.set(getFillerBuildingId(fb), fb));
      // Disabled entries (dead links - see lib/streetContent.ts) keep their
      // manifest slot for world-position/ID stability, but render nothing.
      // buildingsMesh's raycasting index math (faceIndex / 12, see the click
      // handler below) assumes 1:1 with whatever this array builds, so every
      // geometry/embed/label loop below must iterate this, not `buildings`.
      const visibleBuildings = buildings.filter((b) => !b.disabled);

      const solidGeoms: InstanceType<typeof THREE.BoxGeometry>[] = [];
      const edgeGeoms: InstanceType<typeof THREE.EdgesGeometry>[] = [];
      const tmpColor = new THREE.Color();
      const SOLID_SHADE = 0.22;
      for (const b of visibleBuildings) {
        const geo = new THREE.BoxGeometry(b.width, b.height, b.depth);
        geo.translate(b.x, b.y, b.z);
        const solidCount = geo.attributes.position.count;
        // RGBA, not RGB: the street face gets alpha 0 so the WebGL mesh never
        // draws opaque color behind the CSS3D-embedded webpage on that face -
        // two independently-rendered, near-coincident opaque surfaces there
        // (mesh color + DOM iframe) used to visibly flicker/fight at the seam.
        // alphaTest on the material (below) turns this into a hard discard,
        // not real alpha blending, so it doesn't disturb depth-sorting.
        const streetFace = getStreetFace(b);
        const solidColors = new Float32Array(solidCount * 4);
        tmpColor.set(b.color);
        for (let i = 0; i < solidCount; i++) {
          const faceIdx = Math.floor(i / 4); // BoxGeometry: 4 vertices per face, groups in FACE_* order
          solidColors[i * 4] = tmpColor.r * SOLID_SHADE;
          solidColors[i * 4 + 1] = tmpColor.g * SOLID_SHADE;
          solidColors[i * 4 + 2] = tmpColor.b * SOLID_SHADE;
          solidColors[i * 4 + 3] = faceIdx === streetFace ? 0 : 1;
        }
        geo.setAttribute("color", new THREE.BufferAttribute(solidColors, 4));
        solidGeoms.push(geo);

        const edgesGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(b.width, b.height, b.depth));
        edgesGeo.translate(b.x, b.y, b.z);
        const count = edgesGeo.attributes.position.count;
        const colors = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) {
          colors[i * 3] = tmpColor.r;
          colors[i * 3 + 1] = tmpColor.g;
          colors[i * 3 + 2] = tmpColor.b;
        }
        edgesGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
        edgeGeoms.push(edgesGeo);
      }

      const mergedSolid = BufferGeometryUtils.mergeGeometries(solidGeoms);
      const mergedEdges = BufferGeometryUtils.mergeGeometries(edgeGeoms);
      const buildingsMesh = new THREE.Mesh(mergedSolid, new THREE.MeshBasicMaterial({ vertexColors: true, alphaTest: 0.5 }));
      const edgesLines = new THREE.LineSegments(mergedEdges, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9 }));
      scene.add(buildingsMesh, edgesLines);

      // --- Live page embeds on each building's street-facing wall (virtualized) ---
      interface EmbedSlot {
        building: Building;
        mounted: boolean;
        cssObject: CSS3DObjectType;
        iframeEl: HTMLIFrameElement | null;
        // Current frame-rate tier last messaged to this embed (see
        // lib/streetLod.ts). Tracked so tier messages only fire on change.
        fps: number;
        // Nonzero while this iframe counts against MAX_CONCURRENT_LOADS:
        // cleared by its `load` event, or by this deadline passing (a hung
        // page must not wedge the mount queue forever).
        loadingUntil: number;
      }
      const embedSlots: EmbedSlot[] = [];
      const cityLabelsGroup = new THREE.Group();

      const faceCenterTransform = (b: Building) => {
        const streetFace = getStreetFace(b);
        const faceWidthWorld = faceSpanFor(b, streetFace);
        const { position, rotationY } = faceUVRectToWorld(b, streetFace, 0, 0, 1, 1);
        // A single uniform scale (not separate x/y ratios) so the embedded
        // page never gets stretched/squished - real webpages look wrong
        // distorted. domHeight is however many content px that scale fits
        // into the face's fixed square world height; taller pages are simply
        // cropped to whatever fits (no auto-scroll - see createIframeElement).
        const scale = faceWidthWorld / DOM_WIDTH;
        const domHeight = Math.max(1, Math.round(b.height / scale));
        return { position, rotationY, faceWidthWorld, scale, domHeight };
      };

      const createPlaceholderElement = (title: string, domHeight: number): HTMLElement => {
        const div = document.createElement("div");
        div.style.cssText = `width:${DOM_WIDTH}px;height:${domHeight}px;display:flex;align-items:center;justify-content:center;background:#0a0620;border:1px solid rgba(0,255,242,0.25);color:rgba(143,227,255,0.5);font-family:monospace;font-size:26px;text-align:center;padding:2rem;box-sizing:border-box;`;
        div.textContent = title;
        return div;
      };
      const createIframeElement = (path: string, domHeight: number): HTMLIFrameElement => {
        const iframe = document.createElement("iframe");
        iframe.src = embedSrc(path);
        iframe.style.width = `${DOM_WIDTH}px`;
        iframe.style.height = `${domHeight}px`;
        iframe.style.border = "0";
        iframe.style.background = "#fff";
        // No auto-scroll - every building is the same fixed square size, so a
        // page taller than that is simply cropped to whatever fits. /portfolios
        // scrolls itself independently (app/portfolios/page.tsx) when embedded.
        return iframe;
      };
      const createSignageElement = (b: Building, domHeight: number): HTMLElement => {
        const div = document.createElement("div");
        div.style.cssText = `width:${DOM_WIDTH}px;height:${domHeight}px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;background:linear-gradient(160deg, rgba(30,10,50,0.95), rgba(10,5,25,0.95));border:1px solid rgba(255,255,255,0.15);color:#fff;font-family:monospace;text-align:center;cursor:pointer;`;
        const title = document.createElement("div");
        title.textContent = b.title;
        title.style.cssText = "font-size:42px;";
        const hint = document.createElement("div");
        hint.textContent = "external link ↗";
        hint.style.cssText = "font-size:22px;opacity:0.6;";
        div.appendChild(title);
        div.appendChild(hint);
        div.addEventListener("click", () => window.open(b.path, "_blank", "noopener,noreferrer"));
        return div;
      };

      const makeFaceCssObject = (element: HTMLElement, b: Building) => {
        const { position, rotationY, scale } = faceCenterTransform(b);
        const obj = new CSS3DObject(element);
        obj.position.set(position.x, position.y, position.z);
        obj.rotation.y = rotationY;
        obj.scale.set(scale, scale, 1);
        return obj;
      };

      for (const b of visibleBuildings) {
        const { domHeight } = faceCenterTransform(b);
        if (b.kind === "external") {
          const cssObject = makeFaceCssObject(createSignageElement(b, domHeight), b);
          cssScene.add(cssObject);
        } else {
          const slot: EmbedSlot = {
            building: b,
            mounted: false,
            cssObject: makeFaceCssObject(createPlaceholderElement(b.title, domHeight), b),
            iframeEl: null,
            fps: LOD_DEFAULT_FPS,
            loadingUntil: 0,
          };
          cssScene.add(slot.cssObject);
          embedSlots.push(slot);
        }

        const label = document.createElement("div");
        label.textContent = b.title;
        label.style.cssText = "font-family: monospace; font-size: 20px; color: #8fe3ff; text-shadow: 0 0 8px rgba(0,255,242,0.8); white-space: nowrap;";
        const labelObject = new CSS3DObject(label);
        const streetFace = getStreetFace(b);
        const { position: labelPos, rotationY: labelRot } = faceUVRectToWorld(b, streetFace, 0.5, 1, 0.001, 0.001);
        labelObject.position.set(labelPos.x, b.height + 1, labelPos.z);
        labelObject.rotation.y = labelRot;
        labelObject.scale.set(0.035, 0.035, 1);
        cityLabelsGroup.add(labelObject);
        cssScene.add(labelObject);
      }

      // Tier messages only fire on change (or forced, for the initial sync /
      // handshake); a frozen page misses nothing by not being reminded it's
      // frozen every frame.
      const sendTier = (slot: EmbedSlot, fps: number, force = false) => {
        if (!force && slot.fps === fps) return;
        slot.fps = fps;
        slot.iframeEl?.contentWindow?.postMessage({ type: "street-lod", fps }, window.location.origin);
      };
      // Hysteresis bands: promote aggressively, demote lazily, never flap.
      const tierFor = (dist: number, current: number): number => {
        if (dist < LOD_FULL_ENTER) return 60;
        if (current === 60 && dist < LOD_FULL_EXIT) return 60;
        if (dist < LOD_AMBIENT_ENTER) return LOD_DEFAULT_FPS;
        if (current >= LOD_DEFAULT_FPS && dist < LOD_AMBIENT_EXIT) return LOD_DEFAULT_FPS;
        return 0;
      };

      const mountEmbed = (slot: EmbedSlot) => {
        if (slot.mounted) return;
        const { domHeight } = faceCenterTransform(slot.building);
        const iframe = createIframeElement(slot.building.path, domHeight);
        cssScene.remove(slot.cssObject);
        slot.cssObject = makeFaceCssObject(iframe, slot.building);
        cssScene.add(slot.cssObject);
        slot.mounted = true;
        slot.iframeEl = iframe;
        slot.fps = LOD_DEFAULT_FPS;
        slot.loadingUntil = Date.now() + 10000;
        iframe.addEventListener("load", () => {
          slot.loadingUntil = 0;
          sendTier(slot, slot.fps, true);
        });
        fetch("/api/street-stats", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "visit", buildingId: getBuildingId(slot.building), title: slot.building.title, sessionId }),
        }).catch(() => {});
      };
      const unmountEmbed = (slot: EmbedSlot) => {
        if (!slot.mounted) return;
        const { domHeight } = faceCenterTransform(slot.building);
        cssScene.remove(slot.cssObject);
        slot.cssObject = makeFaceCssObject(createPlaceholderElement(slot.building.title, domHeight), slot.building);
        cssScene.add(slot.cssObject);
        slot.mounted = false;
        slot.iframeEl = null;
        slot.fps = LOD_DEFAULT_FPS;
        slot.loadingUntil = 0;
      };
      // A page's streetLod module announces itself once its listener is
      // attached (the parent's send-on-`load` can race module evaluation) -
      // answer with that slot's current tier.
      const onLodReady = (e: MessageEvent) => {
        if (e.origin !== window.location.origin) return;
        if (!e.data || e.data.type !== "street-lod-ready") return;
        const slot = embedSlots.find((s) => s.iframeEl?.contentWindow === e.source);
        if (slot) sendTier(slot, slot.fps, true);
      };
      window.addEventListener("message", onLodReady);
      // dir is the signed travel direction along z (+1/-1, 0 = stationary) -
      // see the lastVirtualizeZ tracking at the call site below.
      const virtualizeEmbeds = (cameraZ: number, speed: number, dir: number, riding: boolean) => {
        const now = Date.now();
        let loading = 0;
        for (const slot of embedSlots) if (slot.loadingUntil > now) loading++;

        const mountCandidates: Array<{ slot: EmbedSlot; dist: number }> = [];
        for (const slot of embedSlots) {
          const signedOffset = slot.building.z - cameraZ;
          const ahead = dir === 0 || signedOffset * dir >= 0;
          const dist = Math.abs(signedOffset);

          // Fog-fade the DOM layer by hand (see FOG_DENSITY above) - without
          // this, a mounted-but-never-unmounted embed stays fully opaque and
          // visually sits on top of the entire WebGL scene (buildings, filler,
          // everything) no matter how far away it is, since CSS3D compositing
          // doesn't participate in THREE.Fog at all.
          const trueDist = Math.hypot(slot.building.x - camera.position.x, signedOffset);
          const opacity = Math.max(0, Math.min(1, Math.exp(-((FOG_DENSITY * trueDist) ** 2))));
          slot.cssObject.element.style.opacity = opacity.toFixed(3);
          // Explicit "auto", not "" - cssRenderer.domElement (this element's
          // ancestor) is pointer-events:none (see below, fixes canvas clicks
          // being swallowed by empty CSS3D space), so clearing this to ""
          // would make the embed inherit that "none" instead of the "auto"
          // CSS3DObject's constructor sets once at creation, silently
          // breaking hover-driven interaction (onWheel's elementFromPoint
          // hit-test below) on every visible embed. Canvas raycast clicks
          // aren't affected since those listen on the canvas directly.
          slot.cssObject.element.style.pointerEvents = opacity < 0.05 ? "none" : "auto";

          if (slot.mounted) {
            sendTier(slot, Math.min(tierFor(dist, slot.fps), riding ? LOD_RIDING_FPS : 60));
          } else {
            const loadDistance = Math.max(WALK_LOAD_DISTANCE, speed * (ahead ? LOAD_LEAD_SECONDS_AHEAD : LOAD_LEAD_SECONDS_BEHIND));
            if (dist < loadDistance) mountCandidates.push({ slot, dist });
          }
        }
        // Nearest-first, budgeted mounting: what the visitor is about to
        // reach hydrates first, and no more than MAX_CONCURRENT_LOADS pages
        // hydrate on the shared main thread at once.
        mountCandidates.sort((a, b) => a.dist - b.dist);
        for (const { slot } of mountCandidates) {
          if (loading >= MAX_CONCURRENT_LOADS) break;
          mountEmbed(slot);
          loading++;
        }
        // Safety cap (see MAX_MOUNTED_EMBEDS): evict the farthest mounted
        // embeds if a future larger manifest ever exceeds it.
        const mounted = embedSlots.filter((s) => s.mounted);
        if (mounted.length > MAX_MOUNTED_EMBEDS) {
          mounted
            .sort((a, b) => Math.abs(cameraZ - b.building.z) - Math.abs(cameraZ - a.building.z))
            .slice(0, mounted.length - MAX_MOUNTED_EMBEDS)
            .forEach(unmountEmbed);
        }
      };
      virtualizeEmbeds(camera.position.z, TRAIN_SPEED_DEFAULT, 1, true); // initial rider state is "train" (see below)

      // --- The plaza: perpendicular spur for visitor-uploaded 3D objects ---
      const plazaGroup = new THREE.Group();
      scene.add(plazaGroup);
      const gltfLoader = new GLTFLoader();
      const plazaMeshMap = new Map<number, PlacedObject | "loading">();

      const kioskGeo = new THREE.OctahedronGeometry(1.4, 0);
      const kioskMesh = new THREE.Mesh(kioskGeo, new THREE.MeshBasicMaterial({ color: 0xffe15a, wireframe: true }));
      kioskMesh.position.set(KIOSK_POSITION.x, KIOSK_POSITION.y, KIOSK_POSITION.z);
      scene.add(kioskMesh);

      const kioskLabel = document.createElement("div");
      kioskLabel.textContent = "+ ADD A 3D OBJECT";
      kioskLabel.style.cssText = "font-family: monospace; font-size: 20px; color: #ffe15a; text-shadow: 0 0 8px rgba(255,225,90,0.8); white-space: nowrap; cursor: pointer;";
      // The label is a real DOM element (CSS3DObject) sitting in front of the
      // WebGL canvas in normal DOM stacking order, so clicking the text itself
      // never reached the canvas's pointerup raycast handler below - it just
      // silently ate the click. Open the panel directly from the label too.
      kioskLabel.addEventListener("click", () => openUploadPanelRef.current());
      const kioskLabelObject = new CSS3DObject(kioskLabel);
      kioskLabelObject.position.set(KIOSK_POSITION.x, KIOSK_POSITION.y + 2.2, KIOSK_POSITION.z);
      kioskLabelObject.scale.set(0.03, 0.03, 1);
      cssScene.add(kioskLabelObject);

      let lastPlazaRows: import("@/lib/street3DObjects").Street3DObjectRow[] = [];
      const reconcilePlazaByDistance = (speed: number) => {
        reconcilePlazaObjects(
          THREE,
          gltfLoader,
          plazaGroup,
          plazaMeshMap,
          lastPlazaRows,
          PLAZA_ORIGIN_X,
          PLAZA_ORIGIN_Z,
          camera.position.x,
          camera.position.z,
          speed
        );
      };
      const loadPlazaObjects = () => {
        fetchStreet3DObjects().then((rows) => {
          lastPlazaRows = rows;
          // riderState isn't declared yet this early in the effect (same reason
          // the initial virtualizeEmbeds call above hardcodes it) - subsequent
          // per-frame calls below use the real current state.
          reconcilePlazaByDistance(TRAIN_SPEED_DEFAULT);
        });
      };
      loadPlazaObjects();
      let lastPlazaPollTime = Date.now();

      addPlacedObjectRef.current = (row) => {
        // Re-uploading replaces the caller's existing podium (same row.id) -
        // dispose the old mesh before loading the new one instead of no-op'ing.
        const existing = plazaMeshMap.get(row.id);
        if (existing && existing !== "loading") {
          plazaGroup.remove(existing.root, existing.pedestal);
        }
        plazaMeshMap.set(row.id, "loading");
        import("./snowCrashCity/objectPlaza").then(({ loadObjectOntoPedestal, disposeObject3D }) => {
          if (existing && existing !== "loading") disposeObject3D(existing.root);
          loadObjectOntoPedestal(THREE, gltfLoader, plazaGroup, row, PLAZA_ORIGIN_X, PLAZA_ORIGIN_Z)
            .then((placed) => plazaMeshMap.set(row.id, placed))
            .catch(() => plazaMeshMap.delete(row.id));
        });
      };

      // --- Permanent visitor-pasted images (filler buildings' 4 side faces;
      // buildingsById also covers content buildings, so any image placed
      // there before uploads moved to filler buildings keeps rendering) ---
      const cityImageGroup = new THREE.Group();
      scene.add(cityImageGroup);
      const cityImageMeshMap = new Map<number, THREE.Mesh>();
      const textureLoader = new THREE.TextureLoader();
      textureLoader.crossOrigin = "anonymous";

      const loadCityImages = () => {
        fetchBuildingImages().then((rows) => {
          reconcileCityImageMeshes(THREE, textureLoader, cityImageGroup, buildingsById, cityImageMeshMap, rows);
        });
      };
      loadCityImages();
      let lastImagePollTime = Date.now();
      const IMAGE_POLL_INTERVAL = 20000;

      addPlacedImageRef.current = (row: BuildingImageRow) => {
        if (cityImageMeshMap.has(row.id)) return;
        const building = buildingsById.get(row.buildingId);
        if (!building) return;
        const mesh = createCityImageMesh(THREE, textureLoader, building, row);
        cityImageGroup.add(mesh);
        cityImageMeshMap.set(row.id, mesh);
      };

      // --- Raycasting: click a wireframe filler building to paste an image,
      // click the kiosk to upload a 3D object. Content buildings (the ones
      // carrying a live page on their street face) aren't in this target
      // list at all - only streetFiller.solidMesh and the kiosk are. ---
      const raycaster = new THREE.Raycaster();
      const pointerNDC = new THREE.Vector2();
      let pointerDownX = 0;
      let pointerDownY = 0;
      let pointerDownT = 0;

      const onCanvasPointerDown = (e: PointerEvent) => {
        pointerDownX = e.clientX;
        pointerDownY = e.clientY;
        pointerDownT = Date.now();
      };
      const onCanvasPointerUp = (e: PointerEvent) => {
        if (editorOpenRef.current || uploadPanelOpenRef.current) return;
        const dist = Math.hypot(e.clientX - pointerDownX, e.clientY - pointerDownY);
        if (dist > 6 || Date.now() - pointerDownT > 500) return;

        const rect = renderer.domElement.getBoundingClientRect();
        pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointerNDC, camera);

        const hits = raycaster.intersectObjects([streetFiller.solidMesh, kioskMesh]);
        if (!hits.length || hits[0].distance > 60) return;

        if (hits[0].object === kioskMesh) {
          openUploadPanelRef.current();
          return;
        }

        if (hits[0].faceIndex == null) return;
        const buildingIndex = Math.floor(hits[0].faceIndex / 12);
        const boxFace = Math.floor((hits[0].faceIndex % 12) / 2);
        const fb = fillerBuildings[buildingIndex];
        if (!fb || !isFillerUploadEligibleFace(boxFace)) return;

        const faceSpan = faceSpanFor(fb, boxFace);
        // True face proportions, not artificially floored - see
        // BuildingFaceEditor.tsx's maxHeight safeguard for how an extreme
        // (very tall/narrow) ratio stays usable without distorting it.
        const aspectRatio = faceSpan / fb.height;
        openEditorRef.current(getFillerBuildingId(fb), boxFace, aspectRatio, FILLER_MAX_IMAGE_FRACTION, FILLER_MAX_IMAGE_FRACTION);
      };
      renderer.domElement.addEventListener("pointerdown", onCanvasPointerDown);
      renderer.domElement.addEventListener("pointerup", onCanvasPointerUp);

      // Chromium/WebKit don't route wheel/trackpad-scroll events through a
      // CSS3D matrix3d transform correctly (a long-standing browser bug) -
      // clicks and keyboard input hit-test fine through the transform, but
      // wheel does not, so two-finger scroll over an embedded page silently
      // does nothing. Work around it by manually hit-testing the DOM point
      // under the cursor and forwarding the scroll delta into the iframe's
      // own (same-origin) window.
      const onWheel = (e: WheelEvent) => {
        const el = document.elementFromPoint(e.clientX, e.clientY);
        if (!(el instanceof HTMLIFrameElement) || !el.contentWindow) return;
        e.preventDefault();
        el.contentWindow.scrollBy(e.deltaX, e.deltaY);
      };
      window.addEventListener("wheel", onWheel, { passive: false });

      // --- Ghosts (other visitors) ---
      const ghostGroup = new THREE.Group();
      scene.add(ghostGroup);
      const ghostAssets = createGhostAssets(THREE);
      const ghostMeshMap = new Map<string, GhostAvatar>();

      // --- Train ---
      const trainSystem = createTrainSystem(THREE);
      scene.add(trainSystem.group);

      // --- Rider state (local player): board/dismount are Enter-key driven,
      // not automatic - boarding still requires standing on the cyan center line. ---
      let riderState: RiderState = "train";
      let myBoardedAtMs: number | null = Date.now();
      let nearBoardLine = false;
      let lastVirtualizeZ = camera.position.z;
      let travelDir = 1; // signed, sticky across momentarily-stationary frames

      const dismount = () => {
        if (riderState !== "train") return;
        const car = trainSystem.cars.get(sessionId);
        const z = car ? car.mesh.position.z : camera.position.z;
        riderState = "walking";
        myBoardedAtMs = null;
        camera.position.set(3, WALK_EYE_HEIGHT, z);
      };
      const board = () => {
        if (riderState !== "walking" || !nearBoardLine) return;
        riderState = "train";
        myBoardedAtMs = Date.now();
        triggerWarpRef.current();
      };
      const toggleRide = () => {
        if (riderState === "train") dismount();
        else board();
      };
      toggleRideRef.current = toggleRide;

      // --- Presence networking (realtime, via presence.ts's backend dispatcher) ---
      let otherPresence: PresenceRow[] = [];
      let presenceConn: PresenceConnection | null = null;
      let lastNetTime = 0;
      const NET_SEND_INTERVAL = 150;
      // Pose deltas below these don't merit a message: 0.05 world units is
      // invisible at ghost-render distances, and 0.01 rad of yaw (~0.6°) is
      // under the nameplate billboard's own jitter.
      const NET_EPSILON_POS = 0.05;
      const NET_EPSILON_YAW = 0.01;
      let lastSentX = Infinity;
      let lastSentZ = Infinity;
      let lastSentYaw = Infinity;
      let lastSentState: RiderState | null = null;
      let lastUiSyncTime = 0;

      // --- Movement / look state ---
      const move: MoveState = { forward: 0, back: 0, left: 0, right: 0 };
      const look: LookState = { yawLeft: 0, yawRight: 0, pitchUp: 0, pitchDown: 0 };

      const { onKeyDown: sharedOnKeyDown, onKeyUp } = createKeyHandlers(move, look, toggleRide);
      const onKeyDown = (e: KeyboardEvent) => {
        sharedOnKeyDown(e);
        setHasInteracted(true);
      };

      const resetMoveLook = () => {
        move.forward = move.back = move.left = move.right = 0;
        look.yawLeft = look.yawRight = look.pitchUp = look.pitchDown = 0;
      };
      // A held key's keyup lands wherever focus is at release time - if focus
      // has moved off the top window (clicking into an embedded page's iframe,
      // switching tabs/apps) while e.g. W is still held, that keyup fires on
      // the iframe's own document and never reaches this window's listener,
      // leaving move.forward stuck at 1 forever ("stick drift"). Clicking into
      // a same-page iframe fires `blur` on the parent window even though the
      // tab itself stays focused, so this also catches that case.
      window.addEventListener("blur", resetMoveLook);

      let keysAttached = false;
      const attachKeys = () => {
        if (keysAttached) return;
        window.addEventListener("keydown", onKeyDown, { passive: false });
        window.addEventListener("keyup", onKeyUp);
        keysAttached = true;
      };
      const detachKeys = () => {
        if (!keysAttached) return;
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("keyup", onKeyUp);
        keysAttached = false;
        resetMoveLook();
      };

      let animId = 0;
      let running = false;
      const clock = new THREE.Clock();

      const animate = () => {
        if (!running) return;
        animId = requestAnimationFrame(animate);
        const delta = Math.min(clock.getDelta(), 0.1);

        ({ yaw, pitch } = updateLook(camera, yaw, pitch, look, lookPad.current, delta));

        const riders: RiderSlot[] = otherPresence
          .filter((r) => r.state === "train")
          .map((r) => ({ sessionId: r.sessionId, boardedAtMs: r.boardedAt ? Date.parse(r.boardedAt) : 0 }));
        if (riderState === "train") {
          riders.push({ sessionId, boardedAtMs: myBoardedAtMs ?? Date.now() });
        }
        updateGhosts(
          THREE,
          ghostGroup,
          ghostAssets,
          ghostMeshMap,
          otherPresence,
          delta,
          camera.position.x,
          camera.position.z,
          riderState === "train" ? TRAIN_SPEED_DEFAULT : MOVE_SPEED
        );
        updateTrainSystem(THREE, trainSystem, TRACK_HALF_LENGTH, TRAIN_SPEED_DEFAULT, delta, riders, ghostMeshMap);
        matrixRain.update(delta);

        if (riderState === "walking") {
          const { fwd, strafe } = computeWalkVector(move, moveJoystick.current);
          applyWalkMovement(THREE, camera, yaw, fwd, strafe, delta, MOVE_SPEED);

          const inPlaza = camera.position.z > TRACK_HALF_LENGTH - 20;
          const xBound = inPlaza ? PLAZA_HALF_WIDTH : STREET_HALF_WIDTH - 0.5;
          camera.position.x = Math.max(-xBound, Math.min(xBound, camera.position.x));
          camera.position.z = Math.max(-TRACK_HALF_LENGTH + 5, Math.min(PLAZA_MAX_Z, camera.position.z));
          camera.position.y = WALK_EYE_HEIGHT;

          const withinBoardZone = Math.abs(camera.position.z) <= TRACK_HALF_LENGTH;
          nearBoardLine = withinBoardZone && Math.abs(camera.position.x) < BOARD_THRESHOLD;
        } else {
          nearBoardLine = false;
          const myCar = trainSystem.cars.get(sessionId);
          if (myCar) {
            camera.position.set(0, RIDE_EYE_HEIGHT, myCar.mesh.position.z);
          }
        }

        const nowMs = Date.now();
        if (presenceConn && nowMs - lastNetTime >= NET_SEND_INTERVAL) {
          // Send-on-change with a keepalive floor. An idle rider used to
          // emit ~6.7 identical messages/sec, and on the AWS backend every
          // one is a metered Lambda invocation + DynamoDB transaction (see
          // infra/lambda/move.ts) carrying zero information. A message now
          // goes out only when the pose meaningfully changed - but at least
          // one every NET_KEEPALIVE_INTERVAL_MS regardless, because both the
          // server's presence TTL and other clients' staleness pruning
          // (lib/streetPresence/staleness.ts) treat prolonged silence as
          // "gone". The keepalive is what keeps a stationary rider visible.
          const changed =
            Math.abs(camera.position.x - lastSentX) > NET_EPSILON_POS ||
            Math.abs(camera.position.z - lastSentZ) > NET_EPSILON_POS ||
            Math.abs(yaw - lastSentYaw) > NET_EPSILON_YAW ||
            riderState !== lastSentState;
          if (changed || nowMs - lastNetTime >= NET_KEEPALIVE_INTERVAL_MS) {
            lastNetTime = nowMs;
            lastSentX = camera.position.x;
            lastSentZ = camera.position.z;
            lastSentYaw = yaw;
            lastSentState = riderState;
            presenceConn.send(camera.position.x, camera.position.z, yaw, riderState);
          }
        }

        if (nowMs - lastUiSyncTime >= 200) {
          lastUiSyncTime = nowMs;
          setNearBoardLineUi(nearBoardLine);
          setRidingUi(riderState === "train");
        }

        if (nowMs - lastImagePollTime >= IMAGE_POLL_INTERVAL) {
          lastImagePollTime = nowMs;
          loadCityImages();
        }
        if (nowMs - lastPlazaPollTime >= PLAZA_POLL_INTERVAL) {
          lastPlazaPollTime = nowMs;
          loadPlazaObjects();
        }

        const zDelta = camera.position.z - lastVirtualizeZ;
        if (Math.abs(zDelta) > 0.01) travelDir = Math.sign(zDelta);
        lastVirtualizeZ = camera.position.z;
        const currentSpeed = riderState === "train" ? TRAIN_SPEED_DEFAULT : MOVE_SPEED;
        virtualizeEmbeds(camera.position.z, currentSpeed, travelDir, riderState === "train");
        reconcilePlazaByDistance(currentSpeed);

        renderer.render(scene, camera);
        cssRenderer.render(cssScene, camera);
      };

      const startLoop = () => {
        if (running) return;
        running = true;
        clock.getDelta();
        animId = requestAnimationFrame(animate);
      };
      const stopLoop = () => {
        running = false;
        if (animId) cancelAnimationFrame(animId);
      };

      const connectLive = () => {
        if (presenceConn) return;
        presenceConn = connectPresence((rows) => {
          otherPresence = rows;
        });
      };
      const disconnectLive = () => {
        presenceConn?.disconnect();
        presenceConn = null;
        otherPresence = [];
      };

      attachKeys();
      startLoop();
      connectLive();

      const onResize = () => {
        const w = window.innerWidth;
        const h = window.innerHeight;
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
        cssRenderer.setSize(w, h);
      };
      window.addEventListener("resize", onResize);

      const onBeforeUnload = () => disconnectLive();
      window.addEventListener("beforeunload", onBeforeUnload);

      cleanupFns.push(() => {
        detachKeys();
        window.removeEventListener("message", onLodReady);
        window.removeEventListener("blur", resetMoveLook);
        stopLoop();
        window.removeEventListener("resize", onResize);
        window.removeEventListener("beforeunload", onBeforeUnload);
        renderer.domElement.removeEventListener("pointerdown", onCanvasPointerDown);
        renderer.domElement.removeEventListener("pointerup", onCanvasPointerUp);
        window.removeEventListener("wheel", onWheel);
        disconnectLive();
        renderer.dispose();
        if (renderer.domElement.parentElement === container) container.removeChild(renderer.domElement);
        if (cssRenderer.domElement.parentElement === container) container.removeChild(cssRenderer.domElement);
        mergedSolid.dispose();
        mergedEdges.dispose();
        groundGeo.dispose();
        streetFiller.dispose();
        matrixRain.dispose();
        lineGeo.dispose();
        plazaLineGeo.dispose();
        kioskGeo.dispose();
        disposeGhostAvatars(ghostMeshMap);
        disposeGhostAssets(ghostAssets);
        disposeTrainSystem(trainSystem);
        for (const mesh of cityImageMeshMap.values()) disposeCityImageMesh(mesh);
        cityImageMeshMap.clear();
      });

      if (disposed) cleanupFns.forEach((fn) => fn());
    };

    initScene().catch((e) => console.error("TheStreet init failed:", e));

    return () => {
      disposed = true;
      cleanupFns.forEach((fn) => fn());
    };
  }, []);

  const bindPad = (pad: React.MutableRefObject<PadState>, touchId: React.MutableRefObject<number | null>) => ({
    onTouchStart: (e: React.TouchEvent) => {
      const t = e.changedTouches[0];
      touchId.current = t.identifier;
      pad.current.active = true;
      (pad as unknown as { _startX: number; _startY: number })._startX = t.clientX;
      (pad as unknown as { _startX: number; _startY: number })._startY = t.clientY;
      pad.current.dx = 0;
      pad.current.dy = 0;
      setHasInteracted(true);
    },
    onTouchMove: (e: React.TouchEvent) => {
      for (const t of Array.from(e.changedTouches)) {
        if (t.identifier === touchId.current) {
          const start = pad as unknown as { _startX: number; _startY: number };
          pad.current.dx = t.clientX - start._startX;
          pad.current.dy = t.clientY - start._startY;
        }
      }
    },
    onTouchEnd: (e: React.TouchEvent) => {
      for (const t of Array.from(e.changedTouches)) {
        if (t.identifier === touchId.current) {
          pad.current.active = false;
          pad.current.dx = 0;
          pad.current.dy = 0;
          touchId.current = null;
        }
      }
    },
  });

  return (
    <div style={{ position: "fixed", inset: 0, overflow: "hidden", background: "#05010f", userSelect: "none", WebkitUserSelect: "none", WebkitTouchCallout: "none" }}>
      <div ref={containerRef} style={{ position: "absolute", inset: 0 }} />

      {editorTarget && (
        <BuildingFaceEditor
          buildingId={editorTarget.buildingId}
          face={editorTarget.face}
          aspectRatio={editorTarget.aspectRatio}
          maxWidthFraction={editorTarget.maxWidthFraction}
          maxHeightFraction={editorTarget.maxHeightFraction}
          sessionId={citySessionId}
          onClose={() => setEditorTarget(null)}
          onPlaced={(row) => addPlacedImageRef.current(row)}
        />
      )}

      {uploadPanelOpen && (
        <ObjectUploadPanel
          sessionId={citySessionId}
          onClose={() => setUploadPanelOpen(false)}
          onPlaced={(row) => addPlacedObjectRef.current(row)}
        />
      )}

      {warping && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            pointerEvents: "none",
            background: "repeating-conic-gradient(from 0deg, rgba(180,240,255,0.9) 0deg 1deg, transparent 1deg 6deg)",
            mixBlendMode: "screen",
            animation: "scc-warp 0.65s ease-out forwards",
          }}
        />
      )}
      <style>{`
        @keyframes scc-warp {
          0% { opacity: 0; transform: scale(0.3); }
          25% { opacity: 1; }
          100% { opacity: 0; transform: scale(2.6); }
        }
      `}</style>

      <div
        style={{
          position: "absolute",
          top: 12,
          left: 16,
          color: "rgba(255,255,255,0.85)",
          fontSize: "0.7rem",
          letterSpacing: "0.08em",
          textTransform: "uppercase",
          fontFamily: "monospace",
          textShadow: "0 0 8px rgba(0,255,242,0.6)",
          opacity: hasInteracted ? 0.35 : 0.85,
          transition: "opacity 0.6s ease",
          pointerEvents: "none",
        }}
      >
        The Street
        <div style={{ fontSize: "0.65rem", marginTop: 4, opacity: 0.8 }}>
          {isTouch ? "drag to move / look · tap ENTER on the cyan line" : "ENTER to board/hop off · arrow keys look"}
        </div>
      </div>

      {isTouch && (
        <>
          <div
            {...bindPad(moveJoystick, moveTouchId)}
            style={{
              position: "absolute",
              left: 20,
              bottom: 20,
              width: 90,
              height: 90,
              borderRadius: "50%",
              background: "rgba(0,255,242,0.08)",
              border: "1px solid rgba(0,255,242,0.4)",
              touchAction: "none",
            }}
          />
          <div
            {...bindPad(lookPad, lookTouchId)}
            style={{
              position: "absolute",
              right: 20,
              bottom: 20,
              width: 90,
              height: 90,
              borderRadius: "50%",
              background: "rgba(255,46,136,0.08)",
              border: "1px solid rgba(255,46,136,0.4)",
              touchAction: "none",
            }}
          />
          {(ridingUi || nearBoardLineUi) && (
            <button
              onClick={() => toggleRideRef.current()}
              style={{
                position: "absolute",
                left: "50%",
                bottom: 24,
                transform: "translateX(-50%)",
                padding: "0.6rem 1.4rem",
                borderRadius: 8,
                background: "rgba(0,255,242,0.15)",
                border: "1px solid rgba(0,255,242,0.5)",
                color: "#8fe3ff",
                fontFamily: "monospace",
                fontSize: "0.8rem",
                letterSpacing: "0.05em",
              }}
            >
              ENTER
            </button>
          )}
        </>
      )}
    </div>
  );
}
