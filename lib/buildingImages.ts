/**
 * Permanent, visitor-placed images on SnowCrashCity building faces.
 * Append-only from a visitor's perspective - see app/api/city-images/[id]/route.ts
 * for the hidden admin-only removal path.
 */

import { getDbClient, initializeDatabase } from './db';

let initialized = false;

async function ensureInitialized() {
  if (!initialized) {
    await initializeDatabase();
    initialized = true;
  }
}

export interface BuildingImagePlacement {
  buildingId: string;
  face: number;
  u: number;
  v: number;
  width: number;
  height: number;
  imageUrl: string;
  sessionId?: string;
}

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

export async function insertBuildingImage(data: BuildingImagePlacement): Promise<BuildingImageRow | null> {
  try {
    await ensureInitialized();
    const db = getDbClient();
    const result = await db.execute({
      sql: `
        INSERT INTO city_building_images (building_id, face, u, v, width, height, image_url, session_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `,
      args: [data.buildingId, data.face, data.u, data.v, data.width, data.height, data.imageUrl, data.sessionId || null],
    });
    const id = Number(result.lastInsertRowid);
    return {
      id,
      buildingId: data.buildingId,
      face: data.face,
      u: data.u,
      v: data.v,
      width: data.width,
      height: data.height,
      imageUrl: data.imageUrl,
      createdAt: new Date().toISOString(),
    };
  } catch (error) {
    console.error('Failed to insert building image:', error);
    return null;
  }
}

export async function listBuildingImages(buildingId?: string): Promise<BuildingImageRow[]> {
  try {
    await ensureInitialized();
    const db = getDbClient();
    const result = buildingId
      ? await db.execute({
          sql: `SELECT id, building_id, face, u, v, width, height, image_url, created_at FROM city_building_images WHERE building_id = ? ORDER BY created_at ASC LIMIT 5000`,
          args: [buildingId],
        })
      : await db.execute(
          `SELECT id, building_id, face, u, v, width, height, image_url, created_at FROM city_building_images ORDER BY created_at ASC LIMIT 5000`
        );

    return result.rows.map((row) => ({
      id: Number(row.id),
      buildingId: String(row.building_id),
      face: Number(row.face),
      u: Number(row.u),
      v: Number(row.v),
      width: Number(row.width),
      height: Number(row.height),
      imageUrl: String(row.image_url),
      createdAt: String(row.created_at),
    }));
  } catch (error) {
    console.error('Failed to list building images:', error);
    return [];
  }
}

export async function listBuildingImagesForFace(buildingId: string, face: number): Promise<BuildingImageRow[]> {
  try {
    await ensureInitialized();
    const db = getDbClient();
    const result = await db.execute({
      sql: `SELECT id, building_id, face, u, v, width, height, image_url, created_at FROM city_building_images WHERE building_id = ? AND face = ? ORDER BY created_at ASC LIMIT 1000`,
      args: [buildingId, face],
    });
    return result.rows.map((row) => ({
      id: Number(row.id),
      buildingId: String(row.building_id),
      face: Number(row.face),
      u: Number(row.u),
      v: Number(row.v),
      width: Number(row.width),
      height: Number(row.height),
      imageUrl: String(row.image_url),
      createdAt: String(row.created_at),
    }));
  } catch (error) {
    console.error('Failed to list building images for face:', error);
    return [];
  }
}

export async function countRecentPlacementsBySession(sessionId: string, windowMs: number): Promise<number> {
  if (!sessionId) return 0;
  try {
    await ensureInitialized();
    const db = getDbClient();
    const result = await db.execute({
      sql: `SELECT COUNT(*) as cnt FROM city_building_images WHERE session_id = ? AND created_at > datetime('now', ?)`,
      args: [sessionId, `-${Math.round(windowMs / 1000)} seconds`],
    });
    return Number(result.rows[0]?.cnt ?? 0);
  } catch (error) {
    console.error('Failed to count recent placements:', error);
    return 0;
  }
}

export async function deleteBuildingImage(id: number): Promise<boolean> {
  try {
    await ensureInitialized();
    const db = getDbClient();
    const result = await db.execute({
      sql: `DELETE FROM city_building_images WHERE id = ?`,
      args: [id],
    });
    return result.rowsAffected > 0;
  } catch (error) {
    console.error('Failed to delete building image:', error);
    return false;
  }
}
