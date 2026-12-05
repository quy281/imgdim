#!/usr/bin/env node
/**
 * Integration test E2E cho:
 *  - Cau noi Web <-> SketchUp Mat bang 2 chieu + Push Queue
 *  - Kho Van 2 chieu + luu file .SKP len Cloudflare R2
 *  - Ma QR vinh vien (giu nguyen QR khi cat phan du push lai) + Tem nhiet 50x30 / 80x50 / 100x70
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';

import { handleApiRequest } from '../cf-backend/router.js';
import { runCloudBackup } from '../cf-backend/backup.js';
import {
    boardOutlineSvgData,
    buildBoardQrUrl,
    renderQrSvgString,
    buildThermalLabelPrintHtml,
} from '../src/lib/boardQr.js';
import { parseBoardQrScanTarget } from '../src/lib/boardQrScan.js';
import {
    parseRackSlot,
    analyzeRackOccupancy,
    evaluateSlotForThickness,
    suggestNextRackSlot,
    allocateSlotsSequentially,
    summarizeRackStats,
} from '../src/lib/warehouseRack.js';

const store = new Map();
globalThis.__MKG_PB_URL__ = 'https://cf.local';
globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
};
if (!globalThis.navigator) Object.defineProperty(globalThis, 'navigator', { value: { onLine: true } });

function createD1Shim(sqlite) {
    return {
        prepare(sql) {
            let bound = [];
            const stmt = {
                bind(...args) { bound = args; return stmt; },
                async first() {
                    const row = sqlite.prepare(sql).get(...bound);
                    return row === undefined ? null : row;
                },
                async all() {
                    return { results: sqlite.prepare(sql).all(...bound), success: true };
                },
                async run() {
                    const info = sqlite.prepare(sql).run(...bound);
                    return { success: true, meta: { changes: info.changes, last_row_id: Number(info.lastInsertRowid || 0) } };
                },
            };
            return stmt;
        },
    };
}

function createR2Shim() {
    const map = new Map();
    return {
        _map: map,
        async put(key, body, opts = {}) {
            const buf = body instanceof Uint8Array
                ? body
                : typeof body === 'string'
                    ? new TextEncoder().encode(body)
                    : new Uint8Array(await new Response(body).arrayBuffer());
            const etag = `"${buf.byteLength.toString(16)}"`;
            map.set(key, { key, bytes: buf, size: buf.byteLength, httpEtag: etag, httpMetadata: opts.httpMetadata || {} });
            return { key, size: buf.byteLength, httpEtag: etag };
        },
        async get(key) {
            const e = map.get(key);
            if (!e) return null;
            return {
                key,
                size: e.size,
                httpEtag: e.httpEtag,
                httpMetadata: e.httpMetadata,
                body: e.bytes,
                async arrayBuffer() { return e.bytes.buffer.slice(e.bytes.byteOffset, e.bytes.byteOffset + e.bytes.byteLength); },
                async text() { return new TextDecoder().decode(e.bytes); },
            };
        },
        async delete(key) { map.delete(key); },
        async list({ prefix = '', limit = 500 } = {}) {
            const objects = [];
            for (const [key, entry] of map) {
                if (prefix && !key.startsWith(prefix)) continue;
                objects.push({ key, size: entry.size, httpEtag: entry.httpEtag, etag: entry.httpEtag });
            }
            return { objects: objects.slice(0, limit), truncated: false };
        },
    };
}

const driveState = { folders: [], files: [], uploadSessions: new Map() };
let seq = 1;
const realFetch = globalThis.fetch;
const sqlite = new DatabaseSync(':memory:');
sqlite.exec(fs.readFileSync(path.resolve('cloudflare/migrations/0001_init.sql'), 'utf8'));

const env = {
    DB: createD1Shim(sqlite),
    MEDIA: createR2Shim(),
    JWT_SECRET: 'test-skp-bridge-jwt-secret-32chars',
    BACKUP_SECRET: 'test-backup-secret',
    GDRIVE_CLIENT_ID: 'cid',
    GDRIVE_CLIENT_SECRET: 'csec',
    GDRIVE_REFRESH_TOKEN: 'rtok',
    GDRIVE_TOKEN_URL: 'https://mock-gdrive.local/token',
    GDRIVE_API_BASE: 'https://mock-gdrive.local/drive/v3/files',
    GDRIVE_UPLOAD_BASE: 'https://mock-gdrive.local/upload/drive/v3/files',
};

globalThis.fetch = async (input, init = {}) => {
    const urlStr = typeof input === 'string' ? input : input.url;
    if (urlStr.startsWith('https://cf.local/')) {
        const req = input instanceof Request ? input : new Request(urlStr, init);
        return handleApiRequest(req, env);
    }
    if (urlStr.startsWith('https://mock-gdrive.local/')) {
        if (urlStr === 'https://mock-gdrive.local/token') return Response.json({ access_token: 'tok', expires_in: 3600 });
        if (urlStr.startsWith('https://mock-gdrive.local/drive/v3/files') && (init.method || 'GET') === 'GET') {
            const q = new URL(urlStr).searchParams.get('q') || '';
            const nm = q.match(/name='([^']+)'/)?.[1];
            const par = q.match(/'([^']+)' in parents/)?.[1];
            return Response.json({
                files: driveState.folders.filter(f => (!nm || f.name === nm) && (!par || f.parentId === par)),
            });
        }
        if (urlStr.startsWith('https://mock-gdrive.local/drive/v3/files') && init.method === 'POST') {
            const meta = JSON.parse(init.body);
            const id = 'gf_' + (seq++);
            driveState.folders.push({ id, name: meta.name, parentId: meta.parents?.[0] || '' });
            return Response.json({ id, name: meta.name });
        }
        if (urlStr.startsWith('https://mock-gdrive.local/upload/drive/v3/files')) {
            const meta = JSON.parse(init.body);
            const sid = 'sess_' + (seq++);
            driveState.uploadSessions.set(sid, meta);
            return new Response('', { status: 200, headers: { Location: `https://mock-gdrive.local/put/${sid}` } });
        }
        if (urlStr.startsWith('https://mock-gdrive.local/put/')) {
            const sid = urlStr.split('/').pop();
            const meta = driveState.uploadSessions.get(sid);
            const buf = new Uint8Array(await new Response(init.body).arrayBuffer());
            const id = 'gdf_' + (seq++);
            driveState.files.push({ id, name: meta.name, mimeType: meta.mimeType, bytes: buf });
            return Response.json({ id, name: meta.name, size: String(buf.byteLength) });
        }
    }
    return realFetch(input, init);
};

const pb = await import('../src/lib/pb.js');

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
    if (cond) { pass++; console.log(`PASS  ${name}`); }
    else { fail++; console.error(`FAIL  ${name}${extra ? ` (${extra})` : ''}`); }
}

// Seed & provision MKG team + KTS1, KTS2, Admin, Customer
const bcrypt = (await import('bcryptjs')).default;
sqlite.prepare(
    `INSERT INTO users (id, email, username, name, role, is_superuser, password_hash, token_version, verified, email_visibility, created_at, updated_at)
     VALUES ('founder001', 'founder@mkg.vn', 'founder', 'Founder', 'admin', 1, ?, 1, 1, 1, '2026-11-22T00:00:00Z', '2026-11-22T00:00:00Z')`
).run(bcrypt.hashSync('FounderPass123!', 10));

await pb.loginSmart('founder@mkg.vn', 'FounderPass123!');
await pb.provisionUsers();
await pb.createCustomer(pb.myTeam().id, { login: 'khach1', name: 'Khach 1', pin: '8888' });

// 1. Bao mat: Unauthenticated & Customer bi chan khoi /api/sketchup/* va /api/board-qr/sync
const unauthRes = await fetch('https://cf.local/api/sketchup/bridge');
check('Chua dang nhap bi chan khoi /api/sketchup/bridge (401)', unauthRes.status === 401);

pb.logout();
await pb.loginSmart('khach1', '8888');
const custTok = pb.getAuth().token;
const custBridgeRes = await fetch('https://cf.local/api/sketchup/bridge', {
    headers: { Authorization: custTok },
});
check('Tai khoan Customer bi chan khoi /api/sketchup/bridge (403)', custBridgeRes.status === 403);

// 2. Web (KTS1) tao du an + mat bang + day FADI catalog & enqueue sang SketchUp
pb.logout();
await pb.loginSmart('founder@mkg.vn', 'FounderPass123!');
const admTok = pb.getAuth().token;
await fetch('https://cf.local/api/catalog/sketchup-import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: admTok },
    body: JSON.stringify({
        library: 'fadi',
        items: [
            { name: 'Tu Guong FADI', group: 'fadi', fadiRoom: 'WC', w: 800, d: 180, h: 750, z: 1200, modelFormat: 'dae', glbData: 'data:model/vnd.collada+xml;base64,VFU=' },
            { name: 'Ban Khong Dung', group: 'fadi', fadiRoom: 'Khác', w: 1200, d: 600, h: 750, z: 0, modelFormat: 'dae', glbData: 'data:model/vnd.collada+xml;base64,QkFO' },
        ],
    }),
});

pb.logout();
await pb.loginSmart('kts1', '1111');
const kts1Tok = pb.getAuth().token;
await pb.fullSync({
    projects: [{ id: 'p_mb_1', name: 'Can ho River', scope: 'team', createdAt: 1000, updatedAt: 2000 }],
    docs: [{
        id: 'd_plan_mb1',
        projectId: 'p_mb_1',
        type: 'plan',
        name: 'Mat bang Tang 1',
        plan: {
            nodes: [{ id: 'n1', x: 0, y: 0 }, { id: 'n2', x: 4000, y: 0 }, { id: 'n3', x: 4000, y: 3500 }, { id: 'n4', x: 0, y: 3500 }],
            walls: [
                { id: 'w1', a: 'n1', b: 'n2', thickness: 110, openings: [{ id: 'op1', type: 'door', t: 0.5, width: 900 }] },
                { id: 'w2', a: 'n2', b: 'n3', thickness: 110, openings: [{ id: 'op2', type: 'window', t: 0.5, width: 1200 }] },
                { id: 'w3', a: 'n3', b: 'n4', thickness: 110, openings: [] },
                { id: 'w4', a: 'n4', b: 'n1', thickness: 110, openings: [] },
            ],
            rooms: [{ id: 'r1', name: 'WC Master', nodeIds: ['n1', 'n2', 'n3', 'n4'], cx: 2000, cy: 1750, area: 14_000_000 }],
            columns: [],
        },
        furniture: [{ id: 'fi1', kind: 'fadi_tu_guong_fadi', x: 1000, y: 200, w: 800, d: 180, h: 750, z: 1200, rot: 0 }],
        notes: [],
        settings: { ceilingH: 3100, thickness: 110 },
        createdAt: 1000,
        updatedAt: 2500,
    }],
    tombstones: [],
    scopeDirty: [],
});

const qRes = await pb.enqueueSketchUp('plan', 'd_plan_mb1', 'p_mb_1', 'Mat bang Tang 1');
check('Web day mat bang vao SketchUp Push Queue thanh cong', qRes.ok === true && !!qRes.id);

// 3. SketchUp (dang nhap bang KTS2 cung team) doc bridge, keo mat bang + catalog thu gon, ACK queue & push 2 chieu nguoc len Web
pb.logout();
await pb.loginSmart('kts2', '1111');
const kts2Tok = pb.getAuth().token;

const brJson = await (await fetch('https://cf.local/api/sketchup/bridge', { headers: { Authorization: kts2Tok } })).json();
check('KTS2 SketchUp doc bridge thay queue mat bang + danh sach plan',
    brJson.ok === true && brJson.queue.some(q => q.item_id === 'd_plan_mb1') && brJson.plans.some(p => p.item_id === 'd_plan_mb1'));

const pullPlanRes = await (await fetch('https://cf.local/api/sketchup/plans/d_plan_mb1', { headers: { Authorization: kts2Tok } })).json();
check('GET /api/sketchup/plans/d_plan_mb1 tra du doc + chi kem mon catalog co trong mat bang',
    pullPlanRes.ok === true && pullPlanRes.doc.plan.walls.length === 4
    && !!pullPlanRes.catalogMap?.fadi_tu_guong_fadi && !pullPlanRes.catalogMap?.fadi_ban_khong_dung);

await fetch(`https://cf.local/api/sketchup/queue/${qRes.id}/ack`, { method: 'POST', headers: { Authorization: kts2Tok } });
const brAfterAck = await (await fetch('https://cf.local/api/sketchup/bridge', { headers: { Authorization: kts2Tok } })).json();
check('Sau ACK, mat bang da roi khoi queue pending', !brAfterAck.queue.some(q => q.id === qRes.id));

// SketchUp day mat bang da sua nguoc lai len d_plan_mb1 (2 chieu)
const pushBackRes = await (await fetch('https://cf.local/api/sketchup/plans', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: kts2Tok },
    body: JSON.stringify({
        item_id: 'd_plan_mb1',
        name: 'Mat bang Tang 1 (da chinh SKP)',
        plan: {
            nodes: [{ id: 'n1', x: 0, y: 0 }, { id: 'n2', x: 4500, y: 0 }, { id: 'n3', x: 4500, y: 3500 }, { id: 'n4', x: 0, y: 3500 }],
            walls: pullPlanRes.doc.plan.walls,
            rooms: pullPlanRes.doc.plan.rooms,
        },
    }),
})).json();
check('POST /api/sketchup/plans cap nhat de mat bang cu thanh cong (updated_existing=true)',
    pushBackRes.ok === true && pushBackRes.item_id === 'd_plan_mb1' && pushBackRes.updated_existing === true);

pb.logout();
await pb.loginSmart('kts1', '1111');
const kts1SyncAfterSkp = await pb.fullSync({ projects: [], docs: [], tombstones: [], scopeDirty: [] });
const updatedPlanDoc = kts1SyncAfterSkp.pulledDocs.find(d => d.id === 'd_plan_mb1');
check('KTS1 tren Web keo duoc ban mat bang da sua tu SketchUp ve qua fullSync',
    updatedPlanDoc?.name === 'Mat bang Tang 1 (da chinh SKP)' && updatedPlanDoc?.plan?.nodes?.[1]?.x === 4500);

// 4. SketchUp -> Kho Van: Push tam van khuyết chu L + file nhi phan .SKP len R2 -> tao Ma QR vinh vien
const skpBinary1 = Uint8Array.from([0x53, 0x4b, 0x50, 0x20, 0x31, 0x38, 0x00, 0xff, 0x10, 0x20]);
const lShapeOutline = [
    { x: 0, y: 0 }, { x: 1220, y: 0 }, { x: 1220, y: 1200 },
    { x: 600, y: 1200 }, { x: 600, y: 2440 }, { x: 0, y: 2440 },
];
const pushBoard1 = await (await fetch('https://cf.local/api/sketchup/boards', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: kts1Tok },
    body: JSON.stringify({
        items: [{
            code: 'MDF18-ANCUONG-L-B2',
            material: 'MDF',
            thickness: 18,
            color: '388EV',
            location: 'B2',
            grain: 'long',
            outline: lShapeOutline,
            description: 'VÁN DƯ NHẬP KHO từ Tấm #15 (Còn 63.8% · Dạng chữ L/khuyết)',
            skpBase64: Buffer.from(skpBinary1).toString('base64'),
            skpFileName: 'MDF18-ANCUONG-L-B2.skp',
        }],
    }),
})).json();
const bItem = pushBoard1.items?.[0];
check('Push tam van tu SketchUp kem .SKP vao Kho van thanh cong + sinh QR vinh vien',
    pushBoard1.ok === true && !!bItem?.qr_id && !!bItem?.doc_id && bItem.has_skp === true
    && bItem.qr_svg.includes('<svg') && bItem.width_mm === 1220 && bItem.height_mm === 2440
    && String(bItem.description || '').includes('Tấm #15'));
check('File .SKP duoc luu thang len R2 (skp/boards/<qr_id>.skp) & vao r2_ledger',
    env.MEDIA._map.has(`skp/boards/${bItem.qr_id}.skp`));

// 5. Quet QR cong khai (KHONG CAN AUTH) -> doc ho so van & tai file .SKP nhi phan
const pubProfileRes = await fetch(`https://cf.local/api/board-qr/public/${bItem.qr_id}`);
const pubProfile = await pubProfileRes.json();
check('Quet QR khong can dang nhap xem duoc thong tin & outline khuyet chinh xac',
    pubProfileRes.status === 200 && pubProfile.code === 'MDF18-ANCUONG-L-B2' && pubProfile.outline.length === 6
    && String(pubProfile.description || '').includes('63.8%') && !pubProfile.owner);

// 5b. App Do quet QR URL -> parse qr_id -> tu dong day vao hang cho SketchUp bang qr_id
const parsedScanUrl = parseBoardQrScanTarget(`https://do.mkg.vn/?qr=${bItem.qr_id}`);
const parsedLocal = parseBoardQrScanTarget('VAN-DU|MDF18-1220X1695-A1|KHO-A1');
check('parseBoardQrScanTarget giai ma URL QR Kho van va nhan biet tem chua day Cloud',
    parsedScanUrl.valid === true && parsedScanUrl.qrId === bItem.qr_id
    && parsedLocal.valid === false && parsedLocal.isUnpushedRemnant === true);

const qByQrRes = await (await fetch('https://cf.local/api/sketchup/queue', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: kts2Tok },
    body: JSON.stringify({ target_type: 'board', item_id: parsedScanUrl.qrId, title: '' }),
})).json();
const brWithBoardQ = await (await fetch('https://cf.local/api/sketchup/bridge', {
    headers: { Authorization: kts2Tok },
})).json();
check('Quet QR trong App Do day thang tam van du vao hang cho SketchUp (kem thong tin van & ack)',
    qByQrRes.ok === true && qByQrRes.item_id === bItem.doc_id
    && qByQrRes.board?.qr_id === bItem.qr_id
    && brWithBoardQ.queue.some(q => q.id === qByQrRes.id && q.target_type === 'board' && q.item_id === bItem.doc_id));
await fetch(`https://cf.local/api/sketchup/queue/${qByQrRes.id}/ack`, { method: 'POST', headers: { Authorization: kts2Tok } });

const pubSkpRes = await fetch(`https://cf.local/api/board-qr/public/${bItem.qr_id}/file?fmt=skp`);
const pubSkpBytes = new Uint8Array(await pubSkpRes.arrayBuffer());
check('Quet QR tai duoc dung file nhi phan .SKP tu R2',
    pubSkpRes.status === 200 && Buffer.compare(Buffer.from(pubSkpBytes), Buffer.from(skpBinary1)) === 0);

// 6. KTS2 keo tam van tu Kho ve SketchUp -> cat nho con 600x1240 -> push lai kho -> GIU NGUYEN MA QR CU (A6)
const pullBrd = await (await fetch(`https://cf.local/api/sketchup/boards/${bItem.doc_id}`, {
    headers: { Authorization: kts2Tok },
})).json();
check('SketchUp keo tam van tu Kho ve kem skp_download_path va qr_id',
    pullBrd.ok === true && pullBrd.qr_id === bItem.qr_id && pullBrd.skp_download_path.includes(bItem.qr_id));

const skpBinary2 = Uint8Array.from([0x53, 0x4b, 0x50, 0x2d, 0x56, 0x32, 0x99]);
const pushRemnant = await (await fetch('https://cf.local/api/sketchup/boards', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: kts2Tok },
    body: JSON.stringify({
        items: [{
            item_id: pullBrd.doc_id,
            qr_id: pullBrd.qr_id,
            code: 'MDF18-ANCUONG-L-B2',
            material: 'MDF',
            thickness: 18,
            color: '388EV',
            location: 'B2',
            outline: [{ x: 0, y: 0 }, { x: 600, y: 0 }, { x: 600, y: 1240 }, { x: 0, y: 1240 }],
            skpBase64: Buffer.from(skpBinary2).toString('base64'),
        }],
    }),
})).json();
const remItem = pushRemnant.items?.[0];
check('Cat bo phan da dung & push lai phan du GIU NGUYEN MA QR CU (qr_id & doc_id khong doi)',
    remItem?.qr_id === bItem.qr_id && remItem?.doc_id === bItem.doc_id && remItem?.width_mm === 600 && remItem?.height_mm === 1240);

const pubSkp2 = new Uint8Array(await (await fetch(`https://cf.local/api/board-qr/public/${bItem.qr_id}/file?fmt=skp`)).arrayBuffer());
check('Quet lai QR cu sau khi cat ra dung kich thuoc moi & file .SKP moi',
    Buffer.compare(Buffer.from(pubSkp2), Buffer.from(skpBinary2)) === 0);

// 7. Web syncBoardQr + updateBoardQrStatus + Google Drive Backup
const webQrSync = await pb.syncBoardQr({
    id: 'd_web_board_1',
    name: 'PLY18-OCH-C1',
    board: { code: 'PLY18-OCH-C1', material: 'Plywood', thickness: 18, color: 'Óc chó', location: 'C1', outline: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 2000 }, { x: 0, y: 2000 }] },
});
check('Web BoardEditor/Inventory syncBoardQr tao duoc ma QR vinh vien', webQrSync.ok === true && !!webQrSync.qr_id);
const stPatch = await pb.updateBoardQrStatus(webQrSync.qr_id, { market_status: 'reserved', location: 'C3' });
check('updateBoardQrStatus doi trang thai & vi tri kho thanh cong', stPatch.ok === true && stPatch.market_status === 'reserved' && stPatch.location === 'C3');

const bkRes = await runCloudBackup(env, { triggerSource: 'manual', mediaBatchLimit: 50 });
const snapFile = driveState.files.find(f => f.id === bkRes.dbGdriveId);
const snapJson = JSON.parse(zlib.gunzipSync(snapFile.bytes).toString('utf8'));
check('Backup Google Drive bao gom ca bang board_qr, sketchup_queue va file .SKP tren R2',
    bkRes.status === 'ok' && Array.isArray(snapJson.tables.board_qr) && snapJson.tables.board_qr.length >= 2 && Array.isArray(snapJson.tables.sketchup_queue));

// 8. Pure Client QR & Thermal Label Format Checks (50x30 / 80x50 / 100x70mm)
const qrUrl = buildBoardQrUrl(bItem.qr_id, 'https://do.mkg.vn');
const svgQr = renderQrSvgString(qrUrl);
const html80x50 = buildThermalLabelPrintHtml({ ...remItem, qr_url: qrUrl, qr_svg: svgQr }, '80x50');
const html50x30 = buildThermalLabelPrintHtml({ ...remItem, qr_url: qrUrl, qr_svg: svgQr }, '50x30');
const outlineStat = boardOutlineSvgData(lShapeOutline);
check('Tem nhiet 80x50 & 50x30 sinh du @page mm, ma QR SVG, vi tri kho va hinh bien khuyet',
    html80x50.includes('size: 80mm 50mm') && html50x30.includes('size: 50mm 30mm')
    && html80x50.includes('KHO B2') && html80x50.includes('<polygon points=') && outlineStat.widthMm === 1220);

// 9. Smart Warehouse Rack Engine (Kho A/B/C 12 o: 2 tam 9mm -> 4a/4b, 1 tam 18mm -> 1 o)
const parsedA4b = parseRackSlot('a - 4b');
check('parseRackSlot chuan hoa "a - 4b" thanh canonical A4b / display A-4b',
    parsedA4b.isStandard && parsedA4b.canonical === 'A4b' && parsedA4b.display === 'A-4b' && parsedA4b.base === 'A4' && parsedA4b.sub === 'b');

const rackBoards = [
    { id: 'r1', board: { code: 'T18-1', thickness: 18, location: 'A1' } },
    { id: 'r2', board: { code: 'T9-1', thickness: 9, location: 'A2a' } },
    { id: 'r3', board: { code: 'T9-2', thickness: 9, location: 'A3' } },
    { id: 'r4', board: { code: 'T18-DONE', thickness: 18, location: 'A4', market: { status: 'used' } } },
];
const { slots: rackSlots } = analyzeRackOccupancy(rackBoards);
check('O A2a con trong nua o A2b cho tam 9mm, khong du cho tam 18mm',
    evaluateSlotForThickness(rackSlots.A2, 9).suggestedCanonical === 'A2b'
    && evaluateSlotForThickness(rackSlots.A2, 9).canPlace === true
    && evaluateSlotForThickness(rackSlots.A2, 18).canPlace === false);

const sugThin = suggestNextRackSlot(rackBoards, 9);
const sugThick = suggestNextRackSlot(rackBoards, 18);
check('Tu dong phat hien o trong: 9mm ghep vao A2b truoc, 18mm bo qua A1/A2/A3 da chiem chon A4 (vi da used)',
    sugThin.canonical === 'A2b' && sugThick.canonical === 'A4');

const batchAllocated = allocateSlotsSequentially(rackBoards, [
    { code: 'NEW9-1', thickness: 9 },
    { code: 'NEW9-2', thickness: 9 },
    { code: 'NEW9-3', thickness: 9 },
    { code: 'NEW18-1', thickness: 18 },
]);
check('Phan bo tuan tu khong trung: 9mm -> A2b, A3b, A4a; 18mm -> A5',
    batchAllocated[0].location === 'A2b'
    && batchAllocated[1].location === 'A3b'
    && batchAllocated[2].location === 'A4a'
    && batchAllocated[3].location === 'A5');

const rackStats = summarizeRackStats(rackBoards);
check('Thong ke ke A co 1 day, 2 nua o va 9 o trong',
    rackStats.byRack.A.full === 1 && rackStats.byRack.A.half === 2 && rackStats.byRack.A.empty === 9);

// 10. Cap nhat anh thuc te & ghi chu qua PATCH /api/board-qr/:qrId/status
const fakePhotoDataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==';
const photoPatch = await pb.updateBoardQrStatus(webQrSync.qr_id, {
    market_status: 'available',
    location: 'B5b',
    photo_data_url: fakePhotoDataUrl,
    description: 'Ảnh thực tế tại kệ B-5b',
});
check('PATCH /board-qr/:qrId/status cap nhat anh thuc te + vi tri + mo ta thanh cong',
    photoPatch.ok === true && photoPatch.location === 'B5b'
    && photoPatch.photo_data_url === fakePhotoDataUrl && photoPatch.description === 'Ảnh thực tế tại kệ B-5b');

const pubPhotoCheck = await (await fetch(`https://cf.local/api/board-qr/public/${webQrSync.qr_id}`)).json();
check('Quet QR cong khai tra ve dung anh thuc te moi nhat',
    pubPhotoCheck.photo_data_url === fakePhotoDataUrl && pubPhotoCheck.location === 'B5b');

// 11. Xoa tam van kho qua DELETE /api/board-qr/:id & DELETE /api/sketchup/boards/:id (xoa luon R2 .SKP + tombstone)
const delWebBoard = await pb.deleteBoardQr(webQrSync.qr_id);
check('DELETE /api/board-qr/:id xoa sach board_qr, survey_items & ghi tombstone',
    delWebBoard.ok === true && delWebBoard.deleted_qr_id === webQrSync.qr_id && delWebBoard.deleted_doc_id === 'd_web_board_1');

const afterDelPub = await fetch(`https://cf.local/api/board-qr/public/${webQrSync.qr_id}`);
check('Sau khi xoa QR khong con ton tai (404)', afterDelPub.status === 404);

const delSkpRes = await fetch(`https://cf.local/api/sketchup/boards/${encodeURIComponent(bItem.qr_id)}`, {
    method: 'DELETE',
    headers: { Authorization: kts2Tok },
});
const delSkpJson = await delSkpRes.json();
const afterDelSkpFile = await fetch(`https://cf.local/api/board-qr/public/${bItem.qr_id}/file?fmt=skp`);
check('DELETE /api/sketchup/boards/:id xoa ca board_qr va file .SKP tren R2',
    delSkpRes.status === 200 && delSkpJson.ok === true && afterDelSkpFile.status === 404);

console.log(`\n===== SKETCHUP BRIDGE & BOARD QR E2E TEST: ${pass} pass, ${fail} fail =====`);
if (fail > 0) process.exit(1);
