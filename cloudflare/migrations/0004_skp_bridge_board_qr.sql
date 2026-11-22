-- Migration 0004: Web <-> SketchUp Floor Plan / Board Bridge + Permanent Board QR Registry

CREATE TABLE IF NOT EXISTS sketchup_queue (
    id TEXT PRIMARY KEY,
    team TEXT NOT NULL DEFAULT '',
    owner TEXT NOT NULL,
    owner_name TEXT NOT NULL DEFAULT '',
    target_type TEXT NOT NULL, -- 'plan' | 'board'
    item_id TEXT NOT NULL,
    project_id TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'pulled' | 'done'
    created_ms INTEGER NOT NULL DEFAULT 0,
    pulled_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_skp_queue_status ON sketchup_queue(status, created_ms DESC);
CREATE INDEX IF NOT EXISTS idx_skp_queue_item ON sketchup_queue(item_id, target_type);

CREATE TABLE IF NOT EXISTS board_qr (
    qr_id TEXT PRIMARY KEY,
    doc_id TEXT NOT NULL UNIQUE,
    project_id TEXT NOT NULL DEFAULT '',
    team TEXT NOT NULL DEFAULT '',
    owner TEXT NOT NULL,
    code TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    material TEXT NOT NULL DEFAULT 'MDF',
    thickness INTEGER NOT NULL DEFAULT 18,
    color TEXT NOT NULL DEFAULT '',
    location TEXT NOT NULL DEFAULT '',
    grain TEXT NOT NULL DEFAULT 'long',
    width_mm INTEGER NOT NULL DEFAULT 0,
    height_mm INTEGER NOT NULL DEFAULT 0,
    area_m2 REAL NOT NULL DEFAULT 0,
    outline_json TEXT NOT NULL DEFAULT '[]',
    market_status TEXT NOT NULL DEFAULT 'available',
    photo_data_url TEXT NOT NULL DEFAULT '',
    skp_r2_key TEXT NOT NULL DEFAULT '',
    skp_filename TEXT NOT NULL DEFAULT '',
    updated_ms INTEGER NOT NULL DEFAULT 0,
    updated_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_board_qr_team_ms ON board_qr(team, updated_ms DESC);
CREATE INDEX IF NOT EXISTS idx_board_qr_doc ON board_qr(doc_id);
