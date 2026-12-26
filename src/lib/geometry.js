// Pure geometry for plan docs. Coordinate system: 1 unit = 1 mm, y-down (screen).

// Id phải duy nhất GIỮA CÁC THIẾT BỊ, không chỉ trong một phiên: sync khớp record theo
// item_id, nên hai máy sinh cùng id là hai dự án khác nhau ghi đè nhau trên cloud.
// Thời gian (sắp xếp được) + số thứ tự phiên + 4 byte ngẫu nhiên từ CSPRNG.
let __seq = 0;
const rand36 = (bytes) => {
    const b = new Uint8Array(bytes);
    if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(b);
    else for (let i = 0; i < bytes; i++) b[i] = Math.floor(Math.random() * 256);
    return [...b].map(x => x.toString(36).padStart(2, '0')).join('');
};
export const genId = (prefix) =>
    `${prefix}${Date.now().toString(36)}${(__seq++).toString(36)}${rand36(4)}`;

export const dist = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);

export function snapToGrid(pt, step) {
    return { x: Math.round(pt.x / step) * step, y: Math.round(pt.y / step) * step };
}

// Snap pt so the segment prev->pt becomes horizontal or vertical (whichever is closer)
export function snapOrtho(prev, pt) {
    const dx = Math.abs(pt.x - prev.x);
    const dy = Math.abs(pt.y - prev.y);
    return dx >= dy ? { x: pt.x, y: prev.y } : { x: prev.x, y: pt.y };
}

export function findNearbyNode(nodes, pt, tol) {
    let best = null;
    let bestD = tol;
    for (const n of nodes) {
        const d = dist(n, pt);
        if (d <= bestD) { best = n; bestD = d; }
    }
    return best;
}

// 4 corners of the wall rectangle along centerline a->b
export function wallQuad(a, b, thickness) {
    const len = dist(a, b);
    if (len === 0) return [a, a, a, a];
    const nx = -(b.y - a.y) / len;
    const ny = (b.x - a.x) / len;
    const h = thickness / 2;
    return [
        { x: a.x + nx * h, y: a.y + ny * h },
        { x: b.x + nx * h, y: b.y + ny * h },
        { x: b.x - nx * h, y: b.y - ny * h },
        { x: a.x - nx * h, y: a.y - ny * h },
    ];
}

function buildAdjacency(walls) {
    const adj = new Map();
    for (const w of walls) {
        if (!adj.has(w.a)) adj.set(w.a, []);
        if (!adj.has(w.b)) adj.set(w.b, []);
        adj.get(w.a).push({ wall: w, other: w.b });
        adj.get(w.b).push({ wall: w, other: w.a });
    }
    return adj;
}

// Set of node ids reachable from fromNodeId without crossing excludeWallId
export function bfsReachable(walls, fromNodeId, excludeWallId) {
    const adj = buildAdjacency(walls);
    const seen = new Set([fromNodeId]);
    const queue = [fromNodeId];
    while (queue.length) {
        const cur = queue.shift();
        for (const { wall, other } of adj.get(cur) || []) {
            if (excludeWallId && wall.id === excludeWallId) continue;
            if (!seen.has(other)) { seen.add(other); queue.push(other); }
        }
    }
    return seen;
}

function buildConstraintComponent(walls, nodeById, seedId, excludeWallId, isRigidEdgeFn) {
    const seen = new Set([seedId]);
    const queue = [seedId];
    while (queue.length) {
        const cur = queue.shift();
        for (const w of walls) {
            if (w.id === excludeWallId) continue;
            if (w.a !== cur && w.b !== cur) continue;
            const other = w.a === cur ? w.b : w.a;
            if (seen.has(other)) continue;
            const na = nodeById.get(w.a);
            const nb = nodeById.get(w.b);
            if (!na || !nb) continue;
            if (isRigidEdgeFn(w, na, nb)) {
                seen.add(other);
                queue.push(other);
            }
        }
    }
    return seen;
}

/**
 * Sửa chiều dài tường `wallId` về đúng `L` mm:
 *  - Tường đã chỉnh số (`edited: true`) giữ nguyên kích thước.
 *  - Tường chưa đo (`!edited`, hiển thị `≈`) tự co giãn bù sai số.
 *  - Ưu tiên dóng thẳng: giữ tường vuông góc đi theo cả cụm thẳng hàng (tránh xiên chéo góc kề).
 */
export function applyWallLength(plan, wallId, L) {
    const wall = plan.walls.find(w => w.id === wallId);
    if (!wall) return { plan, warning: null };
    const nodeById = new Map(plan.nodes.map(n => [n.id, n]));
    const a = nodeById.get(wall.a);
    const b = nodeById.get(wall.b);
    if (!a || !b) return { plan, warning: null };
    const len = dist(a, b);
    if (len <= 0 || L <= 0) return { plan, warning: null };

    // Tường không được co ngắn hơn tổng bề rộng cửa đang có
    const opsSum = (wall.openings || []).reduce((s, op) => s + op.width, 0);
    if (opsSum > 0 && L < opsSum) {
        return { plan, warning: `Tường phải dài hơn tổng bề rộng cửa (${Math.round(opsSum)}mm)` };
    }

    const rawUx = (b.x - a.x) / len;
    const rawUy = (b.y - a.y) / len;
    // Cho phép tường lệch nhẹ (<= ~7°) vẫn được xử lý như tường thẳng trục (ưu tiên dóng thẳng)
    const AXIS_SLOP = 0.125;
    const nearH = Math.abs(rawUy) <= AXIS_SLOP && Math.abs(rawUx) >= 0.5;
    const nearV = Math.abs(rawUx) <= AXIS_SLOP && Math.abs(rawUy) >= 0.5;

    let warning = null;

    if (nearH || nearV) {
        const axis = nearH ? 'x' : 'y';
        const crossAxis = nearH ? 'y' : 'x';
        const dirSign = nearH ? (rawUx >= 0 ? 1 : -1) : (rawUy >= 0 ? 1 : -1);
        const curAxisSpan = dirSign * (b[axis] - a[axis]);
        const dl = L - curAxisSpan;
        const offAxisErr = a[crossAxis] - b[crossAxis];

        const perpTol = (na, nb) => Math.max(8, Math.abs(nb[axis] - na[axis]) === 0 ? 8 : Math.abs(nb[crossAxis] - na[crossAxis]) * 0.12);

        // Thanh cứng theo trục đo: mọi cạnh vuông góc (giữ thẳng) + mọi cạnh đã chỉnh số (giữ đúng số đo)
        const isRigidWithStraight = (w, na, nb) => {
            if (w.edited) return true;
            const dMain = Math.abs(nb[axis] - na[axis]);
            const dCross = Math.abs(nb[crossAxis] - na[crossAxis]);
            return dCross >= 10 && dMain <= Math.max(8, dCross * 0.12);
        };
        // Fallback nếu vòng quá ràng buộc: ưu tiên giữ đúng mọi cạnh đã đo (`edited`) + cạnh vuông góc trực tiếp của b
        const isRigidEditedOnly = (w) => !!w.edited;

        let compA = buildConstraintComponent(plan.walls, nodeById, wall.a, wall.id, isRigidWithStraight);
        let compB = buildConstraintComponent(plan.walls, nodeById, wall.b, wall.id, isRigidWithStraight);

        let moveNodes = null;
        let moveSign = 1; // +1 = dịch compB theo +dl, -1 = dịch compA theo -dl

        if (!compB.has(wall.a)) {
            // Cả 2 cụm tách nhau qua các tường song song chưa đo (≈)
            const editedTouching = (set) => plan.walls.reduce((cnt, w) => (
                w.id !== wall.id && w.edited && (set.has(w.a) || set.has(w.b)) ? cnt + 1 : cnt
            ), 0);
            const reachB = bfsReachable(plan.walls, wall.b, wall.id);
            if (!reachB.has(wall.a)) {
                moveNodes = reachB;
                moveSign = 1;
            } else if (editedTouching(compA) > editedTouching(compB)) {
                // Giữ phía có nhiều cạnh đã đo cố định hơn, co giãn phía ít ràng buộc (≈)
                moveNodes = compB;
                moveSign = 1;
            } else if (editedTouching(compB) > editedTouching(compA)) {
                moveNodes = compA;
                moveSign = -1;
            } else {
                moveNodes = compB;
                moveSign = 1;
            }
        } else {
            // Vòng khép kín toàn cạnh đã đo hoặc vuông góc: thả cạnh vuông góc chưa đo xa để bảo toàn các cạnh đã đo (`edited`)
            compA = buildConstraintComponent(plan.walls, nodeById, wall.a, wall.id, isRigidEditedOnly);
            compB = buildConstraintComponent(plan.walls, nodeById, wall.b, wall.id, isRigidEditedOnly);
            if (!compB.has(wall.a)) {
                // Giữ thêm các đỉnh nối qua tường vuông góc trực tiếp của nút dịch chuyển (nếu không chạm `compA`) để cạnh kề vẫn thẳng
                const targetSet = new Set(compB);
                for (const w of plan.walls) {
                    if (w.id === wall.id) continue;
                    const na = nodeById.get(w.a), nb = nodeById.get(w.b);
                    if (!na || !nb) continue;
                    const isPerp = Math.abs(nb[axis] - na[axis]) <= Math.max(8, Math.abs(nb[crossAxis] - na[crossAxis]) * 0.12);
                    if (!isPerp) continue;
                    if (targetSet.has(w.a) && !compA.has(w.b)) targetSet.add(w.b);
                    if (targetSet.has(w.b) && !compA.has(w.a)) targetSet.add(w.a);
                }
                moveNodes = targetSet;
                moveSign = 1;
            } else {
                // Toàn bộ chu tuyến đều là cạnh đã đo -> cảnh báo xung đột nhẹ và kéo riêng đầu b + cạnh vuông góc chưa đo
                moveNodes = new Set([wall.b]);
                for (const w of plan.walls) {
                    if (w.id === wall.id || w.edited) continue;
                    const other = w.a === wall.b ? w.b : (w.b === wall.b ? w.a : null);
                    if (!other || other === wall.a) continue;
                    const na = nodeById.get(w.a), nb = nodeById.get(w.b);
                    if (na && nb && Math.abs(nb[axis] - na[axis]) <= Math.max(8, Math.abs(nb[crossAxis] - na[crossAxis]) * 0.12)) {
                        moveNodes.add(other);
                    }
                }
                moveSign = 1;
                warning = 'Các tường song song đều đã nhập số đo — kích thước cạnh kề tự co giãn theo.';
            }
        }

        const shiftMain = moveSign * dirSign * dl;
        // Nếu chính bức tường này đang hơi lệch trục (<= 7°), dóng thẳng trục còn lại về đúng mặt bằng nếu phía dịch chuyển không kéo đứt tường đã đo
        let shiftCrossNodes = null;
        if (Math.abs(offAxisErr) > 0.2) {
            const crossComp = buildConstraintComponent(plan.walls, nodeById, moveSign === 1 ? wall.b : wall.a, wall.id, (w, na, nb) => {
                if (w.edited) return true;
                const dMain = Math.abs(nb[axis] - na[axis]);
                const dCross = Math.abs(nb[crossAxis] - na[crossAxis]);
                return dMain >= 10 && dCross <= Math.max(8, dMain * 0.12);
            });
            const anchorSide = moveSign === 1 ? wall.a : wall.b;
            if (!crossComp.has(anchorSide)) {
                shiftCrossNodes = crossComp;
            }
        }

        const newNodes = plan.nodes.map(n => {
            let nextX = n.x;
            let nextY = n.y;
            if (moveNodes.has(n.id)) {
                if (axis === 'x') nextX += shiftMain;
                else nextY += shiftMain;
            }
            if (shiftCrossNodes && shiftCrossNodes.has(n.id)) {
                const crossDelta = moveSign === 1 ? offAxisErr : -offAxisErr;
                if (crossAxis === 'x') nextX += crossDelta;
                else nextY += crossDelta;
            }
            return (nextX !== n.x || nextY !== n.y)
                ? { ...n, x: Math.round(nextX * 10) / 10, y: Math.round(nextY * 10) / 10 }
                : n;
        });
        const newWalls = plan.walls.map(w => w.id === wallId ? { ...w, edited: true } : w);
        return { plan: { ...plan, nodes: newNodes, walls: newWalls }, warning };
    }

    // Tường chéo góc (> 7°) giữ nguyên hướng tường đang có
    const dl = L - len;
    if (Math.abs(dl) < 0.001) return { plan, warning: null };
    const delta = { x: rawUx * dl, y: rawUy * dl };
    const reach = bfsReachable(plan.walls, wall.b, wall.id);
    const moved = !reach.has(wall.a) ? reach : new Set([wall.b]);
    if (reach.has(wall.a)) {
        warning = 'Tường nằm chéo góc trong vòng khép kín — các tường kề sẽ tự thay đổi theo.';
    }
    const newNodes = plan.nodes.map(n => moved.has(n.id) ? { ...n, x: n.x + delta.x, y: n.y + delta.y } : n);
    const newWalls = plan.walls.map(w => w.id === wallId ? { ...w, edited: true } : w);
    return { plan: { ...plan, nodes: newNodes, walls: newWalls }, warning };
}

/**
 * Snap toạ độ khi kéo đỉnh góc `nodeId`:
 *  1) Ưu tiên dóng thẳng trục X/Y với đỉnh kề trực tiếp (để tường nối không bị xiên).
 *  2) Tiếp theo dóng thẳng với mọi đỉnh khác trên mặt bằng.
 *  3) Chỉ rơi về bắt lưới trên trục CHƯA dóng thẳng — tránh làm méo tường có số đo lẻ (VD 300, 4206).
 * Trả về { x, y, guides } để vẽ đường gióng thẳng khi kéo.
 */
export function snapNodeDrag(plan, nodeId, rawPt, { scale = 0.1, gridStep = 100, gridSnap = true } = {}) {
    const nodes = plan?.nodes || [];
    const walls = plan?.walls || [];
    const neighborIds = new Set();
    for (const w of walls) {
        if (w.a === nodeId) neighborIds.add(w.b);
        else if (w.b === nodeId) neighborIds.add(w.a);
    }

    const neighborTol = Math.max(120, 22 / Math.max(scale, 0.02));
    const otherTol = Math.max(80, 14 / Math.max(scale, 0.02));

    let bestX = null;
    let bestXDist = Infinity;
    let bestXNode = null;
    let bestY = null;
    let bestYDist = Infinity;
    let bestYNode = null;

    // Ưu tiên 1: dóng thẳng với các đỉnh nối trực tiếp qua tường
    for (const n of nodes) {
        if (n.id === nodeId) continue;
        const isNeigh = neighborIds.has(n.id);
        const tol = isNeigh ? neighborTol : otherTol;
        const dx = Math.abs(rawPt.x - n.x);
        const dy = Math.abs(rawPt.y - n.y);
        // Trọng số ưu tiên đỉnh kề (giảm 0.35x khoảng cách) so với đỉnh xa
        const wx = isNeigh ? dx * 0.35 : dx + 5;
        const wy = isNeigh ? dy * 0.35 : dy + 5;
        if (dx <= tol && wx < bestXDist) {
            bestXDist = wx;
            bestX = n.x;
            bestXNode = n;
        }
        if (dy <= tol && wy < bestYDist) {
            bestYDist = wy;
            bestY = n.y;
            bestYNode = n;
        }
    }

    const finalX = bestX !== null
        ? bestX
        : (gridSnap ? Math.round(rawPt.x / gridStep) * gridStep : Math.round(rawPt.x));
    const finalY = bestY !== null
        ? bestY
        : (gridSnap ? Math.round(rawPt.y / gridStep) * gridStep : Math.round(rawPt.y));

    const guides = [];
    if (bestX !== null && bestXNode) {
        guides.push({ axis: 'x', x1: bestX, y1: finalY, x2: bestX, y2: bestXNode.y });
    }
    if (bestY !== null && bestYNode) {
        guides.push({ axis: 'y', x1: finalX, y1: bestY, x2: bestYNode.x, y2: bestY });
    }
    return { x: finalX, y: finalY, guides };
}

/**
 * Nắn thẳng một bức tường hoặc tất cả tường gần vuông góc (<= maxDeg°) trong mặt bằng
 * mà vẫn tôn trọng tối đa các tường đã nhập số đo (`edited: true`).
 */
export function straightenWall(plan, wallId) {
    const wall = (plan?.walls || []).find(w => w.id === wallId);
    if (!wall) return plan;
    const nodeById = new Map((plan.nodes || []).map(n => [n.id, n]));
    const a = nodeById.get(wall.a);
    const b = nodeById.get(wall.b);
    if (!a || !b) return plan;
    const L = Math.round(dist(a, b));
    if (L <= 0) return plan;
    const dx = Math.abs(b.x - a.x);
    const dy = Math.abs(b.y - a.y);
    const axis = dx >= dy ? 'x' : 'y';
    const crossAxis = axis === 'x' ? 'y' : 'x';
    const crossErrFromBToA = a[crossAxis] - b[crossAxis];
    if (Math.abs(crossErrFromBToA) < 0.5) return plan;

    const isCrossRigid = (w, na, nb) => {
        if (w.edited) return true;
        const dMain = Math.abs(nb[axis] - na[axis]);
        const dCross = Math.abs(nb[crossAxis] - na[crossAxis]);
        return dMain >= 10 && dCross <= Math.max(8, dMain * 0.12);
    };
    const reachA = buildConstraintComponent(plan.walls, nodeById, wall.a, wall.id, isCrossRigid);
    const reachB = buildConstraintComponent(plan.walls, nodeById, wall.b, wall.id, isCrossRigid);

    let moveNodes = null;
    let deltaCross = crossErrFromBToA;

    if (!reachA.has(wall.b) && !reachB.has(wall.a)) {
        const editedCount = (set) => plan.walls.reduce((cnt, w) => (
            w.id !== wall.id && w.edited && (set.has(w.a) || set.has(w.b)) ? cnt + 1 : cnt
        ), 0);
        if (editedCount(reachB) > editedCount(reachA)) {
            moveNodes = reachA;
            deltaCross = -crossErrFromBToA;
        } else {
            moveNodes = reachB;
            deltaCross = crossErrFromBToA;
        }
    } else {
        // Nếu bị liên kết vòng, ưu tiên giữ đầu nào nối tường `edited`
        const hasEditedA = plan.walls.some(w => w.id !== wall.id && w.edited && (w.a === wall.a || w.b === wall.a));
        const hasEditedB = plan.walls.some(w => w.id !== wall.id && w.edited && (w.a === wall.b || w.b === wall.b));
        if (hasEditedB && !hasEditedA) {
            moveNodes = new Set([wall.a]);
            deltaCross = -crossErrFromBToA;
        } else {
            moveNodes = new Set([wall.b]);
            deltaCross = crossErrFromBToA;
        }
    }

    const newNodes = plan.nodes.map(n => {
        if (!moveNodes.has(n.id)) return n;
        return crossAxis === 'y'
            ? { ...n, y: Math.round((n.y + deltaCross) * 10) / 10 }
            : { ...n, x: Math.round((n.x + deltaCross) * 10) / 10 };
    });
    return { ...plan, nodes: newNodes };
}

// ===== Segment dimensions: đoạn tường xen kẽ cửa =====
// Luật: tổng chiều dài tường CỐ ĐỊNH. Sửa 1 đoạn → cửa kề bù chênh lệch.
// Ngược lại, sửa nhãn TỔNG tường (applyWallLength) → tường dãn/co, cửa giữ bề rộng.

export const MIN_OPENING = 300; // mm — bề rộng cửa nhỏ nhất còn có nghĩa

/**
 * Chuỗi đoạn/cửa dọc tim tường theo thứ tự node a → b.
 * Trả về [{ kind:'seg'|'op', idx, len, from, to, opId?, type? }]
 * Luôn bắt đầu và kết thúc bằng 'seg' (có thể len = 0).
 */
export function wallSegments(wall, wallLen) {
    const ops = (wall.openings || [])
        .map(op => ({ ...op, c: op.t * wallLen }))
        .sort((x, y) => x.c - y.c);
    const out = [];
    let cursor = 0;
    let segIdx = 0;
    ops.forEach((op, i) => {
        const start = op.c - op.width / 2;
        const end = op.c + op.width / 2;
        out.push({ kind: 'seg', idx: segIdx++, len: start - cursor, from: cursor, to: start });
        out.push({ kind: 'op', idx: i, opId: op.id, type: op.type, len: op.width, from: start, to: end });
        cursor = end;
    });
    out.push({ kind: 'seg', idx: segIdx, len: wallLen - cursor, from: cursor, to: wallLen });
    return out;
}

// ===== Mặt đứng (khai triển tường) =====
// Chiều ngang tái dùng nguyên wallSegments/applySegmentLength ở trên.
// Chiều đứng soi gương đúng luật đó: chiều cao trần CỐ ĐỊNH, sửa một chặng thì
// phần lanh tô phía trên cửa bù — vì ngoài công trường KTS bắn 2 phát laser độc
// lập (bệ cửa và mép trên cửa), phần lên trần là phần không ai đo.

export const H_DEFAULT = 3200;      // thông thủy mặc định
export const SLAB_DEFAULT = 300;    // bề dày sàn/dầm vẽ trên trần
export const MIN_OPENING_H = 600;   // chiều cao ô cửa nhỏ nhất còn có nghĩa
// Đồ cách mặt trong tường xa hơn ngưỡng này thì không còn "thuộc" mặt tường đó —
// bằng bề rộng lối đi tối thiểu. Rộng hơn thì sofa giữa phòng lọt vào bản khai
// triển tường, chật hơn thì mất tủ kê hụt khỏi chân tường.
export const NEAR_WALL = 600;

/**
 * Cao độ ô cửa. Doc cũ không có sill/h vẫn ra số đúng nghiệp vụ.
 * `assumed` = đang là số suy đoán, chưa ai đo — UI phải phân biệt với số đã nhập.
 */
export function openingV(op, settings = {}) {
    const isDoor = op.type === 'door';
    const sill = Number.isFinite(op.sill) ? op.sill : (isDoor ? 0 : (settings.windowSill ?? 900));
    const h = Number.isFinite(op.h) ? op.h : (isDoor ? (settings.doorH ?? 2200) : (settings.windowH ?? 1400));
    return { sill, h, top: sill + h, assumed: !Number.isFinite(op.h) };
}

/** Chiều cao trần hiệu dụng của một mặt: ưu tiên số đã đo cho phòng đó. */
export function ceilingHeight(room, settings = {}) {
    return Number.isFinite(room?.h) ? room.h : (settings.ceilingH ?? H_DEFAULT);
}

/** Chuỗi cao độ của một ô cửa: bệ → ô cửa → lanh tô. Tổng luôn = H. */
export function openingVChain(op, H, settings) {
    const { sill, h } = openingV(op, settings);
    return [
        { kind: 'sill', len: sill },
        { kind: 'op', len: h },
        { kind: 'head', len: H - sill - h },
    ];
}

/**
 * Sửa một chặng cao độ của ô cửa. H cố định — 'head' (lanh tô) bù trước,
 * không đủ thì 'sill' bù. part: 'sill' | 'op' | 'head' | 'top' (cốt đỉnh cửa).
 */
export function applyOpeningVertical(plan, wallId, opId, part, value, H, settings) {
    const wall = plan.walls.find(w => w.id === wallId);
    if (!wall) return { plan, warning: null };
    const op = (wall.openings || []).find(o => o.id === opId);
    if (!op) return { plan, warning: null };
    if (value < 0) return { plan, warning: 'Số đo không hợp lệ' };

    const cur = openingV(op, settings);
    let sill = cur.sill;
    let h = cur.h;

    if (part === 'sill') {
        // Giữ chiều cao ô cửa, chỉ nâng/hạ cả ô — lanh tô tự co giãn.
        sill = value;
    } else if (part === 'top') {
        // Cốt đỉnh cửa: phép đo laser thứ hai. Giữ bệ, đổi chiều cao ô.
        h = value - sill;
    } else if (part === 'op') {
        h = value;
    } else if (part === 'head') {
        h = H - sill - value;
    } else {
        return { plan, warning: null };
    }

    if (h < MIN_OPENING_H) {
        return { plan, warning: `Ô cửa sẽ chỉ còn ${Math.round(h)}mm — tối thiểu ${MIN_OPENING_H}mm` };
    }
    if (sill < 0) return { plan, warning: 'Bệ cửa không thể âm' };
    if (sill + h > H) {
        return { plan, warning: `Vượt chiều cao trần ${Math.round(H)}mm — sửa chiều cao trần trước` };
    }

    const walls = plan.walls.map(w => w.id !== wallId ? w : {
        ...w,
        elev: true,
        openings: (w.openings || []).map(o => o.id !== opId
            ? o : { ...o, sill: Math.round(sill), h: Math.round(h) }),
    });
    return { plan: { ...plan, walls }, warning: null };
}

/**
 * Đặt chiều cao thông thủy cho một phòng. Chặn khi thấp hơn ô cửa cao nhất —
 * đối xứng với applyWallLength chặn tường ngắn hơn tổng bề rộng cửa.
 */
export function applyCeilingHeight(plan, roomId, H, settings) {
    if (!(H > 0)) return { plan, warning: 'Chiều cao không hợp lệ' };
    const room = (plan.rooms || []).find(r => r.id === roomId);
    if (!room) return { plan, warning: null };
    const nodeIds = new Set(room.nodeIds || []);
    let tallest = 0;
    let tallestName = '';
    for (const w of plan.walls) {
        if (!nodeIds.has(w.a) || !nodeIds.has(w.b)) continue;
        for (const op of (w.openings || [])) {
            const { top } = openingV(op, settings);
            if (top > tallest) { tallest = top; tallestName = op.type === 'door' ? 'cửa đi' : 'cửa sổ'; }
        }
    }
    if (tallest > H) {
        return { plan, warning: `Trần phải cao hơn đỉnh ${tallestName} (${Math.round(tallest)}mm)` };
    }
    const rooms = (plan.rooms || []).map(r => r.id === roomId ? { ...r, h: Math.round(H) } : r);
    return { plan: { ...plan, rooms }, warning: null };
}

/**
 * Khung chiếu của một mặt đứng: hệ toạ độ (u dọc tường, z cao độ) + phía đứng nhìn.
 * `side` = +1 khi người xem ở phía pháp tuyến n. `toU` lật trục khi đứng phía ngược
 * lại — thiếu phép lật này thì bản khai triển bị lật gương, cửa nhảy từ trái sang phải.
 */
export function wallFrame(plan, wallId, room) {
    const w = plan.walls.find(x => x.id === wallId);
    if (!w) return null;
    const nodeById = new Map(plan.nodes.map(n => [n.id, n]));
    const a = nodeById.get(w.a);
    const b = nodeById.get(w.b);
    if (!a || !b) return null;
    const len = dist(a, b);
    if (len <= 0) return null;
    const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
    const nx = -uy, ny = ux;
    const side = room && Number.isFinite(room.cx)
        ? (Math.sign((room.cx - a.x) * nx + (room.cy - a.y) * ny) || 1)
        : 1;
    return {
        wall: w, a, b, len, ux, uy, nx, ny, side,
        toU: (u) => side > 0 ? u : len - u,
    };
}

/**
 * Chiếu một món nội thất lên mặt đứng. Trả về null nếu món không thuộc mặt này.
 * `touching` = áp sát tường (vẽ nét liền); ngược lại đứng trước tường (nét đứt).
 */
export function projectItemOnWall(frame, item, size) {
    const { a, ux, uy, nx, ny, len, side, wall } = frame;
    const th = ((item.rot || 0) * Math.PI) / 180;
    const cs = Math.cos(th), sn = Math.sin(th);
    const hw = (size.w || 600) / 2, hd = (size.d || 600) / 2;
    const us = [], qs = [];
    for (const [lx, ly] of [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]]) {
        // khớp phép quay của Konva (y hướng xuống) — giống hệt dxf.js
        const px = item.x + lx * cs - ly * sn;
        const py = item.y + lx * sn + ly * cs;
        us.push((px - a.x) * ux + (py - a.y) * uy);
        qs.push(((px - a.x) * nx + (py - a.y) * ny) * side);
    }
    const u0 = Math.min(...us), u1 = Math.max(...us);
    const qNear = Math.min(...qs), qFar = Math.max(...qs);
    const half = (wall.thickness || 110) / 2;
    if (qFar < half - 50) return null;            // nằm bên kia tường
    if (qNear > half + NEAR_WALL) return null;    // quá xa, không thuộc mặt này
    if (u1 < 0 || u0 > len) return null;
    const gap = qNear - half;
    return {
        u0: side > 0 ? u0 : len - u1,
        u1: side > 0 ? u1 : len - u0,
        gap,
        touching: gap <= 50,
    };
}

/**
 * Các mặt của một phòng, đã sắp thứ tự đọc được: A = tường có cửa đi rộng nhất
 * (hoặc tường dài nhất), rồi quay theo chiều kim đồng hồ trên màn hình.
 */
export function roomFaces(plan, room) {
    if (!room?.nodeIds?.length) return [];
    const ids = room.nodeIds;
    const faces = [];
    for (let i = 0; i < ids.length; i++) {
        const a = ids[i], b = ids[(i + 1) % ids.length];
        const w = plan.walls.find(x => (x.a === a && x.b === b) || (x.a === b && x.b === a));
        if (!w || faces.some(f => f.wallId === w.id)) continue;
        // Cạnh cột không phải một mặt đứng riêng — trong hồ sơ nội thất nó là phần hồi
        // của mặt tường kề. Tính riêng thì sinh ra mặt "E, F" rộng 220mm, vô nghĩa.
        if (w.column) continue;
        const fr = wallFrame(plan, w.id, room);
        if (!fr) continue;
        const doorW = (w.openings || [])
            .filter(o => o.type === 'door')
            .reduce((m, o) => Math.max(m, o.width), 0);
        // góc hướng nhìn (từ phòng ra tường), mốc 0 = nhìn lên, quay thuận kim đồng hồ
        const vx = -fr.nx * fr.side, vy = -fr.ny * fr.side;
        faces.push({ wallId: w.id, len: fr.len, doorW, angle: (Math.atan2(vx, -vy) + 2 * Math.PI) % (2 * Math.PI) });
    }
    if (!faces.length) return [];
    faces.sort((p, r) => p.angle - r.angle);
    let start = faces.reduce((best, f, i) =>
        f.doorW > faces[best].doorW || (f.doorW === faces[best].doorW && f.len > faces[best].len) ? i : best, 0);
    const rotated = [...faces.slice(start), ...faces.slice(0, start)];
    return rotated.map((f, i) => ({ ...f, label: String.fromCharCode(65 + i) }));
}

/** Khung ảnh khi xuất một mặt đứng — chừa chỗ cho chuỗi kích thước và nhãn cốt. */
export function bboxOfElevation(len, H, slabT = SLAB_DEFAULT) {
    const pad = 900;
    return { x: -pad, y: -(H + slabT) - pad, width: len + pad * 2, height: H + slabT + pad * 2 };
}

/**
 * Tìm mặt đứng cho một bức tường bất kỳ (kể cả tường chữ L / U hoặc tường rời chưa khép phòng).
 * Nếu tường thuộc một phòng khép kín -> trả về toàn bộ các mặt phòng đó;
 * Ngược lại -> tạo danh sách mặt đứng cho cụm tường rời/hở để vẫn khảo sát được.
 */
export function planElevationFaces(plan, focusWallId = null) {
    const rooms = plan?.rooms || [];
    if (focusWallId) {
        const w = (plan?.walls || []).find(x => x.id === focusWallId);
        if (w) {
            const owner = rooms.find(r => {
                const ids = r.nodeIds || [];
                for (let i = 0; i < ids.length; i++) {
                    const a = ids[i], b = ids[(i + 1) % ids.length];
                    if ((w.a === a && w.b === b) || (w.a === b && w.b === a)) return true;
                }
                return false;
            });
            if (owner) {
                const faces = roomFaces(plan, owner);
                if (faces.some(f => f.wallId === focusWallId)) {
                    return { roomId: owner.id, faces, wallId: focusWallId };
                }
            }
        }
    } else if (rooms.length > 0) {
        const faces = roomFaces(plan, rooms[0]);
        if (faces.length > 0) {
            return { roomId: rooms[0].id, faces, wallId: faces[0].wallId };
        }
    }

    const faces = [];
    let idx = 0;
    for (const w of (plan?.walls || [])) {
        if (w.column) continue;
        const fr = wallFrame(plan, w.id, null);
        if (!fr || fr.len < 50) continue;
        faces.push({
            wallId: w.id,
            len: fr.len,
            doorW: (w.openings || []).filter(o => o.type === 'door').reduce((m, o) => Math.max(m, o.width), 0),
            label: String.fromCharCode(65 + idx),
        });
        idx++;
    }
    if (!faces.length) return null;
    const pickedId = (focusWallId && faces.some(f => f.wallId === focusWallId))
        ? focusWallId
        : faces[0].wallId;
    return { roomId: null, faces, wallId: pickedId };
}

/**
 * Quy đổi vị trí trên Mặt đứng (uLeftView cách mép trái, cao độ zBottom từ sàn)
 * sang toạ độ Mặt bằng (x, y, z, rot) để đồng bộ hai chiều Mặt đứng <-> Mặt bằng.
 */
export function placeItemOnWallFrame(frame, itemSize, uLeftView, zBottom, opts = {}) {
    if (!frame) return null;
    const half = (frame.wall.thickness || 110) / 2;
    const w = Math.max(10, Number(itemSize?.w) || 100);
    const d = Math.max(10, Number(itemSize?.d) || 50);
    const uCenterView = opts.byCenter ? Number(uLeftView) : (Number(uLeftView) + w / 2);
    const uPlan = frame.toU(uCenterView);
    const qSigned = (half + Math.max(0, Number(opts.wallGap) || 0) + d / 2) * frame.side;
    const x = Math.round(frame.a.x + frame.ux * uPlan + frame.nx * qSigned);
    const y = Math.round(frame.a.y + frame.uy * uPlan + frame.ny * qSigned);
    const rot = Math.round(((Math.atan2(frame.side * frame.uy, frame.side * frame.ux) * 180) / Math.PI) * 10) / 10;
    const z = Math.max(0, Math.round(Number(zBottom) || 0));
    return { x, y, z, rot };
}

/**
 * Sinh chuỗi các kích thước cần đo theo thứ tự cho chế độ "Đo lần lượt Mặt đứng":
 *  1) Cao trần -> 2) Chuỗi ngang & cao độ cửa (trái -> phải) -> 3) Cao độ & vị trí điện/nước/đồ treo tường.
 */
export function elevationMeasureSteps(frame, room, furniture = [], settings = {}, resolveCatalogItem = null) {
    if (!frame) return [];
    const { wall, len, toU } = frame;
    const H = ceilingHeight(room, settings);
    const steps = [];

    steps.push({
        id: 'ceil',
        kind: 'ceiling',
        title: `Cao trần thông thủy${room?.name ? ` (${room.name})` : ''}`,
        shortLabel: 'Cao trần',
        cur: Math.round(H),
        measured: room ? Number.isFinite(room.h) : Number.isFinite(settings.ceilingH),
        allowZero: false,
    });

    const chain = wallSegments(wall, len);
    const visualChain = chain.map(s => {
        const ua = toU(s.from), ub = toU(s.to);
        return { ...s, v0: Math.min(ua, ub), v1: Math.max(ua, ub) };
    }).sort((p, q) => p.v0 - q.v0);

    if (!(wall.openings || []).length) {
        steps.push({
            id: `wall-${wall.id}`,
            kind: 'wall_len',
            wallId: wall.id,
            title: 'Chiều dài mặt tường',
            shortLabel: 'Dài tường',
            cur: Math.round(len),
            measured: !!wall.edited,
            allowZero: false,
        });
    } else {
        for (const s of visualChain) {
            if (s.kind === 'seg' && s.len >= 1) {
                steps.push({
                    id: `seg-${s.idx}`,
                    kind: 'elev_seg',
                    wallId: wall.id,
                    segIdx: s.idx,
                    title: 'Đoạn tường ngang',
                    shortLabel: 'Đoạn tường',
                    cur: Math.round(s.len),
                    measured: !!wall.segLocks?.[s.idx],
                    allowZero: false,
                });
            } else if (s.kind === 'op') {
                const op = (wall.openings || []).find(o => o.id === s.opId);
                if (!op) continue;
                const { sill, h, top, assumed } = openingV(op, settings);
                const isWin = op.type !== 'door';
                if (isWin || sill > 0) {
                    steps.push({
                        id: `sill-${op.id}`,
                        kind: 'op_v',
                        wallId: wall.id,
                        opId: op.id,
                        part: 'sill',
                        title: `Bệ ${isWin ? 'cửa sổ' : 'ô cửa'} (từ sàn)`,
                        shortLabel: 'Bệ cửa',
                        cur: Math.round(sill),
                        measured: !assumed,
                        allowZero: true,
                    });
                    steps.push({
                        id: `top-${op.id}`,
                        kind: 'op_v',
                        wallId: wall.id,
                        opId: op.id,
                        part: 'top',
                        title: 'Cốt đỉnh cửa (▽ từ sàn)',
                        shortLabel: 'Đỉnh cửa',
                        cur: Math.round(top),
                        measured: !assumed,
                        allowZero: false,
                    });
                } else {
                    steps.push({
                        id: `h-${op.id}`,
                        kind: 'op_v',
                        wallId: wall.id,
                        opId: op.id,
                        part: 'op',
                        title: 'Chiều cao cửa đi',
                        shortLabel: 'Cao cửa',
                        cur: Math.round(h),
                        measured: !assumed,
                        allowZero: false,
                    });
                }
                steps.push({
                    id: `opw-${op.id}`,
                    kind: 'op_w',
                    wallId: wall.id,
                    opId: op.id,
                    title: `Bề rộng ${isWin ? 'cửa sổ' : 'cửa đi'}`,
                    shortLabel: 'Rộng cửa',
                    cur: Math.round(op.width),
                    measured: true,
                    allowZero: false,
                });
            }
        }
    }

    const wallItems = [];
    for (const it of (furniture || [])) {
        const cat = resolveCatalogItem ? resolveCatalogItem(it.kind) : null;
        const size = { w: it.w || cat?.w || 600, d: it.d || cat?.d || 600 };
        const pr = projectItemOnWall(frame, it, size);
        if (!pr) continue;
        const h = it.h ?? cat?.h ?? 800;
        const z = Number.isFinite(it.z) ? it.z : (Number.isFinite(cat?.z) ? cat.z : 0);
        const uLeft = Math.min(pr.u0, pr.u1);
        wallItems.push({ it, cat, size, pr, h, z, uLeft });
    }
    wallItems.sort((p, q) => p.uLeft - q.uLeft);

    for (const wi of wallItems) {
        const name = wi.cat?.name || wi.it.name || 'Thiết bị';
        const isWallPoint = wi.cat?.mount === 'wall' || wi.z > 0 || wi.h < 450;
        if (isWallPoint) {
            steps.push({
                id: `fz-${wi.it.id}`,
                kind: 'furn_z',
                furnId: wi.it.id,
                title: `${name} · Cao độ từ sàn (+Z)`,
                shortLabel: `+Z ${name}`,
                cur: Math.round(wi.z),
                measured: true,
                allowZero: true,
            });
        }
        steps.push({
            id: `fl-${wi.it.id}`,
            kind: 'furn_left',
            furnId: wi.it.id,
            title: `${name} · Cách mép trái tường`,
            shortLabel: `← ${name}`,
            cur: Math.round(wi.uLeft),
            measured: true,
            allowZero: true,
        });
    }

    return steps;
}

// Rebuild openings từ mảng chiều dài mới của chuỗi; validate trước khi ghi.
function rebuildChain(wall, wallLen, chain, newLens) {
    for (let i = 0; i < chain.length; i++) {
        const min = chain[i].kind === 'op' ? MIN_OPENING : 0;
        if (newLens[i] < min - 0.5) {
            return {
                error: chain[i].kind === 'op'
                    ? `Cửa sẽ chỉ còn ${Math.round(newLens[i])}mm — tối thiểu ${MIN_OPENING}mm`
                    : 'Số đo vượt quá chiều dài tường',
            };
        }
    }
    const byId = new Map((wall.openings || []).map(o => [o.id, o]));
    const openings = [];
    let cur = 0;
    for (let i = 0; i < chain.length; i++) {
        const L = newLens[i];
        if (chain[i].kind === 'op') {
            const orig = byId.get(chain[i].opId);
            openings.push({ ...orig, width: Math.round(L), t: (cur + L / 2) / wallLen });
        }
        cur += L;
    }
    return { openings };
}

/**
 * Tính vector pháp tuyến (nx, ny) hướng RA BÊN NGOÀI phòng/mặt bằng cho bức tường.
 * Nếu tường bao 1 phòng -> luôn hướng ra phía ngoài phòng; nếu mặt bằng chưa khép kín -> hướng ra ngoài trọng tâm.
 */
export function wallOutwardNormal(plan, wall) {
    const nodes = plan?.nodes || [];
    const nodeById = new Map(nodes.map(n => [n.id, n]));
    const a = nodeById.get(wall?.a);
    const b = nodeById.get(wall?.b);
    if (!a || !b) return { nx: 0, ny: -1, ux: 1, uy: 0, a, b, len: 0 };
    const len = dist(a, b);
    if (len <= 0) return { nx: 0, ny: -1, ux: 1, uy: 0, a, b, len: 0 };
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    let nx = -uy, ny = ux;
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;

    const hasWallEdge = (room) => {
        const ids = room?.nodeIds || [];
        for (let i = 0; i < ids.length; i++) {
            const u = ids[i];
            const v = ids[(i + 1) % ids.length];
            if ((u === wall.a && v === wall.b) || (u === wall.b && v === wall.a)) return true;
        }
        return false;
    };

    const containingRooms = (plan?.rooms || []).filter(hasWallEdge);
    if (containingRooms.length === 1) {
        const r = containingRooms[0];
        const rIds = r.nodeIds || [];
        const rPts = rIds.map(id => nodeById.get(id)).filter(Boolean);
        let matched = false;
        if (rPts.length >= 3) {
            const areaSign = shoelaceArea(rPts) >= 0 ? 1 : -1;
            for (let i = 0; i < rIds.length; i++) {
                const u = rIds[i], v = rIds[(i + 1) % rIds.length];
                if ((u === wall.a && v === wall.b) || (u === wall.b && v === wall.a)) {
                    const pu = nodeById.get(u), pv = nodeById.get(v);
                    const l = pu && pv ? dist(pu, pv) : 0;
                    if (l > 0) {
                        const dx = (pv.x - pu.x) / l;
                        const dy = (pv.y - pu.y) / l;
                        // Ngược dấu edgeInNormal để luôn hướng RA NGOÀI phòng kể cả với phòng chữ L / chữ U lõm
                        nx = areaSign * dy;
                        ny = -areaSign * dx;
                        matched = true;
                        break;
                    }
                }
            }
        }
        if (!matched && Number.isFinite(r.cx) && Number.isFinite(r.cy)) {
            if ((mx - r.cx) * nx + (my - r.cy) * ny < 0) {
                nx = -nx;
                ny = -ny;
            }
        }
    } else if (containingRooms.length === 0 && nodes.length >= 3) {
        const cx = nodes.reduce((s, n) => s + n.x, 0) / nodes.length;
        const cy = nodes.reduce((s, n) => s + n.y, 0) / nodes.length;
        if ((mx - cx) * nx + (my - cy) * ny < 0) {
            nx = -nx;
            ny = -ny;
        }
    }
    return { nx, ny, ux, uy, a, b, len };
}

function intersectRay2D(p1, d1, p2, d2) {
    const det = d1.x * d2.y - d1.y * d2.x;
    if (Math.abs(det) < 0.05) return null;
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const t = (dx * d2.y - dy * d2.x) / det;
    return { x: p1.x + t * d1.x, y: p1.y + t * d1.y };
}

function findWallBetween(walls, u, v) {
    return (walls || []).find(w => (w.a === u && w.b === v) || (w.a === v && w.b === u)) || null;
}

/**
 * Tính thông số LỌT LÒNG (mặt trong tường) & góc cắt chuẩn (miter) tại 2 đầu tường:
 *  - Trong phòng khép kín, tự động trừ/cộng phần giao với tường kề tại góc lõm (90°) hoặc góc lồi (270°).
 *  - Nếu tường rời chưa khép phòng -> trim = 0 (innerLen = len tim tường).
 */
export function wallInnerSpan(plan, wall) {
    const out = wallOutwardNormal(plan, wall);
    const { nx, ny, ux, uy, a, b, len } = out;
    if (!a || !b || len <= 0) {
        return { ...out, innerLen: 0, trimA: 0, trimB: 0, pInnerA: a, pInnerB: b, hasRoom: false };
    }
    const halfT = (wall.thickness || 110) / 2;
    const nodes = plan?.nodes || [];
    const walls = plan?.walls || [];
    const nodeById = new Map(nodes.map(n => [n.id, n]));

    const hasWallEdge = (room) => {
        const ids = room?.nodeIds || [];
        for (let i = 0; i < ids.length; i++) {
            const u = ids[i], v = ids[(i + 1) % ids.length];
            if ((u === wall.a && v === wall.b) || (u === wall.b && v === wall.a)) return true;
        }
        return false;
    };
    const containing = (plan?.rooms || []).filter(hasWallEdge);
    if (!containing.length) {
        const pInnerA = { x: a.x - nx * halfT, y: a.y - ny * halfT };
        const pInnerB = { x: b.x - nx * halfT, y: b.y - ny * halfT };
        return { ...out, innerLen: len, trimA: 0, trimB: 0, pInnerA, pInnerB, hasRoom: false };
    }

    // Ưu tiên phòng nằm ở phía mặt trong (-nx, -ny)
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    let room = containing[0];
    if (containing.length >= 2) {
        const inwardRoom = containing.find(r => Number.isFinite(r.cx) && (r.cx - mx) * (-nx) + (r.cy - my) * (-ny) > 0);
        if (inwardRoom) room = inwardRoom;
    }

    const rIds = room.nodeIds || [];
    const rPts = rIds.map(id => nodeById.get(id)).filter(Boolean);
    const areaSign = rPts.length >= 3 && shoelaceArea(rPts) >= 0 ? 1 : -1;

    // Tìm cạnh wall trong chu tuyến phòng R (xác định node prev của A và node next của B theo đúng vòng)
    let edgeIdx = -1;
    let sameDir = true;
    for (let i = 0; i < rIds.length; i++) {
        const u = rIds[i], v = rIds[(i + 1) % rIds.length];
        if (u === wall.a && v === wall.b) { edgeIdx = i; sameDir = true; break; }
        if (u === wall.b && v === wall.a) { edgeIdx = i; sameDir = false; break; }
    }

    const computeCornerInnerPt = (vertex, adjWall, awayFromVertexPt, wallInN, wallDir) => {
        if (!adjWall || !awayFromVertexPt) return { x: vertex.x + wallInN.x * halfT, y: vertex.y + wallInN.y * halfT };
        const lAdj = dist(vertex, awayFromVertexPt);
        if (lAdj < 1) return { x: vertex.x + wallInN.x * halfT, y: vertex.y + wallInN.y * halfT };
        const vAdj = { x: (awayFromVertexPt.x - vertex.x) / lAdj, y: (awayFromVertexPt.y - vertex.y) / lAdj };
        // Pháp tuyến vào lòng phòng R cho cạnh kề: dựng trực giao bên đúng theo cross với cạnh wall
        const perp1 = { x: -vAdj.y, y: vAdj.x };
        // Lấy hướng nào hướng về phía cùng vòng trong của phòng dựa trên edge direction quanh R
        const adjInN = areaSign * (
            ((vertex.x === awayFromVertexPt.x && vertex.y === awayFromVertexPt.y) ? 0 : 1)
        );
        void adjInN;
        // Dùng góc quét cạnh theo đúng thứ tự trên rIds để lấy inward normal 100% chính xác
        return null;
    };
    void computeCornerInnerPt;

    const edgeInNormal = (uPt, vPt) => {
        const l = dist(uPt, vPt);
        if (l < 1) return { x: -nx, y: -ny };
        const dx = (vPt.x - uPt.x) / l, dy = (vPt.y - uPt.y) / l;
        // Trên trục Y-down, khi shoelaceArea > 0 (CW), (-dy, +dx) luôn hướng vào trong phòng R
        return { x: -areaSign * dy, y: areaSign * dx };
    };

    let pInnerA = { x: a.x - nx * halfT, y: a.y - ny * halfT };
    let pInnerB = { x: b.x - nx * halfT, y: b.y - ny * halfT };

    if (edgeIdx >= 0 && rIds.length >= 3) {
        const rn = rIds.length;
        const iU = edgeIdx;
        const iV = (edgeIdx + 1) % rn;
        const iPrev = (iU - 1 + rn) % rn;
        const iNext = (iV + 1) % rn;

        const ptU = nodeById.get(rIds[iU]);
        const ptV = nodeById.get(rIds[iV]);
        const ptPrev = nodeById.get(rIds[iPrev]);
        const ptNext = nodeById.get(rIds[iNext]);

        if (ptU && ptV && ptPrev && ptNext) {
            const wMainInN = edgeInNormal(ptU, ptV);
            const wMainDir = { x: (ptV.x - ptU.x) / dist(ptU, ptV), y: (ptV.y - ptU.y) / dist(ptU, ptV) };

            const wPrev = findWallBetween(walls, rIds[iPrev], rIds[iU]);
            const prevHalf = (wPrev?.thickness || 110) / 2;
            const prevInN = edgeInNormal(ptPrev, ptU);
            const prevDir = { x: (ptU.x - ptPrev.x) / Math.max(1, dist(ptPrev, ptU)), y: (ptU.y - ptPrev.y) / Math.max(1, dist(ptPrev, ptU)) };

            const wNext = findWallBetween(walls, rIds[iV], rIds[iNext]);
            const nextHalf = (wNext?.thickness || 110) / 2;
            const nextInN = edgeInNormal(ptV, ptNext);
            const nextDir = { x: (ptNext.x - ptV.x) / Math.max(1, dist(ptV, ptNext)), y: (ptNext.y - ptV.y) / Math.max(1, dist(ptV, ptNext)) };

            const pU_in = intersectRay2D(
                { x: ptU.x + wMainInN.x * halfT, y: ptU.y + wMainInN.y * halfT },
                wMainDir,
                { x: ptU.x + prevInN.x * prevHalf, y: ptU.y + prevInN.y * prevHalf },
                prevDir
            ) || { x: ptU.x + wMainInN.x * halfT, y: ptU.y + wMainInN.y * halfT };

            const pV_in = intersectRay2D(
                { x: ptV.x + wMainInN.x * halfT, y: ptV.y + wMainInN.y * halfT },
                wMainDir,
                { x: ptV.x + nextInN.x * nextHalf, y: ptV.y + nextInN.y * nextHalf },
                nextDir
            ) || { x: ptV.x + wMainInN.x * halfT, y: ptV.y + wMainInN.y * halfT };

            // Đảm bảo trả đúng pInnerA ứng với wall.a và pInnerB ứng với wall.b
            if (sameDir) {
                pInnerA = pU_in;
                pInnerB = pV_in;
            } else {
                pInnerA = pV_in;
                pInnerB = pU_in;
            }
        }
    }

    const maxTrim = Math.max(halfT, 180) * 2.5;
    const rawTrimA = (pInnerA.x - a.x) * ux + (pInnerA.y - a.y) * uy;
    const rawTrimB = (pInnerB.x - b.x) * (-ux) + (pInnerB.y - b.y) * (-uy);
    const trimA = Math.max(-maxTrim, Math.min(maxTrim, Math.round(rawTrimA * 10) / 10));
    const trimB = Math.max(-maxTrim, Math.min(maxTrim, Math.round(rawTrimB * 10) / 10));
    const innerLen = Math.max(10, Math.round((len - trimA - trimB) * 10) / 10);

    return {
        nx, ny, ux, uy, a, b, len,
        innerLen, trimA, trimB, pInnerA, pInnerB,
        hasRoom: true,
    };
}

/**
 * Chuỗi đoạn tường + cửa theo toạ độ LỌT LÒNG từ pInnerA -> pInnerB.
 */
export function wallInnerSegments(wall, span) {
    const raw = wallSegments(wall, span.len);
    if (!raw.length || (!span.trimA && !span.trimB)) return raw;
    return raw.map((s, i) => {
        const trimStart = i === 0 ? span.trimA : 0;
        const trimEnd = i === raw.length - 1 ? span.trimB : 0;
        const from = s.from - span.trimA + (i === 0 ? span.trimA : 0);
        const to = s.to - span.trimA - (i === raw.length - 1 ? span.trimB : 0);
        if (s.kind === 'seg') {
            return {
                ...s,
                edgeTrim: i === 0 ? span.trimA : (i === raw.length - 1 ? span.trimB : 0),
                from: Math.max(0, from),
                to: Math.max(Math.max(0, from), to),
                len: Math.max(0, s.len - trimStart - trimEnd),
            };
        }
        return {
            ...s,
            from: s.from - span.trimA,
            to: s.to - span.trimA,
        };
    });
}

/**
 * Đa giác vát góc chuẩn (mitered) cho tường `wall`: giúp tất cả các tường nối góc
 * khít nhau thành 1 khung liền mạch góc vuông/vát sắc nét (kiểu bản vẽ kiến trúc CAD chuyên nghiệp).
 */
export function wallMiterPolygon(plan, wall) {
    const nodes = plan?.nodes || [];
    const walls = plan?.walls || [];
    const nodeById = new Map(nodes.map(n => [n.id, n]));
    const a = nodeById.get(wall?.a);
    const b = nodeById.get(wall?.b);
    if (!a || !b) return [];
    const len = dist(a, b);
    if (len < 1) return [];
    const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
    const h = (wall.thickness || 110) / 2;
    const leftN = { x: -uy, y: ux };
    const rightN = { x: uy, y: -ux };

    const miterAtNode = (node, outDir, sideN) => {
        const inc = [];
        for (const ow of walls) {
            if (ow.a !== node.id && ow.b !== node.id) continue;
            const other = nodeById.get(ow.a === node.id ? ow.b : ow.a);
            if (!other || dist(node, other) < 1) continue;
            const ang = Math.atan2(other.y - node.y, other.x - node.x);
            inc.push({ wall: ow, other, ang });
        }
        const fallbackPt = { x: node.x + sideN.x * h, y: node.y + sideN.y * h };
        if (inc.length < 2) return fallbackPt;

        inc.sort((p, q) => p.ang - q.ang);
        const selfIdx = inc.findIndex(x => x.wall.id === wall.id);
        if (selfIdx < 0) return fallbackPt;

        // Cạnh kề theo chiều tăng/giảm góc quanh node (tuỳ phía leftN hay rightN)
        const sideCross = outDir.x * sideN.y - outDir.y * sideN.x; // leftN = +1, rightN = -1
        const step = sideCross > 0 ? 1 : -1;
        const adj = inc[(selfIdx + step + inc.length) % inc.length];
        if (!adj || adj.wall.id === wall.id) return fallbackPt;

        const adjL = dist(node, adj.other);
        const adjDir = { x: (adj.other.x - node.x) / adjL, y: (adj.other.y - node.y) / adjL };
        // Pháp tuyến của cạnh kề hướng vào cùng góc quạt giữa `wall` và `adj`
        const adjH = (adj.wall.thickness || 110) / 2;
        const adjN1 = { x: -adjDir.y, y: adjDir.x };
        const dotSameSector = adjN1.x * outDir.x + adjN1.y * outDir.y;
        const adjN = dotSameSector >= 0 ? adjN1 : { x: -adjN1.x, y: -adjN1.y };

        const hit = intersectRay2D(
            { x: node.x + sideN.x * h, y: node.y + sideN.y * h },
            outDir,
            { x: node.x + adjN.x * adjH, y: node.y + adjN.y * adjH },
            adjDir
        );
        if (!hit) return fallbackPt;
        const ext = (hit.x - node.x) * (-outDir.x) + (hit.y - node.y) * (-outDir.y);
        const maxExt = Math.max(h, adjH) * 2.2;
        if (Math.abs(ext) > maxExt || dist(node, hit) > maxExt * 1.5) return fallbackPt;
        return hit;
    };

    const aL = miterAtNode(a, { x: ux, y: uy }, leftN);
    const aR = miterAtNode(a, { x: ux, y: uy }, rightN);
    const bL = miterAtNode(b, { x: -ux, y: -uy }, leftN);
    const bR = miterAtNode(b, { x: -ux, y: -uy }, rightN);

    // Chèn chính tâm nút A & B tại ngã 3+ tường để kín 100% điểm giao chữ T
    return [a, aL, bL, b, bR, aR];
}

/**
 * Sửa chiều dài 1 đoạn tường theo quy tắc thông minh 2 bước:
 *   - Nhập 1 cạnh tường (khi cạnh còn lại chưa khoá trong wall.segLocks):
 *       Giữ nguyên chiều rộng ô cửa, dồn vị trí cửa sang phần cạnh tường còn lại.
 *   - Nhập cạnh tường thứ 2 (khi cạnh kia ĐÃ được nhập trước đó):
 *       Giữ nguyên cạnh đã khoá trước, dồn chênh lệch vào kích thước ô cửa kề.
 */
export function applySegmentLength(plan, wallId, segIdx, newLen) {
    if (!Number.isFinite(newLen) || newLen < 0) return { plan, warning: null };
    const wall = plan.walls.find(w => w.id === wallId);
    if (!wall) return { plan, warning: null };
    const nodeById = new Map(plan.nodes.map(n => [n.id, n]));
    const a = nodeById.get(wall.a);
    const b = nodeById.get(wall.b);
    if (!a || !b) return { plan, warning: null };
    const wallLen = dist(a, b);
    if (wallLen <= 0) return { plan, warning: null };

    const chain = wallSegments(wall, wallLen);
    const pos = chain.findIndex(s => s.kind === 'seg' && s.idx === segIdx);
    if (pos < 0) return { plan, warning: null };
    if (!(wall.openings || []).length) {
        return { plan, warning: 'Tường chưa có cửa — chạm nhãn tổng để sửa chiều dài tường' };
    }

    const segLocks = { ...(wall.segLocks || {}) };
    const delta = newLen - chain[pos].len;
    if (Math.abs(delta) < 0.5) {
        segLocks[segIdx] = true;
        const walls = plan.walls.map(w => w.id === wallId ? { ...w, segLocks } : w);
        return { plan: { ...plan, walls }, warning: null };
    }

    // Tìm cạnh tường còn lại chưa khoá (ưu tiên bên phải, rồi bên trái)
    let unlockedSegPos = -1;
    for (let p = pos + 1; p < chain.length; p++) {
        if (chain[p].kind === 'seg' && chain[p].idx !== segIdx && !segLocks[chain[p].idx]) {
            unlockedSegPos = p;
            break;
        }
    }
    if (unlockedSegPos < 0) {
        for (let p = pos - 1; p >= 0; p--) {
            if (chain[p].kind === 'seg' && chain[p].idx !== segIdx && !segLocks[chain[p].idx]) {
                unlockedSegPos = p;
                break;
            }
        }
    }

    const adjOpPos = chain[pos + 1]?.kind === 'op' ? pos + 1
        : chain[pos - 1]?.kind === 'op' ? pos - 1 : -1;

    const newLens = chain.map(s => s.len);
    newLens[pos] = newLen;

    if (unlockedSegPos >= 0) {
        // Bước 1: còn cạnh chưa nhập → giữ nguyên chiều rộng cửa, dồn cửa sang cạnh kia
        const remainOther = chain[unlockedSegPos].len - delta;
        if (remainOther >= -0.5) {
            newLens[unlockedSegPos] = Math.max(0, remainOther);
        } else if (adjOpPos >= 0) {
            // Má kia đã dồn về 0 mà vẫn thiếu chỗ -> phần dư dồn tiếp vào cửa kề
            newLens[unlockedSegPos] = 0;
            const excess = -remainOther;
            newLens[adjOpPos] = chain[adjOpPos].len - excess;
        } else {
            return { plan, warning: 'Số đo vượt quá chiều dài tường' };
        }
    } else {
        // Bước 2: cạnh kia đã được nhập/khoá → giữ cạnh đã nhập, dồn chênh lệch vào kích thước cửa kề
        if (adjOpPos < 0) {
            return { plan, warning: 'Tường chưa có cửa — chạm nhãn tổng để sửa chiều dài tường' };
        }
        newLens[adjOpPos] = chain[adjOpPos].len - delta;
    }

    const res = rebuildChain(wall, wallLen, chain, newLens);
    if (res.error) return { plan, warning: res.error };
    segLocks[segIdx] = true;
    const walls = plan.walls.map(w => w.id === wallId ? { ...w, openings: res.openings, segLocks } : w);
    return { plan: { ...plan, walls }, warning: null };
}

/**
 * Sửa bề rộng cửa. Tổng tường không đổi — ưu tiên đoạn kề chưa khoá bù, không đủ thì đoạn kề còn lại.
 */
export function applyOpeningWidth(plan, wallId, opId, newWidth) {
    const wall = plan.walls.find(w => w.id === wallId);
    if (!wall) return { plan, warning: null };
    const nodeById = new Map(plan.nodes.map(n => [n.id, n]));
    const a = nodeById.get(wall.a);
    const b = nodeById.get(wall.b);
    if (!a || !b) return { plan, warning: null };
    const wallLen = dist(a, b);
    if (wallLen <= 0) return { plan, warning: null };
    if (newWidth < MIN_OPENING) return { plan, warning: `Bề rộng tối thiểu ${MIN_OPENING}mm` };

    const chain = wallSegments(wall, wallLen);
    const pos = chain.findIndex(s => s.kind === 'op' && s.opId === opId);
    if (pos < 0) return { plan, warning: null };
    const delta = newWidth - chain[pos].len;
    if (Math.abs(delta) < 0.5) return { plan, warning: null };

    const segLocks = { ...(wall.segLocks || {}) };
    const candidates = [pos + 1, pos - 1].filter(idx => chain[idx] && chain[idx].len - delta >= -0.5);
    const unlockedFirst = candidates.find(idx => chain[idx].kind === 'seg' && !segLocks[chain[idx].idx]);
    const absorbIdx = unlockedFirst !== undefined ? unlockedFirst : candidates[0];
    if (absorbIdx === undefined) {
        return { plan, warning: 'Không đủ chỗ trên tường cho bề rộng này' };
    }

    const newLens = chain.map(s => s.len);
    newLens[pos] = newWidth;
    newLens[absorbIdx] = Math.max(0, chain[absorbIdx].len - delta);
    if (chain[absorbIdx].kind === 'seg') delete segLocks[chain[absorbIdx].idx];

    const res = rebuildChain(wall, wallLen, chain, newLens);
    if (res.error) return { plan, warning: res.error };
    const walls = plan.walls.map(w => w.id === wallId ? { ...w, openings: res.openings, segLocks } : w);
    return { plan: { ...plan, walls }, warning: null };
}

/**
 * Scale the entire plan by newLen/currentLen of the reference wall (first-time calibration).
 * Marks plan.calibrated so subsequent edits use applyWallLength.
 */
export function scaleAllWalls(plan, wallId, newLen) {
    const wall = plan.walls.find(w => w.id === wallId);
    if (!wall) return { plan, warning: null };
    const nodeById = new Map(plan.nodes.map(n => [n.id, n]));
    const a = nodeById.get(wall.a);
    const b = nodeById.get(wall.b);
    if (!a || !b) return { plan, warning: null };
    const oldLen = dist(a, b);
    if (oldLen <= 0 || newLen <= 0) return { plan, warning: null };
    const s = newLen / oldLen;
    const n = plan.nodes.length || 1;
    const cx = plan.nodes.reduce((sum, nd) => sum + nd.x, 0) / n;
    const cy = plan.nodes.reduce((sum, nd) => sum + nd.y, 0) / n;
    const newNodes = plan.nodes.map(nd => ({
        ...nd,
        x: cx + (nd.x - cx) * s,
        y: cy + (nd.y - cy) * s,
    }));
    const newWalls = plan.walls.map(w => w.id === wallId ? { ...w, edited: true } : w);
    return { plan: { ...plan, nodes: newNodes, walls: newWalls, calibrated: true }, warning: null };
}

/**
 * Closest point on any wall segment to pt. Returns { wallId, t, x, y } or null.
 * Only mid-segment hits (t in [0.12, 0.88]) — near-node taps snap to the node instead.
 */
/**
 * Điểm trên tường gần `pt` nhất trong bán kính `threshold`.
 *
 * `margin` bỏ qua hai đầu tường: vẽ tường hay đặt cửa sát mép sẽ tách tường thành một
 * mẩu vụn vô nghĩa. Nhưng CỘT thì ngược lại — cột nằm ở góc là chuyện thường nhất
 * ngoài công trường, nên chỗ đặt cột gọi với margin 0 rồi tự hợp vào góc.
 */
export function snapToWall(plan, pt, threshold, margin = 0.12) {
    const nodeById = new Map(plan.nodes.map(n => [n.id, n]));
    let best = null;
    let bestDist = threshold;
    for (const w of plan.walls) {
        const a = nodeById.get(w.a);
        const b = nodeById.get(w.b);
        if (!a || !b) continue;
        const dx = b.x - a.x, dy = b.y - a.y;
        const len2 = dx * dx + dy * dy;
        if (len2 < 1) continue;
        const t = ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / len2;
        if (t < margin || t > 1 - margin) continue;
        const px = a.x + t * dx;
        const py = a.y + t * dy;
        const d = Math.hypot(pt.x - px, pt.y - py);
        if (d < bestDist) { bestDist = d; best = { wallId: w.id, t, x: px, y: py }; }
    }
    return best;
}

/**
 * Magnet nội thất vào tường: lưng áp sát MẶT TRONG tường, đồng thời quay theo hướng tường.
 * item = { x, y } (tâm), depth = chiều sâu d (mm), tol = ngưỡng hút (mm).
 * Trả về { x, y, rot } hoặc null nếu không có tường nào trong ngưỡng.
 */
export function snapFurnitureToWall(plan, item, depth, tol) {
    const nodeById = new Map(plan.nodes.map(n => [n.id, n]));
    let best = null;
    let bestGap = tol;
    for (const w of plan.walls) {
        const a = nodeById.get(w.a);
        const b = nodeById.get(w.b);
        if (!a || !b) continue;
        const len = dist(a, b);
        if (len < 1) continue;
        const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
        const nx = -uy, ny = ux;
        const rx = item.x - a.x, ry = item.y - a.y;
        const along = rx * ux + ry * uy;
        // chỉ hút khi tâm nằm trong phạm vi dọc tường (cho phép tràn nhẹ ra 2 đầu)
        if (along < -depth || along > len + depth) continue;
        const perp = rx * nx + ry * ny;
        const side = perp >= 0 ? 1 : -1;
        const rest = w.thickness / 2 + depth / 2; // khoảng cách tâm↔tim tường khi áp sát
        const gap = Math.abs(Math.abs(perp) - rest);
        if (gap < bestGap) {
            // hướng lưng phải chỉ về tường: local (0,-1) sau khi quay θ = (sinθ, -cosθ)
            const rot = Math.round(Math.atan2(-side * nx, side * ny) * 180 / Math.PI);
            const aln = Math.round(along / 10) * 10;
            bestGap = gap;
            best = {
                x: a.x + ux * aln + nx * side * rest,
                y: a.y + uy * aln + ny * side * rest,
                rot: ((rot % 360) + 360) % 360,
            };
        }
    }
    return best;
}

/**
 * Split wallId at pt into two walls joined by a new node.
 * Openings are distributed to the correct half with re-normalized t.
 */
export function splitWallAtPoint(plan, wallId, pt) {
    const wall = plan.walls.find(w => w.id === wallId);
    if (!wall) return { plan, newNodeId: null };
    const nodeById = new Map(plan.nodes.map(n => [n.id, n]));
    const a = nodeById.get(wall.a);
    const b = nodeById.get(wall.b);
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const tSplit = len2 > 0 ? Math.max(0.05, Math.min(0.95, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / len2)) : 0.5;
    const ops = wall.openings || [];
    const newNodeId = genId('n');
    const newNode = { id: newNodeId, x: pt.x, y: pt.y };
    // Giữ `elev` sang cả hai nửa: chia một bức tường không làm mất công dựng mặt đứng
    // của nó — nếu mất, mặt đứng lặng lẽ biến khỏi bản xuất DXF.
    const wallA = {
        id: genId('w'), a: wall.a, b: newNodeId, thickness: wall.thickness, elev: wall.elev,
        openings: ops.filter(o => o.t <= tSplit).map(o => ({ ...o, t: o.t / tSplit })),
    };
    const wallB = {
        id: genId('w'), a: newNodeId, b: wall.b, thickness: wall.thickness, elev: wall.elev,
        openings: ops.filter(o => o.t > tSplit).map(o => ({ ...o, t: (o.t - tSplit) / (1 - tSplit) })),
    };
    const walls = plan.walls.filter(w => w.id !== wallId).concat([wallA, wallB]);
    return { plan: { ...plan, nodes: [...plan.nodes, newNode], walls }, newNodeId };
}

// ===== Cột kết cấu =====
// Vẽ tay ba cạnh của cột thì mỗi đỉnh là một lần chạm ngón tay, và tổng tường lệch —
// đo thực tế: tường 4000 thành 4201 sau khi khoét một hốc cột. Ở đây ô cột LUÔN sinh
// theo đúng trục của tường đang chạm, nên vuông góc là hệ quả của cấu trúc chứ không
// phải của độ chính xác ngón tay. Tường kề chỉ bị RÚT NGẮN, tim tường không xê dịch.

export const COLUMN_DEFAULT = 220;  // mm — tiết diện cột BTCT nhà phố phổ biến nhất
export const COLUMN_MIN = 80;
export const COLUMN_SNAP = 50;      // mm — bước làm tròn khi kéo

const snapCol = (v) => Math.max(COLUMN_MIN, Math.round(v / COLUMN_SNAP) * COLUMN_SNAP);

/**
 * Chỗ đặt cột gần `pt` nhất — ưu tiên GÓC phòng, sau đó tới thân tường.
 *   corner: { kind:'corner', nodeId, p, u1, u2, w1, w2, len1, len2 }
 *   wall:   { kind:'wall', wallId, t, p, u, n, len }
 * u1/u2 chạy dọc hai tường kề, hướng RA XA góc. `n` đã lật để trỏ vào trong phòng.
 */
/**
 * Mô tả góc tại một node, hoặc null nếu node đó không phải góc đặt cột được.
 * Tách riêng vì cả lúc CHỌN chỗ đặt lẫn lúc cột giữa tường trượt tới đầu tường
 * đều cần đúng phép dựng này — hai bản chép tay sẽ lệch nhau theo thời gian.
 */
export function cornerTargetAtNode(plan, nodeId) {
    const nodeById = new Map(plan.nodes.map(n => [n.id, n]));
    const node = nodeById.get(nodeId);
    if (!node) return null;
    const around = plan.walls
        .filter(w => w.a === node.id || w.b === node.id)
        .map(w => {
            const other = nodeById.get(w.a === node.id ? w.b : w.a);
            const len = other ? dist(node, other) : 0;
            if (!other || len < 1) return null;
            return { wall: w, len, ux: (other.x - node.x) / len, uy: (other.y - node.y) / len };
        })
        .filter(Boolean);
    // Đúng HAI tường: node chữ T/chữ thập mà xoá đi thì tường thứ ba mồ côi.
    if (around.length !== 2) return null;
    const [p, q] = around;
    // Hai tường thẳng hàng không phải góc — đó là chỗ nối, đặt cột kiểu góc ở đó vô nghĩa.
    if (Math.abs(p.ux * q.ux + p.uy * q.uy) >= 0.4) return null;
    return {
        kind: 'corner', nodeId: node.id, p: { x: node.x, y: node.y },
        w1: p.wall, w2: q.wall, len1: p.len, len2: q.len,
        u1: { x: p.ux, y: p.uy }, u2: { x: q.ux, y: q.uy },
    };
}

export function columnTargetAt(plan, pt, tol) {
    const nodeById = new Map(plan.nodes.map(n => [n.id, n]));
    const node = findNearbyNode(plan.nodes, pt, tol);
    if (node) {
        const corner = cornerTargetAtNode(plan, node.id);
        if (corner) return corner;
    }

    // margin 0: cột đặt sát góc là ca thường nhất, chặn hai đầu tường ở đây thì chạm
    // gần góc không ra gì cả — người đo tưởng app từ chối. resolveColumnTarget lo phần
    // hợp vào góc sau.
    const hit = snapToWall(plan, pt, tol, 0);
    if (!hit) return null;
    const wall = plan.walls.find(w => w.id === hit.wallId);
    const a = nodeById.get(wall.a), b = nodeById.get(wall.b);
    const len = dist(a, b);
    if (len < 1) return null;
    const u = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
    let n = { x: -u.y, y: u.x };
    // Lật pháp tuyến về phía CÓ PHÒNG: cột kết cấu lộ vào trong nhà là ca chiếm đa số.
    const probe = { x: hit.x + n.x * 300, y: hit.y + n.y * 300 };
    const inside = (plan.rooms || []).some(r => {
        const pts = (r.nodeIds || []).map(id => nodeById.get(id)).filter(Boolean);
        return pts.length >= 3 && pointInPolygon(probe, pts);
    });
    if (!inside) n = { x: -n.x, y: -n.y };
    return { kind: 'wall', wallId: wall.id, t: hit.t, p: { x: hit.x, y: hit.y }, u, n, len };
}

/**
 * Chốt chỗ đặt cột cuối cùng theo kích thước đang kéo.
 *
 * Cột giữa tường kéo tới sát đầu tường THÌ CHÍNH LÀ cột góc — ngoài công trường không
 * ai gọi đó là hai loại khác nhau. Đây là nơi DUY NHẤT ra quyết định đó, để preview
 * lúc kéo và kết quả lúc thả tay luôn là một; hai bản chép tay sẽ lệch nhau và người
 * đo nhìn một đằng ra một nẻo.
 */
export function resolveColumnTarget(plan, target, a, b) {
    if (!target || target.kind !== 'wall' || !a || !b) return { target, a, b };
    const { wallId, t, len } = target;
    const s = t * len;
    const s1 = s - a / 2, s2 = s + a / 2;
    if (s1 >= COLUMN_MIN && s2 <= len - COLUMN_MIN) return { target, a, b };
    const wall = plan.walls.find(w => w.id === wallId);
    if (!wall) return { target, a, b };
    const corner = cornerTargetAtNode(plan, s1 < COLUMN_MIN ? wall.a : wall.b);
    if (!corner) return { target, a, b };
    // a đo dọc TƯỜNG ĐANG ĐẶT, b là bề dày ăn vào phòng. Ở góc, chiều ăn vào phòng
    // chạy dọc tường kia — phải soi tường đang đặt là w1 hay w2 rồi mới gán, đảo nhầm
    // là cột quay 90° so với thứ người dùng vừa kéo.
    const curIsW1 = corner.w1.id === wallId;
    return { target: corner, a: curIsW1 ? a : b, b: curIsW1 ? b : a };
}

/** Kích thước cột suy từ điểm đang kéo tới — đã làm tròn về bước COLUMN_SNAP. */
export function columnSizeFromDrag(target, pt) {
    const rx = pt.x - target.p.x, ry = pt.y - target.p.y;
    if (target.kind === 'corner') {
        return {
            a: snapCol(rx * target.u1.x + ry * target.u1.y),
            b: snapCol(rx * target.u2.x + ry * target.u2.y),
        };
    }
    return {
        // Cột giữa tường mọc đều hai bên điểm chạm → kéo một nửa, ăn cả hai.
        a: snapCol(Math.abs(rx * target.u.x + ry * target.u.y) * 2),
        b: snapCol(rx * target.n.x + ry * target.n.y),
    };
}

/** 4 đỉnh ô cột để vẽ preview. */
export function columnPolygon(target, a, b) {
    if (target.kind === 'corner') {
        const { p, u1, u2 } = target;
        return [
            { x: p.x, y: p.y },
            { x: p.x + u1.x * a, y: p.y + u1.y * a },
            { x: p.x + u1.x * a + u2.x * b, y: p.y + u1.y * a + u2.y * b },
            { x: p.x + u2.x * b, y: p.y + u2.y * b },
        ];
    }
    const { p, u, n } = target;
    const h = a / 2;
    const q1 = { x: p.x - u.x * h, y: p.y - u.y * h };
    const q2 = { x: p.x + u.x * h, y: p.y + u.y * h };
    return [q1, q2, { x: q2.x + n.x * b, y: q2.y + n.y * b }, { x: q1.x + n.x * b, y: q1.y + n.y * b }];
}

/** Rút ngắn tường ở đầu chạm `atNodeId` đi `cut` mm, nối vào node mới. */
function shortenWallEnd(wall, atNodeId, newNodeId, oldLen, cut) {
    const newLen = oldLen - cut;
    const atA = wall.a === atNodeId;
    const openings = (wall.openings || []).map(o => {
        const s = o.t * oldLen;              // vị trí tuyệt đối tính từ đầu `a` cũ
        const s2 = atA ? s - cut : s;
        return { ...o, t: Math.max(0.02, Math.min(0.98, s2 / newLen)) };
    });
    return { ...wall, a: atA ? newNodeId : wall.a, b: atA ? wall.b : newNodeId, openings };
}

/**
 * Cột ăn góc: bỏ đỉnh góc, thay bằng ba đỉnh tạo hốc chữ nhật a×b nằm gọn trong góc.
 * a đo dọc tường w1, b đo dọc tường w2. Trả về { plan, columnId } | { plan, error }.
 */
export function insertCornerColumn(plan, target, a, b) {
    const { nodeId, p, u1, u2, w1, w2, len1, len2 } = target;
    if (a < COLUMN_MIN || b < COLUMN_MIN) return { plan, error: `Cạnh cột tối thiểu ${COLUMN_MIN}mm` };
    if (a > len1 - COLUMN_MIN || b > len2 - COLUMN_MIN) {
        return { plan, error: 'Cột lớn hơn tường kề — giảm kích thước lại' };
    }
    const colId = genId('c');
    const n1 = { id: genId('n'), x: p.x + u1.x * a, y: p.y + u1.y * a };
    const n2 = { id: genId('n'), x: p.x + u2.x * b, y: p.y + u2.y * b };
    const nc = { id: genId('n'), x: p.x + u1.x * a + u2.x * b, y: p.y + u1.y * a + u2.y * b };
    const th = w1.thickness;
    const walls = plan.walls.map(w => {
        if (w.id === w1.id) return shortenWallEnd(w, nodeId, n1.id, len1, a);
        if (w.id === w2.id) return shortenWallEnd(w, nodeId, n2.id, len2, b);
        return w;
    }).concat([
        { id: genId('w'), a: n1.id, b: nc.id, thickness: th, openings: [], column: colId },
        { id: genId('w'), a: nc.id, b: n2.id, thickness: th, openings: [], column: colId },
    ]);
    const nodes = plan.nodes.filter(n => n.id !== nodeId).concat([n1, nc, n2]);
    return { plan: { ...plan, nodes, walls }, columnId: colId };
}

/**
 * Cột giữa tường: chèn bướu a (dọc tường) × b (vuông góc). Tường gốc tách thành năm đoạn.
 * Cửa nằm lọt trong phạm vi cột bị bỏ — cột không thể đè lên ô cửa.
 */
export function insertWallColumn(plan, target, a, b) {
    const { wallId, t, u, n, len } = target;
    if (a < COLUMN_MIN || b < COLUMN_MIN) return { plan, error: `Cạnh cột tối thiểu ${COLUMN_MIN}mm` };
    const wall = plan.walls.find(w => w.id === wallId);
    if (!wall) return { plan, error: 'Không tìm thấy tường' };
    const nodeById = new Map(plan.nodes.map(x => [x.id, x]));
    const A = nodeById.get(wall.a);
    // Kéo tới sát đầu tường thì đây LÀ cột góc — hợp vào góc thay vì từ chối.
    const eff = resolveColumnTarget(plan, target, a, b);
    if (eff.target.kind === 'corner') return insertCornerColumn(plan, eff.target, eff.a, eff.b);
    const s = t * len, s1 = s - a / 2, s2 = s + a / 2;
    if (s1 < COLUMN_MIN || s2 > len - COLUMN_MIN) {
        return { plan, error: 'Cột chạm vào đầu tường mà chỗ đó không phải góc — thu bề rộng lại' };
    }
    const colId = genId('c');
    const at = (d) => ({ x: A.x + u.x * d, y: A.y + u.y * d });
    const m1 = { id: genId('n'), ...at(s1) };
    const m2 = { id: genId('n'), ...at(s2) };
    const c1 = { id: genId('n'), x: m1.x + n.x * b, y: m1.y + n.y * b };
    const c2 = { id: genId('n'), x: m2.x + n.x * b, y: m2.y + n.y * b };

    const keepA = [], keepB = [];
    let dropped = 0;
    for (const o of wall.openings || []) {
        const os = o.t * len;
        if (os < s1) keepA.push({ ...o, t: Math.min(0.98, os / s1) });
        else if (os > s2) keepB.push({ ...o, t: Math.max(0.02, (os - s2) / (len - s2)) });
        else dropped++;
    }

    const seg = (na, nb, openings, col) => ({
        id: genId('w'), a: na, b: nb, thickness: wall.thickness, elev: wall.elev,
        openings: openings || [], ...(col ? { column: colId } : {}),
    });
    const walls = plan.walls.filter(w => w.id !== wallId).concat([
        seg(wall.a, m1.id, keepA),
        seg(m1.id, c1.id, [], true),
        seg(c1.id, c2.id, [], true),
        seg(c2.id, m2.id, [], true),
        seg(m2.id, wall.b, keepB),
    ]);
    return {
        plan: { ...plan, nodes: [...plan.nodes, m1, c1, c2, m2], walls },
        columnId: colId, droppedOpenings: dropped,
    };
}

/**
 * Đọc lại hình dạng cột TỪ CHÍNH các node của nó, không giữ bản ghi song song.
 * Bản ghi song song sẽ lệch ngay khi ai đó kéo tay một đỉnh; suy ngược thì luôn khớp
 * với thứ đang hiển thị. Trả về { kind, a, b, ... } hoặc null.
 */
export function columnParts(plan, columnId) {
    const cw = plan.walls.filter(w => w.column === columnId);
    if (!cw.length) return null;
    const nodeById = new Map(plan.nodes.map(n => [n.id, n]));
    const deg = new Map();
    for (const w of cw) {
        deg.set(w.a, (deg.get(w.a) || 0) + 1);
        deg.set(w.b, (deg.get(w.b) || 0) + 1);
    }
    const ends = [...deg].filter(([, d]) => d === 1).map(([id]) => id);
    if (ends.length !== 2) return null;

    if (cw.length === 2) {
        // Góc: hai đoạn n1–nc, nc–n2. Đỉnh góc cũ suy ra bằng n1 + n2 − nc.
        const ncId = [...deg].find(([, d]) => d === 2)?.[0];
        const n1 = nodeById.get(ends[0]), n2 = nodeById.get(ends[1]), nc = nodeById.get(ncId);
        if (!n1 || !n2 || !nc) return null;
        const p = { x: n1.x + n2.x - nc.x, y: n1.y + n2.y - nc.y };
        const a = dist(p, n1), b = dist(p, n2);
        if (a < 1 || b < 1) return null;
        return {
            kind: 'corner', a, b, p, ids: { n1: n1.id, nc: nc.id, n2: n2.id },
            u1: { x: (n1.x - p.x) / a, y: (n1.y - p.y) / a },
            u2: { x: (n2.x - p.x) / b, y: (n2.y - p.y) / b },
        };
    }
    if (cw.length === 3) {
        // Giữa tường: chuỗi m1–c1–c2–m2. m1/m2 là hai đầu bậc 1.
        const m1 = nodeById.get(ends[0]), m2 = nodeById.get(ends[1]);
        const c1Id = cw.find(w => w.a === m1.id || w.b === m1.id);
        const c2Id = cw.find(w => w.a === m2.id || w.b === m2.id);
        const c1 = nodeById.get(c1Id.a === m1.id ? c1Id.b : c1Id.a);
        const c2 = nodeById.get(c2Id.a === m2.id ? c2Id.b : c2Id.a);
        if (!c1 || !c2) return null;
        const a = dist(m1, m2), b = dist(m1, c1);
        if (a < 1 || b < 1) return null;
        return {
            kind: 'wall', a, b, ids: { m1: m1.id, c1: c1.id, c2: c2.id, m2: m2.id },
            mid: { x: (m1.x + m2.x) / 2, y: (m1.y + m2.y) / 2 },
            u: { x: (m2.x - m1.x) / a, y: (m2.y - m1.y) / a },
            n: { x: (c1.x - m1.x) / b, y: (c1.y - m1.y) / b },
        };
    }
    return null;
}

/**
 * Đổi kích thước cột đã đặt — chỉ dời node, không đụng tường, nên góc vẫn vuông tuyệt đối
 * và các số đo đã nhập tay ở chỗ khác không bị động vào.
 */
export function resizeColumn(plan, columnId, a, b) {
    const c = columnParts(plan, columnId);
    if (!c) return { plan, error: 'Không đọc được hình dạng cột' };
    if (a < COLUMN_MIN || b < COLUMN_MIN) return { plan, error: `Cạnh cột tối thiểu ${COLUMN_MIN}mm` };
    const move = new Map();
    if (c.kind === 'corner') {
        const { p, u1, u2, ids } = c;
        move.set(ids.n1, { x: p.x + u1.x * a, y: p.y + u1.y * a });
        move.set(ids.n2, { x: p.x + u2.x * b, y: p.y + u2.y * b });
        move.set(ids.nc, { x: p.x + u1.x * a + u2.x * b, y: p.y + u1.y * a + u2.y * b });
    } else {
        const { mid, u, n, ids } = c;
        const h = a / 2;
        const m1 = { x: mid.x - u.x * h, y: mid.y - u.y * h };
        const m2 = { x: mid.x + u.x * h, y: mid.y + u.y * h };
        move.set(ids.m1, m1);
        move.set(ids.m2, m2);
        move.set(ids.c1, { x: m1.x + n.x * b, y: m1.y + n.y * b });
        move.set(ids.c2, { x: m2.x + n.x * b, y: m2.y + n.y * b });
    }
    const nodes = plan.nodes.map(nd => move.has(nd.id) ? { ...nd, ...move.get(nd.id) } : nd);
    return { plan: { ...plan, nodes }, error: null };
}

/**
 * Gỡ cột: trả tường về nguyên trạng trước khi khoét. Có hàm này thì cột mới là thứ
 * sửa được — không có, đặt nhầm mà lỡ tay đóng app là mắc kẹt vĩnh viễn với hốc sai.
 */
export function removeColumn(plan, columnId) {
    const c = columnParts(plan, columnId);
    if (!c) return { plan, error: 'Không đọc được hình dạng cột' };
    const colIds = new Set(plan.walls.filter(w => w.column === columnId).map(w => w.id));
    const rest = plan.walls.filter(w => !colIds.has(w.id));
    const nb = new Map(plan.nodes.map(n => [n.id, n]));

    if (c.kind === 'corner') {
        const apex = { id: genId('n'), x: c.p.x, y: c.p.y };
        // cut âm = kéo dài lại đúng phần đã cắt, cửa dịch theo đúng khoảng đó
        const walls = rest.map(w => {
            if (w.a === c.ids.n1 || w.b === c.ids.n1) {
                const other = nb.get(w.a === c.ids.n1 ? w.b : w.a);
                return shortenWallEnd(w, c.ids.n1, apex.id, dist(nb.get(c.ids.n1), other), -c.a);
            }
            if (w.a === c.ids.n2 || w.b === c.ids.n2) {
                const other = nb.get(w.a === c.ids.n2 ? w.b : w.a);
                return shortenWallEnd(w, c.ids.n2, apex.id, dist(nb.get(c.ids.n2), other), -c.b);
            }
            return w;
        });
        const drop = new Set([c.ids.n1, c.ids.nc, c.ids.n2]);
        return {
            plan: { ...plan, nodes: plan.nodes.filter(n => !drop.has(n.id)).concat([apex]), walls },
            error: null,
        };
    }

    // Giữa tường: hàn hai nửa còn lại thành một tường liền.
    const segA = rest.find(w => w.a === c.ids.m1 || w.b === c.ids.m1);
    const segB = rest.find(w => w.a === c.ids.m2 || w.b === c.ids.m2);
    if (!segA || !segB) return { plan, error: 'Cột không còn nối vào tường nào' };
    const endA = segA.a === c.ids.m1 ? segA.b : segA.a;
    const endB = segB.a === c.ids.m2 ? segB.b : segB.a;
    const pA = nb.get(endA), pB = nb.get(endB);
    const lenA = dist(pA, nb.get(c.ids.m1));
    const lenB = dist(nb.get(c.ids.m2), pB);
    const total = lenA + c.a + lenB;
    const ops = [];
    for (const o of segA.openings || []) {
        const s = segA.a === endA ? o.t * lenA : (1 - o.t) * lenA;   // khoảng cách từ endA
        ops.push({ ...o, t: s / total });
    }
    for (const o of segB.openings || []) {
        const s = segB.a === c.ids.m2 ? o.t * lenB : (1 - o.t) * lenB; // khoảng cách từ m2
        ops.push({ ...o, t: (lenA + c.a + s) / total });
    }
    const merged = {
        id: genId('w'), a: endA, b: endB,
        thickness: segA.thickness, elev: segA.elev || segB.elev, openings: ops,
    };
    const drop = new Set([c.ids.m1, c.ids.c1, c.ids.c2, c.ids.m2]);
    return {
        plan: {
            ...plan,
            nodes: plan.nodes.filter(n => !drop.has(n.id)),
            walls: rest.filter(w => w.id !== segA.id && w.id !== segB.id).concat([merged]),
        },
        error: null,
    };
}

/** Tất cả cột đang có trong plan, kèm kích thước đọc ngược từ node. */
export function listColumns(plan) {
    const ids = [...new Set(plan.walls.filter(w => w.column).map(w => w.column))];
    return ids.map(id => ({ id, ...columnParts(plan, id) })).filter(c => c.kind);
}

// Signed area (shoelace)
export function shoelaceArea(pts) {
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const q = pts[(i + 1) % pts.length];
        s += p.x * q.y - q.x * p.y;
    }
    return s / 2;
}

export function polygonPerimeter(pts) {
    let s = 0;
    for (let i = 0; i < pts.length; i++) s += dist(pts[i], pts[(i + 1) % pts.length]);
    return s;
}

export function polygonCentroid(pts) {
    let a = 0, cx = 0, cy = 0;
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const q = pts[(i + 1) % pts.length];
        const cross = p.x * q.y - q.x * p.y;
        a += cross;
        cx += (p.x + q.x) * cross;
        cy += (p.y + q.y) * cross;
    }
    a /= 2;
    if (Math.abs(a) < 1e-9) {
        const n = pts.length || 1;
        return { x: pts.reduce((s, p) => s + p.x, 0) / n, y: pts.reduce((s, p) => s + p.y, 0) / n };
    }
    return { x: cx / (6 * a), y: cy / (6 * a) };
}

export function pointInPolygon(pt, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const pi = pts[i], pj = pts[j];
        if ((pi.y > pt.y) !== (pj.y > pt.y) &&
            pt.x < ((pj.x - pi.x) * (pt.y - pi.y)) / (pj.y - pi.y) + pi.x) {
            inside = !inside;
        }
    }
    return inside;
}

// Label anchor: centroid if inside, else bbox center if inside, else centroid
export function labelPoint(pts) {
    const c = polygonCentroid(pts);
    if (pointInPolygon(c, pts)) return c;
    const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
    const bc = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
    if (pointInPolygon(bc, pts)) return bc;
    return c;
}

const MIN_ROOM_AREA = 100000; // 0.1 m² in mm²

/**
 * Face-walk over the planar wall graph. Every directed edge belongs to exactly one face;
 * per connected component the face with the largest |area| is the outer face and is dropped.
 */
export function detectRooms(nodes, walls) {
    const nodeById = new Map(nodes.map(n => [n.id, n]));
    const out = new Map();
    for (const w of walls) {
        if (w.a === w.b) continue;
        const a = nodeById.get(w.a);
        const b = nodeById.get(w.b);
        if (!a || !b) continue;
        if (!out.has(w.a)) out.set(w.a, []);
        if (!out.has(w.b)) out.set(w.b, []);
        out.get(w.a).push({ to: w.b, angle: Math.atan2(b.y - a.y, b.x - a.x) });
        out.get(w.b).push({ to: w.a, angle: Math.atan2(a.y - b.y, a.x - b.x) });
    }
    for (const list of out.values()) list.sort((p, q) => p.angle - q.angle);

    const visited = new Set();
    const faces = [];
    for (const [from, list] of out) {
        for (const { to } of list) {
            if (visited.has(from + '>' + to)) continue;
            const cycle = [];
            let u = from, v = to;
            let ok = false;
            for (let guard = 0; guard < 20000; guard++) {
                visited.add(u + '>' + v);
                cycle.push(u);
                const edges = out.get(v);
                if (!edges || !edges.length) break;
                const un = nodeById.get(u);
                const vn = nodeById.get(v);
                const backAngle = Math.atan2(un.y - vn.y, un.x - vn.x);
                let idx = -1, bestDiff = Infinity;
                for (let i = 0; i < edges.length; i++) {
                    if (edges[i].to !== u) continue;
                    const d = Math.abs(edges[i].angle - backAngle);
                    if (d < bestDiff) { bestDiff = d; idx = i; }
                }
                if (idx === -1) break;
                const next = edges[(idx - 1 + edges.length) % edges.length];
                u = v; v = next.to;
                if (u === from && v === to) { ok = true; break; }
            }
            if (!ok || cycle.length < 3) continue;
            const pts = cycle.map(id => nodeById.get(id));
            const area = shoelaceArea(pts);
            faces.push({ nodeIds: cycle, pts, area });
        }
    }

    const compOf = new Map();
    for (const n of nodes) {
        if (compOf.has(n.id)) continue;
        const comp = bfsReachable(walls, n.id, null);
        for (const id of comp) compOf.set(id, n.id);
    }
    const byComp = new Map();
    for (const f of faces) {
        const c = compOf.get(f.nodeIds[0]);
        if (!byComp.has(c)) byComp.set(c, []);
        byComp.get(c).push(f);
    }
    const rooms = [];
    for (const group of byComp.values()) {
        if (group.length < 2) continue;
        let outerIdx = 0;
        for (let i = 1; i < group.length; i++) {
            if (Math.abs(group[i].area) > Math.abs(group[outerIdx].area)) outerIdx = i;
        }
        group.forEach((f, i) => {
            if (i !== outerIdx && Math.abs(f.area) >= MIN_ROOM_AREA) rooms.push(f);
        });
    }
    return rooms;
}

// Bounding box of a plan (walls + notes), with padding for labels
export function bboxOfPlan(plan, notes, furniture) {
    const xs = [];
    const ys = [];
    const push = (p) => {
        if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) { xs.push(p.x); ys.push(p.y); }
    };
    (plan?.nodes || []).forEach(push);
    (notes || []).forEach(n => push({ x: n.x, y: n.y }));
    // Nội thất: lấy bán kính bao (đủ cho mọi góc quay) quanh tâm
    (furniture || []).forEach(f => {
        const r = Math.hypot(f.w || 600, f.d || 600) / 2;
        push({ x: f.x - r, y: f.y - r });
        push({ x: f.x + r, y: f.y + r });
    });
    if (!xs.length) return null;
    const maxTh = plan?.walls?.length ? Math.max(...plan.walls.map(w => w.thickness || 0)) : 0;
    const pad = maxTh / 2 + 400;
    const minX = Math.min(...xs) - pad;
    const maxX = Math.max(...xs) + pad;
    const minY = Math.min(...ys) - pad;
    const maxY = Math.max(...ys) + pad;
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

// ===== Đánh nhãn đỉnh A, B, C... & Khoảng cách gióng xanh dương =====

function alphaLabel(idx) {
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    if (idx < 26) return letters[idx];
    return `${letters[idx % 26]}${Math.floor(idx / 26)}`;
}

/**
 * Gán nhãn đỉnh A, B, C... cho các nút trên mặt bằng:
 * ưu tiên theo thứ tự chu vi từng phòng (bắt đầu từ đỉnh gần trên-trái nhất), sau đó tới các nhánh tường rời.
 */
export function computeNodeLabels(plan) {
    const labels = new Map();
    const nodes = plan?.nodes || [];
    const walls = plan?.walls || [];
    const nodeById = new Map(nodes.map(n => [n.id, n]));
    const adj = buildAdjacency(walls);
    const rooms = plan?.rooms || [];

    const visitedCompNodes = new Set();
    let globalIdx = 0;

    // Nhãn theo từng thành phần liên thông để mỗi phòng/nhánh tường rời có ký hiệu rõ ràng
    const assignComp = (seedIds) => {
        // Khi có tường rời tách biệt với phòng chính, khởi đầu từ A lại để dễ đọc "tường A-B"
        let localIdx = labels.size === 0 ? 0 : globalIdx;
        const queue = [];
        for (const id of seedIds) {
            if (!visitedCompNodes.has(id) && nodeById.has(id)) {
                visitedCompNodes.add(id);
                queue.push(id);
            }
        }
        while (queue.length) {
            const id = queue.shift();
            if (!labels.has(id)) {
                labels.set(id, alphaLabel(localIdx++));
                globalIdx = Math.max(globalIdx, localIdx);
            }
            for (const { other } of adj.get(id) || []) {
                if (!visitedCompNodes.has(other)) {
                    visitedCompNodes.add(other);
                    queue.push(other);
                }
            }
        }
    };

    for (const r of rooms) {
        const ids = (r.nodeIds || []).filter(id => nodeById.has(id));
        if (!ids.length) continue;
        // Sắp điểm bắt đầu từ góc gần top-left nhất
        let bestStart = 0;
        let bestScore = Infinity;
        ids.forEach((id, i) => {
            const p = nodeById.get(id);
            const score = p.x + p.y;
            if (score < bestScore) { bestScore = score; bestStart = i; }
        });
        let rotated = [...ids.slice(bestStart), ...ids.slice(0, bestStart)];
        const ringPts = rotated.map(id => nodeById.get(id));
        // Trên hệ toạ độ màn hình (Y hướng xuống), shoelaceArea > 0 ứng với chiều kim đồng hồ: A -> B -> C -> D
        if (ringPts.length >= 3 && shoelaceArea(ringPts) < 0) {
            rotated = [rotated[0], ...rotated.slice(1).reverse()];
        }
        assignComp(rotated);
    }

    // Các thành phần rời chưa khép phòng: đặt A, B, C... bắt đầu từ A cho nhánh rời mới
    const looseNodes = nodes.filter(n => !visitedCompNodes.has(n.id));
    looseNodes.sort((p, q) => (p.x + p.y) - (q.x + q.y));
    for (const ln of looseNodes) {
        if (visitedCompNodes.has(ln.id)) continue;
        // Nhóm nhánh rời riêng lẻ nếu ngắn (kiểu 1-2 đoạn rời như trong ảnh mẫu) bắt đầu lại từ A cho trực quan
        const comp = bfsReachable(walls, ln.id, null);
        const startFromZero = comp.size <= 3;
        const savedGlobal = globalIdx;
        if (startFromZero) globalIdx = 0;
        const ordered = [...comp].sort((ia, ib) => {
            const degA = (adj.get(ia) || []).length;
            const degB = (adj.get(ib) || []).length;
            if (degA !== degB) return degA - degB;
            const pa = nodeById.get(ia), pb = nodeById.get(ib);
            return (pa.x + pa.y) - (pb.x + pb.y);
        });
        let idx = startFromZero ? 0 : globalIdx;
        for (const id of ordered) {
            if (!visitedCompNodes.has(id)) {
                visitedCompNodes.add(id);
                labels.set(id, alphaLabel(idx++));
            }
        }
        globalIdx = Math.max(savedGlobal, startFromZero ? savedGlobal : idx);
    }

    return labels;
}

/**
 * Vector hướng ra ngoài tại 1 đỉnh (dùng đặt chữ cái A, B, C khỏi đè lên tường).
 */
export function computeNodeCornerOffset(plan, nodeId) {
    const nodeById = new Map((plan?.nodes || []).map(n => [n.id, n]));
    const pt = nodeById.get(nodeId);
    if (!pt) return { x: -1, y: -1 };
    let vx = 0, vy = 0;
    for (const w of plan?.walls || []) {
        if (w.a !== nodeId && w.b !== nodeId) continue;
        const other = nodeById.get(w.a === nodeId ? w.b : w.a);
        if (!other) continue;
        const l = dist(pt, other);
        if (l > 1) {
            vx += (pt.x - other.x) / l;
            vy += (pt.y - other.y) / l;
        }
    }
    const vl = Math.hypot(vx, vy);
    if (vl > 0.05) return { x: vx / vl, y: vy / vl };
    return { x: -0.707, y: -0.707 };
}

/**
 * Tính các đường gióng khoảng cách xanh dương (dx / dy) từ một điểm neo tới
 * các đoạn tường hoặc đầu mút khác (dùng cho tường rời & preview khi vẽ).
 */
export function computeProximityGuides(plan, pt, options = {}) {
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return [];
    const {
        excludeNodeIds = new Set(),
        excludeWallIds = new Set(),
        maxGapMm = 2600,
        minGapMm = 4,
    } = options;

    const nodes = plan?.nodes || [];
    const walls = plan?.walls || [];
    const nodeById = new Map(nodes.map(n => [n.id, n]));

    let bestV = null; // ↕ dy (từ pt tới 1 cạnh ngang/nút theo phương Y)
    let bestH = null; // ↔ dx (từ pt tới 1 cạnh dọc/nút theo phương X)

    const considerV = (yTarget, xDraw, labelSuffix = '') => {
        const d = Math.abs(pt.y - yTarget);
        if (d < minGapMm || d > maxGapMm) return;
        if (!bestV || d < bestV.val) {
            bestV = { axis: 'y', x1: xDraw, y1: pt.y, x2: xDraw, y2: yTarget, val: Math.round(d), key: `v${labelSuffix}` };
        }
    };

    const considerH = (xTarget, yDraw, labelSuffix = '') => {
        const d = Math.abs(pt.x - xTarget);
        if (d < minGapMm || d > maxGapMm) return;
        if (!bestH || d < bestH.val) {
            bestH = { axis: 'x', x1: pt.x, y1: yDraw, x2: xTarget, y2: yDraw, val: Math.round(d), key: `h${labelSuffix}` };
        }
    };

    for (const w of walls) {
        if (excludeWallIds.has(w.id)) continue;
        if (excludeNodeIds.has(w.a) || excludeNodeIds.has(w.b)) continue;
        const a = nodeById.get(w.a), b = nodeById.get(w.b);
        if (!a || !b) continue;
        const dx = Math.abs(b.x - a.x);
        const dy = Math.abs(b.y - a.y);
        if (dy < 8) {
            // Tường ngang
            const minX = Math.min(a.x, b.x) - 180;
            const maxX = Math.max(a.x, b.x) + 180;
            if (pt.x >= minX && pt.x <= maxX) {
                considerV((a.y + b.y) / 2, pt.x, w.id);
            }
        }
        if (dx < 8) {
            // Tường dọc
            const minY = Math.min(a.y, b.y) - 180;
            const maxY = Math.max(a.y, b.y) + 180;
            if (pt.y >= minY && pt.y <= maxY) {
                considerH((a.x + b.x) / 2, pt.y, w.id);
            }
        }
    }

    for (const n of nodes) {
        if (excludeNodeIds.has(n.id)) continue;
        const dx = Math.abs(pt.x - n.x);
        const dy = Math.abs(pt.y - n.y);
        if (dx <= 160 && dy >= minGapMm && dy <= maxGapMm) {
            considerV(n.y, pt.x, n.id);
        }
        if (dy <= 160 && dx >= minGapMm && dx <= maxGapMm) {
            considerH(n.x, pt.y, n.id);
        }
    }

    const out = [];
    if (bestV) out.push(bestV);
    if (bestH) out.push(bestH);
    return out;
}

// ===== Phòng tường xiên: đọc & sửa góc từng đỉnh phòng =====

export function computeRoomCornerAngles(plan, roomId) {
    const room = (plan?.rooms || []).find(r => r.id === roomId);
    if (!room || !room.nodeIds || room.nodeIds.length < 3) return [];
    const nodeById = new Map((plan.nodes || []).map(n => [n.id, n]));
    const pts = room.nodeIds.map(id => nodeById.get(id)).filter(Boolean);
    if (pts.length < 3) return [];
    // shoelaceArea > 0 nghĩa là theo chiều kim đồng hồ (trục y hướng xuống => CW cho góc trong dương)
    const sign = shoelaceArea(pts) >= 0 ? 1 : -1;
    const n = pts.length;
    const labels = computeNodeLabels(plan);
    return pts.map((curr, i) => {
        const prev = pts[(i - 1 + n) % n];
        const next = pts[(i + 1) % n];
        // Vector từ curr tới prev (v1) và curr tới next (v2)
        const ax = prev.x - curr.x, ay = prev.y - curr.y;
        const bx = next.x - curr.x, by = next.y - curr.y;
        const dot = ax * bx + ay * by;
        const cross = ax * by - ay * bx;
        // Góc trong phòng trên trục Y hướng xuống: -sign * cross cho góc quét vào lòng phòng
        let ang = Math.atan2(-sign * cross, dot) * (180 / Math.PI);
        if (ang <= 0) ang += 360;
        return {
            index: i,
            nodeId: room.nodeIds[i],
            label: labels.get(room.nodeIds[i]) || `G${i + 1}`,
            angle: Math.round(ang * 10) / 10,
            edgeInLen: Math.round(dist(prev, curr)),
            edgeOutLen: Math.round(dist(curr, next)),
        };
    });
}

/**
 * Đặt lại góc tại đỉnh cornerIdx của phòng (giữ nguyên hướng cạnh prev->curr và giữ chiều dài cạnh curr->next).
 * Đồng thời cập nhật node `next` (tức kéo tường tiếp theo xoay theo góc mới).
 */
export function applyRoomCornerAngle(plan, roomId, cornerIdx, newAngleDeg) {
    const clamped = Math.max(15, Math.min(345, Number(newAngleDeg) || 90));
    const angles = computeRoomCornerAngles(plan, roomId);
    if (!angles.length || cornerIdx < 0 || cornerIdx >= angles.length) return plan;
    const room = plan.rooms.find(r => r.id === roomId);
    const n = room.nodeIds.length;
    const currId = room.nodeIds[cornerIdx];
    const prevId = room.nodeIds[(cornerIdx - 1 + n) % n];
    const nextId = room.nodeIds[(cornerIdx + 1) % n];
    const nodeById = new Map(plan.nodes.map(nd => [nd.id, nd]));
    const curr = nodeById.get(currId);
    const prev = nodeById.get(prevId);
    const next = nodeById.get(nextId);
    if (!curr || !prev || !next) return plan;

    const pts = room.nodeIds.map(id => nodeById.get(id));
    const sign = shoelaceArea(pts) >= 0 ? 1 : -1;
    const vInAngle = Math.atan2(prev.y - curr.y, prev.x - curr.x);
    const targetRad = vInAngle - sign * (clamped * Math.PI / 180);
    const edgeOutLen = dist(curr, next);
    const nextPt = {
        x: Math.round((curr.x + Math.cos(targetRad) * edgeOutLen) * 10) / 10,
        y: Math.round((curr.y + Math.sin(targetRad) * edgeOutLen) * 10) / 10,
    };
    return {
        ...plan,
        nodes: plan.nodes.map(nd => nd.id === nextId ? { ...nd, x: nextPt.x, y: nextPt.y } : nd),
    };
}

/**
 * Đưa tất cả góc của phòng về vuông góc (bội 90° gần nhất) giữ độ dài từng tường liên tiếp.
 */
export function squareRoomAngles(plan, roomId) {
    const room = (plan?.rooms || []).find(r => r.id === roomId);
    if (!room || !room.nodeIds || room.nodeIds.length < 3) return plan;
    const nodeById = new Map(plan.nodes.map(n => [n.id, n]));
    const pts = room.nodeIds.map(id => nodeById.get(id)).filter(Boolean);
    if (pts.length < 3) return plan;

    const placed = [{ id: room.nodeIds[0], x: pts[0].x, y: pts[0].y }];
    let prevSnapDeg = null;
    for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const l = dist(a, b);
        const rawDeg = Math.atan2(b.y - a.y, b.x - a.x) * (180 / Math.PI);
        const snapDeg = Math.round(rawDeg / 90) * 90;
        const rad = snapDeg * (Math.PI / 180);
        const curAnchor = placed[i];
        placed.push({
            id: room.nodeIds[i + 1],
            x: Math.round(curAnchor.x + Math.cos(rad) * l),
            y: Math.round(curAnchor.y + Math.sin(rad) * l),
        });
        prevSnapDeg = snapDeg;
    }

    // Khép vuông góc cạnh cuối về đỉnh đầu: giao của tia gần cuối (placed[n-2]->placed[n-1]) và tia vuông góc qua placed[0]
    if (pts.length >= 4 && prevSnapDeg !== null) {
        const lastIdx = placed.length - 1;
        const penult = placed[lastIdx - 1];
        const first = placed[0];
        const penultIsHoriz = Math.abs(Math.sin((prevSnapDeg * Math.PI) / 180)) < 0.5;
        const closeDx = Math.abs(first.x - penult.x);
        const closeDy = Math.abs(first.y - penult.y);
        if (closeDx > 50 && closeDy > 50) {
            placed[lastIdx] = penultIsHoriz
                ? { ...placed[lastIdx], y: penult.y, x: first.x }
                : { ...placed[lastIdx], x: penult.x, y: first.y };
        }
    }

    const posMap = new Map(placed.map(p => [p.id, p]));
    return {
        ...plan,
        nodes: plan.nodes.map(n => posMap.has(n.id) ? { ...n, x: posMap.get(n.id).x, y: posMap.get(n.id).y } : n),
    };
}

// ===== Tổng kết khảo sát & Kiểm tra sai số khép =====

export function computePlanSummary(doc) {
    const plan = doc?.plan || { nodes: [], walls: [], rooms: [] };
    const walls = plan.walls || [];
    const nodes = plan.nodes || [];
    const nodeById = new Map(nodes.map(n => [n.id, n]));
    const adj = buildAdjacency(walls);
    const labels = computeNodeLabels(plan);

    const wallItems = walls.filter(w => !w.column).map(w => {
        const span = wallInnerSpan(plan, w);
        const len = Math.round(span.innerLen);
        const name = `${labels.get(w.a) || '?'}–${labels.get(w.b) || '?'}`;
        return {
            id: w.id,
            name,
            len,
            centerLen: Math.round(span.len),
            measured: !!w.edited,
            openingsCount: (w.openings || []).length,
        };
    });

    const unmeasuredWalls = wallItems.filter(w => !w.measured);
    const rooms = (plan.rooms || []).map(r => {
        const corners = computeRoomCornerAngles(plan, r.id);
        const nonOrthoCorners = corners.filter(c => Math.abs((c.angle % 90)) > 1.5 && Math.abs(90 - (c.angle % 90)) > 1.5);
        return {
            id: r.id,
            name: r.name,
            areaM2: (r.area || 0) / 1e6,
            perimM: (r.perimeter || 0) / 1000,
            ceilingH: ceilingHeight(r, doc?.settings),
            nonOrthoCount: nonOrthoCorners.length,
            corners,
        };
    });

    // Tìm các đầu tường hở (degree = 1) và kiểm tra khoảng cách khép gần nhất trong cùng thành phần
    const openEndpoints = [];
    for (const n of nodes) {
        const edges = adj.get(n.id) || [];
        if (edges.length !== 1) continue;
        // Tìm các đỉnh hở khác cùng thành phần liên thông để báo sai số khép
        const comp = bfsReachable(walls, n.id, null);
        let bestOther = null;
        let bestD = Infinity;
        for (const oid of comp) {
            if (oid === n.id) continue;
            if ((adj.get(oid) || []).length !== 1) continue;
            const on = nodeById.get(oid);
            if (!on) continue;
            const d = dist(n, on);
            if (d < bestD) { bestD = d; bestOther = on; }
        }
        openEndpoints.push({
            nodeId: n.id,
            label: labels.get(n.id) || '?',
            x: Math.round(n.x),
            y: Math.round(n.y),
            closureGap: bestOther ? {
                toLabel: labels.get(bestOther.id) || '?',
                dx: Math.round(Math.abs(n.x - bestOther.x)),
                dy: Math.round(Math.abs(n.y - bestOther.y)),
                dist: Math.round(bestD),
            } : null,
        });
    }

    const totalAreaM2 = rooms.reduce((s, r) => s + r.areaM2, 0);
    const doorCount = walls.reduce((s, w) => s + (w.openings || []).filter(o => o.type === 'door').length, 0);
    const windowCount = walls.reduce((s, w) => s + (w.openings || []).filter(o => o.type === 'window').length, 0);

    return {
        totalWalls: wallItems.length,
        measuredCount: wallItems.length - unmeasuredWalls.length,
        unmeasuredCount: unmeasuredWalls.length,
        walls: wallItems,
        unmeasuredWalls,
        rooms,
        totalAreaM2,
        openEndpoints,
        doorCount,
        windowCount,
        furnitureCount: (doc?.furniture || []).length,
        notesCount: (doc?.notes || []).length,
    };
}

// ===== Cụm tường / phòng rời cho tính năng Sắp xếp phòng =====

export function listPlanComponents(plan, furniture = []) {
    const nodes = plan?.nodes || [];
    const walls = plan?.walls || [];
    const rooms = plan?.rooms || [];
    const nodeById = new Map(nodes.map(n => [n.id, n]));
    const seen = new Set();
    const comps = [];

    for (const n of nodes) {
        if (seen.has(n.id)) continue;
        const ids = bfsReachable(walls, n.id, null);
        for (const id of ids) seen.add(id);
        const pts = [...ids].map(id => nodeById.get(id)).filter(Boolean);
        if (!pts.length) continue;
        const minX = Math.min(...pts.map(p => p.x));
        const maxX = Math.max(...pts.map(p => p.x));
        const minY = Math.min(...pts.map(p => p.y));
        const maxY = Math.max(...pts.map(p => p.y));
        const compRooms = rooms.filter(r => (r.nodeIds || []).some(id => ids.has(id)));
        const compFurnIds = new Set(
            furniture.filter(f => {
                if (f.x >= minX - 200 && f.x <= maxX + 200 && f.y >= minY - 200 && f.y <= maxY + 200) {
                    if (!compRooms.length) return true;
                    return compRooms.some(r => {
                        const rPts = (r.nodeIds || []).map(id => nodeById.get(id)).filter(Boolean);
                        return rPts.length >= 3 && pointInPolygon({ x: f.x, y: f.y }, rPts);
                    });
                }
                return false;
            }).map(f => f.id)
        );
        const label = compRooms.length
            ? compRooms.map(r => r.name).join(' + ')
            : `Nhánh tường (${ids.size} đỉnh)`;
        comps.push({
            id: n.id,
            label,
            nodeIds: ids,
            rooms: compRooms,
            furnitureIds: compFurnIds,
            cx: (minX + maxX) / 2,
            cy: (minY + maxY) / 2,
            minX, maxX, minY, maxY,
            width: maxX - minX,
            height: maxY - minY,
        });
    }
    return comps;
}

export function transformPlanComponent(plan, furniture = [], nodeIdsSet, op = {}) {
    const { dx = 0, dy = 0, rotateDeg = 0, flipH = false, flipV = false } = op;
    const nodeById = new Map((plan?.nodes || []).map(n => [n.id, n]));
    const pts = [...nodeIdsSet].map(id => nodeById.get(id)).filter(Boolean);
    if (!pts.length) return { plan, furniture };

    const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    const rad = (rotateDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);

    const tx = (p) => {
        let lx = p.x - cx;
        let ly = p.y - cy;
        if (flipH) lx = -lx;
        if (flipV) ly = -ly;
        const rx = lx * cos - ly * sin;
        const ry = lx * sin + ly * cos;
        return {
            x: Math.round((cx + rx + dx) * 10) / 10,
            y: Math.round((cy + ry + dy) * 10) / 10,
        };
    };

    const nextNodes = plan.nodes.map(n => nodeIdsSet.has(n.id) ? { ...n, ...tx(n) } : n);
    let nextWalls = plan.walls;
    if (flipH !== flipV) {
        // Khi lật 1 chiều, đảo mở cửa để không lật ngược logic góc
        nextWalls = plan.walls.map(w => (nodeIdsSet.has(w.a) || nodeIdsSet.has(w.b))
            ? { ...w, openings: (w.openings || []).map(o => ({ ...o, flipped: !o.flipped })) }
            : w);
    }

    const compRooms = (plan.rooms || []).filter(r => (r.nodeIds || []).some(id => nodeIdsSet.has(id)));
    const insideComp = (f) => {
        if (op.furnitureIds && op.furnitureIds.has(f.id)) return true;
        return compRooms.some(r => {
            const rPts = (r.nodeIds || []).map(id => nodeById.get(id)).filter(Boolean);
            return rPts.length >= 3 && pointInPolygon({ x: f.x, y: f.y }, rPts);
        });
    };

    const nextFurniture = furniture.map(f => {
        if (!insideComp(f)) return f;
        const np = tx(f);
        let nextRot = (f.rot || 0) + rotateDeg;
        if (flipH) nextRot = 180 - nextRot;
        if (flipV) nextRot = -nextRot;
        nextRot = ((nextRot % 360) + 360) % 360;
        return { ...f, x: np.x, y: np.y, rot: Math.round(nextRot) };
    });

    return { plan: { ...plan, nodes: nextNodes, walls: nextWalls }, furniture: nextFurniture };
}

/**
 * Tự động hít ghép vách chung giữa cụm `activeNodeIds` và các cụm tường khác trong ngưỡng `tol` mm.
 */
export function snapComponentSharedWall(plan, activeNodeIds, tol = 280) {
    const nodeById = new Map((plan?.nodes || []).map(n => [n.id, n]));
    const activeWalls = (plan?.walls || []).filter(w => activeNodeIds.has(w.a) && activeNodeIds.has(w.b));
    const otherWalls = (plan?.walls || []).filter(w => !activeNodeIds.has(w.a) && !activeNodeIds.has(w.b));
    if (!activeWalls.length || !otherWalls.length) return { dx: 0, dy: 0, snapped: false };

    let best = null;
    for (const aw of activeWalls) {
        const a1 = nodeById.get(aw.a), a2 = nodeById.get(aw.b);
        if (!a1 || !a2) continue;
        const aH = Math.abs(a1.y - a2.y) < 5;
        const aV = Math.abs(a1.x - a2.x) < 5;
        if (!aH && !aV) continue;

        for (const ow of otherWalls) {
            const o1 = nodeById.get(ow.a), o2 = nodeById.get(ow.b);
            if (!o1 || !o2) continue;
            const oH = Math.abs(o1.y - o2.y) < 5;
            const oV = Math.abs(o1.x - o2.x) < 5;

            if (aH && oH) {
                const overlap = Math.min(Math.max(a1.x, a2.x), Math.max(o1.x, o2.x)) - Math.max(Math.min(a1.x, a2.x), Math.min(o1.x, o2.x));
                if (overlap < 200) continue;
                const dy = ((o1.y + o2.y) / 2) - ((a1.y + a2.y) / 2);
                // Hít chung tim tường hoặc khít cạnh trong
                const gap = Math.abs(dy);
                if (gap <= tol && (!best || gap < best.gap)) {
                    best = { dx: 0, dy, gap, snapped: true };
                }
            } else if (aV && oV) {
                const overlap = Math.min(Math.max(a1.y, a2.y), Math.max(o1.y, o2.y)) - Math.max(Math.min(a1.y, a2.y), Math.min(o1.y, o2.y));
                if (overlap < 200) continue;
                const dx = ((o1.x + o2.x) / 2) - ((a1.x + a2.x) / 2);
                const gap = Math.abs(dx);
                if (gap <= tol && (!best || gap < best.gap)) {
                    best = { dx, dy: 0, gap, snapped: true };
                }
            }
        }
    }
    return best || { dx: 0, dy: 0, snapped: false };
}
