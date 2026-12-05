import React from 'react';
import { Group, Line, Arc, Circle, Label, Tag, Text } from 'react-konva';
import {
    wallQuad, dist, wallInnerSpan, wallInnerSegments, wallMiterPolygon,
    computeNodeLabels, computeNodeCornerOffset, computeProximityGuides,
} from '../lib/geometry';

const WALL_FILL_PRES = '#8f949a';
const WALL_OUTLINE_PRES = '#1e293b';
const WALL_SELECTED = '#2563eb';
const WALL_SEQ_ACTIVE = '#dc2626';
const FONT = "'Plus Jakarta Sans', -apple-system, 'Segoe UI', Roboto, Arial, sans-serif";

const HATCH_CACHE = new Map();

/** Tạo ô hatch gạch chéo 45° phong cách kiến trúc CAD chuyên nghiệp (nền sáng + nét chéo mảnh) */
function getWallHatchCanvas(bg = '#f8fafc', stroke = '#94a3b8') {
    if (typeof document === 'undefined') return null;
    const key = `${bg}|${stroke}`;
    if (HATCH_CACHE.has(key)) return HATCH_CACHE.get(key);
    const sz = 16;
    const c = document.createElement('canvas');
    c.width = sz;
    c.height = sz;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, sz, sz);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.05;
    ctx.beginPath();
    // 2 đường gạch chéo 45° nối khớp hoàn hảo qua biên ô lặp
    ctx.moveTo(-2, sz + 2);
    ctx.lineTo(sz + 2, -2);
    ctx.moveTo(-2, 2);
    ctx.lineTo(2, -2);
    ctx.moveTo(sz - 2, sz + 2);
    ctx.lineTo(sz + 2, sz - 2);
    ctx.stroke();
    HATCH_CACHE.set(key, c);
    return c;
}

function circlePolyPoints(cx, cy, r, segs = 18) {
    const pts = [];
    for (let i = 0; i < segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        pts.push(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    }
    return pts;
}

/** Góc quay chữ theo chiều tường luôn dễ đọc (không bị lộn ngược) */
function readableDimRotation(ux, uy) {
    let deg = Math.atan2(uy, ux) * (180 / Math.PI);
    if (deg > 90 || deg <= -90) deg += 180;
    return deg;
}

/**
 * Wall graph renderer:
 * - Chế độ Kỹ thuật ('cad'): nền tường gạch chéo 45° CAD + viền xám + đường lòng trong đen đậm + chữ cái góc A, B, C...
 *   + phân biệt số đo `≈ ước` (xám) vs đã đo (đen đậm) + các mức DIM 0..3 + gióng khoảng cách xanh dương.
 * - Chế độ Trình bày ('presentation'): tường poché xám đậm kiến trúc.
 */
const WallsLayer = ({
    plan, scale, sel, listening, showHandles,
    themeMode = 'cad',
    dimLevel = 2,
    activeSeqWallId = null,
    activeNodeId = null,
    dragGuides = [],
    onWallTap, onLabelTap, onOpeningTap, onSegmentTap, onNodeDrag, snapFn,
}) => {
    const inv = 1 / scale;
    const isPres = themeMode === 'presentation';
    const nodeById = new Map(plan.nodes.map(n => [n.id, n]));
    const nodeTh = new Map();
    const nodeDeg = new Map();
    const nodeWalls = new Map();
    for (const w of plan.walls) {
        for (const id of [w.a, w.b]) {
            nodeTh.set(id, Math.max(nodeTh.get(id) || 0, w.thickness));
            nodeDeg.set(id, (nodeDeg.get(id) || 0) + 1);
            if (!nodeWalls.has(id)) nodeWalls.set(id, []);
            nodeWalls.get(id).push(w.id);
        }
    }

    const selWallId = sel?.kind === 'wall' ? sel.id : null;
    const selOpeningId = sel?.kind === 'opening' ? sel.id : null;
    const selWall = plan.walls.find(w => w.id === selWallId);
    const selNodeIds = selWall ? [...new Set([selWall.a, selWall.b])] : [];

    const hatchNorm = !isPres ? getWallHatchCanvas('#f8fafc', '#94a3b8') : null;
    const hatchSel = !isPres ? getWallHatchCanvas('#eff6ff', '#3b82f6') : null;
    const hatchSeq = !isPres ? getWallHatchCanvas('#fef2f2', '#ef4444') : null;
    const patScale = inv * 0.72;

    const nodeLabels = !isPres ? computeNodeLabels(plan) : new Map();

    // Xác định hình học vát góc liền khối (miter polygon) & mặt trong phòng sắc nét
    const wallGeos = plan.walls.map(w => {
        const a = nodeById.get(w.a);
        const b = nodeById.get(w.b);
        if (!a || !b) return null;
        const wallLen = dist(a, b);
        if (wallLen <= 0) return null;
        const quad = wallQuad(a, b, w.thickness);
        const span = wallInnerSpan(plan, w);
        const miter = wallMiterPolygon(plan, w);
        const miterPts = miter.length >= 3 ? miter.flatMap(p => [p.x, p.y]) : quad.flatMap(p => [p.x, p.y]);
        const h = (w.thickness || 110) / 2;

        // Các phòng chứa tường này để xác định đường mặt trong sắc nét
        const roomsContaining = (plan.rooms || []).filter(r => {
            const ids = r?.nodeIds || [];
            for (let i = 0; i < ids.length; i++) {
                const u = ids[i], v = ids[(i + 1) % ids.length];
                if ((u === w.a && v === w.b) || (u === w.b && v === w.a)) return true;
            }
            return false;
        });

        return {
            w, a, b, wallLen,
            quadPts: quad.flatMap(p => [p.x, p.y]),
            miterPts,
            span,
            ux: span.ux, uy: span.uy, nx: span.nx, ny: span.ny, h,
            roomsContaining,
        };
    }).filter(Boolean);

    // Sắp xếp tường thường trước, tường đang chọn / đang đo sau để viền nổi đè lên gọn đẹp
    const orderedWallGeos = [
        ...wallGeos.filter(g => g.w.id !== selWallId && g.w.id !== activeSeqWallId),
        ...wallGeos.filter(g => g.w.id === selWallId && g.w.id !== activeSeqWallId),
        ...wallGeos.filter(g => g.w.id === activeSeqWallId),
    ];

    const tapWall = (w, e) => {
        e.cancelBubble = true;
        const stage = e.target.getStage();
        const pos = stage.getPointerPosition();
        const a = nodeById.get(w.a), b = nodeById.get(w.b);
        if (!a || !b) return;
        const wx = (pos.x - stage.x()) / stage.scaleX();
        const wy = (pos.y - stage.y()) / stage.scaleY();
        const dx = b.x - a.x, dy = b.y - a.y;
        const len2 = dx * dx + dy * dy;
        let t = len2 > 0 ? ((wx - a.x) * dx + (wy - a.y) * dy) / len2 : 0.5;
        t = Math.max(0.05, Math.min(0.95, t));
        onWallTap(w.id, t);
    };

    // Khoảng cách gióng xanh dương chỉ hiện cho đầu tường hở thực sự (deg = 1), không lặp đè vào cạnh trong phòng khép kín
    const openEndGuides = [];
    if (!isPres && dimLevel > 0) {
        const seenGuideKeys = new Set();
        const candidateNodeIds = new Set();
        for (const [id, deg] of nodeDeg.entries()) {
            if (deg === 1) candidateNodeIds.add(id);
        }

        for (const nid of candidateNodeIds) {
            const pt = nodeById.get(nid);
            if (!pt) continue;
            const guides = computeProximityGuides(plan, pt, {
                excludeNodeIds: new Set([nid]),
                excludeWallIds: new Set(nodeWalls.get(nid) || []),
                maxGapMm: 1200,
                minGapMm: 6,
            });
            for (const g of guides) {
                const dupKey = `${g.axis}_${Math.round(Math.min(g.x1, g.x2) / 5)}_${Math.round(Math.min(g.y1, g.y2) / 5)}_${g.val}`;
                if (seenGuideKeys.has(dupKey)) continue;
                seenGuideKeys.add(dupKey);
                openEndGuides.push({ ...g, uniq: `${nid}_${g.key}` });
                if (openEndGuides.length >= 6) break;
            }
            if (openEndGuides.length >= 6) break;
        }
    }

    // Tính phủ bì ngoài toàn mặt bằng cho DIM 3
    let overallBBox = null;
    if (dimLevel >= 3 && wallGeos.length > 0) {
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const { miterPts } of wallGeos) {
            for (let i = 0; i < miterPts.length; i += 2) {
                minX = Math.min(minX, miterPts[i]);
                maxX = Math.max(maxX, miterPts[i]);
                minY = Math.min(minY, miterPts[i + 1]);
                maxY = Math.max(maxY, miterPts[i + 1]);
            }
        }
        if (Number.isFinite(minX) && maxX > minX && maxY > minY) {
            overallBBox = { minX, maxX, minY, maxY, w: Math.round(maxX - minX), h: Math.round(maxY - minY) };
        }
    }

    return (
        <Group listening={listening}>
            {/* Pass 1 (CAD): Viền bao ngoài vát góc liền khối toàn bộ hệ tường */}
            {!isPres && (
                <Group listening={false}>
                    {orderedWallGeos.map(({ w, miterPts }) => {
                        const isSeq = w.id === activeSeqWallId;
                        const isSel = w.id === selWallId;
                        return (
                            <Line
                                key={`cad-out-${w.id}`}
                                points={miterPts}
                                closed
                                fill="#f8fafc"
                                stroke={isSeq ? WALL_SEQ_ACTIVE : isSel ? WALL_SELECTED : '#64748b'}
                                strokeWidth={(isSeq || isSel ? 2.8 : 2.3) * inv}
                                lineJoin="miter"
                            />
                        );
                    })}
                    {/* Pass 1.5: Che nét xám tại đường chéo giao bên trong góc mà vẫn giữ viền ngoài sắc nét */}
                    {orderedWallGeos.map(({ w, miterPts }) => {
                        const isSeq = w.id === activeSeqWallId;
                        const isSel = w.id === selWallId;
                        const under = isSeq ? '#fef2f2' : isSel ? '#eff6ff' : '#f8fafc';
                        return (
                            <Line
                                key={`cad-mask-${w.id}`}
                                points={miterPts}
                                closed
                                fill={under}
                                stroke={under}
                                strokeWidth={(isSeq || isSel ? 0.55 : 0.85) * inv}
                                lineJoin="miter"
                            />
                        );
                    })}
                </Group>
            )}

            {/* Pass 1 (Presentation): viền bao kiến trúc sắc nét bên ngoài toàn bộ hệ tường & cột */}
            {isPres && (
                <Group listening={false}>
                    {wallGeos.map(({ w, quadPts }) => (
                        <Line
                            key={`outline-${w.id}`}
                            points={quadPts}
                            closed
                            fill={w.id === activeSeqWallId ? WALL_SEQ_ACTIVE : w.id === selWallId ? '#1d4ed8' : WALL_OUTLINE_PRES}
                            stroke={w.id === activeSeqWallId ? WALL_SEQ_ACTIVE : w.id === selWallId ? '#1d4ed8' : WALL_OUTLINE_PRES}
                            strokeWidth={2.8 * inv}
                            lineJoin="round"
                        />
                    ))}
                    {plan.nodes.map(n => nodeTh.has(n.id) ? (
                        <Circle
                            key={`outline-node-${n.id}`}
                            x={n.x}
                            y={n.y}
                            radius={nodeTh.get(n.id) / 2 + 1.4 * inv}
                            fill={selNodeIds.includes(n.id) ? '#1d4ed8' : WALL_OUTLINE_PRES}
                        />
                    ) : null)}
                </Group>
            )}

            {/* Pass 2: Thân tường liền mạch (Hatch chéo 45° không viền đè cho CAD / Poché xám cho Trình bày) */}
            {orderedWallGeos.map(({ w, quadPts, miterPts }) => {
                const isSeq = w.id === activeSeqWallId;
                const isSel = w.id === selWallId;
                if (!isPres && hatchNorm) {
                    const pat = isSeq ? hatchSeq : isSel ? hatchSel : hatchNorm;
                    return (
                        <Line
                            key={w.id}
                            points={miterPts}
                            closed
                            fillPatternImage={pat}
                            fillPatternScaleX={patScale}
                            fillPatternScaleY={patScale}
                            hitStrokeWidth={Math.max(w.thickness, 26 * inv)}
                            onClick={(e) => tapWall(w, e)}
                            onTap={(e) => tapWall(w, e)}
                            onMouseEnter={(e) => { e.target.getStage().container().style.cursor = 'pointer'; }}
                            onMouseLeave={(e) => { e.target.getStage().container().style.cursor = 'default'; }}
                        />
                    );
                }
                return (
                    <Line
                        key={w.id}
                        points={quadPts}
                        closed
                        fill={isSeq ? WALL_SEQ_ACTIVE : isSel ? WALL_SELECTED : WALL_FILL_PRES}
                        hitStrokeWidth={Math.max(w.thickness, 26 * inv)}
                        onClick={(e) => tapWall(w, e)}
                        onTap={(e) => tapWall(w, e)}
                        onMouseEnter={(e) => { e.target.getStage().container().style.cursor = 'pointer'; }}
                        onMouseLeave={(e) => { e.target.getStage().container().style.cursor = 'default'; }}
                    />
                );
            })}

            {/* Joint patches cho chế độ Trình bày (Presentation) */}
            {isPres && plan.nodes.map(n => {
                if (!nodeTh.has(n.id)) return null;
                const r = nodeTh.get(n.id) / 2;
                const isSeqNode = activeSeqWallId && plan.walls.some(w => w.id === activeSeqWallId && (w.a === n.id || w.b === n.id));
                const isSelNode = selNodeIds.includes(n.id);
                return (
                    <Circle
                        key={`patch-${n.id}`}
                        x={n.x}
                        y={n.y}
                        radius={r}
                        fill={isSeqNode ? WALL_SEQ_ACTIVE : isSelNode ? WALL_SELECTED : WALL_FILL_PRES}
                        listening={false}
                    />
                );
            })}

            {/* Pass 2B (Chế độ Kỹ thuật): Đường viền lòng trong đen đậm liên hoàn góc-tới-góc */}
            {!isPres && (
                <Group listening={false}>
                    {wallGeos.map(({ w, a, b, nx, ny, h, span, roomsContaining }) => {
                        if (w.column) return null;
                        const isSeq = w.id === activeSeqWallId;
                        const isSel = w.id === selWallId;
                        const innerColor = isSeq ? '#dc2626' : isSel ? '#1d4ed8' : '#0f172a';
                        const sw = (isSeq || isSel ? 2.5 : 2.15) * inv;

                        if (roomsContaining.length >= 2) {
                            return (
                                <Group key={`in-${w.id}`}>
                                    <Line points={[a.x - nx * h, a.y - ny * h, b.x - nx * h, b.y - ny * h]} stroke={innerColor} strokeWidth={sw} lineCap="square" />
                                    <Line points={[a.x + nx * h, a.y + ny * h, b.x + nx * h, b.y + ny * h]} stroke={innerColor} strokeWidth={sw} lineCap="square" />
                                </Group>
                            );
                        }
                        return (
                            <Line
                                key={`in-${w.id}`}
                                points={[span.pInnerA.x, span.pInnerA.y, span.pInnerB.x, span.pInnerB.y]}
                                stroke={innerColor}
                                strokeWidth={sw}
                                lineCap="square"
                            />
                        );
                    })}
                </Group>
            )}

            {/* Pass 3: Cửa đi & Cửa sổ nằm nổi sạch trên nền tường */}
            {wallGeos.map(({ w, a, b, ux, uy, nx, ny, h }) => (
                (w.openings || []).map(op => {
                    const cx = a.x + op.t * (b.x - a.x);
                    const cy = a.y + op.t * (b.y - a.y);
                    const hw = op.width / 2;
                    const p1x = cx - hw * ux, p1y = cy - hw * uy;
                    const p2x = cx + hw * ux, p2y = cy + hw * uy;
                    const isSelOp = op.id === selOpeningId;
                    const opColor = isSelOp ? WALL_SELECTED : (isPres ? '#1e293b' : '#0f172a');
                    const opSubColor = isSelOp ? WALL_SELECTED : (isPres ? '#475569' : '#64748b');
                    const tapOp = (e) => { e.cancelBubble = true; onOpeningTap(w.id, op.id); };

                    return (
                        <Group key={op.id} onClick={tapOp} onTap={tapOp}>
                            <Line
                                points={[
                                    p1x + nx * h, p1y + ny * h,
                                    p2x + nx * h, p2y + ny * h,
                                    p2x - nx * h, p2y - ny * h,
                                    p1x - nx * h, p1y - ny * h,
                                ]}
                                closed fill={isSelOp ? '#dbeafe' : (isPres ? '#f4f3ef' : '#ffffff')}
                                stroke={!isPres ? '#94a3b8' : undefined}
                                strokeWidth={!isPres ? 0.9 * inv : 0}
                                hitStrokeWidth={Math.max(w.thickness * 1.5, 30 * inv)}
                            />
                            <>
                                <Line points={[p1x + nx * h, p1y + ny * h, p1x - nx * h, p1y - ny * h]}
                                    stroke={opColor} strokeWidth={1.3 * inv} listening={false} />
                                <Line points={[p2x + nx * h, p2y + ny * h, p2x - nx * h, p2y - ny * h]}
                                    stroke={opColor} strokeWidth={1.3 * inv} listening={false} />
                            </>
                            {op.type === 'door' ? (
                                <>
                                    <Line points={[p1x - nx * h, p1y - ny * h, p2x - nx * h, p2y - ny * h]}
                                        stroke={opColor} strokeWidth={2.2 * inv} listening={false} />
                                    <Arc
                                        x={p1x} y={p1y}
                                        innerRadius={0}
                                        outerRadius={op.width}
                                        angle={90}
                                        rotation={Math.atan2(uy, ux) * 180 / Math.PI + (op.flipped ? -90 : 0)}
                                        fill={isPres ? 'rgba(30,41,59,0.035)' : 'rgba(15,23,42,0.025)'}
                                        stroke={opSubColor} strokeWidth={1.15 * inv}
                                        listening={false}
                                    />
                                </>
                            ) : (
                                <>
                                    <Line points={[p1x + nx * h * 0.65, p1y + ny * h * 0.65, p2x + nx * h * 0.65, p2y + ny * h * 0.65]}
                                        stroke={opColor} strokeWidth={1.5 * inv} listening={false} />
                                    <Line points={[p1x - nx * h * 0.65, p1y - ny * h * 0.65, p2x - nx * h * 0.65, p2y - ny * h * 0.65]}
                                        stroke={opColor} strokeWidth={1.5 * inv} listening={false} />
                                    <Line points={[p1x, p1y, p2x, p2y]}
                                        stroke={opSubColor} strokeWidth={1 * inv} dash={isPres ? undefined : [4 * inv, 3 * inv]} listening={false} />
                                </>
                            )}
                        </Group>
                    );
                })
            ))}

            {/* Đường gióng khoảng cách xanh dương (↔ dx, ↕ dy) cho tường rời / điểm chọn */}
            {!isPres && openEndGuides.map(g => {
                const mx = (g.x1 + g.x2) / 2;
                const my = (g.y1 + g.y2) / 2;
                const isVert = g.axis === 'y';
                const labelTxt = `${isVert ? '↕' : '↔'} ${g.val}`;
                const arr = 4.5 * inv;
                return (
                    <Group key={`og-${g.uniq}`} listening={false}>
                        <Line points={[g.x1, g.y1, g.x2, g.y2]} stroke="#0284c7" strokeWidth={1.25 * inv} />
                        {isVert ? (
                            <>
                                <Line points={[g.x1 - arr, g.y1 + Math.sign(g.y2 - g.y1) * arr, g.x1, g.y1, g.x1 + arr, g.y1 + Math.sign(g.y2 - g.y1) * arr]} stroke="#0284c7" strokeWidth={1.2 * inv} />
                                <Line points={[g.x2 - arr, g.y2 - Math.sign(g.y2 - g.y1) * arr, g.x2, g.y2, g.x2 + arr, g.y2 - Math.sign(g.y2 - g.y1) * arr]} stroke="#0284c7" strokeWidth={1.2 * inv} />
                            </>
                        ) : (
                            <>
                                <Line points={[g.x1 + Math.sign(g.x2 - g.x1) * arr, g.y1 - arr, g.x1, g.y1, g.x1 + Math.sign(g.x2 - g.x1) * arr, g.y1 + arr]} stroke="#0284c7" strokeWidth={1.2 * inv} />
                                <Line points={[g.x2 - Math.sign(g.x2 - g.x1) * arr, g.y2 - arr, g.x2, g.y2, g.x2 - Math.sign(g.x2 - g.x1) * arr, g.y2 + arr]} stroke="#0284c7" strokeWidth={1.2 * inv} />
                            </>
                        )}
                        <Label
                            x={mx + (isVert ? 8 * inv : 0)}
                            y={my + (isVert ? 0 : 12 * inv)}
                            offsetX={isVert ? 0 : ((labelTxt.length * 5.8 + 6) / 2) * inv}
                            offsetY={isVert ? 8 * inv : 0}
                        >
                            <Tag fill="rgba(255,255,255,0.9)" cornerRadius={3 * inv} />
                            <Text text={labelTxt} fill="#0284c7" fontSize={10 * inv} padding={2 * inv} fontFamily={FONT} fontStyle="700" />
                        </Label>
                    </Group>
                );
            })}

            {/* Kích thước lọt lòng theo cấp độ DIM 0..3 */}
            {dimLevel > 0 && plan.walls.map(w => {
                if (w.column) return null;
                const span = wallInnerSpan(plan, w);
                const { nx, ny, ux, uy, a, b, len, innerLen, pInnerA, pInnerB } = span;
                if (!a || !b || len <= 0 || innerLen < 1) return null;
                const isSeq = w.id === activeSeqWallId;
                const isSel = w.id === selWallId;
                const hasOps = dimLevel >= 2 && (w.openings || []).length > 0;
                const fullT = w.thickness || 110;
                const tier1Off = fullT + 22 * inv;
                const tier2Off = fullT + (hasOps ? 48 : 22) * inv;
                const extFrom = fullT + 2 * inv;
                const extPad = 5 * inv;
                const tickSz = 4 * inv;
                const tx = (ux + nx) * 0.7071 * tickSz;
                const ty = (uy + ny) * 0.7071 * tickSz;

                const isMeasured = !!w.edited;
                const rawNum = String(Math.round(innerLen));
                const label = isPres ? rawNum : (isMeasured ? rawNum : `≈${rawNum}`);
                const tapLbl = (e) => { e.cancelBubble = true; onLabelTap(w.id); };
                const segs = hasOps ? wallInnerSegments(w, span).filter(s => s.len >= 1) : [];
                const boundaryTs = hasOps
                    ? [...new Set([0, ...segs.flatMap(s => [s.from, s.to]), innerLen])]
                    : [0, innerLen];

                const dimLineStroke = isSeq ? '#dc2626' : isSel ? '#2563eb' : (isPres ? '#475569' : (isMeasured ? '#334155' : '#94a3b8'));
                const tickStroke = isSeq ? '#dc2626' : isSel ? '#2563eb' : (isPres ? '#0f172a' : (isMeasured ? '#0f172a' : '#94a3b8'));
                const cadTextRot = readableDimRotation(ux, uy);

                return (
                    <Group key={`lbl-${w.id}`}>
                        {/* Đường dim Tầng 1 (khi DIM >= 2 và tường có cửa) */}
                        {hasOps && (
                            <>
                                <Line
                                    points={[
                                        pInnerA.x + nx * tier1Off - ux * 4 * inv, pInnerA.y + ny * tier1Off - uy * 4 * inv,
                                        pInnerB.x + nx * tier1Off + ux * 4 * inv, pInnerB.y + ny * tier1Off + uy * 4 * inv,
                                    ]}
                                    stroke="#64748b" strokeWidth={1.0 * inv} listening={false}
                                />
                                {boundaryTs.map((tPos, bi) => {
                                    const bx = pInnerA.x + ux * tPos;
                                    const by = pInnerA.y + uy * tPos;
                                    const d1x = bx + nx * tier1Off;
                                    const d1y = by + ny * tier1Off;
                                    return (
                                        <Group key={`t1mk-${w.id}-${bi}`} listening={false}>
                                            <Line
                                                points={[bx + nx * extFrom, by + ny * extFrom, d1x + nx * extPad, d1y + ny * extPad]}
                                                stroke="rgba(100,116,139,0.42)" strokeWidth={0.85 * inv}
                                            />
                                            <Line
                                                points={[d1x - tx, d1y - ty, d1x + tx, d1y + ty]}
                                                stroke="#475569" strokeWidth={1.35 * inv}
                                            />
                                        </Group>
                                    );
                                })}
                                {segs.map(s => {
                                    const c = s.from + s.len / 2;
                                    const txt = String(Math.round(s.len));
                                    if (s.kind === 'seg') {
                                        const isLocked = !!w.segLocks?.[s.idx];
                                        const tapSeg = (e) => { e.cancelBubble = true; onSegmentTap?.(w.id, s.idx, Math.round(s.len), s.edgeTrim || 0); };
                                        return (
                                            <Label key={`sg-${w.id}-${s.idx}`}
                                                x={pInnerA.x + ux * c + nx * tier1Off}
                                                y={pInnerA.y + uy * c + ny * tier1Off}
                                                offsetX={((txt.length * 6 + 12) / 2) * inv}
                                                offsetY={10 * inv}
                                                onClick={tapSeg}
                                                onTap={tapSeg}
                                                onMouseEnter={(e) => { e.target.getStage().container().style.cursor = 'text'; }}
                                                onMouseLeave={(e) => { e.target.getStage().container().style.cursor = 'default'; }}
                                            >
                                                <Tag
                                                    fill={isLocked ? '#ecfdf5' : '#ffffff'}
                                                    stroke={isLocked ? '#059669' : '#94a3b8'}
                                                    strokeWidth={(isLocked ? 1.5 : 1.0) * inv}
                                                    cornerRadius={4 * inv}
                                                />
                                                <Text text={isLocked ? txt : `≈${txt}`} fill={isLocked ? '#065f46' : '#334155'} fontSize={9.5 * inv} padding={3.5 * inv} fontFamily={FONT} fontStyle="700" />
                                            </Label>
                                        );
                                    }
                                    const opSel = s.opId === selOpeningId;
                                    const tapOp = (e) => { e.cancelBubble = true; onOpeningTap?.(w.id, s.opId); };
                                    return (
                                        <Label key={`opd-${w.id}-${s.opId}`}
                                            x={pInnerA.x + ux * c + nx * tier1Off}
                                            y={pInnerA.y + uy * c + ny * tier1Off}
                                            offsetX={((txt.length * 6 + 12) / 2) * inv}
                                            offsetY={10 * inv}
                                            onClick={tapOp}
                                            onTap={tapOp}
                                            onMouseEnter={(e) => { e.target.getStage().container().style.cursor = 'pointer'; }}
                                            onMouseLeave={(e) => { e.target.getStage().container().style.cursor = 'default'; }}
                                        >
                                            <Tag
                                                fill={opSel ? '#2563eb' : '#f1f5f9'}
                                                stroke={opSel ? '#1d4ed8' : '#cbd5e1'}
                                                strokeWidth={1.0 * inv}
                                                cornerRadius={4 * inv}
                                            />
                                            <Text text={txt} fill={opSel ? '#fff' : '#334155'} fontSize={9.5 * inv} padding={3.5 * inv} fontFamily={FONT} fontStyle="700" />
                                        </Label>
                                    );
                                })}
                            </>
                        )}

                        {/* Đường dim tổng từng tường (lọt lòng) */}
                        <Line
                            points={[
                                pInnerA.x + nx * tier2Off - ux * 4 * inv, pInnerA.y + ny * tier2Off - uy * 4 * inv,
                                pInnerB.x + nx * tier2Off + ux * 4 * inv, pInnerB.y + ny * tier2Off + uy * 4 * inv,
                            ]}
                            stroke={dimLineStroke} strokeWidth={(isSeq || isSel ? 1.5 : 1.05) * inv} listening={false}
                        />
                        {[0, innerLen].map((tEnd, ei) => {
                            const ex = pInnerA.x + ux * tEnd;
                            const ey = pInnerA.y + uy * tEnd;
                            const d2x = ex + nx * tier2Off;
                            const d2y = ey + ny * tier2Off;
                            return (
                                <Group key={`t2mk-${w.id}-${ei}`} listening={false}>
                                    <Line
                                        points={[
                                            ex + nx * (hasOps ? tier1Off : extFrom), ey + ny * (hasOps ? tier1Off : extFrom),
                                            d2x + nx * extPad, d2y + ny * extPad,
                                        ]}
                                        stroke={isPres ? 'rgba(71,85,105,0.45)' : 'rgba(148,163,184,0.65)'}
                                        strokeWidth={0.85 * inv}
                                    />
                                    <Line
                                        points={[d2x - tx, d2y - ty, d2x + tx, d2y + ty]}
                                        stroke={tickStroke} strokeWidth={1.45 * inv}
                                    />
                                </Group>
                            );
                        })}

                        {isPres ? (
                            <Label
                                x={(pInnerA.x + pInnerB.x) / 2 + nx * tier2Off}
                                y={(pInnerA.y + pInnerB.y) / 2 + ny * tier2Off}
                                offsetX={((label.length * 6.5 + 18) / 2) * inv}
                                offsetY={13 * inv}
                                onClick={tapLbl}
                                onTap={tapLbl}
                                onMouseEnter={(e) => { e.target.getStage().container().style.cursor = 'text'; }}
                                onMouseLeave={(e) => { e.target.getStage().container().style.cursor = 'default'; }}
                            >
                                <Tag fill={isSeq ? '#dc2626' : isSel ? 'rgba(37,99,235,0.92)' : w.edited ? '#fecaca' : 'rgba(15,23,42,0.82)'} cornerRadius={12 * inv} />
                                <Text text={label} fill={isSeq ? '#fff' : isSel ? '#fef08a' : w.edited ? '#dc2626' : '#fef08a'}
                                    fontSize={11.5 * inv} padding={6 * inv} fontFamily={FONT} fontStyle="700" />
                            </Label>
                        ) : (
                            <Label
                                x={(pInnerA.x + pInnerB.x) / 2 + nx * (tier2Off + 9 * inv)}
                                y={(pInnerA.y + pInnerB.y) / 2 + ny * (tier2Off + 9 * inv)}
                                rotation={cadTextRot}
                                offsetX={((label.length * 6.2 + 12) / 2) * inv}
                                offsetY={9.5 * inv}
                                onClick={tapLbl}
                                onTap={tapLbl}
                                onMouseEnter={(e) => { e.target.getStage().container().style.cursor = 'text'; }}
                                onMouseLeave={(e) => { e.target.getStage().container().style.cursor = 'default'; }}
                            >
                                <Tag
                                    fill={isSeq ? '#dc2626' : isSel ? '#eff6ff' : 'rgba(255,255,255,0.88)'}
                                    stroke={isSeq ? '#b91c1c' : isSel ? '#2563eb' : undefined}
                                    strokeWidth={(isSeq || isSel ? 1.1 : 0) * inv}
                                    cornerRadius={4 * inv}
                                />
                                <Text
                                    text={label}
                                    fill={isSeq ? '#ffffff' : isSel ? '#1d4ed8' : (isMeasured ? '#0f172a' : '#64748b')}
                                    fontSize={10.5 * inv}
                                    padding={3.5 * inv}
                                    fontFamily={FONT}
                                    fontStyle={isMeasured || isSeq || isSel ? '700' : '600'}
                                />
                            </Label>
                        )}
                    </Group>
                );
            })}

            {/* DIM 3: Phủ bì tổng thể mặt bằng (ngang trên + dọc trái) */}
            {dimLevel >= 3 && overallBBox && (
                <Group listening={false}>
                    {/* Tổng ngang phía trên */}
                    {(() => {
                        const y = overallBBox.minY - 76 * inv;
                        const x1 = overallBBox.minX, x2 = overallBBox.maxX;
                        const txt = `PHỦ BÌ ${overallBBox.w}`;
                        return (
                            <>
                                <Line points={[x1, overallBBox.minY - 12 * inv, x1, y - 6 * inv]} stroke="rgba(15,23,42,0.35)" strokeWidth={0.9 * inv} />
                                <Line points={[x2, overallBBox.minY - 12 * inv, x2, y - 6 * inv]} stroke="rgba(15,23,42,0.35)" strokeWidth={0.9 * inv} />
                                <Line points={[x1, y, x2, y]} stroke="#0f172a" strokeWidth={1.35 * inv} />
                                <Label x={(x1 + x2) / 2} y={y} offsetX={((txt.length * 6.2 + 16) / 2) * inv} offsetY={11 * inv}>
                                    <Tag fill="#f8fafc" stroke="#334155" strokeWidth={1 * inv} cornerRadius={4 * inv} />
                                    <Text text={txt} fill="#0f172a" fontSize={10.5 * inv} padding={4 * inv} fontFamily={FONT} fontStyle="700" />
                                </Label>
                            </>
                        );
                    })()}
                    {/* Tổng dọc bên trái */}
                    {(() => {
                        const x = overallBBox.minX - 76 * inv;
                        const y1 = overallBBox.minY, y2 = overallBBox.maxY;
                        const txt = `PHỦ BÌ ${overallBBox.h}`;
                        return (
                            <>
                                <Line points={[overallBBox.minX - 12 * inv, y1, x - 6 * inv, y1]} stroke="rgba(15,23,42,0.35)" strokeWidth={0.9 * inv} />
                                <Line points={[overallBBox.minX - 12 * inv, y2, x - 6 * inv, y2]} stroke="rgba(15,23,42,0.35)" strokeWidth={0.9 * inv} />
                                <Line points={[x, y1, x, y2]} stroke="#0f172a" strokeWidth={1.35 * inv} />
                                <Label x={x} y={(y1 + y2) / 2} rotation={-90} offsetX={((txt.length * 6.2 + 16) / 2) * inv} offsetY={11 * inv}>
                                    <Tag fill="#f8fafc" stroke="#334155" strokeWidth={1 * inv} cornerRadius={4 * inv} />
                                    <Text text={txt} fill="#0f172a" fontSize={10.5 * inv} padding={4 * inv} fontFamily={FONT} fontStyle="700" />
                                </Label>
                            </>
                        );
                    })()}
                </Group>
            )}

            {/* Chữ cái đánh dấu đỉnh góc A, B, C... (chế độ Kỹ thuật) */}
            {!isPres && plan.nodes.map(n => {
                if (!nodeTh.has(n.id)) return null;
                const lbl = nodeLabels.get(n.id);
                if (!lbl) return null;
                const off = computeNodeCornerOffset(plan, n.id);
                const rDist = (nodeTh.get(n.id) || 110) / 2 + 14 * inv;
                const lx = n.x + off.x * rDist;
                const ly = n.y + off.y * rDist;
                const isActive = activeNodeId === n.id;
                return (
                    <Group key={`nlbl-${n.id}`} listening={false}>
                        {isActive && (
                            <Circle x={n.x} y={n.y} radius={6.5 * inv} fill="#f97316" stroke="#ffffff" strokeWidth={2 * inv} />
                        )}
                        <Text
                            text={lbl}
                            x={lx - 8 * inv}
                            y={ly - 6 * inv}
                            width={16 * inv}
                            align="center"
                            fontSize={11 * inv}
                            fontFamily={FONT}
                            fontStyle="700"
                            fill="#334155"
                        />
                    </Group>
                );
            })}

            {/* Đường gióng dóng thẳng trực tiếp khi đang kéo đỉnh */}
            {dragGuides.length > 0 && (
                <Group listening={false}>
                    {dragGuides.map((g, gi) => (
                        <Line
                            key={`dg-${gi}`}
                            points={[g.x1, g.y1, g.x2, g.y2]}
                            stroke="#059669"
                            strokeWidth={1.6 * inv}
                            dash={[6 * inv, 4 * inv]}
                        />
                    ))}
                </Group>
            )}

            {/* Node handles of the selected wall */}
            {showHandles && selWall && selNodeIds.map(id => {
                const n = nodeById.get(id);
                if (!n) return null;
                return (
                    <Circle key={`h-${id}`} name="handle" x={n.x} y={n.y}
                        radius={10 * inv} fill="#f97316" stroke="#fff" strokeWidth={2.5 * inv}
                        hitStrokeWidth={30 * inv} draggable
                        onDragStart={(e) => { e.cancelBubble = true; }}
                        onDragMove={(e) => {
                            const p = snapFn({ x: e.target.x(), y: e.target.y() }, id);
                            e.target.x(p.x); e.target.y(p.y);
                            onNodeDrag(id, p, false);
                        }}
                        onDragEnd={(e) => {
                            e.cancelBubble = true;
                            const p = snapFn({ x: e.target.x(), y: e.target.y() }, id);
                            onNodeDrag(id, p, true);
                        }}
                        onMouseEnter={(e) => { e.target.getStage().container().style.cursor = 'crosshair'; }}
                        onMouseLeave={(e) => { e.target.getStage().container().style.cursor = 'default'; }}
                    />
                );
            })}
        </Group>
    );
};

export default WallsLayer;
