/**
 * Minimal, separate tracking for pages viewed embedded (via iframe) on /street-demo.
 * Deliberately not part of page_views - keeps the main analytics dashboard's
 * numbers (and its ~40 hardcoded queries in lib/analytics-turso.ts) untouched.
 */

import { getDbClient, initializeDatabase } from './db';

let initialized = false;

async function ensureInitialized() {
  if (!initialized) {
    await initializeDatabase();
    initialized = true;
  }
}

export async function trackEmbedView(path: string): Promise<void> {
  try {
    await ensureInitialized();
    const db = getDbClient();
    await db.execute({
      sql: `INSERT INTO embed_page_views (path) VALUES (?)`,
      args: [path],
    });
  } catch (error) {
    console.error('Failed to track embed view:', error);
  }
}
