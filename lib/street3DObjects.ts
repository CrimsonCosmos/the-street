/**
 * Visitor-uploaded 3D objects (.glb) placed on pedestals in the plaza off the
 * end of THE STREET. One podium per unique IP address (hashed, not stored
 * raw): the first upload from an IP claims a pedestal, later uploads from
 * the same IP replace the model on that same pedestal instead of adding a
 * new one, capped at DAILY_UPLOAD_LIMIT replacements per UTC day. See
 * app/api/street-objects/[id]/route.ts for the hidden admin-only removal path.
 */

import crypto from 'crypto';
import { getDbClient, initializeDatabase } from './db';

let initialized = false;

async function ensureInitialized() {
  if (!initialized) {
    await initializeDatabase();
    initialized = true;
  }
}

export interface Street3DObjectRow {
  id: number;
  slotIndex: number;
  modelUrl: string;
  name: string | null;
  createdAt: string;
}

export const DAILY_UPLOAD_LIMIT = 10;

// Salted so the hash can't be reversed back to raw IPs via a rainbow table
// (unsalted SHA-256 of an IPv4 address is trivially brute-forceable - there
// are only ~4 billion of them). Falls back to a fixed dev-only value, same
// convention as CTF_SEED_SECRET's 'dev-seed-secret' fallback.
function hashIp(ip: string): string {
  const salt = process.env.STREET_OBJECT_IP_SALT || 'dev-ip-salt';
  return crypto.createHash('sha256').update(`${salt}|${ip}`).digest('hex');
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10); // YYYY-MM-DD
}

export interface UpsertResult {
  row: Street3DObjectRow | null;
  limited: boolean;
  /** The blob URL this upload replaced, if any - caller is responsible for deleting it from storage. */
  previousModelUrl: string | null;
}

/**
 * Looks up (or creates) this IP's podium and either places its first object
 * or replaces the existing one, subject to the daily cap. The cap check is
 * done as a single atomic UPDATE (WHERE daily_count_date != today OR
 * daily_count < limit) rather than read-then-write, so two near-simultaneous
 * requests from the same IP can't both slip through.
 */
export async function upsertStreet3DObjectForIp(data: { ip: string; modelUrl: string; name?: string }): Promise<UpsertResult> {
  try {
    await ensureInitialized();
    const db = getDbClient();
    const ipHash = hashIp(data.ip);
    const today = todayUtc();

    const existing = await db.execute({
      sql: `SELECT id, slot_index, model_url, daily_count, daily_count_date FROM street_3d_objects WHERE ip_hash = ?`,
      args: [ipHash],
    });

    if (existing.rows.length === 0) {
      const nextSlot = await db.execute(`SELECT COALESCE(MAX(slot_index), -1) + 1 as nextSlot FROM street_3d_objects`);
      const slotIndex = Number(nextSlot.rows[0]?.nextSlot ?? 0);
      const result = await db.execute({
        sql: `INSERT INTO street_3d_objects (slot_index, model_url, name, ip_hash, daily_count, daily_count_date) VALUES (?, ?, ?, ?, 1, ?)`,
        args: [slotIndex, data.modelUrl, data.name || null, ipHash, today],
      });
      return {
        row: { id: Number(result.lastInsertRowid), slotIndex, modelUrl: data.modelUrl, name: data.name || null, createdAt: new Date().toISOString() },
        limited: false,
        previousModelUrl: null,
      };
    }

    const row = existing.rows[0];
    const update = await db.execute({
      sql: `UPDATE street_3d_objects
            SET model_url = ?, name = ?,
                daily_count = CASE WHEN daily_count_date = ? THEN daily_count + 1 ELSE 1 END,
                daily_count_date = ?
            WHERE ip_hash = ? AND (daily_count_date != ? OR daily_count < ?)`,
      args: [data.modelUrl, data.name || null, today, today, ipHash, today, DAILY_UPLOAD_LIMIT],
    });

    if (update.rowsAffected === 0) {
      return { row: null, limited: true, previousModelUrl: null };
    }

    return {
      row: { id: Number(row.id), slotIndex: Number(row.slot_index), modelUrl: data.modelUrl, name: data.name || null, createdAt: new Date().toISOString() },
      limited: false,
      previousModelUrl: String(row.model_url),
    };
  } catch (error) {
    console.error('Failed to upsert street 3D object:', error);
    return { row: null, limited: false, previousModelUrl: null };
  }
}

/** Best-effort pre-check so the upload endpoint can reject before spending bandwidth on a file that would just hit the cap at placement time. */
export async function getRemainingUploadsForIp(ip: string): Promise<number> {
  try {
    await ensureInitialized();
    const db = getDbClient();
    const result = await db.execute({
      sql: `SELECT daily_count, daily_count_date FROM street_3d_objects WHERE ip_hash = ?`,
      args: [hashIp(ip)],
    });
    if (result.rows.length === 0) return DAILY_UPLOAD_LIMIT;
    const row = result.rows[0];
    const usedToday = String(row.daily_count_date) === todayUtc() ? Number(row.daily_count) : 0;
    return Math.max(0, DAILY_UPLOAD_LIMIT - usedToday);
  } catch (error) {
    console.error('Failed to check upload allowance:', error);
    return DAILY_UPLOAD_LIMIT;
  }
}

export async function listStreet3DObjects(): Promise<Street3DObjectRow[]> {
  try {
    await ensureInitialized();
    const db = getDbClient();
    const result = await db.execute(
      `SELECT id, slot_index, model_url, name, created_at FROM street_3d_objects ORDER BY slot_index ASC LIMIT 2000`
    );
    return result.rows.map((row) => ({
      id: Number(row.id),
      slotIndex: Number(row.slot_index),
      modelUrl: String(row.model_url),
      name: row.name != null ? String(row.name) : null,
      createdAt: String(row.created_at),
    }));
  } catch (error) {
    console.error('Failed to list street 3D objects:', error);
    return [];
  }
}

export async function deleteStreet3DObject(id: number): Promise<boolean> {
  try {
    await ensureInitialized();
    const db = getDbClient();
    const result = await db.execute({ sql: `DELETE FROM street_3d_objects WHERE id = ?`, args: [id] });
    return result.rowsAffected > 0;
  } catch (error) {
    console.error('Failed to delete street 3D object:', error);
    return false;
  }
}
