/**
 * Database client that works with both local SQLite and Turso
 *
 * - Local development: Uses file:./data/analytics.db
 * - Production (Turso): Uses TURSO_DATABASE_URL and TURSO_AUTH_TOKEN
 */

import { createClient, Client } from '@libsql/client';

let client: Client | null = null;

export function getDbClient(): Client {
  if (!client) {
    const tursoUrl = process.env.TURSO_DATABASE_URL;
    const tursoToken = process.env.TURSO_AUTH_TOKEN;

    if (tursoUrl && tursoToken) {
      // Production: Use Turso
      client = createClient({
        url: tursoUrl,
        authToken: tursoToken,
      });
      console.log('Connected to Turso database');
    } else {
      // Local development: Use local SQLite file
      client = createClient({
        url: 'file:./data/analytics.db',
      });
      console.log('Connected to local SQLite database');
    }
  }
  return client;
}

// Initialize database schema
export async function initializeDatabase(): Promise<void> {
  const db = getDbClient();

  // Create tables with individual execute calls (executeMultiple may not work with Turso)
  await db.execute(`
    CREATE TABLE IF NOT EXISTS page_views (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      path TEXT NOT NULL,
      referrer TEXT,
      visitor_hash TEXT,
      session_id TEXT,
      country TEXT,
      city TEXT,
      timezone TEXT,
      browser TEXT,
      browser_version TEXT,
      os TEXT,
      os_version TEXT,
      device TEXT,
      screen_width INTEGER,
      screen_height INTEGER,
      viewport_width INTEGER,
      viewport_height INTEGER,
      pixel_ratio REAL,
      connection_type TEXT,
      effective_type TEXT,
      page_load_time INTEGER,
      dom_ready_time INTEGER,
      language TEXT,
      languages TEXT,
      dark_mode INTEGER,
      is_return_visit INTEGER,
      is_entry_page INTEGER,
      is_exit_page INTEGER,
      utm_source TEXT,
      utm_medium TEXT,
      utm_campaign TEXT,
      utm_term TEXT,
      utm_content TEXT,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS engagement (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      page_view_id INTEGER,
      session_id TEXT,
      path TEXT,
      time_on_page INTEGER,
      engaged_time INTEGER,
      max_scroll_depth INTEGER,
      scroll_25 INTEGER DEFAULT 0,
      scroll_50 INTEGER DEFAULT 0,
      scroll_75 INTEGER DEFAULT 0,
      scroll_100 INTEGER DEFAULT 0,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS clicks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT,
      path TEXT,
      element_type TEXT,
      element_id TEXT,
      element_class TEXT,
      element_text TEXT,
      href TEXT,
      x INTEGER,
      y INTEGER,
      viewport_x INTEGER,
      viewport_y INTEGER,
      is_outbound INTEGER DEFAULT 0,
      is_download INTEGER DEFAULT 0,
      is_rage_click INTEGER DEFAULT 0,
      is_dead_click INTEGER DEFAULT 0,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      category TEXT,
      path TEXT,
      data TEXT,
      session_id TEXT,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS errors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT,
      path TEXT,
      error_type TEXT,
      message TEXT,
      stack TEXT,
      filename TEXT,
      line_number INTEGER,
      column_number INTEGER,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS sp500_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      target_price REAL,
      is_active INTEGER DEFAULT 1,
      last_notified_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      unsubscribed_at DATETIME
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS city_building_images (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      building_id TEXT NOT NULL,
      face INTEGER NOT NULL DEFAULT 1,
      u REAL NOT NULL,
      v REAL NOT NULL,
      width REAL NOT NULL,
      height REAL NOT NULL,
      image_url TEXT NOT NULL,
      session_id TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS street_3d_objects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slot_index INTEGER NOT NULL,
      model_url TEXT NOT NULL,
      name TEXT,
      session_id TEXT,
      ip_hash TEXT,
      daily_count INTEGER NOT NULL DEFAULT 0,
      daily_count_date TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS street_gate_choices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pill TEXT NOT NULL,
      session_id TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS street_building_visits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      building_id TEXT NOT NULL,
      title TEXT,
      session_id TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS embed_page_views (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      path TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS humanness_signals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      has_mouse_movement INTEGER DEFAULT 0,
      has_scroll INTEGER DEFAULT 0,
      has_click INTEGER DEFAULT 0,
      has_touch INTEGER DEFAULT 0,
      has_keyboard INTEGER DEFAULT 0,
      webgl_renderer TEXT,
      is_webgl_suspicious INTEGER DEFAULT 0,
      navigator_webdriver INTEGER DEFAULT 0,
      plugin_count INTEGER,
      screen_consistency INTEGER DEFAULT 1,
      time_to_first_interaction INTEGER,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Add Sec-Fetch columns to page_views (idempotent)
  for (const col of ['sec_fetch_site TEXT', 'sec_fetch_mode TEXT', 'sec_fetch_dest TEXT']) {
    try {
      await db.execute(`ALTER TABLE page_views ADD COLUMN ${col}`);
    } catch {
      // Column already exists
    }
  }

  // Add face column to city_building_images (idempotent - table may predate the 3-face-per-building support)
  try {
    await db.execute(`ALTER TABLE city_building_images ADD COLUMN face INTEGER NOT NULL DEFAULT 1`);
  } catch {
    // Column already exists
  }

  // Add one-podium-per-IP columns to street_3d_objects (idempotent - table may predate the identity/daily-cap redesign)
  for (const col of [
    'ip_hash TEXT',
    'daily_count INTEGER NOT NULL DEFAULT 0',
    'daily_count_date TEXT',
  ]) {
    try {
      await db.execute(`ALTER TABLE street_3d_objects ADD COLUMN ${col}`);
    } catch {
      // Column already exists
    }
  }

  // Create indexes
  await db.execute('CREATE INDEX IF NOT EXISTS idx_page_views_path ON page_views(path)');
  await db.execute('CREATE INDEX IF NOT EXISTS idx_page_views_timestamp ON page_views(timestamp)');
  await db.execute('CREATE INDEX IF NOT EXISTS idx_page_views_visitor ON page_views(visitor_hash)');
  await db.execute('CREATE INDEX IF NOT EXISTS idx_page_views_session ON page_views(session_id)');
  await db.execute('CREATE INDEX IF NOT EXISTS idx_engagement_session ON engagement(session_id)');
  await db.execute('CREATE INDEX IF NOT EXISTS idx_clicks_session ON clicks(session_id)');
  await db.execute('CREATE INDEX IF NOT EXISTS idx_events_name ON events(name)');
  await db.execute('CREATE INDEX IF NOT EXISTS idx_sp500_subs_email ON sp500_subscriptions(email)');
  await db.execute('CREATE INDEX IF NOT EXISTS idx_humanness_session ON humanness_signals(session_id)');
  await db.execute('CREATE INDEX IF NOT EXISTS idx_city_building_images_building ON city_building_images(building_id)');
  await db.execute('CREATE INDEX IF NOT EXISTS idx_city_building_images_created ON city_building_images(created_at)');
  await db.execute('CREATE INDEX IF NOT EXISTS idx_street_3d_objects_slot ON street_3d_objects(slot_index)');
  // Partial (nullable-safe) unique index: enforces one podium per IP hash at
  // the DB level, without colliding on legacy rows uploaded before this
  // column existed (those have ip_hash = NULL, and SQLite unique indexes
  // allow multiple NULLs).
  await db.execute('CREATE UNIQUE INDEX IF NOT EXISTS idx_street_3d_objects_ip_hash ON street_3d_objects(ip_hash) WHERE ip_hash IS NOT NULL');
  await db.execute('CREATE INDEX IF NOT EXISTS idx_embed_page_views_path ON embed_page_views(path)');
  await db.execute('CREATE INDEX IF NOT EXISTS idx_street_gate_choices_created ON street_gate_choices(created_at)');
  await db.execute('CREATE INDEX IF NOT EXISTS idx_street_building_visits_building ON street_building_visits(building_id)');
  await db.execute('CREATE INDEX IF NOT EXISTS idx_street_building_visits_created ON street_building_visits(created_at)');
}

// Export for direct access
export type { Client };
