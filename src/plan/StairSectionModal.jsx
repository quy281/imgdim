import React, { useMemo, useState } from 'react';
import { X, ArrowLeftRight, Plus, Minus, Check, Ruler } from 'lucide-react';

function defaultSectionFromDoc(doc) {
    const existing = doc?.stairSections?.[0];
    if (existing) return existing;
    const stairFurn = (doc?.furniture || []).find(f => f.kind === 'stairs' || f.kind === 'stairs_l' || f.kind === 'stairs_u');
    const runMm = Math.round(stairFurn?.d || 3600);
    const heightMm = Math.round(stairFurn?.h || doc?.settings?.ceilingH || 2800);
    const steps = Math.max(8, Math.round(heightMm / 180));
    return {
        id: 'mc1',
        name: 'MC1 · Gầm cầu thang',
        stairFurnId: stairFurn?.id || null,
        style: stairFurn?.kind === 'stairs_l' ? 'L' : stairFurn?.kind === 'stairs_u' ? 'U' : 'straight',
        runMm,
        heightMm,
        steps,
        flipped: false,
        queryX: Math.round(runMm * 0.55),
        underPts: [
            { x: 0, z: 0 },
            { x: runMm, z: 0 },
            { x: runMm, z: Math.max(1200, Math.round(heightMm * 0.86)) },
        ],
    };
}

/**
 * Trình dựng & đo Mặt cắt gầm cầu thang tương tác:
 *  - Tính tự động chiều cao/rộng bậc & góc dốc ∠°
 *  - Dựng vùng khoang tủ gầm thang đa giác xanh (kéo chỉnh hoặc thêm/bớt đỉnh)
 *  - Tra cứu cao độ gầm tại bất kỳ khoảng cách X nào từ mũi thang
 *  - Đồng bộ ngược kích thước thang về mặt bằng 2D/3D
 */
export default function StairSectionModal({ open, doc, onSaveSection, onClose }) {
    const [sec, setSec] = useState(() => defaultSectionFromDoc(doc));
    const [selVertIdx, setSelVertIdx] = useState(null);

    const runMm = Math.max(800, Number(sec.runMm) || 3600);
    const heightMm = Math.max(800, Number(sec.heightMm) || 2800);
    const steps = Math.max(3, Math.min(35, Math.round(Number(sec.steps) || 15)));
    const treadMm = Math.round(runMm / steps);
    const riserMm = Math.round(heightMm / steps);
    const slopeDeg = Math.round((Math.atan2(heightMm, runMm) * 180) / Math.PI * 10) / 10;

    // Tính cao gầm tại vị trí queryX (nội suy tuyến tính dọc đường dốc gầm thang)
    const clampedQueryX = Math.max(0, Math.min(runMm, Number(sec.queryX) || 0));
    const clearanceAtQuery = Math.round((clampedQueryX / runMm) * heightMm * 0.88);

    // Điểm gầm thang trong khung SVG (460 x 260)
    const svgW = 460;
    const svgH = 260;
    const padL = 56;
    const padB = 42;
    const padT = 26;
    const padR = 32;
    const drawW = svgW - padL - padR;
    const drawH = svgH - padT - padB;
    const scale = Math.min(drawW / Math.max(runMm, 1000), drawH / Math.max(heightMm, 1000));

    const toSvg = (xMm, zMm) => {
        const mappedX = sec.flipped ? (runMm - xMm) : xMm;
        return {
            x: padL + mappedX * scale,
            y: svgH - padB - zMm * scale,
        };
    };

    const stepPolyPts = useMemo(() => {
        const pts = [];
        for (let i = 0; i < steps; i++) {
            const x0 = (i / steps) * runMm;
            const z0 = (i / steps) * heightMm;
            const z1 = ((i + 1) / steps) * heightMm;
            const pA = toSvg(x0, z0);
            const pB = toSvg(x0, z1);
            pts.push(`${pA.x.toFixed(1)},${pA.y.toFixed(1)}`, `${pB.x.toFixed(1)},${pB.y.toFixed(1)}`);
        }
        const pTop = toSvg(runMm, heightMm);
        const pBotR = toSvg(runMm, 0);
        const pBotL = toSvg(0, 0);
        pts.push(
            `${pTop.x.toFixed(1)},${pTop.y.toFixed(1)}`,
            `${pBotR.x.toFixed(1)},${pBotR.y.toFixed(1)}`,
            `${pBotL.x.toFixed(1)},${pBotL.y.toFixed(1)}`
        );
        return pts.join(' ');
    }, [steps, runMm, heightMm, sec.flipped, scale]);

    if (!open) return null;

    const underPts = sec.underPts || [];
    const underSvgPts = underPts
        .map(p => {
            const q = toSvg(p.x, p.z);
            return `${q.x.toFixed(1)},${q.y.toFixed(1)}`;
        })
        .join(' ');

    const updateUnderVert = (idx, key, val) => {
        const v = Math.max(0, Math.min(key === 'x' ? runMm : heightMm, Number(val) || 0));
        setSec(prev => ({
            ...prev,
            underPts: prev.underPts.map((pt, i) => i === idx ? { ...pt, [key]: v } : pt),
        }));
    };

    const addVertex = () => {
        if (underPts.length >= 8) return;
        const last = underPts[underPts.length - 1] || { x: runMm, z: heightMm * 0.8 };
        const prev = underPts[0] || { x: 0, z: 0 };
        const mid = {
            x: Math.round((last.x + prev.x) / 2),
            z: Math.round(Math.min(heightMm * 0.85, Math.max(300, (last.z + prev.z) / 2))),
        };
        setSec(s => ({ ...s, underPts: [...s.underPts, mid] }));
        setSelVertIdx(underPts.length);
    };

    const removeVertex = () => {
        if (underPts.length <= 3) return;
        const dropIdx = selVertIdx != null ? selVertIdx : underPts.length - 1;
        setSec(s => ({ ...s, underPts: s.underPts.filter((_, i) => i !== dropIdx) }));
        setSelVertIdx(null);
    };

    const pBase0 = toSvg(0, 0);
    const pBase1 = toSvg(runMm, 0);
    const pTop = toSvg(runMm, heightMm);
    const pQ0 = toSvg(clampedQueryX, 0);
    const pQ1 = toSvg(clampedQueryX, clearanceAtQuery);

    return (
        <div className="sheet-backdrop" onClick={onClose} style={{ zIndex: 120, justifyContent: 'center', alignItems: 'center', padding: 12 }}>
            <div
                className="sheet"
                onClick={e => e.stopPropagation()}
                style={{ maxWidth: 680, width: '96vw', maxHeight: '90vh', borderRadius: 18, marginBottom: 0, display: 'flex', flexDirection: 'column' }}
            >
                <div className="sheet-hdr" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <div style={{ flex: 1 }}>
                        <div className="sheet-title">{sec.name}</div>
                        <div className="sheet-sub">
                            {steps} bậc (~{riserMm}×{treadMm}mm) · Dốc ∠{slopeDeg}° · Đẩy kích thước tự động về mặt bằng
                        </div>
                    </div>
                    <button className="icon-btn" onClick={onClose}><X size={19} /></button>
                </div>

                <div style={{ overflowY: 'auto', paddingRight: 2 }}>
                    <div style={{
                        background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: 12,
                        padding: 8, marginBottom: 10, display: 'flex', justifyContent: 'center',
                    }}>
                        <svg viewBox={`0 0 ${svgW} ${svgH}`} style={{ width: '100%', maxWidth: 520, height: 'auto', display: 'block' }}>
                            {/* Đường bậc thang */}
                            <polygon points={stepPolyPts} fill="#f1f5f9" stroke="#64748b" strokeWidth="1.5" />
                            {/* Khoang tủ gầm thang màu xanh */}
                            {underPts.length >= 3 && (
                                <polygon points={underSvgPts} fill="rgba(59,130,246,0.22)" stroke="#2563eb" strokeWidth="2" />
                            )}
                            {/* Các đỉnh khoang gầm */}
                            {underPts.map((pt, i) => {
                                const q = toSvg(pt.x, pt.z);
                                const isSel = selVertIdx === i;
                                return (
                                    <g key={i} style={{ cursor: 'pointer' }} onClick={() => setSelVertIdx(i)}>
                                        <circle cx={q.x} cy={q.y} r={isSel ? 6.5 : 5} fill={isSel ? '#f97316' : '#2563eb'} stroke="#fff" strokeWidth="1.8" />
                                        <text x={q.x} y={q.y - 9} textAnchor="middle" fontSize="10" fontWeight="700" fill="#1e3a8a">
                                            Đ{i + 1}
                                        </text>
                                    </g>
                                );
                            })}
                            {/* Vạch đo cao gầm tại điểm X */}
                            <line x1={pQ0.x} y1={pQ0.y} x2={pQ1.x} y2={pQ1.y} stroke="#dc2626" strokeWidth="1.8" strokeDasharray="4,3" />
                            <text x={pQ1.x + 6} y={(pQ0.y + pQ1.y) / 2} fontSize="11" fontWeight="700" fill="#dc2626">
                                H={clearanceAtQuery}
                            </text>
                            {/* Kích thước Đáy & Cao sau */}
                            <line x1={pBase0.x} y1={pBase0.y + 18} x2={pBase1.x} y2={pBase1.y + 18} stroke="#0f172a" strokeWidth="1.2" />
                            <text x={(pBase0.x + pBase1.x) / 2} y={pBase0.y + 32} textAnchor="middle" fontSize="11" fontWeight="700" fill="#0f172a">
                                Đáy {runMm} mm
                            </text>
                            <line x1={pTop.x + 12} y1={pBase1.y} x2={pTop.x + 12} y2={pTop.y} stroke="#0f172a" strokeWidth="1.2" />
                            <text x={pTop.x + 16} y={(pBase1.y + pTop.y) / 2} fontSize="10.5" fontWeight="700" fill="#0f172a">
                                {heightMm}
                            </text>
                            {/* Góc nghiêng */}
                            <text x={pBase0.x + (sec.flipped ? -55 : 22)} y={pBase0.y - 8} fontSize="11" fontWeight="700" fill="#1d4ed8">
                                ∠{slopeDeg}°
                            </text>
                        </svg>
                    </div>

                    {/* Thông số 3 cạnh chính + số bậc */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginBottom: 10 }}>
                        <label style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>
                            Đáy / Dài thang (mm)
                            <input
                                type="number"
                                className="input"
                                style={{ marginTop: 4 }}
                                value={sec.runMm}
                                onChange={e => {
                                    const nextRun = Math.max(400, Number(e.target.value) || 400);
                                    setSec(s => ({
                                        ...s,
                                        runMm: nextRun,
                                        underPts: s.underPts.map((pt, idx) => idx === 1 || idx === 2 ? { ...pt, x: nextRun } : pt),
                                    }));
                                }}
                            />
                        </label>
                        <label style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>
                            Cao tầng / Cao sau (mm)
                            <input
                                type="number"
                                className="input"
                                style={{ marginTop: 4 }}
                                value={sec.heightMm}
                                onChange={e => {
                                    const nextH = Math.max(400, Number(e.target.value) || 400);
                                    setSec(s => ({ ...s, heightMm: nextH }));
                                }}
                            />
                        </label>
                        <label style={{ fontSize: 12, fontWeight: 700, color: '#334155' }}>
                            Số bậc thang
                            <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
                                <button type="button" className="btn" style={{ padding: '0 10px', flexShrink: 0 }} onClick={() => setSec(s => ({ ...s, steps: Math.max(3, (s.steps || 15) - 1) }))}>-</button>
                                <input
                                    type="number"
                                    className="input"
                                    style={{ textAlign: 'center', minWidth: 0, flex: 1 }}
                                    value={steps}
                                    onChange={e => setSec(s => ({ ...s, steps: Number(e.target.value) || 15 }))}
                                />
                                <button type="button" className="btn" style={{ padding: '0 10px', flexShrink: 0 }} onClick={() => setSec(s => ({ ...s, steps: Math.min(35, (s.steps || 15) + 1) }))}>+</button>
                            </div>
                        </label>
                    </div>

                    {/* Đo cao gầm tại vị trí X + Nút biên dạng */}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginBottom: 10 }}>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: '#475569' }}>
                            <Ruler size={14} color="#dc2626" /> Cao gầm tại X (mm):
                            <input
                                type="number"
                                className="input"
                                style={{ width: 92, padding: '5px 8px' }}
                                value={clampedQueryX}
                                onChange={e => setSec(s => ({ ...s, queryX: Number(e.target.value) || 0 }))}
                            />
                            <span style={{ color: '#dc2626' }}>→ {clearanceAtQuery} mm</span>
                        </label>
                        <span style={{ flex: 1 }} />
                        <button type="button" className="btn" style={{ padding: '6px 10px', fontSize: 12 }} onClick={() => setSec(s => ({ ...s, flipped: !s.flipped }))}>
                            <ArrowLeftRight size={14} /> Lật hướng nhìn
                        </button>
                        <button type="button" className="btn" style={{ padding: '6px 10px', fontSize: 12 }} onClick={addVertex}>
                            <Plus size={14} /> + Đỉnh
                        </button>
                        <button type="button" className="btn" style={{ padding: '6px 10px', fontSize: 12 }} disabled={underPts.length <= 3} onClick={removeVertex}>
                            <Minus size={14} /> − Đỉnh
                        </button>
                    </div>

                    {selVertIdx != null && underPts[selVertIdx] && (
                        <div style={{
                            display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px',
                            borderRadius: 9, background: '#eff6ff', border: '1px solid #bfdbfe', marginBottom: 10, fontSize: 12,
                        }}>
                            <strong style={{ color: '#1d4ed8' }}>Đỉnh Đ{selVertIdx + 1}:</strong>
                            <label>X (mm): <input type="number" className="input" style={{ width: 88, padding: '4px 7px' }} value={Math.round(underPts[selVertIdx].x)} onChange={e => updateUnderVert(selVertIdx, 'x', e.target.value)} /></label>
                            <label>Cao Z (mm): <input type="number" className="input" style={{ width: 88, padding: '4px 7px' }} value={Math.round(underPts[selVertIdx].z)} onChange={e => updateUnderVert(selVertIdx, 'z', e.target.value)} /></label>
                        </div>
                    )}
                </div>

                <div style={{ display: 'flex', gap: 8, paddingTop: 8, borderTop: '1px solid var(--line)' }}>
                    <button type="button" className="btn" onClick={onClose}>Đóng</button>
                    <button
                        type="button"
                        className="btn btn-primary"
                        style={{ flex: 1 }}
                        onClick={() => {
                            onSaveSection({ ...sec, runMm, heightMm, steps });
                            onClose();
                        }}
                    >
                        <Check size={16} /> Lưu mặt cắt & Đồng bộ mặt bằng
                    </button>
                </div>
            </div>
        </div>
    );
}
