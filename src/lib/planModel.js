// Immutable mutations on plan data + doc/project factories.
import { genId, detectRooms, shoelaceArea, polygonPerimeter, pointInPolygon, labelPoint } from './geometry.js';
export { newBoardDoc } from './boardModel.js';

// ===== Factories =====
export function newProject(name) {
    const now = Date.now();
    // Mặc định 'team': cả team MKG xem và sửa được, khớp cách làm production ở Labs.
    // Muốn giữ riêng thì đổi phạm vi trong menu dự án. Dự án CHƯA có trường scope cũng
    // được coi là 'team' (xem SCOPE_DEFAULT trong pb.js) nên dữ liệu cũ tự vào team.
    // ownerId do App gán sau khi biết tài khoản đang đăng nhập.
    return { id: genId('p'), name, scope: 'team', createdAt: now, updatedAt: now };
}

export function newPlanDoc(projectId, name) {
    const now = Date.now();
    return {
        id: genId('d'),
        projectId,
        type: 'plan',
        name,
        plan: { nodes: [], walls: [], rooms: [], calibrated: false },
        notes: [],
        furniture: [],
        settings: {
            thickness: 110, ortho: true, gridSnap: true, gridMinor: 100, gridMajor: 1000,
            doorWidth: 900, windowWidth: 1200, furnitureDefaults: {},
            // Cao độ — dùng khi chưa đo tay. Xem openingV()/ceilingHeight() trong geometry.js
            ceilingH: 3200, slabT: 300, doorH: 2200, windowH: 1400, windowSill: 900,
        },
        view: null, // computed on first open
        thumb: null,
        createdAt: now,
        updatedAt: now,
    };
}

export function newPhotoDoc(projectId, name, photo) {
    const now = Date.now();
    return {
        id: genId('d'),
        projectId,
        type: 'photo',
        name,
        img: photo.base64,
        photoHash: photo.hash, // để sync biết ảnh có đổi hay không, khỏi upload lại
        w: photo.w,
        h: photo.h,
        thumb: photo.thumb,
        lines: [],
        notes: [],
        ratio: null,
        view: null,
        createdAt: now,
        updatedAt: now,
    };
}

// ===== Wall graph mutations =====
/**
 * Add a wall segment between two anchors ({ nodeId|null, x, y }).
 * closed = true when the segment ended on a pre-existing node (loop closed / joined network).
 */
export function addWallSegment(plan, fromAnchor, toAnchor, thickness) {
    let nodes = plan.nodes;
    const ensureNode = (anchor) => {
        if (anchor.nodeId) return { id: anchor.nodeId, existed: true };
        const n = { id: genId('n'), x: anchor.x, y: anchor.y };
        nodes = [...nodes, n];
        return { id: n.id, existed: false };
    };
    const from = ensureNode(fromAnchor);
    const to = ensureNode(toAnchor);
    if (from.id === to.id) {
        return { plan, startNodeId: from.id, endNodeId: to.id, closed: false, added: false };
    }
    const dup = plan.walls.find(w => (w.a === from.id && w.b === to.id) || (w.a === to.id && w.b === from.id));
    if (dup) {
        return { plan: { ...plan, nodes }, startNodeId: from.id, endNodeId: to.id, closed: to.existed, added: false };
    }
    const wall = { id: genId('w'), a: from.id, b: to.id, thickness, openings: [] };
    return {
        plan: { ...plan, nodes, walls: [...plan.walls, wall] },
        startNodeId: from.id,
        endNodeId: to.id,
        closed: to.existed,
        added: true,
    };
}

export function deleteWall(plan, wallId) {
    const walls = plan.walls.filter(w => w.id !== wallId);
    const usedIds = new Set();
    for (const w of walls) { usedIds.add(w.a); usedIds.add(w.b); }
    const nodes = plan.nodes.filter(n => usedIds.has(n.id));
    return { ...plan, walls, nodes };
}

export function moveNode(plan, nodeId, pos) {
    return { ...plan, nodes: plan.nodes.map(n => n.id === nodeId ? { ...n, x: pos.x, y: pos.y } : n) };
}

export function renameRoom(plan, roomId, name) {
    return { ...plan, rooms: (plan.rooms || []).map(r => r.id === roomId ? { ...r, name } : r) };
}

export function setRoomFloorMaterial(plan, roomId, floorMat) {
    const nextMat = floorMat || undefined;
    return {
        ...plan,
        rooms: (plan.rooms || []).map(r => (roomId === '__all__' || r.id === roomId)
            ? { ...r, floorMat: nextMat }
            : r),
    };
}

/**
 * Re-detect rooms from geometry, preserving user-given names
 * (match by node-id key first, then by old label point inside new polygon).
 */
export function recomputeRooms(plan) {
    const faces = detectRooms(plan.nodes, plan.walls);
    const oldRooms = plan.rooms || [];
    const used = new Set();
    const rooms = faces.map(f => {
        const key = [...new Set(f.nodeIds)].sort().join(',');
        let old = oldRooms.find(r => r.key === key && !used.has(r.id));
        if (!old) {
            old = oldRooms.find(r => !used.has(r.id) && Number.isFinite(r.cx) && pointInPolygon({ x: r.cx, y: r.cy }, f.pts));
        }
        if (old) used.add(old.id);
        const lp = labelPoint(f.pts);
        return {
            id: old ? old.id : genId('r'),
            name: old ? old.name : null,
            // Chiều cao thông thủy & hoàn thiện phòng là số ĐO TAY — recompute chạy sau mỗi lần sửa tường,
            // không giữ lại thì sửa một bức tường là mất trắng cấu hình phòng.
            h: old?.h,
            ...(old?.floorMat ? { floorMat: old.floorMat } : {}),
            ...(old?.ceilingType ? { ceilingType: old.ceilingType } : {}),
            ...(old?.baseboard !== undefined ? { baseboard: old.baseboard } : {}),
            ...(old?.paintNotes ? { paintNotes: old.paintNotes } : {}),
            key,
            nodeIds: f.nodeIds,
            area: Math.abs(shoelaceArea(f.pts)),
            perimeter: polygonPerimeter(f.pts),
            cx: lp.x,
            cy: lp.y,
        };
    });
    let n = 1;
    const taken = new Set(rooms.filter(r => r.name).map(r => r.name));
    for (const r of rooms) {
        if (!r.name) {
            while (taken.has(`Phòng ${n}`)) n++;
            r.name = `Phòng ${n}`;
            taken.add(r.name);
        }
    }
    return { ...plan, rooms };
}

// ===== Openings (doors/windows) =====
// wall.openings = [{ id, type:'door'|'window', t:0..1, width, flipped }]
/**
 * Chèn template phòng: góc trên-trái bbox của template đặt tại `at`.
 * Node mới nằm trong `tol` mm của node có sẵn → dùng lại node cũ, và tường trùng
 * thì bỏ qua — nhờ vậy chèn phòng cạnh phòng cũ sẽ dùng chung tường, không đè 2 lớp.
 */
export function insertTemplate(plan, tpl, at, thickness, tol = 150) {
    const idMap = new Map();
    const nodes = [...plan.nodes];
    for (const tn of tpl.nodes) {
        const p = { x: Math.round(at.x + tn.x), y: Math.round(at.y + tn.y) };
        const hit = nodes.find(n => Math.hypot(n.x - p.x, n.y - p.y) <= tol);
        if (hit) {
            idMap.set(tn.id, hit.id);
        } else {
            const nid = genId('n');
            nodes.push({ id: nid, x: p.x, y: p.y });
            idMap.set(tn.id, nid);
        }
    }
    const walls = [...plan.walls];
    let added = 0;
    let shared = 0;
    for (const tw of tpl.walls) {
        const a = idMap.get(tw.a);
        const b = idMap.get(tw.b);
        if (!a || !b || a === b) continue;
        if (walls.some(w => (w.a === a && w.b === b) || (w.a === b && w.b === a))) { shared++; continue; }
        walls.push({ id: genId('w'), a, b, thickness, openings: [] });
        added++;
    }
    return { plan: { ...plan, nodes, walls }, added, shared };
}

export function addOpening(plan, wallId, t, type, width) {
    const openingId = genId('op');
    const walls = plan.walls.map(w => {
        if (w.id !== wallId) return w;
        return { ...w, openings: [...(w.openings || []), { id: openingId, type, t, width, flipped: false }], segLocks: {} };
    });
    return { plan: { ...plan, walls }, openingId };
}

export function removeOpening(plan, wallId, openingId) {
    const walls = plan.walls.map(w => {
        if (w.id !== wallId) return w;
        return { ...w, openings: (w.openings || []).filter(op => op.id !== openingId), segLocks: {} };
    });
    return { ...plan, walls };
}

export function unlockWallSegments(plan, wallId) {
    const walls = plan.walls.map(w => w.id === wallId ? { ...w, segLocks: {} } : w);
    return { ...plan, walls };
}

export function updateOpening(plan, wallId, openingId, changes) {
    const walls = plan.walls.map(w => {
        if (w.id !== wallId) return w;
        return { ...w, openings: (w.openings || []).map(op => op.id === openingId ? { ...op, ...changes } : op) };
    });
    return { ...plan, walls };
}

export function updateRoomProps(plan, roomId, patch = {}) {
    return {
        ...plan,
        rooms: (plan.rooms || []).map(r => (roomId === '__all__' || r.id === roomId) ? { ...r, ...patch } : r),
    };
}

export function updateWallProps(plan, wallId, patch = {}) {
    return {
        ...plan,
        walls: (plan.walls || []).map(w => w.id === wallId ? { ...w, ...patch } : w),
    };
}

/**
 * Rải đều đèn trần (âm trần / rọi / ốp trần) vào bên trong một phòng khép kín.
 * Tôn trọng biên đa giác của phòng (kể cả phòng chữ L không rải ra phần khuyết).
 */
export function buildAutoCeilingLights(plan, room, { kind = 'spotlight', cols = 2, rows = 2, spacingMm = 0, w = 120, d = 120, h = 40, z = 2700 } = {}) {
    if (!room?.nodeIds?.length) return [];
    const nodeById = new Map((plan?.nodes || []).map(n => [n.id, n]));
    const pts = room.nodeIds.map(id => nodeById.get(id)).filter(Boolean);
    if (pts.length < 3) return [];

    const minX = Math.min(...pts.map(p => p.x));
    const maxX = Math.max(...pts.map(p => p.x));
    const minY = Math.min(...pts.map(p => p.y));
    const maxY = Math.max(...pts.map(p => p.y));
    const spanW = Math.max(200, maxX - minX);
    const spanH = Math.max(200, maxY - minY);

    const nCols = spacingMm >= 400
        ? Math.max(1, Math.round(spanW / spacingMm))
        : Math.max(1, Math.min(12, Math.round(cols || 2)));
    const nRows = spacingMm >= 400
        ? Math.max(1, Math.round(spanH / spacingMm))
        : Math.max(1, Math.min(12, Math.round(rows || 2)));

    const out = [];
    for (let r = 0; r < nRows; r++) {
        for (let c = 0; c < nCols; c++) {
            const x = Math.round(minX + ((c + 0.5) / nCols) * spanW);
            const y = Math.round(minY + ((r + 0.5) / nRows) * spanH);
            if (!pointInPolygon({ x, y }, pts)) continue;
            out.push({
                id: genId('f'),
                kind,
                x,
                y,
                w,
                d,
                h,
                z,
                rot: 0,
                rotLock: true,
                autoRoomId: room.id,
            });
        }
    }
    return out;
}
