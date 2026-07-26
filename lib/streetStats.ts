/**
 * Analytics specific to the red/blue pill gate and THE STREET, separate from
 * the main page_views pipeline in lib/analytics-turso.ts - same rationale as
 * lib/embedAnalytics.ts: keep it out of the ~40 hardcoded dashboard queries.
 */

import { getDbClient, initializeDatabase } from './db';

let initialized = false;

async function ensureInitialized() {
  if (!initialized) {
    await initializeDatabase();
    initialized = true;
  }
}

export type Pill = 'red' | 'blue';

export async function trackGateChoice(pill: Pill, sessionId?: string): Promise<void> {
  try {
    await ensureInitialized();
    const db = getDbClient();
    await db.execute({
      sql: `INSERT INTO street_gate_choices (pill, session_id) VALUES (?, ?)`,
      args: [pill, sessionId || null],
    });
  } catch (error) {
    console.error('Failed to track gate choice:', error);
  }
}

export async function trackBuildingVisit(buildingId: string, title: string | undefined, sessionId?: string): Promise<void> {
  try {
    await ensureInitialized();
    const db = getDbClient();
    await db.execute({
      sql: `INSERT INTO street_building_visits (building_id, title, session_id) VALUES (?, ?, ?)`,
      args: [buildingId, title || null, sessionId || null],
    });
  } catch (error) {
    console.error('Failed to track building visit:', error);
  }
}

export interface GateFunnel {
  red: number;
  blue: number;
}

export async function getGateFunnel(): Promise<GateFunnel> {
  try {
    await ensureInitialized();
    const db = getDbClient();
    const result = await db.execute(`SELECT pill, COUNT(*) as cnt FROM street_gate_choices GROUP BY pill`);
    const funnel: GateFunnel = { red: 0, blue: 0 };
    for (const row of result.rows) {
      if (row.pill === 'red') funnel.red = Number(row.cnt);
      if (row.pill === 'blue') funnel.blue = Number(row.cnt);
    }
    return funnel;
  } catch (error) {
    console.error('Failed to get gate funnel:', error);
    return { red: 0, blue: 0 };
  }
}

export interface BuildingVisitCount {
  title: string;
  count: number;
}

export async function getTopVisitedBuildings(limit = 10): Promise<BuildingVisitCount[]> {
  try {
    await ensureInitialized();
    const db = getDbClient();
    const result = await db.execute({
      sql: `SELECT COALESCE(title, building_id) as title, COUNT(*) as cnt FROM street_building_visits GROUP BY building_id ORDER BY cnt DESC LIMIT ?`,
      args: [limit],
    });
    return result.rows.map((row) => ({ title: String(row.title), count: Number(row.cnt) }));
  } catch (error) {
    console.error('Failed to get top visited buildings:', error);
    return [];
  }
}
