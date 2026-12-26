import React, { useMemo } from 'react';
import { Group, Line, Rect, Circle, Label, Tag, Text } from 'react-konva';
import {
    wallSegments, openingV, projectItemOnWall, SLAB_DEFAULT,
} from '../lib/geometry';
import { catalogItem, resolveZ } from '../lib/furnitureCatalog';
import { projectItemDetailOnWall } from '../lib/projectionEngine';

const FONT = "-apple-system, 'Segoe UI', Roboto, Arial, sans-serif";
const INK = '#334155';
const WALL_FACE = '#f1f5f9';
const FURN = '#64748b';
const BLUE = '#2563eb';
const RED = '#dc2626';

const ME_KINDS = new Set([
    'socket', 'socket_hi', 'switch', 'tv_out', 'net_port', 'elec_panel',
    'doorbell', 'water_supply', 'water_drain', 'floor_drain', 'water_heater',
    'ac_wall', 'beam_struct',
]);

/**
 * Khai triển một mặt tường để khảo sát & đo đạc Mặt đứng.
 * Hệ toạ độ local: x = u (dọc tường, đã lật theo hướng nhìn từ trong phòng), y = -z (mm).
 */
const ElevationLayer = ({
    frame, plan, furniture, settings, H, slabT = SLAB_DEFAULT, scale,
    selOpId, selFurnId, activeStepId, placePreview,
    onSegmentTap, onOpeningTap, onOpeningWidthTap, onWallLenTap,
    onVerticalTap, onCeilingTap, onFurnitureTap, onItemDimTap,
}) => {
    const inv = 1 / scale;
    const { wall, len, toU } = frame;
    const sw = 1.4 * inv;

    const chain = useMemo(() => wallSegments(wall, len), [wall, len]);

    // Chiếu nội thất & thiết bị cơ điện gắn tường
    const items = useMemo(() => {
        const out = [];
        for (const it of (furniture || [])) {
            const cat = catalogItem(it.kind);
            const size = { w: it.w || cat?.w || 600, d: it.d || cat?.d || 600 };
            const pr = projectItemOnWall(frame, it, size);
            if (!pr) continue;
            const h = it.h ?? cat?.h ?? 800;
            const z = resolveZ(it, cat, H);
            const detail = (!ME_KINDS.has(it.kind) && pr.touching)
                ? projectItemDetailOnWall(frame, it, cat, H)
                : null;
            out.push({
                ...pr,
                id: it.id,
                kind: it.kind,
                name: cat?.name || it.name || 'Thiết bị',
                h,
                z,
                mount: cat?.mount,
                sym: cat?.sym,
                detail,
            });
        }
        return out.sort((a, b) => (b.z + b.h) - (a.z + a.h));
    }, [frame, furniture, H]);

    const dimLabel = (key, x, z, txt, opts = {}) => {
        const isSeqActive = !!(opts.activeId && activeStepId && opts.activeId === activeStepId);
        const w = (String(txt).length * 6.2 + 16) / 2;
        return (
            <Label key={key} x={x} y={-z}
                offsetX={w * inv} offsetY={11 * inv}
                onClick={opts.onTap} onTap={opts.onTap}
                listening={!!opts.onTap}
                onMouseEnter={(e) => { if (opts.onTap) e.target.getStage().container().style.cursor = 'text'; }}
                onMouseLeave={(e) => { e.target.getStage().container().style.cursor = 'default'; }}
            >
                <Tag
                    fill={isSeqActive ? '#fef2f2' : (opts.fill || '#ffffff')}
                    stroke={isSeqActive ? RED : (opts.stroke || BLUE)}
                    strokeWidth={(isSeqActive ? 2.1 : 1.2) * inv}
                    cornerRadius={6 * inv}
                />
                <Text
                    text={String(txt)}
                    fill={isSeqActive ? '#b91c1c' : (opts.color || '#1e40af')}
                    fontSize={10 * inv}
                    padding={4.5 * inv}
                    fontFamily={FONT}
                    fontStyle="700"
                />
            </Label>
        );
    };

    const tickX = 3.5 * inv;
    const drawVDimLine = (x, z0, z1, col) => (
        <Group listening={false}>
            <Line points={[x, -z0, x, -z1]} stroke={col} strokeWidth={1.1 * inv} />
            <Line points={[x - tickX, -z0 + tickX, x + tickX, -z0 - tickX]} stroke={col} strokeWidth={1.3 * inv} />
            <Line points={[x - tickX, -z1 + tickX, x + tickX, -z1 - tickX]} stroke={col} strokeWidth={1.3 * inv} />
        </Group>
    );

    const isItemHighlighted = (it) => (
        it.id === selFurnId ||
        activeStepId === `fz-${it.id}` ||
        activeStepId === `fl-${it.id}` ||
        activeStepId === `fh-${it.id}` ||
        activeStepId === `fw-${it.id}`
    );

    return (
        <Group>
            {/* ===== Thân tường ===== */}
            <Rect x={0} y={-H} width={len} height={H} fill={WALL_FACE} listening={false} />

            {/* Dải sàn / dầm phía trên trần */}
            <Rect x={0} y={-(H + slabT)} width={len} height={slabT}
                fill="#e2e8f0" stroke={INK} strokeWidth={sw} listening={false} />

            {/* Hai biên là mặt CẮT tường giao */}
            <Line points={[0, 0, 0, -H]} stroke={INK} strokeWidth={sw * 2.5} listening={false} />
            <Line points={[len, 0, len, -H]} stroke={INK} strokeWidth={sw * 2.5} listening={false} />

            {/* Đường kích thước chiều cao thông thủy H ở biên phải */}
            <Line points={[len, 0, len + 260, 0]} stroke="rgba(100,116,139,0.5)" strokeWidth={0.9 * inv} listening={false} />
            <Line points={[len, -H, len + 260, -H]} stroke="rgba(100,116,139,0.5)" strokeWidth={0.9 * inv} listening={false} />
            {drawVDimLine(len + 200, 0, H, activeStepId === 'ceil' ? RED : '#7c3aed')}
            {dimLabel('h-side', len + 200, H / 2, Math.round(H), {
                activeId: 'ceil',
                onTap: (e) => { e.cancelBubble = true; onCeilingTap?.(); },
                stroke: '#7c3aed',
                color: '#5b21b6',
            })}

            {/* ===== Ô cửa ===== */}
            {chain.filter(s => s.kind === 'op').map(s => {
                const op = (wall.openings || []).find(o => o.id === s.opId);
                if (!op) return null;
                const { sill, h, top, assumed } = openingV(op, settings);
                const head = Math.max(0, H - top);
                const ua = toU(s.from), ub = toU(s.to);
                const x0 = Math.min(ua, ub), x1 = Math.max(ua, ub);
                const xm = (x0 + x1) / 2;
                const isSel = op.id === selOpId;
                const tap = (e) => { e.cancelBubble = true; onOpeningTap?.(wall.id, op.id); };
                const col = isSel ? BLUE : INK;
                return (
                    <Group key={op.id}>
                        <Rect x={x0} y={-top} width={x1 - x0} height={h}
                            fill={isSel ? '#dbeafe' : '#ffffff'} stroke={col} strokeWidth={sw * 1.6}
                            onClick={tap} onTap={tap}
                            hitStrokeWidth={Math.max(30 * inv, 0)} />
                        {op.type === 'door' ? (
                            <>
                                <Line points={[op.flipped ? x1 : x0, -top, xm, -sill]}
                                    stroke={col} strokeWidth={sw} dash={[40, 30]} listening={false} />
                                <Line points={[op.flipped ? x1 : x0, -sill, xm, -top]}
                                    stroke={col} strokeWidth={sw} dash={[40, 30]} listening={false} />
                            </>
                        ) : (
                            <>
                                <Line points={[x0, -(sill + h / 2), x1, -(sill + h / 2)]}
                                    stroke={col} strokeWidth={sw} listening={false} />
                                <Line points={[x0 - 30, -sill, x1 + 30, -sill]}
                                    stroke={col} strokeWidth={sw * 1.6} listening={false} />
                            </>
                        )}

                        {/* Đường dẫn dọc bệ -> ô -> lanh tô */}
                        <Line points={[xm, 0, xm, -sill]} stroke="rgba(37,99,235,0.28)" strokeWidth={1 * inv} dash={[25, 25]} listening={false} />
                        <Line points={[xm, -top, xm, -H]} stroke="rgba(37,99,235,0.28)" strokeWidth={1 * inv} dash={[25, 25]} listening={false} />

                        {/* Lanh tô (khoảng từ đỉnh cửa lên trần) */}
                        {head >= 160 && dimLabel(`head-${op.id}`, xm, top + head * 0.55, `↑${Math.round(head)}`, {
                            activeId: `head-${op.id}`,
                            onTap: (e) => { e.cancelBubble = true; onVerticalTap?.(op.id, 'head', Math.round(head)); },
                            fill: '#f8fafc',
                            stroke: assumed ? '#cbd5e1' : '#64748b',
                            color: '#475569',
                        })}

                        {/* Cốt đỉnh ô cửa — phép đo laser từ sàn */}
                        {dimLabel(`top-${op.id}`, xm, top + 80, `▽ ${Math.round(top)}`, {
                            activeId: `top-${op.id}`,
                            onTap: (e) => { e.cancelBubble = true; onVerticalTap?.(op.id, 'top', Math.round(top)); },
                            stroke: assumed ? '#cbd5e1' : BLUE,
                            color: assumed ? '#64748b' : '#1e40af',
                        })}

                        {/* Chiều cao ô cửa */}
                        {dimLabel(`h-${op.id}`, xm, sill + h / 2, assumed ? `~${Math.round(h)}` : Math.round(h), {
                            activeId: `h-${op.id}`,
                            onTap: (e) => { e.cancelBubble = true; onVerticalTap?.(op.id, 'op', Math.round(h)); },
                            stroke: assumed ? '#cbd5e1' : BLUE,
                            color: assumed ? '#64748b' : '#1e40af',
                        })}

                        {/* Bệ cửa */}
                        {(sill > 0 || op.type === 'window') && dimLabel(`s-${op.id}`, xm, Math.max(120, sill / 2), Math.round(sill), {
                            activeId: `sill-${op.id}`,
                            onTap: (e) => { e.cancelBubble = true; onVerticalTap?.(op.id, 'sill', Math.round(sill)); },
                            stroke: assumed ? '#cbd5e1' : BLUE,
                            color: assumed ? '#64748b' : '#1e40af',
                        })}
                    </Group>
                );
            })}

            {/* ===== Nội thất & Điểm cơ điện gắn tường ===== */}
            {items.map(it => {
                const x0 = Math.min(it.u0, it.u1), x1 = Math.max(it.u0, it.u1);
                const w = x1 - x0;
                const xm = (x0 + x1) / 2;
                const ym = -(it.z + it.h / 2);
                const wpx = w * scale;
                const isSel = isItemHighlighted(it);
                const isPipe = it.kind === 'water_supply' || it.kind === 'water_drain' || it.kind === 'floor_drain';
                const isSocket = it.kind === 'socket' || it.kind === 'socket_hi' || it.kind === 'switch' || it.kind === 'tv_out' || it.kind === 'net_port' || it.kind === 'doorbell';
                const isAc = it.kind === 'ac_wall';
                const isBeam = it.kind === 'beam_struct';
                const hasDetail = it.detail && it.detail.segments.length > 0 && Math.abs(w - it.detail.width) < 40;
                const tapFurn = (e) => { e.cancelBubble = true; onFurnitureTap?.(it.id); };

                const strokeCol = isSel ? BLUE : (isBeam ? '#475569' : (isPipe ? '#0284c7' : (isSocket ? '#d97706' : FURN)));
                const fillCol = isBeam
                    ? 'rgba(148,163,184,0.36)'
                    : isPipe
                        ? 'rgba(224,242,254,0.92)'
                        : isSocket
                            ? 'rgba(254,243,199,0.92)'
                            : (it.touching ? 'rgba(248,250,252,0.88)' : undefined);

                return (
                    <Group key={it.id} onClick={tapFurn} onTap={tapFurn}
                        onMouseEnter={(e) => { e.target.getStage().container().style.cursor = 'pointer'; }}
                        onMouseLeave={(e) => { e.target.getStage().container().style.cursor = 'default'; }}
                    >
                        <Rect
                            x={x0} y={-(it.z + it.h)} width={w} height={it.h}
                            stroke={hasDetail && !isSel ? 'transparent' : strokeCol}
                            strokeWidth={(isSel ? 2.1 : 1.3) * inv}
                            dash={it.touching ? undefined : [50, 35]}
                            fill={fillCol}
                            hitStrokeWidth={Math.max(24 * inv, 0)}
                        />
                        {hasDetail && it.detail.segments.map((seg, idx) => (
                            <Line key={idx}
                                points={[x0 + seg.u1, -(it.z + seg.v1), x0 + seg.u2, -(it.z + seg.v2)]}
                                stroke={isSel ? BLUE : (seg.weight === 'swing' ? '#94a3b8' : '#334155')}
                                strokeWidth={(seg.weight === 'outline' ? 1.25 : 0.85) * sw}
                                dash={seg.weight === 'swing' ? [35, 28] : undefined}
                                listening={false}
                            />
                        ))}
                        {isSocket && (
                            <Group listening={false}>
                                <Circle x={xm} y={ym} radius={Math.min(w, it.h) * 0.24} stroke="#b45309" strokeWidth={1.1 * inv} />
                                <Line points={[x0, ym, x1, ym]} stroke="rgba(180,83,9,0.35)" strokeWidth={0.9 * inv} />
                            </Group>
                        )}
                        {isPipe && (
                            <Group listening={false}>
                                <Line points={[x0, -(it.z + it.h), x1, -it.z]} stroke="#0369a1" strokeWidth={0.9 * inv} />
                                <Line points={[x1, -(it.z + it.h), x0, -it.z]} stroke="#0369a1" strokeWidth={0.9 * inv} />
                            </Group>
                        )}
                        {isAc && (
                            <Line points={[x0 + w * 0.08, -(it.z + it.h * 0.28), x1 - w * 0.08, -(it.z + it.h * 0.28)]}
                                stroke="#475569" strokeWidth={1.1 * inv} listening={false} />
                        )}

                        {/* Nhãn ngắn phía trên khi không được chọn */}
                        {!isSel && wpx > 18 && (
                            <Text
                                text={it.h < 300 && w < 400 ? `${it.name.split(' ')[0]} +${Math.round(it.z)}` : `${it.name} · +${Math.round(it.z)}`}
                                x={xm - 320} y={-(it.z + it.h) - 16 * inv}
                                width={640} align="center"
                                fontSize={9.5 * inv} fontFamily={FONT} fontStyle="600"
                                fill={isSocket ? '#92400e' : (isPipe ? '#0369a1' : '#475569')}
                                listening={false}
                            />
                        )}

                        {/* Đường dẫn & các ô KT tương tác khi item đang chọn hoặc đang Đo lần lượt */}
                        {isSel && (
                            <>
                                {it.z > 0 && (
                                    <>
                                        <Line points={[xm, 0, xm, -it.z]} stroke={BLUE} strokeWidth={1.2 * inv} dash={[35, 25]} listening={false} />
                                        {dimLabel(`fz-${it.id}`, xm, Math.max(110, it.z * 0.5), `+Z ${Math.round(it.z)}`, {
                                            activeId: `fz-${it.id}`,
                                            onTap: (e) => { e.cancelBubble = true; onItemDimTap?.(it.id, 'z'); },
                                        })}
                                    </>
                                )}
                                {x0 > 10 && (
                                    <>
                                        <Line points={[0, ym, x0, ym]} stroke={BLUE} strokeWidth={1.1 * inv} dash={[35, 25]} listening={false} />
                                        {dimLabel(`fl-${it.id}`, x0 * 0.5, -ym + 75, `← ${Math.round(x0)}`, {
                                            activeId: `fl-${it.id}`,
                                            onTap: (e) => { e.cancelBubble = true; onItemDimTap?.(it.id, 'left'); },
                                        })}
                                    </>
                                )}
                                {len - x1 > 10 && (
                                    <>
                                        <Line points={[x1, ym, len, ym]} stroke="#64748b" strokeWidth={1.0 * inv} dash={[35, 25]} listening={false} />
                                        {dimLabel(`fr-${it.id}`, x1 + (len - x1) * 0.5, -ym + 75, `${Math.round(len - x1)} →`, {
                                            stroke: '#64748b',
                                            color: '#334155',
                                            onTap: (e) => { e.cancelBubble = true; onItemDimTap?.(it.id, 'right'); },
                                        })}
                                    </>
                                )}
                                {dimLabel(`fh-${it.id}`, x1 + 90, -ym, `H ${Math.round(it.h)}`, {
                                    activeId: `fh-${it.id}`,
                                    stroke: '#0284c7',
                                    color: '#0369a1',
                                    onTap: (e) => { e.cancelBubble = true; onItemDimTap?.(it.id, 'h'); },
                                })}
                            </>
                        )}
                    </Group>
                );
            })}

            {/* Ghost xem trước khi đang bật chế độ chấm điểm điện/nước */}
            {placePreview && (
                <Rect
                    x={placePreview.uLeft}
                    y={-(placePreview.z + placePreview.h)}
                    width={placePreview.w}
                    height={placePreview.h}
                    stroke="#0284c7"
                    strokeWidth={1.6 * inv}
                    dash={[30, 20]}
                    fill="rgba(14,165,233,0.18)"
                    listening={false}
                />
            )}

            {/* ===== Sàn và trần ===== */}
            <Line points={[-200, 0, len + 260, 0]} stroke={INK} strokeWidth={sw * 3} listening={false} />
            <Line points={[0, -H, len, -H]} stroke={INK} strokeWidth={sw * 2} listening={false} />

            {/* Cốt sàn ±0.000 */}
            <Text text="±0.000" x={-200} y={22 * inv} fontSize={10 * inv}
                fontFamily={FONT} fontStyle="700" fill="#475569" listening={false} />

            {/* Cốt trần — bấm để sửa chiều cao thông thủy */}
            {dimLabel('ceil', len / 2, H + 110, `▽ trần ${Math.round(H)}`, {
                activeId: 'ceil',
                onTap: (e) => { e.cancelBubble = true; onCeilingTap?.(); },
                stroke: '#7c3aed', color: '#5b21b6',
            })}

            {/* ===== Chuỗi kích thước ngang (tổng & chia đoạn cửa) ===== */}
            {(wall.openings || []).length > 0 && chain.filter(s => s.kind === 'seg' && s.len >= 1).map(s => {
                const ua = toU(s.from), ub = toU(s.to);
                const mid = (ua + ub) / 2;
                return dimLabel(`seg-${s.idx}`, mid, -320, Math.round(s.len), {
                    activeId: `seg-${s.idx}`,
                    onTap: (e) => { e.cancelBubble = true; onSegmentTap?.(wall.id, s.idx, Math.round(s.len)); },
                });
            })}
            {chain.filter(s => s.kind === 'op').map(s => {
                const ua = toU(s.from), ub = toU(s.to);
                return dimLabel(`opw-${s.opId}`, (ua + ub) / 2, -320, Math.round(s.len), {
                    activeId: `opw-${s.opId}`,
                    fill: '#475569',
                    stroke: '#334155',
                    color: '#ffffff',
                    onTap: (e) => { e.cancelBubble = true; onOpeningWidthTap?.(wall.id, s.opId, Math.round(s.len)); },
                });
            })}

            {/* Nhãn tổng chiều dài tường — bấm để đo lại chiều dài tường */}
            {dimLabel('total', len / 2, -620, wall.edited ? Math.round(len) : `≈${Math.round(len)}`, {
                activeId: `wall-${wall.id}`,
                fill: 'rgba(15,23,42,0.85)',
                stroke: '#1e293b',
                color: '#fef08a',
                onTap: (e) => { e.cancelBubble = true; onWallLenTap?.(wall.id, Math.round(len)); },
            })}
        </Group>
    );
};

export default ElevationLayer;
