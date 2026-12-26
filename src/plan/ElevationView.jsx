import React, { useState, useRef, useEffect, useMemo } from 'react';
import { Stage, Layer } from 'react-konva';
import { X, Share2, Ruler, Plug, Maximize2, MoveVertical, ArrowLeftRight, Trash2 } from 'lucide-react';
import ElevationLayer from './ElevationLayer';
import { wallFrame, ceilingHeight, bboxOfElevation, SLAB_DEFAULT, dist } from '../lib/geometry';
import { catalogItem, resolveZ } from '../lib/furnitureCatalog';
import { stageToDataURL, shareDataURL, stamp } from '../lib/export';
import { toast } from '../ui/Toast';

const QUICK_ELEV_ITEMS = [
    { key: 'socket', label: 'Ổ điện' },
    { key: 'socket_hi', label: 'Ổ cao' },
    { key: 'tv_out', label: 'Chờ TV' },
    { key: 'switch', label: 'Công tắc' },
    { key: 'water_supply', label: 'Cấp nước' },
    { key: 'water_drain', label: 'Thoát nước' },
    { key: 'ac_wall', label: 'Điều hòa' },
    { key: 'beam_struct', label: 'Dầm trần' },
    { key: 'kitchenup24', label: 'Tủ treo' },
];

/**
 * Mini sơ đồ phòng chỉ rõ đang đứng nhìn mặt nào — SVG thuần.
 */
function PlanKey({ plan, room, frame, size = 70 }) {
    const pts = useMemo(() => {
        if (!room?.nodeIds) return [];
        const byId = new Map(plan.nodes.map(n => [n.id, n]));
        return room.nodeIds.map(id => byId.get(id)).filter(Boolean);
    }, [plan, room]);
    if (pts.length < 3 || !frame) return null;

    const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    const pad = 10;
    const s = Math.min((size - pad * 2) / Math.max(maxX - minX, 1), (size - pad * 2) / Math.max(maxY - minY, 1));
    const tx = (p) => ({ x: pad + (p.x - minX) * s, y: pad + (p.y - minY) * s });
    const poly = pts.map(p => { const q = tx(p); return `${q.x},${q.y}`; }).join(' ');
    const a = tx(frame.a), b = tx(frame.b);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const vx = -frame.nx * frame.side, vy = -frame.ny * frame.side;
    const tail = { x: mid.x - vx * 13, y: mid.y - vy * 13 };

    return (
        <svg width={size} height={size} style={{ display: 'block' }}>
            <polygon points={poly} fill="rgba(148,163,184,0.18)" stroke="#94a3b8" strokeWidth="1" />
            <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#2563eb" strokeWidth="3.5" strokeLinecap="round" />
            <line x1={tail.x} y1={tail.y} x2={mid.x} y2={mid.y} stroke="#2563eb" strokeWidth="1.6"
                markerEnd="url(#ekarrow)" />
            <defs>
                <marker id="ekarrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
                    <path d="M0,0 L6,3 L0,6 Z" fill="#2563eb" />
                </marker>
            </defs>
        </svg>
    );
}

/**
 * Màn hình khai triển & khảo sát Mặt đứng (đo trần, cửa, đoạn tường, điện nước & tủ treo).
 * Hỗ trợ zoom/pan mượt, Đo lần lượt bằng thước/Laser, và chấm thêm điểm cơ điện trực tiếp.
 */
export default function ElevationView({
    doc, elev, activeStepId = null, hasNumpadOpen = false,
    onClose, onPick, onSegmentTap, onOpeningTap, onOpeningWidthTap, onWallLenTap,
    onVerticalTap, onCeilingTap, onItemDimTap, onPlaceElevItem, onRemoveItem,
    onStartElevSeq,
}) {
    const wrapRef = useRef(null);
    const stageRef = useRef(null);
    const [size, setSize] = useState({ width: 0, height: 0 });
    const [selOpId, setSelOpId] = useState(null);
    const [selFurnId, setSelFurnId] = useState(null);
    const [placeKind, setPlaceKind] = useState(null);
    const [placeMenuOpen, setPlaceMenuOpen] = useState(false);
    const [placeHover, setPlaceHover] = useState(null);
    const [busy, setBusy] = useState(false);
    const [userView, setUserView] = useState(null);

    const gestureRef = useRef({
        downPt: null,
        moved: false,
        panning: false,
        lastPt: null,
        pinchDist: null,
        pinchCenter: null,
    });

    useEffect(() => {
        const el = wrapRef.current;
        if (!el) return;
        const measure = () => setSize({ width: el.offsetWidth, height: el.offsetHeight });
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        measure();
        return () => ro.disconnect();
    }, []);

    // Khi đổi mặt tường -> fit lại view và bỏ selection cũ
    useEffect(() => {
        setUserView(null);
        setSelOpId(null);
        setSelFurnId(null);
        setPlaceHover(null);
    }, [elev.wallId]);

    const plan = doc.plan;
    const room = elev.roomId ? (plan.rooms || []).find(r => r.id === elev.roomId) : null;
    const face = elev.faces.find(f => f.wallId === elev.wallId) || elev.faces[0];
    const frame = face ? wallFrame(plan, face.wallId, room) : null;
    const settings = doc.settings || {};
    const H = ceilingHeight(room, settings);
    const slabT = settings.slabT ?? SLAB_DEFAULT;

    const fitView = useMemo(() => {
        if (!frame || !size.width || !size.height) return null;
        const maxLen = Math.max(...elev.faces.map(f => f.len), frame.len);
        const bb = bboxOfElevation(maxLen, H, slabT);
        const s = Math.min(size.width / bb.width, size.height / bb.height) * 0.94;
        return {
            scale: s,
            x: size.width / 2 - (bb.x + bb.width / 2) * s,
            y: size.height / 2 - (bb.y + bb.height / 2) * s,
        };
    }, [frame, size, H, slabT, elev.faces]);

    const view = userView || fitView;
    const viewRef = useRef(view);
    viewRef.current = view;

    const toWorld = (pt) => {
        const v = viewRef.current;
        if (!v || !pt) return null;
        return { u: (pt.x - v.x) / v.scale, z: -(pt.y - v.y) / v.scale };
    };

    const selOp = selOpId && frame
        ? (frame.wall.openings || []).find(o => o.id === selOpId)
        : null;

    const selFurn = selFurnId
        ? (doc.furniture || []).find(f => f.id === selFurnId)
        : null;

    const selFurnCat = selFurn ? catalogItem(selFurn.kind) : null;

    // Xuất ảnh mặt đang xem
    const exportPng = async () => {
        if (!frame || busy) return;
        setBusy(true);
        try {
            setSelOpId(null);
            setSelFurnId(null);
            await new Promise(r => setTimeout(r, 140));
            const bb = bboxOfElevation(frame.len, H, slabT);
            const uri = stageToDataURL(stageRef.current, { crop: bb, format: 'png' });
            const nm = `${(room?.name || 'Mat dung').replace(/[\\/:*?"<>|]/g, '')}_${face?.label}`;
            const r = await shareDataURL(uri, `KT_${nm}_${stamp()}.png`);
            toast(r === 'shared' ? 'Đã chia sẻ' : 'Đã lưu ảnh mặt đứng', 'ok');
        } catch (err) {
            toast('Không xuất được ảnh: ' + err.message, 'err');
        } finally {
            setBusy(false);
        }
    };

    // ===== Pan & Pinch-Zoom + Tap Đặt điểm Điện nước / KT =====
    const onPointerDown = (e) => {
        const touches = e.evt?.touches;
        const stage = stageRef.current;
        if (touches && touches.length >= 2) {
            gestureRef.current = {
                downPt: null,
                moved: true,
                panning: false,
                lastPt: null,
                pinchDist: dist({ x: touches[0].clientX, y: touches[0].clientY }, { x: touches[1].clientX, y: touches[1].clientY }),
                pinchCenter: { x: (touches[0].clientX + touches[1].clientX) / 2, y: (touches[0].clientY + touches[1].clientY) / 2 },
            };
            return;
        }
        const pt = stage?.getPointerPosition();
        if (!pt) return;
        const onBg = e.target === stage;
        gestureRef.current = {
            downPt: pt,
            moved: false,
            panning: onBg && !placeKind,
            lastPt: pt,
            pinchDist: null,
            pinchCenter: null,
        };
    };

    const onPointerMove = (e) => {
        const touches = e.evt?.touches;
        const g = gestureRef.current;
        const v = viewRef.current;
        if (!v) return;

        if (touches && touches.length >= 2 && g.pinchDist) {
            const p0 = { x: touches[0].clientX, y: touches[0].clientY };
            const p1 = { x: touches[1].clientX, y: touches[1].clientY };
            const newDist = dist(p0, p1);
            const newCenter = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
            const rect = stageRef.current?.container()?.getBoundingClientRect();
            const cx = (rect ? newCenter.x - rect.left : newCenter.x);
            const cy = (rect ? newCenter.y - rect.top : newCenter.y);
            const factor = newDist / Math.max(1, g.pinchDist);
            const nextScale = Math.max(0.03, Math.min(1.5, v.scale * factor));
            const wx = (cx - v.x) / v.scale;
            const wy = (cy - v.y) / v.scale;
            const dx = newCenter.x - (g.pinchCenter?.x ?? newCenter.x);
            const dy = newCenter.y - (g.pinchCenter?.y ?? newCenter.y);
            setUserView({ scale: nextScale, x: cx - wx * nextScale + dx, y: cy - wy * nextScale + dy });
            g.pinchDist = newDist;
            g.pinchCenter = newCenter;
            g.moved = true;
            return;
        }

        const pt = stageRef.current?.getPointerPosition();
        if (!pt) return;

        if (placeKind && frame) {
            const wPt = toWorld(pt);
            const cat = catalogItem(placeKind);
            const iw = cat?.w || 100;
            const ih = cat?.h || 100;
            const rawLeft = Math.round((wPt.u - iw / 2) / 10) * 10;
            const uLeft = Math.max(0, Math.min(Math.max(0, frame.len - iw), rawLeft));
            const defaultZ = placeKind === 'beam_struct' ? Math.max(0, H - ih) : Math.max(0, Math.min(H - ih, Math.round((wPt.z - ih / 2) / 10) * 10));
            setPlaceHover({ uLeft, z: defaultZ, w: iw, h: ih });
            return;
        }

        if (!g.panning || !g.lastPt) return;
        const dx = pt.x - g.lastPt.x;
        const dy = pt.y - g.lastPt.y;
        if (Math.hypot(pt.x - (g.downPt?.x || pt.x), pt.y - (g.downPt?.y || pt.y)) > 4) {
            g.moved = true;
        }
        setUserView({ scale: v.scale, x: v.x + dx, y: v.y + dy });
        g.lastPt = pt;
    };

    const onPointerUp = (e) => {
        const g = gestureRef.current;
        const stage = stageRef.current;
        const pt = stage?.getPointerPosition();
        if (!g.moved && placeKind && frame && pt) {
            const wPt = toWorld(pt);
            const cat = catalogItem(placeKind);
            const iw = cat?.w || 100;
            const ih = cat?.h || 100;
            const rawLeft = Math.round((wPt.u - iw / 2) / 10) * 10;
            const uLeft = Math.max(0, Math.min(Math.max(0, frame.len - iw), rawLeft));
            const zVal = placeKind === 'beam_struct'
                ? Math.max(0, H - ih)
                : Math.max(0, Math.min(Math.max(0, H - ih), Math.round((wPt.z - ih / 2) / 10) * 10));
            const newId = onPlaceElevItem?.(frame, placeKind, uLeft, zVal);
            if (newId) setSelFurnId(newId);
            setPlaceKind(null);
            setPlaceMenuOpen(false);
            setPlaceHover(null);
        } else if (!g.moved && e.target === stage) {
            setSelOpId(null);
            setSelFurnId(null);
        }
        gestureRef.current = { downPt: null, moved: false, panning: false, lastPt: null, pinchDist: null, pinchCenter: null };
    };

    const onWheel = (e) => {
        e.evt.preventDefault();
        const stage = stageRef.current;
        const v = viewRef.current;
        const pt = stage?.getPointerPosition();
        if (!v || !pt) return;
        const factor = e.evt.deltaY < 0 ? 1.12 : 1 / 1.12;
        const nextScale = Math.max(0.03, Math.min(1.5, v.scale * factor));
        const wx = (pt.x - v.x) / v.scale;
        const wy = (pt.y - v.y) / v.scale;
        setUserView({ scale: nextScale, x: pt.x - wx * nextScale, y: pt.y - wy * nextScale });
    };

    const ceilingMeasured = room ? Number.isFinite(room.h) : Number.isFinite(settings.ceilingH);

    return (
        <div className="elev-screen">
            <div className="mode-banner elev">
                <span>
                    {room ? `${room.name || 'Phòng'} — mặt ${face?.label}` : `Tường — mặt ${face?.label || 'A'}`}
                    {' · '}
                    {ceilingMeasured ? `trần ${Math.round(H)}` : `trần ~${Math.round(H)}`}
                </span>
                <span className="spacer" />
                {onStartElevSeq && (
                    <button className="banner-btn solid" onClick={() => {
                        setPlaceKind(null);
                        setPlaceMenuOpen(false);
                        setSelOpId(null);
                        setSelFurnId(null);
                        onStartElevSeq(face?.wallId);
                    }}>
                        <Ruler size={13} /> Đo lần lượt
                    </button>
                )}
                <button
                    className={`banner-btn${placeMenuOpen || placeKind ? ' solid' : ''}`}
                    onClick={() => {
                        setPlaceMenuOpen(v => !v);
                        if (placeKind) { setPlaceKind(null); setPlaceHover(null); }
                    }}
                    title="Chấm thêm Ổ điện, Cấp/Thoát nước, Dầm trần, Tủ treo trực tiếp lên Mặt đứng"
                >
                    <Plug size={13} /> + Điểm KT
                </button>
                <button className="banner-btn" onClick={onCeilingTap} title="Sửa chiều cao thông thủy trần">
                    Cao trần
                </button>
                {userView && (
                    <button className="banner-btn" onClick={() => setUserView(null)} title="Thu vừa màn hình">
                        <Maximize2 size={13} />
                    </button>
                )}
                <button className="banner-btn" disabled={busy} onClick={exportPng} title="Xuất ảnh mặt đứng">
                    <Share2 size={13} /> {busy ? '…' : 'Ảnh'}
                </button>
            </div>

            {(placeMenuOpen || placeKind) && (
                <div className="elev-place-bar">
                    {placeKind ? (
                        <>
                            <span style={{ fontSize: 12, fontWeight: 700, color: '#0369a1' }}>
                                Chạm vào tường để đặt <b>{catalogItem(placeKind)?.name || placeKind}</b>
                            </span>
                            <span style={{ flex: 1 }} />
                            <button className="banner-btn" onClick={() => { setPlaceKind(null); setPlaceHover(null); }}>Hủy</button>
                        </>
                    ) : (
                        QUICK_ELEV_ITEMS.map(it => (
                            <button key={it.key} className="chip" onClick={() => { setPlaceKind(it.key); setSelOpId(null); setSelFurnId(null); }}>
                                + {it.label}
                            </button>
                        ))
                    )}
                </div>
            )}

            <div className="elev-canvas" ref={wrapRef}>
                {view && frame && (
                    <Stage width={size.width} height={size.height} ref={stageRef}
                        scaleX={view.scale} scaleY={view.scale} x={view.x} y={view.y}
                        onMouseDown={onPointerDown} onMouseMove={onPointerMove} onMouseUp={onPointerUp}
                        onTouchStart={onPointerDown} onTouchMove={onPointerMove} onTouchEnd={onPointerUp}
                        onWheel={onWheel}>
                        <Layer>
                            <ElevationLayer
                                frame={frame} plan={plan} furniture={doc.furniture}
                                settings={settings} H={H} slabT={slabT} scale={view.scale}
                                selOpId={selOpId}
                                selFurnId={selFurnId}
                                activeStepId={activeStepId}
                                placePreview={placeHover}
                                onSegmentTap={onSegmentTap}
                                onOpeningTap={(wallId, opId) => { setSelOpId(opId); setSelFurnId(null); onOpeningTap?.(wallId, opId); }}
                                onOpeningWidthTap={onOpeningWidthTap}
                                onWallLenTap={onWallLenTap}
                                onVerticalTap={onVerticalTap}
                                onCeilingTap={onCeilingTap}
                                onFurnitureTap={(id) => { setSelFurnId(id); setSelOpId(null); }}
                                onItemDimTap={(id, dimKey) => onItemDimTap?.(face?.wallId, id, dimKey)}
                            />
                        </Layer>
                    </Stage>
                )}

                {room && frame && (
                    <div className="elev-key">
                        <PlanKey plan={plan} room={room} frame={frame} />
                        <div className="elev-key-cap">mặt {face?.label}</div>
                    </div>
                )}

                {!hasNumpadOpen && selOp && (
                    <div className="float-bar">
                        <button className="fb-btn" style={{ color: 'var(--blue)' }}
                            onClick={() => onVerticalTap?.(selOp.id, 'sill', null)}>
                            Bệ
                        </button>
                        <div className="fb-sep" />
                        <button className="fb-btn" style={{ color: 'var(--blue)' }}
                            onClick={() => onVerticalTap?.(selOp.id, 'op', null)}>
                            Cao cửa
                        </button>
                        <div className="fb-sep" />
                        <button className="fb-btn" style={{ color: 'var(--blue)' }}
                            onClick={() => onVerticalTap?.(selOp.id, 'top', null)}>
                            ▽ Đỉnh
                        </button>
                        <div className="fb-sep" />
                        <button className="fb-btn" style={{ color: '#475569' }}
                            onClick={() => onVerticalTap?.(selOp.id, 'head', null)}>
                            Lanh tô
                        </button>
                        <div className="fb-sep" />
                        <button className="fb-btn" style={{ color: '#059669' }}
                            onClick={() => onOpeningWidthTap?.(face?.wallId, selOp.id, selOp.width)}>
                            Rộng {Math.round(selOp.width)}
                        </button>
                        <div className="fb-sep" />
                        <button className="fb-btn" onClick={() => setSelOpId(null)}><X size={16} /></button>
                    </div>
                )}

                {!hasNumpadOpen && selFurn && (
                    <div className="float-bar">
                        <span style={{ fontSize: 12, fontWeight: 700, padding: '0 8px', color: 'var(--ink-2)', whiteSpace: 'nowrap' }}>
                            {selFurnCat?.name || 'Thiết bị'}
                        </span>
                        <div className="fb-sep" />
                        <button className="fb-btn" style={{ color: 'var(--blue)' }}
                            onClick={() => onItemDimTap?.(face?.wallId, selFurn.id, 'z')}>
                            <MoveVertical size={14} /> +Z {Math.round(resolveZ(selFurn, selFurnCat, H))}
                        </button>
                        <div className="fb-sep" />
                        <button className="fb-btn" style={{ color: '#059669' }}
                            onClick={() => onItemDimTap?.(face?.wallId, selFurn.id, 'left')}>
                            <ArrowLeftRight size={14} /> Cách trái
                        </button>
                        <div className="fb-sep" />
                        <button className="fb-btn" style={{ color: 'var(--violet)' }}
                            onClick={() => onItemDimTap?.(face?.wallId, selFurn.id, 'h')}>
                            H {Math.round(selFurn.h ?? selFurnCat?.h ?? 800)}
                        </button>
                        <div className="fb-sep" />
                        <button className="fb-btn" style={{ color: '#dc2626' }}
                            onClick={() => { onRemoveItem?.(selFurn.id); setSelFurnId(null); }}>
                            <Trash2 size={15} />
                        </button>
                        <div className="fb-sep" />
                        <button className="fb-btn" onClick={() => setSelFurnId(null)}><X size={16} /></button>
                    </div>
                )}
            </div>

            <div className="elev-faces">
                {elev.faces.map(f => (
                    <button key={f.wallId}
                        className={`chip ${f.wallId === face?.wallId ? 'on' : ''}`}
                        onClick={() => { setSelOpId(null); setSelFurnId(null); onPick(f.wallId); }}>
                        {f.label} <span style={{ opacity: .65, fontSize: 11, fontWeight: 600 }}>{Math.round(f.len)}</span>
                    </button>
                ))}
                <span style={{ flex: 1 }} />
                <button className="chip" onClick={onClose}><X size={15} /> Đóng</button>
            </div>
        </div>
    );
}
