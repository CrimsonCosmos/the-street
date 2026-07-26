"use client";
import { useEffect, useRef, useState } from "react";
import { fetchBuildingImages, uploadCityImage, placeCityImage, type BuildingImageRow } from "./buildingImages";

interface Rect {
  u: number;
  v: number;
  width: number;
  height: number;
}

interface BuildingFaceEditorProps {
  buildingId: string;
  face: number;
  aspectRatio: number; // real face width / height, in world units
  maxWidthFraction: number; // 1/5 of the building's smallest dimension, as a fraction of this face's width
  maxHeightFraction: number; // same cap, as a fraction of this face's height
  sessionId: string;
  onClose: () => void;
  onPlaced: (row: BuildingImageRow) => void;
}

export default function BuildingFaceEditor({
  buildingId,
  face,
  aspectRatio,
  maxWidthFraction,
  maxHeightFraction,
  sessionId,
  onClose,
  onPlaced,
}: BuildingFaceEditorProps) {
  const faceRef = useRef<HTMLDivElement>(null);
  const [existing, setExisting] = useState<BuildingImageRow[]>([]);
  const [pendingUrl, setPendingUrl] = useState<string | null>(null);
  const [rect, setRect] = useState<Rect>({ u: 0.35, v: 0.1, width: 0.3, height: 0.2 });
  const [uploading, setUploading] = useState(false);
  const [placing, setPlacing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dragState = useRef<{ mode: "move" | "resize"; startX: number; startY: number; startRect: Rect } | null>(null);
  const handleFileRef = useRef<(file: File | Blob) => void>(() => {});
  // Enlarging drags the resize handle (a 14px square) outward, which often
  // releases the pointer past the framed preview box, over this modal's own
  // backdrop. The browser still fires a native "click" there on release,
  // and the backdrop's onClick (below) treats any direct click on itself as
  // "dismiss" - closing the whole editor mid-resize. Guard with a time
  // window rather than a self-clearing flag: a boolean cleared via
  // setTimeout(...,0) races the browser's own pointerup->click dispatch
  // (confirmed - a real gap between them lets the timeout fire first and
  // clear the flag before the click arrives, silently defeating the guard).
  // Same pattern TheStreet.tsx's own click-vs-drag check already uses.
  const DRAG_CLICK_SUPPRESS_MS = 350;
  const dragEndedAtRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    fetchBuildingImages(buildingId).then((rows) => {
      if (!cancelled) setExisting(rows.filter((r) => r.face === face));
    });
    return () => {
      cancelled = true;
    };
  }, [buildingId, face]);

  const handleFile = async (file: File | Blob) => {
    setError(null);
    setUploading(true);
    const objectUrl = URL.createObjectURL(file);
    const naturalAspect: number = await new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img.naturalWidth / img.naturalHeight || 1);
      img.onerror = () => resolve(1);
      img.src = objectUrl;
    });
    const url = await uploadCityImage(file);
    URL.revokeObjectURL(objectUrl);
    setUploading(false);
    if (!url) {
      setError("Upload failed - try a smaller image (max 10MB).");
      return;
    }

    let height = Math.min(maxHeightFraction, 0.22);
    let width = height * naturalAspect / aspectRatio;
    if (width > maxWidthFraction) {
      width = maxWidthFraction;
      height = width * aspectRatio / naturalAspect;
    }
    width = Math.min(width, maxWidthFraction);
    height = Math.min(height, maxHeightFraction);
    const u = Math.min(1 - width, Math.max(0, 0.5 - width / 2));
    const v = Math.min(1 - height, 0.1);
    setRect({ u, v, width, height });
    setPendingUrl(url);
  };
  handleFileRef.current = handleFile;

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            handleFileRef.current(file);
            e.preventDefault();
          }
          break;
        }
      }
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, []);

  const onPointerMove = (e: PointerEvent) => {
    const ds = dragState.current;
    const el = faceRef.current;
    if (!ds || !el) return;
    const bounds = el.getBoundingClientRect();
    const dxFrac = (e.clientX - ds.startX) / bounds.width;
    // v is world-space (0 = street level, 1 = roofline - see buildings.ts's
    // worldPointToFaceUV), but screen Y grows downward, so a downward drag
    // must SUBTRACT from v, not add.
    const dyFrac = -(e.clientY - ds.startY) / bounds.height;
    if (ds.mode === "move") {
      const u = Math.max(0, Math.min(1 - ds.startRect.width, ds.startRect.u + dxFrac));
      const v = Math.max(0, Math.min(1 - ds.startRect.height, ds.startRect.v + dyFrac));
      setRect((r) => ({ ...r, u, v }));
    } else {
      // Resize handle sits at the box's screen bottom-right; the opposite
      // (top-left) corner should stay anchored. Top-left maps to world
      // (u, v+height) - the roofline-side edge - so that sum must stay fixed
      // while height changes: grow height, then re-derive v from it.
      let width = Math.max(0.04, ds.startRect.width + dxFrac);
      const vTop = ds.startRect.v + ds.startRect.height;
      let height = Math.max(0.03, ds.startRect.height - dyFrac);
      width = Math.min(width, maxWidthFraction, 1 - ds.startRect.u);
      height = Math.min(height, maxHeightFraction, vTop);
      const v = vTop - height;
      setRect((r) => ({ ...r, width, height, v }));
    }
  };
  const onPointerUp = () => {
    if (dragState.current) dragEndedAtRef.current = Date.now();
    dragState.current = null;
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
  };
  const startDrag = (mode: "move" | "resize") => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragState.current = { mode, startX: e.clientX, startY: e.clientY, startRect: rect };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
  };

  const handleAdd = async () => {
    if (!pendingUrl || placing) return;
    setPlacing(true);
    setError(null);
    const row = await placeCityImage({
      buildingId,
      face,
      u: rect.u,
      v: rect.v,
      width: rect.width,
      height: rect.height,
      imageUrl: pendingUrl,
      sessionId,
    });
    setPlacing(false);
    if (!row) {
      setError("Could not save - try again.");
      return;
    }
    onPlaced(row);
    onClose();
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1000,
        background: "rgba(2,1,10,0.88)",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        padding: "2rem 1rem",
      }}
      onClick={(e) => {
        if (Date.now() - dragEndedAtRef.current < DRAG_CLICK_SUPPRESS_MS) return;
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div style={{ color: "#8fe3ff", fontFamily: "monospace", fontSize: "0.8rem", marginBottom: 12, letterSpacing: "0.05em", textAlign: "center" }}>
        PASTE ONTO BUILDING FACE — images stay forever, choose wisely
        <div style={{ fontSize: "0.65rem", opacity: 0.7, marginTop: 4 }}>can&apos;t overlap another image until this wall is ~2/3 full</div>
      </div>

      <div
        ref={faceRef}
        style={{
          position: "relative",
          // width/height left auto (not an explicit value) so the browser's
          // own aspect-ratio-fitting algorithm - the same one that
          // letterboxes object-fit:contain - picks the largest box that
          // preserves the ratio while fitting both caps at once. An
          // explicit width here would pin that axis and make maxHeight
          // clamp height independently, distorting the ratio instead of
          // shrinking width to match (confirmed - that's what happened
          // with the previous fixed-width version).
          maxWidth: "min(80vw, 640px)",
          maxHeight: "75vh",
          aspectRatio: String(aspectRatio),
          // aspectRatio is the real face's own width/height (no artificial
          // floor) so this box is the exact shape of the wall being pasted
          // onto - a tall/narrow filler building yields a tall/narrow box.
          background: "#0a0620",
          border: "1px solid rgba(0,255,242,0.35)",
          overflow: "hidden",
        }}
      >
        {existing.map((row) => (
          <img
            key={row.id}
            src={row.imageUrl}
            alt=""
            style={{
              position: "absolute",
              left: `${row.u * 100}%`,
              top: `${(1 - row.v - row.height) * 100}%`,
              width: `${row.width * 100}%`,
              height: `${row.height * 100}%`,
              objectFit: "cover",
              pointerEvents: "none",
            }}
          />
        ))}

        {pendingUrl && (
          <div
            onPointerDown={startDrag("move")}
            style={{
              position: "absolute",
              left: `${rect.u * 100}%`,
              top: `${(1 - rect.v - rect.height) * 100}%`,
              width: `${rect.width * 100}%`,
              height: `${rect.height * 100}%`,
              cursor: "move",
              boxShadow: "0 0 0 2px #00fff2",
            }}
          >
            <img src={pendingUrl} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", pointerEvents: "none" }} />
            <div
              onPointerDown={startDrag("resize")}
              style={{
                position: "absolute",
                right: -6,
                bottom: -6,
                width: 14,
                height: 14,
                background: "#00fff2",
                borderRadius: 3,
                cursor: "nwse-resize",
              }}
            />
          </div>
        )}
      </div>

      <div style={{ display: "flex", gap: 12, alignItems: "center", marginTop: 16, flexWrap: "wrap", justifyContent: "center" }}>
        <label
          style={{
            background: "rgba(0,255,242,0.12)",
            border: "1px solid rgba(0,255,242,0.4)",
            color: "#fff",
            padding: "0.5rem 1rem",
            borderRadius: 6,
            cursor: "pointer",
            fontSize: "0.85rem",
          }}
        >
          Choose file
          <input
            type="file"
            accept="image/*"
            style={{ display: "none" }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleFile(file);
              e.target.value = "";
            }}
          />
        </label>
        <span style={{ color: "rgba(255,255,255,0.5)", fontSize: "0.8rem" }}>or press Ctrl+V to paste</span>

        <button
          onClick={handleAdd}
          disabled={!pendingUrl || placing || uploading}
          style={{
            background: pendingUrl ? "#00fff2" : "rgba(255,255,255,0.15)",
            color: pendingUrl ? "#001414" : "rgba(255,255,255,0.5)",
            border: "none",
            padding: "0.5rem 1.5rem",
            borderRadius: 6,
            fontWeight: 700,
            cursor: pendingUrl ? "pointer" : "default",
          }}
        >
          {placing ? "ADDING…" : "ADD"}
        </button>
        <button
          onClick={onClose}
          style={{
            background: "transparent",
            color: "rgba(255,255,255,0.7)",
            border: "1px solid rgba(255,255,255,0.3)",
            padding: "0.5rem 1rem",
            borderRadius: 6,
            cursor: "pointer",
          }}
        >
          CANCEL
        </button>
      </div>

      {uploading && <div style={{ color: "#8fe3ff", fontSize: "0.8rem", marginTop: 8 }}>Uploading…</div>}
      {error && <div style={{ color: "#ff6b6b", fontSize: "0.8rem", marginTop: 8 }}>{error}</div>}
    </div>
  );
}
