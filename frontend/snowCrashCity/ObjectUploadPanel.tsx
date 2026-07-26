"use client";
import { useState } from "react";
import type { Street3DObjectRow } from "@/lib/street3DObjects";

interface ObjectUploadPanelProps {
  sessionId: string;
  onClose: () => void;
  onPlaced: (row: Street3DObjectRow) => void;
}

export default function ObjectUploadPanel({ sessionId, onClose, onPlaced }: ObjectUploadPanelProps) {
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async () => {
    if (!file || uploading) return;
    setUploading(true);
    setError(null);
    try {
      const uploadRes = await fetch("/api/street-objects/upload", { method: "POST", body: (() => {
        const fd = new FormData();
        fd.append("file", file);
        return fd;
      })() });
      const uploadData = await uploadRes.json();
      if (!uploadRes.ok) {
        setError(uploadData.error || "Upload failed - try a smaller file (max 25MB).");
        setUploading(false);
        return;
      }

      let placeBody: Record<string, string>;
      if (uploadData.mode === "presigned") {
        // AWS path: the file never touched our server - POST it straight to
        // S3 using the presigned form, then tell the place endpoint which
        // key to attach. "file" must be the last field in the form for S3's
        // POST policy evaluation to work.
        const s3Form = new FormData();
        for (const [k, v] of Object.entries(uploadData.fields as Record<string, string>)) s3Form.append(k, v);
        s3Form.append("file", file);
        const s3Res = await fetch(uploadData.url, { method: "POST", body: s3Form });
        if (!s3Res.ok) {
          setError("Upload to storage failed - try again.");
          setUploading(false);
          return;
        }
        placeBody = { key: uploadData.key, name: name || file.name };
      } else {
        placeBody = { modelUrl: uploadData.url, name: name || file.name, sessionId };
      }

      const placeRes = await fetch("/api/street-objects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(placeBody),
      });
      const placeData = await placeRes.json();
      setUploading(false);
      if (!placeRes.ok || !placeData.object) {
        setError(placeData.error || "Could not place object - try again.");
        return;
      }
      onPlaced(placeData.object);
      onClose();
    } catch {
      setUploading(false);
      setError("Something went wrong - try again.");
    }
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
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div style={{ color: "#8fe3ff", fontFamily: "monospace", fontSize: "0.8rem", marginBottom: 16, letterSpacing: "0.05em", textAlign: "center" }}>
        ADD A 3D OBJECT TO THE PLAZA — .glb only, one pedestal per visitor.
        Uploading again replaces your object on the same pedestal.
      </div>

      <div
        style={{
          width: "min(90vw, 420px)",
          background: "#0a0620",
          border: "1px solid rgba(0,255,242,0.35)",
          borderRadius: 8,
          padding: "1.5rem",
          display: "flex",
          flexDirection: "column",
          gap: 12,
        }}
      >
        <label
          style={{
            background: "rgba(0,255,242,0.12)",
            border: "1px solid rgba(0,255,242,0.4)",
            color: "#fff",
            padding: "0.6rem 1rem",
            borderRadius: 6,
            cursor: "pointer",
            fontSize: "0.85rem",
            textAlign: "center",
          }}
        >
          {file ? file.name : "Choose .glb file"}
          <input
            type="file"
            accept=".glb"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              setFile(f || null);
              setError(null);
            }}
          />
        </label>

        <input
          type="text"
          placeholder="Name (optional)"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={80}
          style={{
            background: "rgba(255,255,255,0.06)",
            border: "1px solid rgba(255,255,255,0.2)",
            color: "#fff",
            padding: "0.5rem 0.75rem",
            borderRadius: 6,
            fontSize: "0.85rem",
          }}
        />

        <div style={{ display: "flex", gap: 12, justifyContent: "center", marginTop: 8 }}>
          <button
            onClick={handleSubmit}
            disabled={!file || uploading}
            style={{
              background: file ? "#00fff2" : "rgba(255,255,255,0.15)",
              color: file ? "#001414" : "rgba(255,255,255,0.5)",
              border: "none",
              padding: "0.5rem 1.5rem",
              borderRadius: 6,
              fontWeight: 700,
              cursor: file ? "pointer" : "default",
            }}
          >
            {uploading ? "ADDING…" : "ADD"}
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

        {error && <div style={{ color: "#ff6b6b", fontSize: "0.8rem", textAlign: "center" }}>{error}</div>}
      </div>
    </div>
  );
}
