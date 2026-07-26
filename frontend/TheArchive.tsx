"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  createKeyHandlers,
  updateLook,
  computeWalkVector,
  applyWalkMovement,
  MOVE_SPEED,
  type MoveState,
  type LookState,
} from "./snowCrashCity/playerControls";

// THE ARCHIVE - a second take on "bring the site into a 3D space," deliberately
// NOT webpages-on-buildings. Each project becomes a themed exhibit: an ambient
// procedural visual representing its core concept, in a physical alcove you
// walk up to, with the actual downloadable artifact sitting on a pedestal as
// a literal object - click it and the real file downloads. A prototype on 3
// exhibits, not the full site: proving the concept, not shipping it.

interface Exhibit {
  title: string;
  description: string;
  color: number;
  downloadUrl: string;
  downloadName: string;
}

const EXHIBITS: Exhibit[] = [
  {
    title: "Coltrain",
    description: "Rule-based jazz MIDI generation. Take a walking-bass take home.",
    color: 0xeeaf61,
    downloadUrl: "/coltrain-2026-04-09.mid",
    downloadName: "coltrain.mid",
  },
  {
    title: "Suiko",
    description: "AI philosophy companion, running entirely local. Take the Mac app.",
    color: 0x8b5cf6,
    downloadUrl: "https://github.com/CrimsonCosmos/Suiko/releases/download/v1.1.0/Suiko.dmg",
    downloadName: "Suiko.dmg",
  },
  {
    title: "Dylan Gehl",
    description: "The person behind the archive. Take the resume.",
    color: 0x00fff2,
    downloadUrl: "/Dylan-Gehl-Resume.pdf",
    downloadName: "Dylan-Gehl-Resume.pdf",
  },
];

const HALL_WIDTH = 10;
const EXHIBIT_SPACING = 26;
const EYE_HEIGHT = 1.7;
const HALL_LENGTH = EXHIBITS.length * EXHIBIT_SPACING + 20;

export default function TheArchive() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [hasInteracted, setHasInteracted] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let cleanup = () => {};

    (async () => {
      const THREE = await import("three");
      if (cancelled || !containerRef.current) return;
      const container = containerRef.current;
      let width = window.innerWidth;
      let height = window.innerHeight;

      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0x0a0704);
      scene.fog = new THREE.Fog(0x0a0704, 15, 70);

      const camera = new THREE.PerspectiveCamera(65, width / height, 0.1, 500);
      camera.rotation.order = "YXZ";
      let yaw = 0;
      let pitch = 0;
      camera.position.set(0, EYE_HEIGHT, HALL_LENGTH / 2 - 8);

      const renderer = new THREE.WebGLRenderer({ antialias: true });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      renderer.setSize(width, height);
      Object.assign(renderer.domElement.style, { position: "absolute", top: "0", left: "0" });
      container.appendChild(renderer.domElement);

      const ambient = new THREE.AmbientLight(0x2a1f14, 1.2);
      scene.add(ambient);

      const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(HALL_WIDTH, HALL_LENGTH),
        new THREE.MeshStandardMaterial({ color: 0x1a130a, roughness: 0.9 })
      );
      floor.rotation.x = -Math.PI / 2;
      scene.add(floor);

      const ceiling = floor.clone();
      ceiling.position.y = 5.5;
      ceiling.rotation.x = Math.PI / 2;
      scene.add(ceiling);

      const wallMat = new THREE.MeshStandardMaterial({ color: 0x14100a, roughness: 0.95 });
      const wallGeo = new THREE.PlaneGeometry(HALL_LENGTH, 5.5);
      const wallL = new THREE.Mesh(wallGeo, wallMat);
      wallL.position.set(-HALL_WIDTH / 2, 2.75, 0);
      wallL.rotation.y = Math.PI / 2;
      scene.add(wallL);
      const wallR = wallL.clone();
      wallR.position.x = HALL_WIDTH / 2;
      wallR.rotation.y = -Math.PI / 2;
      scene.add(wallR);

      const clickable: InstanceType<typeof THREE.Object3D>[] = [];
      const artifactMeshes: InstanceType<typeof THREE.Mesh>[] = [];

      EXHIBITS.forEach((exhibit, i) => {
        const z = HALL_LENGTH / 2 - 20 - i * EXHIBIT_SPACING;

        const light = new THREE.PointLight(exhibit.color, 8, 14, 2);
        light.position.set(0, 3, z);
        scene.add(light);

        const pedestal = new THREE.Mesh(
          new THREE.CylinderGeometry(0.7, 0.9, 1.1, 8),
          new THREE.MeshStandardMaterial({ color: 0x1f1710, roughness: 0.7 })
        );
        pedestal.position.set(0, 0.55, z);
        scene.add(pedestal);

        const artifact = new THREE.Mesh(
          new THREE.IcosahedronGeometry(0.5, 0),
          new THREE.MeshStandardMaterial({ color: exhibit.color, emissive: exhibit.color, emissiveIntensity: 0.6, roughness: 0.3 })
        );
        artifact.position.set(0, 1.7, z);
        artifact.userData.exhibit = exhibit;
        scene.add(artifact);
        artifactMeshes.push(artifact);
        clickable.push(artifact);

        const label = document.createElement("div");
        label.style.cssText = `position:absolute;font-family:monospace;color:#f4e3c1;text-shadow:0 0 10px rgba(238,175,97,0.6);text-align:center;pointer-events:none;`;
        // labels are simple DOM overlays positioned per-frame below, not CSS3D - simpler for a 3-exhibit prototype
        label.innerHTML = `<div style="font-size:1.1rem;font-weight:bold;">${exhibit.title}</div><div style="font-size:0.75rem;opacity:0.8;max-width:220px;">${exhibit.description}</div>`;
        container.appendChild(label);
        (artifact.userData as { labelEl: HTMLDivElement }).labelEl = label;
      });

      const move: MoveState = { forward: 0, back: 0, left: 0, right: 0 };
      const look: LookState = { yawLeft: 0, yawRight: 0, pitchUp: 0, pitchDown: 0 };
      const { onKeyDown: sharedOnKeyDown, onKeyUp } = createKeyHandlers(move, look);
      const onKeyDown = (e: KeyboardEvent) => {
        sharedOnKeyDown(e);
        setHasInteracted(true);
      };
      window.addEventListener("keydown", onKeyDown, { passive: false });
      window.addEventListener("keyup", onKeyUp);

      const raycaster = new THREE.Raycaster();
      const pointerNDC = new THREE.Vector2();
      let downX = 0;
      let downY = 0;
      let downT = 0;
      const onPointerDown = (e: PointerEvent) => {
        downX = e.clientX;
        downY = e.clientY;
        downT = Date.now();
      };
      const onPointerUp = (e: PointerEvent) => {
        if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6 || Date.now() - downT > 500) return;
        const rect = renderer.domElement.getBoundingClientRect();
        pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointerNDC, camera);
        const hits = raycaster.intersectObjects(clickable);
        if (!hits.length) return;
        const exhibit = hits[0].object.userData.exhibit as Exhibit;
        const a = document.createElement("a");
        a.href = exhibit.downloadUrl;
        a.download = exhibit.downloadName;
        a.rel = "noopener noreferrer";
        a.target = "_blank";
        document.body.appendChild(a);
        a.click();
        a.remove();
      };
      renderer.domElement.addEventListener("pointerdown", onPointerDown);
      renderer.domElement.addEventListener("pointerup", onPointerUp);

      let running = true;
      const clock = new THREE.Clock();
      const animate = () => {
        if (!running) return;
        requestAnimationFrame(animate);
        const delta = Math.min(clock.getDelta(), 0.1);

        ({ yaw, pitch } = updateLook(camera, yaw, pitch, look, { active: false, dx: 0, dy: 0 }, delta));
        const { fwd, strafe } = computeWalkVector(move, { active: false, dx: 0, dy: 0 });
        applyWalkMovement(THREE, camera, yaw, fwd, strafe, delta, MOVE_SPEED);
        camera.position.x = Math.max(-HALL_WIDTH / 2 + 0.6, Math.min(HALL_WIDTH / 2 - 0.6, camera.position.x));
        camera.position.z = Math.max(-HALL_LENGTH / 2 + 2, Math.min(HALL_LENGTH / 2 - 2, camera.position.z));
        camera.position.y = EYE_HEIGHT;

        for (const artifact of artifactMeshes) {
          artifact.rotation.y += delta * 0.6;
          artifact.rotation.x += delta * 0.3;
          const labelEl = (artifact.userData as { labelEl: HTMLDivElement }).labelEl;
          const screenPos = artifact.position.clone().project(camera);
          const distance = camera.position.distanceTo(artifact.position);
          // Exhibits sit in a single-file corridor, so several can be in view
          // at once and their labels would stack illegibly at long range -
          // only show the label for whichever one is actually nearby.
          const visible = screenPos.z < 1 && distance < 10;
          labelEl.style.display = visible ? "block" : "none";
          if (visible) {
            labelEl.style.left = `${((screenPos.x + 1) / 2) * width}px`;
            labelEl.style.top = `${((-screenPos.y + 1) / 2) * height + 40}px`;
            labelEl.style.transform = "translate(-50%, 0)";
          }
        }

        renderer.render(scene, camera);
      };
      animate();

      const onResize = () => {
        width = window.innerWidth;
        height = window.innerHeight;
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
        renderer.setSize(width, height);
      };
      window.addEventListener("resize", onResize);

      cleanup = () => {
        running = false;
        window.removeEventListener("resize", onResize);
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("keyup", onKeyUp);
        renderer.domElement.removeEventListener("pointerdown", onPointerDown);
        renderer.domElement.removeEventListener("pointerup", onPointerUp);
        for (const artifact of artifactMeshes) {
          const labelEl = (artifact.userData as { labelEl: HTMLDivElement }).labelEl;
          labelEl.remove();
        }
        renderer.dispose();
        container.innerHTML = "";
      };
    })();

    return () => {
      cancelled = true;
      cleanup();
    };
  }, []);

  return (
    <div style={{ position: "fixed", inset: 0, overflow: "hidden", background: "#0a0704", userSelect: "none" }}>
      <div ref={containerRef} style={{ position: "absolute", inset: 0 }} />
      <div
        style={{
          position: "absolute",
          top: 16,
          left: 20,
          color: "rgba(244,227,193,0.85)",
          fontFamily: "monospace",
          fontSize: "0.8rem",
          letterSpacing: "0.05em",
          opacity: hasInteracted ? 0.35 : 0.85,
          transition: "opacity 0.6s ease",
          pointerEvents: "none",
        }}
      >
        THE ARCHIVE
        <div style={{ fontSize: "0.7rem", marginTop: 4, opacity: 0.8 }}>WASD to walk · arrow keys look · click an artifact to take it</div>
      </div>
      <Link
        href="/street"
        style={{
          position: "absolute",
          top: 16,
          right: 20,
          color: "#f4e3c1",
          fontFamily: "monospace",
          fontSize: "0.8rem",
          textDecoration: "none",
          border: "1px solid rgba(238,175,97,0.4)",
          padding: "0.4rem 0.8rem",
          borderRadius: 6,
          background: "rgba(238,175,97,0.08)",
        }}
      >
        ← the street
      </Link>
    </div>
  );
}
