// Cau noi 2 chieu Web (do.mkg.vn) <-> SketchUp cho Mat bang & Kho van + Ma QR vinh vien.
import QRCore from 'qrcode/lib/core/qrcode.js';
import {
    putMediaObject,
    getMediaObject,
    deleteMediaObject,
    storeJsonWithOffload,
    loadJsonWithOffload,
} from './storage.js';

const ensuredDbs = new WeakSet();

const BRIDGE_DDL = [
    `CREATE TABLE IF NOT EXISTS sketchup_queue (
        id TEXT PRIMARY KEY,
        team TEXT NOT NULL DEFAULT '',
        owner TEXT NOT NULL,
        owner_name TEXT NOT NULL DEFAULT '',
        target_type TEXT NOT NULL,
        item_id TEXT NOT NULL,
        project_id TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        created_ms INTEGER NOT NULL DEFAULT 0,
        pulled_ms INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE INDEX IF NOT EXISTS idx_skp_queue_status ON sketchup_queue(status, created_ms DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_skp_queue_item ON sketchup_queue(item_id, target_type)`,
    `CREATE TABLE IF NOT EXISTS board_qr (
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
        description TEXT NOT NULL DEFAULT '',
        updated_ms INTEGER NOT NULL DEFAULT 0,
        updated_by TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_board_qr_team_ms ON board_qr(team, updated_ms DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_board_qr_doc ON board_qr(doc_id)`,
];

export async function ensureBridgeTables(db) {
    if (!db || ensuredDbs.has(db)) return;
    for (const sql of BRIDGE_DDL) {
        await db.prepare(sql).run();
    }
    try {
        const cols = (await db.prepare('PRAGMA table_info("board_qr")').all()).results || [];
        if (!cols.some(c => c.name === 'description')) {
            await db.prepare("ALTER TABLE board_qr ADD COLUMN description TEXT NOT NULL DEFAULT ''").run();
        }
    } catch { /* ignore */ }
    ensuredDbs.add(db);
}

export function buildQrSvg(text, { margin = 1 } = {}) {
    const qr = QRCore.create(String(text || 'https://do.mkg.vn'), { errorCorrectionLevel: 'M' });
    const sz = qr.modules.size;
    const data = qr.modules.data;
    const full = sz + margin * 2;
    let d = '';
    for (let y = 0; y < sz; y++) {
        for (let x = 0; x < sz; x++) {
            if (data[y * sz + x]) {
                d += `M${x + margin},${y + margin}h1v1h-1z`;
            }
        }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges"><rect width="${full}" height="${full}" fill="#ffffff"/><path d="${d}" fill="#0f172a"/></svg>`;
}

function randomQrId(len = 12) {
    const alpha = 'abcdefghjkmnpqrstuvwxyz23456789';
    const bytes = new Uint8Array(len);
    crypto.getRandomValues(bytes);
    let out = 'b';
    for (let i = 1; i < len; i++) {
        out += alpha[bytes[i] % alpha.length];
    }
    return out;
}

function decodeBase64Bytes(input) {
    const clean = String(input || '').replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
    if (!clean) return new Uint8Array(0);
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

function asciiSlug(v, fallback = 'board') {
    const clean = String(v || '')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd').replace(/Đ/g, 'D')
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64);
    return clean || fallback;
}

function codePart(v, fallback = 'NA') {
    return String(v || '')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd').replace(/Đ/g, 'D')
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '')
        .slice(0, 12) || fallback;
}

function normalizeOutline(rawOutline, fallbackW = 1220, fallbackH = 2440) {
    const pts = Array.isArray(rawOutline)
        ? rawOutline
            .map(p => ({ x: Math.round(Number(p?.x) || 0), y: Math.round(Number(p?.y) || 0) }))
            .filter(p => Number.isFinite(p.x) && Number.isFinite(p.y))
        : [];
    if (pts.length >= 3) return pts;
    const w = Math.max(50, Math.round(Number(fallbackW) || 1220));
    const h = Math.max(50, Math.round(Number(fallbackH) || 2440));
    return [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
}

function computeOutlineMetrics(pts) {
    const xs = pts.map(p => p.x);
    const ys = pts.map(p => p.y);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    const widthMm = Math.max(0, Math.round(Math.max(...xs) - minX));
    const heightMm = Math.max(0, Math.round(Math.max(...ys) - minY));
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        sum += a.x * b.y - b.x * a.y;
    }
    const areaM2 = Math.round((Math.abs(sum) / 2 / 1e6) * 1000) / 1000;
    return { widthMm, heightMm, areaM2 };
}

function buildPublicBoardQrPayload(row, origin, { includeSvg = true } = {}) {
    let outline = [];
    try { outline = JSON.parse(row.outline_json || '[]'); } catch { outline = []; }
    const qrUrl = `${origin}/?qr=${encodeURIComponent(row.qr_id)}`;
    return {
        qr_id: row.qr_id,
        doc_id: row.doc_id,
        code: row.code || row.qr_id.toUpperCase(),
        title: row.title || row.code || 'Tấm ván',
        material: row.material || 'MDF',
        thickness: Number(row.thickness || 18),
        color: row.color || '',
        location: row.location || '',
        grain: row.grain === 'cross' ? 'cross' : 'long',
        width_mm: Number(row.width_mm || 0),
        height_mm: Number(row.height_mm || 0),
        area_m2: Number(row.area_m2 || 0),
        outline,
        market_status: row.market_status || 'available',
        photo_data_url: row.photo_data_url || '',
        has_skp: !!row.skp_r2_key,
        skp_filename: row.skp_filename || `${asciiSlug(row.code || row.qr_id)}.skp`,
        description: row.description || '',
        qr_url: qrUrl,
        qr_svg: includeSvg ? buildQrSvg(qrUrl) : '',
        updated_ms: Number(row.updated_ms || 0),
        updated_by: row.updated_by || '',
    };
}

async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (cursor < items.length) {
            const idx = cursor++;
            out[idx] = await fn(items[idx], idx);
        }
    });
    await Promise.all(workers);
    return out;
}

async function resolvePrimaryTeamId(db, auth) {
    const mine = (await db.prepare(
        `SELECT t.id, t.slug FROM team_members tm JOIN teams t ON t.id = tm.team_id WHERE tm.user_id = ?`
    ).bind(auth.id).all()).results || [];
    if (mine.length) {
        return mine.find(t => t.slug === 'mkg')?.id || mine[0].id;
    }
    if (auth.su) {
        const mkg = await db.prepare("SELECT id FROM teams WHERE slug = 'mkg' LIMIT 1").first();
        if (mkg?.id) return mkg.id;
        const first = await db.prepare('SELECT id FROM teams LIMIT 1').first();
        if (first?.id) return first.id;
    }
    return '';
}

async function listAccessibleSurveyRows(env, auth, { kind = '', teamIds = null, light = false } = {}) {
    const cols = light
        ? 'id, owner, owner_name, item_id, kind, project_id, name, scope, team, updated_ms, data_json, data_r2_key'
        : '*';
    let sql = `SELECT ${cols} FROM survey_items WHERE deleted = 0`;
    const params = [];
    if (kind) {
        sql += ' AND kind = ?';
        params.push(kind);
    }
    sql += ' ORDER BY updated_ms DESC LIMIT 500';
    const rows = (await env.DB.prepare(sql).bind(...params).all()).results || [];
    if (auth.su) return rows;
    const tSet = teamIds || await getTeamIdsCached(env.DB, auth.id);
    return rows.filter(r => r.owner === auth.id || (r.scope === 'team' && r.team && tSet.has(r.team)));
}

async function getTeamIdsCached(db, userId) {
    const res = await db.prepare('SELECT team_id FROM team_members WHERE user_id = ?').bind(userId).all();
    return new Set((res.results || []).map(r => r.team_id));
}

async function ensureBoardInventoryProject(env, auth, teamId, nowMs, helpers) {
    const projects = await listAccessibleSurveyRows(env, auth, { kind: 'project', light: true });
    for (const p of projects) {
        const data = await loadJsonWithOffload(env, p.data_json, p.data_r2_key);
        const low = String(p.name || '').trim().toLowerCase();
        if (data?.boardInventory || low === 'kho ván tồn' || low === 'kho ván') {
            return { row: p, data, item_id: p.item_id };
        }
    }
    const projId = `p_khovan_${helpers.genId15().slice(0, 8)}`;
    const ts = helpers.nowIso();
    const ownerName = auth.user?.name || auth.user?.username || auth.user?.email || 'MKG';
    const projData = {
        id: projId,
        name: 'Kho ván tồn',
        boardInventory: true,
        ownerId: auth.id,
        ownerName,
        scope: teamId ? 'team' : 'private',
        teamId: teamId || null,
        createdAt: nowMs,
        updatedAt: nowMs,
    };
    const { jsonText, r2Key } = await storeJsonWithOffload(env, 'survey_items', projId, projData);
    const id = helpers.genId15();
    await env.DB.prepare(
        `INSERT INTO survey_items (
            id, owner, owner_name, item_id, kind, project_id, name, scope, team,
            updated_ms, deleted, rev, schema_v, photo, photo_r2_key, photo_hash,
            data_json, data_r2_key, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'project', ?, 'Kho ván tồn', ?, ?, ?, 0, 1, 3, '', '', '', ?, ?, ?, ?)`
    ).bind(
        id, auth.id, ownerName, projId, projId,
        teamId ? 'team' : 'private', teamId || '',
        nowMs, jsonText, r2Key, ts, ts,
    ).run();
    return { item_id: projId, data: projData };
}

async function findAccessibleItem(env, auth, itemId, helpers) {
    const rows = (await env.DB.prepare('SELECT * FROM survey_items WHERE item_id = ? AND deleted = 0 ORDER BY updated_ms DESC')
        .bind(itemId).all()).results || [];
    for (const r of rows) {
        if (await helpers.canAccessSurveyRow(env.DB, auth, r)) return r;
    }
    return null;
}

async function resolveCatalogForFurniture(env, furnitureList) {
    const usedKinds = new Set((Array.isArray(furnitureList) ? furnitureList : []).map(f => f?.kind).filter(Boolean));
    if (!usedKinds.size) return {};
    const catRows = (await env.DB.prepare('SELECT * FROM furniture_catalog').all()).results || [];
    const out = {};
    for (const row of catRows) {
        const payload = await loadJsonWithOffload(env, row.payload_json, row.payload_r2_key);
        if (!payload || typeof payload !== 'object') continue;
        const glbAssets = payload.glbAssets && typeof payload.glbAssets === 'object' ? payload.glbAssets : {};
        for (const it of (payload.customItems || [])) {
            if (!it?.key || !usedKinds.has(it.key)) continue;
            out[it.key] = {
                key: it.key,
                name: it.name || it.key,
                w: Number(it.w) || 800,
                d: Number(it.d) || 600,
                h: Number(it.h) || 800,
                z: Number(it.z) || 0,
                mount: it.mount || 'floor',
                sym: it.sym || 'cab',
                modelFormat: it.modelFormat || '',
                glbData: typeof glbAssets[it.key] === 'string' ? glbAssets[it.key] : '',
            };
        }
        for (const k of usedKinds) {
            if (!out[k] && payload.overrides?.[k]) {
                const ov = payload.overrides[k];
                out[k] = {
                    key: k,
                    name: ov.name || k,
                    w: Number(ov.w) || 800,
                    d: Number(ov.d) || 600,
                    h: Number(ov.h) || 800,
                    z: Number(ov.z) || 0,
                    mount: ov.mount || 'floor',
                    sym: ov.sym || 'cab',
                    modelFormat: ov.modelFormat || '',
                    glbData: typeof glbAssets[k] === 'string' ? glbAssets[k] : '',
                };
            }
        }
    }
    return out;
}

async function upsertBoardQrAndDoc(env, auth, raw, { origin, teamId, projectId, nowMs, helpers }) {
    const requestedDocId = String(raw.item_id || raw.doc_id || raw.id || '').trim();
    const requestedQrId = String(raw.qr_id || raw.qrId || '').trim();

    let existingQr = null;
    if (requestedQrId) {
        existingQr = await env.DB.prepare('SELECT * FROM board_qr WHERE qr_id = ?').bind(requestedQrId).first();
    }
    if (!existingQr && requestedDocId) {
        existingQr = await env.DB.prepare('SELECT * FROM board_qr WHERE doc_id = ?').bind(requestedDocId).first();
    }

    let existingSurvey = null;
    const lookupDocId = existingQr?.doc_id || requestedDocId;
    if (lookupDocId) {
        existingSurvey = await findAccessibleItem(env, auth, lookupDocId, helpers);
    }

    if (existingQr && !existingSurvey) {
        const tmIds = auth.su ? null : await getTeamIdsCached(env.DB, auth.id);
        const allowed = auth.su || existingQr.owner === auth.id || (existingQr.team && tmIds?.has(existingQr.team));
        if (!allowed) throw Object.assign(new Error('Không có quyền cập nhật tấm ván này'), { status: 403 });
    }

    const existingData = existingSurvey
        ? (await loadJsonWithOffload(env, existingSurvey.data_json, existingSurvey.data_r2_key)) || {}
        : {};
    const existingBoard = existingData.board || {};

    const docId = existingQr?.doc_id || existingSurvey?.item_id || requestedDocId || `d_brd_${helpers.genId15().slice(0, 8)}`;
    const qrId = existingQr?.qr_id || existingBoard.qrId || requestedQrId || randomQrId(12);

    const outline = normalizeOutline(
        raw.outline ?? raw.board?.outline ?? existingBoard.outline,
        raw.width_mm ?? raw.w,
        raw.height_mm ?? raw.h,
    );
    const { widthMm, heightMm, areaM2 } = computeOutlineMetrics(outline);
    const material = String(raw.material ?? raw.board?.material ?? existingBoard.material ?? existingQr?.material ?? 'MDF').trim() || 'MDF';
    const thickness = Math.max(1, Math.round(Number(raw.thickness ?? raw.board?.thickness ?? existingBoard.thickness ?? existingQr?.thickness ?? 18) || 18));
    const color = String(raw.color ?? raw.board?.color ?? existingBoard.color ?? existingQr?.color ?? '').trim();
    const location = String(raw.location ?? raw.board?.location ?? existingBoard.location ?? existingQr?.location ?? 'A1').trim() || 'A1';
    const grainRaw = raw.grain ?? raw.board?.grain ?? existingBoard.grain ?? existingQr?.grain ?? 'long';
    const grain = grainRaw === 'cross' ? 'cross' : 'long';

    let code = String(raw.code ?? raw.board?.code ?? existingBoard.code ?? existingQr?.code ?? '').trim();
    if (!code) {
        code = `${codePart(material, 'MDF')}${thickness}-${codePart(color, 'MAU')}-${widthMm}X${heightMm}-${codePart(location, 'KHO')}`;
    }
    const title = String(raw.title ?? raw.name ?? existingData.name ?? existingQr?.title ?? code).trim() || code;
    const marketStatus = String(
        raw.market_status ?? raw.board?.market?.status ?? existingBoard.market?.status ?? existingQr?.market_status ?? 'available'
    ).trim() || 'available';
    const description = String(
        raw.description ?? raw.note ?? raw.board?.description ?? existingBoard.description ?? existingQr?.description ?? ''
    ).trim().slice(0, 400);

    const photoRaw = raw.photo_data_url ?? raw.photoThumb ?? raw.board?.photoThumb ?? raw.board?.market?.photoThumb ?? existingBoard.photoThumb ?? existingQr?.photo_data_url ?? '';
    const photoDataUrl = typeof photoRaw === 'string' && photoRaw.length <= 160_000 ? photoRaw : (existingQr?.photo_data_url || '');

    let skpR2Key = existingQr?.skp_r2_key || existingBoard.skpR2Key || '';
    let skpFilename = String(raw.skp_filename || raw.skpFileName || existingQr?.skp_filename || `${asciiSlug(code)}.skp`).trim();
    const skpBase64 = typeof raw.skpBase64 === 'string' ? raw.skpBase64 : '';
    if (skpBase64) {
        const bytes = decodeBase64Bytes(skpBase64);
        if (bytes.byteLength > 0) {
            const targetKey = `skp/boards/${qrId}.skp`;
            skpR2Key = await putMediaObject(env, targetKey, bytes, 'application/octet-stream');
        }
    }

    const updatedBy = auth.user?.name || auth.user?.username || auth.user?.email || 'MKG';
    const ts = helpers.nowIso();
    const effProjectId = existingSurvey?.project_id || existingQr?.project_id || projectId;
    const effTeam = existingSurvey?.team || existingQr?.team || teamId;

    const mergedMarket = existingBoard.market
        ? { ...existingBoard.market, code, status: marketStatus }
        : (raw.board?.market || null);

    const boardDoc = {
        ...existingData,
        id: docId,
        projectId: effProjectId,
        type: 'board',
        name: title,
        board: {
            ...existingBoard,
            ...(raw.board && typeof raw.board === 'object' ? raw.board : {}),
            code,
            material,
            thickness,
            color,
            location,
            grain,
            outline,
            qrId,
            skpR2Key,
            skpFilename,
            ...(description ? { description } : {}),
            ...(photoDataUrl ? { photoThumb: photoDataUrl } : {}),
            ...(mergedMarket ? { market: mergedMarket } : {}),
            notes: Array.isArray(raw.notes ?? raw.board?.notes ?? existingBoard.notes)
                ? (raw.notes ?? raw.board?.notes ?? existingBoard.notes) : [],
        },
        settings: existingData.settings || { gridSnap: true, gridMinor: 50, gridMajor: 500 },
        view: existingData.view || null,
        createdAt: existingData.createdAt || nowMs,
        updatedAt: nowMs,
    };

    const { jsonText, r2Key } = await storeJsonWithOffload(env, 'survey_items', existingSurvey?.id || docId, boardDoc, existingSurvey?.data_r2_key || '');
    if (existingSurvey) {
        await env.DB.prepare(
            `UPDATE survey_items SET project_id=?, name=?, updated_ms=?, rev=?, data_json=?, data_r2_key=?, updated_at=? WHERE id=?`
        ).bind(effProjectId, title, nowMs, Number(existingSurvey.rev || 1) + 1, jsonText, r2Key, ts, existingSurvey.id).run();
    } else if (effProjectId) {
        const siId = helpers.genId15();
        await env.DB.prepare(
            `INSERT INTO survey_items (
                id, owner, owner_name, item_id, kind, project_id, name, scope, team,
                updated_ms, deleted, rev, schema_v, photo, photo_r2_key, photo_hash,
                data_json, data_r2_key, created_at, updated_at
            ) VALUES (?, ?, ?, ?, 'doc', ?, ?, ?, ?, ?, 0, 1, 3, '', '', '', ?, ?, ?, ?)`
        ).bind(
            siId, auth.id, updatedBy, docId, effProjectId, title,
            effTeam ? 'team' : 'private', effTeam || '',
            nowMs, jsonText, r2Key, ts, ts,
        ).run();
    }

    await env.DB.prepare(
        `INSERT INTO board_qr (
            qr_id, doc_id, project_id, team, owner, code, title, material, thickness, color,
            location, grain, width_mm, height_mm, area_m2, outline_json, market_status,
            photo_data_url, skp_r2_key, skp_filename, description, updated_ms, updated_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(doc_id) DO UPDATE SET
            project_id=excluded.project_id,
            team=excluded.team,
            code=excluded.code,
            title=excluded.title,
            material=excluded.material,
            thickness=excluded.thickness,
            color=excluded.color,
            location=excluded.location,
            grain=excluded.grain,
            width_mm=excluded.width_mm,
            height_mm=excluded.height_mm,
            area_m2=excluded.area_m2,
            outline_json=excluded.outline_json,
            market_status=excluded.market_status,
            photo_data_url=CASE WHEN excluded.photo_data_url != '' THEN excluded.photo_data_url ELSE board_qr.photo_data_url END,
            skp_r2_key=CASE WHEN excluded.skp_r2_key != '' THEN excluded.skp_r2_key ELSE board_qr.skp_r2_key END,
            skp_filename=CASE WHEN excluded.skp_filename != '' THEN excluded.skp_filename ELSE board_qr.skp_filename END,
            description=CASE WHEN excluded.description != '' THEN excluded.description ELSE board_qr.description END,
            updated_ms=excluded.updated_ms,
            updated_by=excluded.updated_by,
            updated_at=excluded.updated_at`
    ).bind(
        qrId, docId, effProjectId || '', effTeam || '', existingSurvey?.owner || auth.id,
        code, title, material, thickness, color, location, grain,
        widthMm, heightMm, areaM2, JSON.stringify(outline), marketStatus,
        photoDataUrl, skpR2Key, skpFilename, description, nowMs, updatedBy, ts, ts,
    ).run();

    const savedRow = await env.DB.prepare('SELECT * FROM board_qr WHERE doc_id = ?').bind(docId).first();
    return {
        ...buildPublicBoardQrPayload(savedRow, origin),
        item_id: docId,
        project_id: effProjectId || '',
    };
}

export async function cleanupBoardAssetsForDoc(env, docId, qrId = '') {
    const dId = String(docId || '').trim();
    const qId = String(qrId || '').trim();
    if (!dId && !qId) return;
    await ensureBridgeTables(env.DB);
    const clauses = [];
    const params = [];
    if (dId) { clauses.push('doc_id = ?'); params.push(dId); }
    if (qId) { clauses.push('qr_id = ?'); params.push(qId); }
    const matching = (await env.DB.prepare(`SELECT qr_id, doc_id, skp_r2_key FROM board_qr WHERE ${clauses.join(' OR ')}`).bind(...params).all()).results || [];
    for (const r of matching) {
        if (r?.skp_r2_key) await deleteMediaObject(env, r.skp_r2_key);
    }
    await env.DB.prepare(`DELETE FROM board_qr WHERE ${clauses.join(' OR ')}`).bind(...params).run();
    if (dId) {
        await env.DB.prepare("DELETE FROM sketchup_queue WHERE target_type = 'board' AND item_id = ?").bind(dId).run();
    }
}

export async function deleteBoardRecordAndAssets(env, auth, idOrQrId, helpers) {
    await ensureBridgeTables(env.DB);
    const key = String(idOrQrId || '').trim();
    if (!key) return { ok: false, status: 400, error: 'Thiếu mã tấm ván cần xóa' };

    const qrRow = await env.DB.prepare('SELECT * FROM board_qr WHERE qr_id = ? OR doc_id = ? LIMIT 1')
        .bind(key, key).first();

    let si = null;
    const candidateDocId = qrRow?.doc_id || key;
    const siRows = (await env.DB.prepare(
        'SELECT * FROM survey_items WHERE (item_id = ? OR id = ?) AND deleted = 0 ORDER BY updated_ms DESC'
    ).bind(candidateDocId, key).all()).results || [];
    for (const r of siRows) {
        if (await helpers.canAccessSurveyRow(env.DB, auth, r)) {
            si = r;
            break;
        }
    }
    if (!si && siRows.length > 0 && !qrRow) {
        return { ok: false, status: 403, error: 'Không có quyền xóa tấm ván này' };
    }
    if (!qrRow && !si) {
        return { ok: false, status: 404, error: 'Không tìm thấy tấm ván trong Kho' };
    }

    const tmIds = auth.su ? null : await getTeamIdsCached(env.DB, auth.id);
    if (qrRow && !auth.su && qrRow.owner !== auth.id && !(qrRow.team && tmIds?.has(qrRow.team))) {
        return { ok: false, status: 403, error: 'Forbidden' };
    }
    if (si && !auth.su && si.owner !== auth.id && !(si.team && tmIds?.has(si.team))) {
        return { ok: false, status: 403, error: 'Forbidden' };
    }

    const targetDocId = si?.item_id || qrRow?.doc_id || candidateDocId;
    const targetQrId = qrRow?.qr_id || '';

    await cleanupBoardAssetsForDoc(env, targetDocId, targetQrId);
    if (si) {
        if (si.photo_r2_key) await deleteMediaObject(env, si.photo_r2_key);
        if (si.data_r2_key) await deleteMediaObject(env, si.data_r2_key);
        await env.DB.prepare('DELETE FROM survey_items WHERE id = ?').bind(si.id).run();
    }
    if (targetDocId) {
        const actor = String(auth.user?.name || auth.user?.username || auth.user?.email || 'MKG');
        await env.DB.prepare(
            'INSERT INTO deletions (id, item_id, kind, at, by, created_at) VALUES (?, ?, ?, ?, ?, ?)'
        ).bind(helpers.genId15(), String(targetDocId), 'doc', Date.now(), actor, helpers.nowIso()).run().catch(() => {});
    }

    return { ok: true, status: 200, deleted_doc_id: targetDocId, deleted_qr_id: targetQrId };
}

export async function handleBoardQrEndpoints(req, env, auth, subPath, url, helpers) {
    await ensureBridgeTables(env.DB);
    const origin = url.origin;

    // 1. Public capability route (khong can auth): quet QR mo ho so van + tai DXF/SKP
    const pubMatch = subPath.match(/^\/board-qr\/public\/([^/]+)(\/file)?$/);
    if (pubMatch && req.method === 'GET') {
        const qrId = decodeURIComponent(pubMatch[1]);
        const isFile = !!pubMatch[2];
        const row = await env.DB.prepare('SELECT * FROM board_qr WHERE qr_id = ?').bind(qrId).first();
        if (!row) return helpers.errRes('Không tìm thấy mã QR tấm ván này', 404);
        if (!isFile) {
            return helpers.jsonRes(buildPublicBoardQrPayload(row, origin));
        }
        const fmt = (url.searchParams.get('fmt') || 'skp').toLowerCase();
        if (fmt === 'skp') {
            if (!row.skp_r2_key) return helpers.errRes('Tấm ván này chưa có file SketchUp (.skp)', 404);
            const obj = await getMediaObject(env, row.skp_r2_key);
            if (!obj) return helpers.errRes('Không tìm thấy file .skp trên Cloud R2', 404);
            const fname = row.skp_filename || `${asciiSlug(row.code || row.qr_id)}.skp`;
            return new Response(obj.body, {
                status: 200,
                headers: {
                    'Content-Type': 'application/octet-stream',
                    'Content-Disposition': `attachment; filename="${fname}"`,
                    'Cache-Control': 'no-store',
                    'Date': new Date().toUTCString(),
                },
            });
        }
        return helpers.errRes('Unsupported file format', 400);
    }

    // Cac route sau bat buoc Staff (khong cho guest/customer)
    if (!auth) return helpers.errRes('Unauthorized', 401);
    if (!helpers.isStaff(auth)) return helpers.errRes('Forbidden', 403);

    // 2. Dong bo / tao QR cho van tu Web App (BoardEditor / BoardInventoryScreen)
    if (req.method === 'POST' && subPath === '/board-qr/sync') {
        const body = await req.json().catch(() => null);
        if (!body || typeof body !== 'object') return helpers.errRes('Invalid body', 400);
        const doc = body.doc && typeof body.doc === 'object' ? body.doc : body;
        const teamId = await resolvePrimaryTeamId(env.DB, auth);
        const nowMs = Date.now();
        let projectId = doc.projectId || body.project_id || '';
        if (!projectId) {
            const inv = await ensureBoardInventoryProject(env, auth, teamId, nowMs, helpers);
            projectId = inv.item_id;
        }
        const res = await upsertBoardQrAndDoc(env, auth, {
            item_id: doc.id || body.item_id,
            qr_id: doc.board?.qrId || body.qr_id,
            name: doc.name,
            board: doc.board,
        }, { origin, teamId, projectId, nowMs, helpers });
        return helpers.jsonRes({ ok: true, ...res });
    }

    // 3. Cap nhat trang thai / vi tri kho / anh thuc te nhanh tu man hinh QR
    const stMatch = subPath.match(/^\/board-qr\/([^/]+)\/status$/);
    if (stMatch && req.method === 'PATCH') {
        const qrId = decodeURIComponent(stMatch[1]);
        const row = await env.DB.prepare('SELECT * FROM board_qr WHERE qr_id = ?').bind(qrId).first();
        if (!row) return helpers.errRes('Not found', 404);
        const tmIds = auth.su ? null : await getTeamIdsCached(env.DB, auth.id);
        if (!auth.su && row.owner !== auth.id && !(row.team && tmIds?.has(row.team))) {
            return helpers.errRes('Forbidden', 403);
        }
        const body = await req.json().catch(() => ({}));
        const nextStatus = ['available', 'reserved', 'sold', 'used'].includes(body?.market_status)
            ? body.market_status : row.market_status;
        const nextLoc = typeof body?.location === 'string' && body.location.trim()
            ? body.location.trim() : row.location;
        const hasPhotoField = Object.prototype.hasOwnProperty.call(body || {}, 'photo_data_url')
            || Object.prototype.hasOwnProperty.call(body || {}, 'photoThumb');
        const rawPhoto = body?.photo_data_url ?? body?.photoThumb;
        let nextPhoto = row.photo_data_url || '';
        if (hasPhotoField && typeof rawPhoto === 'string') {
            if (rawPhoto === '') {
                nextPhoto = '';
            } else if (rawPhoto.length <= 160_000 && rawPhoto.startsWith('data:image/')) {
                nextPhoto = rawPhoto;
            }
        }
        const nextDesc = typeof body?.description === 'string'
            ? body.description.trim().slice(0, 400) : (row.description || '');
        const nowMs = Date.now();
        const ts = helpers.nowIso();
        const updatedBy = auth.user?.name || auth.user?.username || auth.user?.email || 'MKG';

        await env.DB.prepare(
            `UPDATE board_qr SET market_status=?, location=?, photo_data_url=?, description=?, updated_ms=?, updated_by=?, updated_at=? WHERE qr_id=?`
        ).bind(nextStatus, nextLoc, nextPhoto, nextDesc, nowMs, updatedBy, ts, qrId).run();

        const si = await findAccessibleItem(env, auth, row.doc_id, helpers);
        if (si) {
            const data = (await loadJsonWithOffload(env, si.data_json, si.data_r2_key)) || {};
            const board = data.board || {};
            const nextMarket = board.market
                ? { ...board.market, status: nextStatus, ...(nextPhoto ? { photoThumb: nextPhoto } : {}) }
                : { status: nextStatus, listed: false, code: row.code };
            const nextBoard = {
                ...board,
                qrId,
                location: nextLoc,
                description: nextDesc,
                photoThumb: nextPhoto,
                market: nextMarket,
            };
            const nextData = {
                ...data,
                updatedAt: nowMs,
                board: nextBoard,
            };
            const { jsonText, r2Key } = await storeJsonWithOffload(env, 'survey_items', si.id, nextData, si.data_r2_key);
            await env.DB.prepare(
                `UPDATE survey_items SET updated_ms=?, rev=?, data_json=?, data_r2_key=?, updated_at=? WHERE id=?`
            ).bind(nowMs, Number(si.rev || 1) + 1, jsonText, r2Key, ts, si.id).run();
        }
        const fresh = await env.DB.prepare('SELECT * FROM board_qr WHERE qr_id = ?').bind(qrId).first();
        return helpers.jsonRes({ ok: true, ...buildPublicBoardQrPayload(fresh, origin) });
    }

    // 4. Xoa tam van kho + QR + R2 .skp
    const delMatch = subPath.match(/^\/board-qr\/([^/]+)$/);
    if (delMatch && req.method === 'DELETE') {
        const res = await deleteBoardRecordAndAssets(env, auth, decodeURIComponent(delMatch[1]), helpers);
        if (!res.ok) return helpers.errRes(res.error || 'Failed', res.status || 400);
        return helpers.jsonRes(res);
    }

    return helpers.errRes('Not found', 404);
}

export async function handleSketchUpBridge(req, env, auth, subPath, url, helpers) {
    await ensureBridgeTables(env.DB);
    if (!auth) return helpers.errRes('Cần đăng nhập tài khoản MKG', 401);
    if (!helpers.isStaff(auth)) return helpers.errRes('Chỉ nhân viên MKG mới dùng được cầu nối SketchUp', 403);

    const origin = url.origin;

    // 1. Tong quan cau noi: Queue dang cho + Danh sach Mat bang + Danh sach Kho Van (song song hoa D1 + R2)
    if (req.method === 'GET' && subPath === '/sketchup/bridge') {
        const includeSvg = url.searchParams.get('with_svg') === '1';
        const [tmIds, qRes, qrRes] = await Promise.all([
            auth.su ? Promise.resolve(null) : getTeamIdsCached(env.DB, auth.id),
            env.DB.prepare("SELECT * FROM sketchup_queue WHERE status IN ('pending', 'pulled') ORDER BY created_ms DESC LIMIT 40").all(),
            env.DB.prepare('SELECT * FROM board_qr ORDER BY updated_ms DESC LIMIT 300').all(),
        ]);
        const qRows = qRes.results || [];
        const queue = qRows.filter(q => auth.su || q.owner === auth.id || (q.team && tmIds?.has(q.team)));
        const qrRows = qrRes.results || [];

        const allSurvey = await listAccessibleSurveyRows(env, auth, { teamIds: tmIds, light: true });
        const projMap = new Map();
        const docCandidates = [];
        for (const r of allSurvey) {
            if (r.kind === 'project') {
                projMap.set(r.item_id, r.name || 'Dự án');
            } else if (r.kind === 'doc') {
                // Bo qua parse JSON cho anh chup/file inline khong phai plan/board
                if (!r.data_r2_key && r.data_json && !r.data_json.includes('"plan"') && !r.data_json.includes('"board"')) {
                    continue;
                }
                docCandidates.push(r);
            }
        }

        const loadedDocs = await mapLimit(docCandidates, 12, async (r) => ({
            row: r,
            data: await loadJsonWithOffload(env, r.data_json, r.data_r2_key),
        }));

        const plans = [];
        const docBoardsByItemId = new Map();
        for (const { row: r, data } of loadedDocs) {
            if (!data || typeof data !== 'object') continue;
            if (data.type === 'plan') {
                plans.push({
                    item_id: r.item_id,
                    project_id: r.project_id,
                    project_name: projMap.get(r.project_id) || 'Dự án',
                    name: r.name || data.name || 'Mặt bằng',
                    walls: Array.isArray(data.plan?.walls) ? data.plan.walls.length : 0,
                    rooms: Array.isArray(data.plan?.rooms) ? data.plan.rooms.length : 0,
                    furniture: Array.isArray(data.furniture) ? data.furniture.length : 0,
                    updated_ms: Number(r.updated_ms || 0),
                });
            } else if (data.type === 'board') {
                docBoardsByItemId.set(r.item_id, { row: r, data });
            }
        }

        const qrByDocId = new Map();
        for (const qr of qrRows) {
            if (auth.su || qr.owner === auth.id || (qr.team && tmIds?.has(qr.team))) {
                qrByDocId.set(qr.doc_id, qr);
            }
        }

        const boards = [];
        const seenDocIds = new Set();
        for (const [docId, qr] of qrByDocId.entries()) {
            seenDocIds.add(docId);
            boards.push({
                ...buildPublicBoardQrPayload(qr, origin, { includeSvg }),
                item_id: docId,
                project_id: qr.project_id || '',
            });
        }
        for (const [docId, { row, data }] of docBoardsByItemId.entries()) {
            if (seenDocIds.has(docId)) continue;
            const b = data.board || {};
            const outline = normalizeOutline(b.outline);
            const { widthMm, heightMm, areaM2 } = computeOutlineMetrics(outline);
            boards.push({
                item_id: docId,
                project_id: row.project_id || '',
                qr_id: b.qrId || '',
                code: b.code || data.name || docId,
                title: data.name || b.code || 'Tấm ván',
                material: b.material || 'MDF',
                thickness: Number(b.thickness || 18),
                color: b.color || '',
                location: b.location || 'A1',
                grain: b.grain === 'cross' ? 'cross' : 'long',
                width_mm: widthMm,
                height_mm: heightMm,
                area_m2: areaM2,
                outline,
                market_status: b.market?.status || 'available',
                photo_data_url: b.photoThumb || b.market?.photoThumb || '',
                description: b.description || '',
                has_skp: !!b.skpR2Key,
                qr_url: b.qrId ? `${origin}/?qr=${encodeURIComponent(b.qrId)}` : '',
                updated_ms: Number(row.updated_ms || 0),
            });
        }
        boards.sort((a, b) => (b.updated_ms || 0) - (a.updated_ms || 0));

        return helpers.jsonRes({ ok: true, queue, plans, boards });
    }

    // 2. Day 1 yeu cau vao Push Queue tu Web
    if (req.method === 'POST' && subPath === '/sketchup/queue') {
        const body = await req.json().catch(() => null);
        const targetType = body?.target_type === 'board' ? 'board' : body?.target_type === 'plan' ? 'plan' : '';
        const itemId = String(body?.item_id || '').trim();
        if (!targetType || !itemId) return helpers.errRes('Thiếu target_type hoặc item_id', 400);

        const rec = await findAccessibleItem(env, auth, itemId, helpers);
        let qrRec = targetType === 'board'
            ? await env.DB.prepare('SELECT * FROM board_qr WHERE doc_id = ? OR qr_id = ?').bind(rec?.item_id || itemId, itemId).first()
            : null;
        if (!rec && qrRec) {
            const tmIds = auth.su ? null : await getTeamIdsCached(env.DB, auth.id);
            if (!auth.su && qrRec.owner !== auth.id && !(qrRec.team && tmIds?.has(qrRec.team))) {
                qrRec = null;
            }
        }
        if (!rec && !qrRec) return helpers.errRes('Không tìm thấy tài liệu hoặc không có quyền truy cập', 404);

        const actualItemId = rec?.item_id || qrRec?.doc_id || itemId;
        const teamId = rec?.team || qrRec?.team || (await resolvePrimaryTeamId(env.DB, auth));
        const title = String(body?.title || rec?.name || qrRec?.title || qrRec?.code || actualItemId).trim();
        const nowMs = Date.now();
        const ownerName = auth.user?.name || auth.user?.username || auth.user?.email || 'MKG';
        const boardPayload = qrRec ? buildPublicBoardQrPayload(qrRec, url.origin, { includeSvg: false }) : null;

        const existing = await env.DB.prepare(
            "SELECT id FROM sketchup_queue WHERE target_type = ? AND item_id = ? AND status = 'pending' LIMIT 1"
        ).bind(targetType, actualItemId).first();
        if (existing?.id) {
            await env.DB.prepare('UPDATE sketchup_queue SET created_ms = ?, title = ?, owner_name = ? WHERE id = ?')
                .bind(nowMs, title, ownerName, existing.id).run();
            return helpers.jsonRes({ ok: true, id: existing.id, deduped: true, item_id: actualItemId, board: boardPayload });
        }

        const qId = helpers.genId15();
        await env.DB.prepare(
            `INSERT INTO sketchup_queue (id, team, owner, owner_name, target_type, item_id, project_id, title, status, created_ms, pulled_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, 0)`
        ).bind(
            qId, teamId || '', auth.id, ownerName, targetType, actualItemId,
            String(body?.project_id || rec?.project_id || qrRec?.project_id || ''),
            title, nowMs,
        ).run();
        return helpers.jsonRes({ ok: true, id: qId, item_id: actualItemId, board: boardPayload });
    }

    // 3. Xac nhan SketchUp da keo xong Queue item
    const ackMatch = subPath.match(/^\/sketchup\/queue\/([^/]+)\/ack$/);
    if (ackMatch && req.method === 'POST') {
        const qId = decodeURIComponent(ackMatch[1]);
        await env.DB.prepare("UPDATE sketchup_queue SET status = 'done', pulled_ms = ? WHERE id = ?")
            .bind(Date.now(), qId).run();
        return helpers.jsonRes({ ok: true, id: qId });
    }

    // 4. Web -> SketchUp: Tai full Mat bang + Catalog do noi that dung trong mat bang
    const planGetMatch = subPath.match(/^\/sketchup\/plans\/([^/]+)$/);
    if (planGetMatch && req.method === 'GET') {
        const itemId = decodeURIComponent(planGetMatch[1]);
        const rec = await findAccessibleItem(env, auth, itemId, helpers);
        if (!rec) return helpers.errRes('Không tìm thấy mặt bằng', 404);
        const doc = await loadJsonWithOffload(env, rec.data_json, rec.data_r2_key);
        if (!doc || doc.type !== 'plan') return helpers.errRes('Bản ghi không phải mặt bằng', 400);
        const projRec = await findAccessibleItem(env, auth, rec.project_id, helpers);
        const catalogMap = await resolveCatalogForFurniture(env, doc.furniture);
        return helpers.jsonRes({
            ok: true,
            item_id: rec.item_id,
            project_id: rec.project_id,
            project_name: projRec?.name || 'Dự án',
            name: doc.name || rec.name || 'Mặt bằng',
            rev: Number(rec.rev || 1),
            updated_ms: Number(rec.updated_ms || 0),
            doc,
            catalogMap,
        });
    }

    // 5. SketchUp -> Web: Push Mat bang 2 chieu (cap nhat mat bang cu hoac tao moi)
    if (req.method === 'POST' && subPath === '/sketchup/plans') {
        const body = await req.json().catch(() => null);
        if (!body || !body.plan || !Array.isArray(body.plan.nodes) || !Array.isArray(body.plan.walls)) {
            return helpers.errRes('Dữ liệu mặt bằng SketchUp không hợp lệ (cần plan.nodes & plan.walls)', 400);
        }
        const nowMs = Date.now();
        const ts = helpers.nowIso();
        const teamId = await resolvePrimaryTeamId(env.DB, auth);
        const ownerName = auth.user?.name || auth.user?.username || auth.user?.email || 'MKG';
        const reqItemId = String(body.item_id || '').trim();
        const existingRec = reqItemId ? await findAccessibleItem(env, auth, reqItemId, helpers) : null;

        let projectId = String(existingRec?.project_id || body.project_id || '').trim();
        if (projectId) {
            const projExists = await findAccessibleItem(env, auth, projectId, helpers);
            if (!projExists) projectId = '';
        }
        if (!projectId) {
            // Tao du an moi cho mat bang day tu SketchUp
            projectId = `p_skp_${helpers.genId15().slice(0, 8)}`;
            const projName = String(body.project_name || body.name || 'Mặt bằng SketchUp').trim();
            const projData = {
                id: projectId,
                name: projName,
                ownerId: auth.id,
                ownerName,
                scope: teamId ? 'team' : 'private',
                teamId: teamId || null,
                createdAt: nowMs,
                updatedAt: nowMs,
            };
            const { jsonText: pjJson, r2Key: pjR2 } = await storeJsonWithOffload(env, 'survey_items', projectId, projData);
            await env.DB.prepare(
                `INSERT INTO survey_items (
                    id, owner, owner_name, item_id, kind, project_id, name, scope, team,
                    updated_ms, deleted, rev, schema_v, photo, photo_r2_key, photo_hash,
                    data_json, data_r2_key, created_at, updated_at
                ) VALUES (?, ?, ?, ?, 'project', ?, ?, ?, ?, ?, 0, 1, 3, '', '', '', ?, ?, ?, ?)`
            ).bind(
                helpers.genId15(), auth.id, ownerName, projectId, projName,
                teamId ? 'team' : 'private', teamId || '',
                nowMs, pjJson, pjR2, ts, ts,
            ).run();
        }

        const existingDoc = existingRec
            ? (await loadJsonWithOffload(env, existingRec.data_json, existingRec.data_r2_key)) || {}
            : {};
        const docId = existingRec?.item_id || reqItemId || `d_skp_${helpers.genId15().slice(0, 8)}`;
        const planName = String(body.name || existingDoc.name || existingRec?.name || 'Mặt bằng SketchUp').trim();

        const planDoc = {
            ...existingDoc,
            id: docId,
            projectId,
            type: 'plan',
            name: planName,
            plan: {
                ...(existingDoc.plan || {}),
                nodes: body.plan.nodes,
                walls: body.plan.walls,
                rooms: Array.isArray(body.plan.rooms) ? body.plan.rooms : (existingDoc.plan?.rooms || []),
                columns: Array.isArray(body.plan.columns) ? body.plan.columns : (existingDoc.plan?.columns || []),
            },
            furniture: Array.isArray(body.furniture) ? body.furniture : (existingDoc.furniture || []),
            notes: Array.isArray(body.notes) ? body.notes : (existingDoc.notes || []),
            settings: {
                thickness: 110, ortho: true, gridSnap: true, gridMinor: 100, gridMajor: 1000,
                doorWidth: 900, windowWidth: 1200, furnitureDefaults: {},
                ceilingH: 3200, slabT: 300, doorH: 2200, windowH: 1400, windowSill: 900,
                ...(existingDoc.settings || {}),
                ...(body.settings && typeof body.settings === 'object' ? body.settings : {}),
            },
            createdAt: existingDoc.createdAt || nowMs,
            updatedAt: nowMs,
        };

        const { jsonText, r2Key } = await storeJsonWithOffload(env, 'survey_items', existingRec?.id || docId, planDoc, existingRec?.data_r2_key || '');
        if (existingRec) {
            await env.DB.prepare(
                `UPDATE survey_items SET name=?, updated_ms=?, rev=?, data_json=?, data_r2_key=?, updated_at=? WHERE id=?`
            ).bind(planName, nowMs, Number(existingRec.rev || 1) + 1, jsonText, r2Key, ts, existingRec.id).run();
        } else {
            await env.DB.prepare(
                `INSERT INTO survey_items (
                    id, owner, owner_name, item_id, kind, project_id, name, scope, team,
                    updated_ms, deleted, rev, schema_v, photo, photo_r2_key, photo_hash,
                    data_json, data_r2_key, created_at, updated_at
                ) VALUES (?, ?, ?, ?, 'doc', ?, ?, ?, ?, ?, 0, 1, 3, '', '', '', ?, ?, ?, ?)`
            ).bind(
                helpers.genId15(), auth.id, ownerName, docId, projectId, planName,
                teamId ? 'team' : 'private', teamId || '',
                nowMs, jsonText, r2Key, ts, ts,
            ).run();
        }

        return helpers.jsonRes({
            ok: true,
            item_id: docId,
            project_id: projectId,
            name: planName,
            updated_ms: nowMs,
            updated_existing: !!existingRec,
        });
    }

    // 6. Web -> SketchUp: Tai du lieu 1 tam van + duong dan .skp (neu co)
    const boardGetMatch = subPath.match(/^\/sketchup\/boards\/([^/]+)$/);
    if (boardGetMatch && req.method === 'GET') {
        const targetId = decodeURIComponent(boardGetMatch[1]);
        let qrRow = await env.DB.prepare('SELECT * FROM board_qr WHERE doc_id = ? OR qr_id = ?').bind(targetId, targetId).first();
        const docId = qrRow?.doc_id || targetId;
        const rec = await findAccessibleItem(env, auth, docId, helpers);
        if (!rec && !qrRow) return helpers.errRes('Không tìm thấy tấm ván', 404);
        if (qrRow && !rec) {
            const tmIds = auth.su ? null : await getTeamIdsCached(env.DB, auth.id);
            if (!auth.su && qrRow.owner !== auth.id && !(qrRow.team && tmIds?.has(qrRow.team))) {
                return helpers.errRes('Forbidden', 403);
            }
        }
        const doc = rec ? await loadJsonWithOffload(env, rec.data_json, rec.data_r2_key) : null;
        if (qrRow) {
            const pub = buildPublicBoardQrPayload(qrRow, origin);
            return helpers.jsonRes({
                ok: true,
                ...pub,
                item_id: pub.doc_id,
                skp_download_path: pub.has_skp ? `/api/board-qr/public/${encodeURIComponent(pub.qr_id)}/file?fmt=skp` : '',
                doc,
            });
        }
        const b = doc?.board || {};
        const outline = normalizeOutline(b.outline);
        const { widthMm, heightMm, areaM2 } = computeOutlineMetrics(outline);
        return helpers.jsonRes({
            ok: true,
            item_id: docId,
            doc_id: docId,
            qr_id: b.qrId || '',
            code: b.code || doc?.name || docId,
            title: doc?.name || b.code || 'Tấm ván',
            material: b.material || 'MDF',
            thickness: Number(b.thickness || 18),
            color: b.color || '',
            location: b.location || 'A1',
            grain: b.grain === 'cross' ? 'cross' : 'long',
            width_mm: widthMm,
            height_mm: heightMm,
            area_m2: areaM2,
            outline,
            photo_data_url: b.photoThumb || b.market?.photoThumb || '',
            description: b.description || '',
            has_skp: false,
            skp_download_path: '',
            doc,
        });
    }

    // 6b. Xoa 1 tam van kho (Web / SketchUp) + xoa board_qr + R2 .skp
    const boardDelMatch = subPath.match(/^\/sketchup\/boards\/([^/]+)$/);
    if (boardDelMatch && req.method === 'DELETE') {
        const res = await deleteBoardRecordAndAssets(env, auth, decodeURIComponent(boardDelMatch[1]), helpers);
        if (!res.ok) return helpers.errRes(res.error || 'Failed', res.status || 400);
        return helpers.jsonRes(res);
    }

    // 7. SketchUp -> Kho van: Push 1 hoac nhieu tam van (giu nguyen QR cu neu cat lai tu van da co QR)
    if (req.method === 'POST' && subPath === '/sketchup/boards') {
        const body = await req.json().catch(() => null);
        const list = Array.isArray(body?.items) ? body.items : (body && typeof body === 'object' ? [body] : []);
        if (!list.length) return helpers.errRes('Chưa chọn tấm ván nào để đẩy lên Kho ván', 400);

        const teamId = await resolvePrimaryTeamId(env.DB, auth);
        const nowMs = Date.now();
        let projectId = String(body?.project_id || '').trim();
        if (!projectId) {
            const inv = await ensureBoardInventoryProject(env, auth, teamId, nowMs, helpers);
            projectId = inv.item_id;
        }

        const validList = list.filter(raw => raw && typeof raw === 'object');
        const results = await mapLimit(validList, 6, (raw) =>
            upsertBoardQrAndDoc(env, auth, raw, { origin, teamId, projectId, nowMs, helpers })
        );
        return helpers.jsonRes({ ok: true, count: results.length, project_id: projectId, items: results });
    }

    return helpers.errRes('Not found', 404);
}
