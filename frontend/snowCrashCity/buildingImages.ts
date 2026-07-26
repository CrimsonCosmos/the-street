export interface BuildingImageRow {
  id: number;
  buildingId: string;
  face: number;
  u: number;
  v: number;
  width: number;
  height: number;
  imageUrl: string;
  createdAt: string;
}

export async function fetchBuildingImages(buildingId?: string): Promise<BuildingImageRow[]> {
  try {
    const qs = buildingId ? `?buildingId=${encodeURIComponent(buildingId)}` : "";
    const res = await fetch(`/api/city-images${qs}`);
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.images) ? data.images : [];
  } catch {
    return [];
  }
}

export async function uploadCityImage(file: File | Blob): Promise<string | null> {
  try {
    const form = new FormData();
    form.append("file", file);
    const res = await fetch("/api/city-images/upload", { method: "POST", body: form });
    if (!res.ok) return null;
    const data = await res.json();
    return typeof data.url === "string" ? data.url : null;
  } catch {
    return null;
  }
}

export interface PlaceImagePayload {
  buildingId: string;
  face: number;
  u: number;
  v: number;
  width: number;
  height: number;
  imageUrl: string;
  sessionId: string;
}

export async function placeCityImage(payload: PlaceImagePayload): Promise<BuildingImageRow | null> {
  try {
    const res = await fetch("/api/city-images", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data.image ?? null;
  } catch {
    return null;
  }
}
