import React, { useEffect, useState, useMemo } from 'react';
import {
    X, Bluetooth, Check, AlertTriangle, FileSpreadsheet, Printer, Plus, Copy, ClipboardPaste,
    RotateCw, FlipHorizontal2, FlipVertical2, Magnet, Lightbulb, ArrowUp, ArrowDown, ArrowLeft, ArrowRight,
} from 'lucide-react';
import {
    subscribeLaser,
    connectBluetoothLaser,
    reconnectBluetoothLaser,
    disconnectBluetoothLaser,
    syncBluetoothLaserHandshake,
    emitSimulatedLaserReading,
    isWebBluetoothSupported,
    getLaserEnvironmentInfo,
    parseLaserClipboardText,
    getBufferedLaserReading,
} from '../lib/bluetoothLaser';
import {
    computePlanSummary,
    computeRoomCornerAngles,
    applyRoomCornerAngle,
    squareRoomAngles,
    listPlanComponents,
    transformPlanComponent,
    snapComponentSharedWall,
} from '../lib/geometry';
import {
    computeBoqEstimate,
    loadPriceBook,
    savePriceBook,
    buildBoqCsv,
    buildBoqPrintHtml,
} from '../lib/boqEstimate';
import { FLOOR_MATERIALS, resolveRoomFloorMat } from '../lib/floorMaterials';
import { buildAutoCeilingLights, updateRoomProps, recomputeRooms } from '../lib/planModel';
import { downloadText, stamp } from '../lib/export';
import { toast } from '../ui/Toast';

// ===== 1. Thước Laser Bluetooth =====
async function copyUrlForBluefy() {
    const url = typeof window !== 'undefined' ? window.location.href : '';
    if (!url) return;
    try {
        await navigator.clipboard.writeText(url);
        toast('Đã copy link — mở app Bluefy trên iPhone và dán vào thanh địa chỉ', 'ok');
    } catch {
        toast('Không copy tự động được — hãy sao chép địa chỉ web từ thanh Safari', 'err');
    }
}

/** Card kết nối nhanh dùng chung ngay trong Thiết lập vẽ / Cài đặt trang chủ / Modal Laser */
export function LaserConnectQuickCard({ onOpenDetail, compact = false }) {
    const [st, setSt] = useState({ status: 'disconnected', deviceName: '', brand: '', error: '', canSync: false, lastReading: null });
    useEffect(() => subscribeLaser(setSt), []);

    const env = getLaserEnvironmentInfo();
    const isConnected = st.status === 'connected';
    const isReconnecting = st.status === 'reconnecting';
    const isBusy = st.status === 'connecting';

    const statusText = isConnected
        ? `Đã kết nối: ${st.deviceName} (${st.brand})`
        : isReconnecting
            ? 'Đang tự kết nối lại thước laser…'
            : isBusy
                ? 'Đang tìm thước Bluetooth…'
                : 'Chưa kết nối thước laser';

    const doConnect = () => {
        if (st.deviceName && !isConnected) {
            reconnectBluetoothLaser().catch(err => toast(err.message, 'err'));
        } else {
            connectBluetoothLaser().catch(err => toast(err.message, 'err'));
        }
    };

    const doPasteClipboard = async () => {
        try {
            const txt = await navigator.clipboard.readText();
            const mm = parseLaserClipboardText(txt);
            if (!mm) {
                toast('Clipboard chưa có số đo hợp lệ (vd: 2.750 hoặc 2750mm)', 'err');
                return;
            }
            emitSimulatedLaserReading(mm);
            toast(`Đã nhận số đo từ clipboard: ${mm} mm`, 'ok');
        } catch {
            toast('Trình duyệt cần bạn chạm ô số và chọn Dán trực tiếp', 'err');
        }
    };

    return (
        <div className={`laser-quick-card ${isConnected ? 'on' : ''}`}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Bluetooth size={17} color={isConnected ? '#059669' : isReconnecting ? '#d97706' : '#0284c7'} />
                <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 700, color: isConnected ? '#047857' : isReconnecting ? '#b45309' : '#1e293b' }}>
                        {statusText}
                    </div>
                    {!compact && st.lastReading && (
                        <div style={{ fontSize: 11.5, color: '#0369a1', marginTop: 2 }}>
                            Số gần nhất: <b>{st.lastReading.mm} mm</b> ({st.lastReading.metersText}m)
                        </div>
                    )}
                </div>
                {onOpenDetail && (
                    <button type="button" className="btn" style={{ minHeight: 32, padding: '0 9px', fontSize: 11.5 }} onClick={onOpenDetail}>
                        Log
                    </button>
                )}
            </div>

            {st.error && <div style={{ fontSize: 11.5, color: '#dc2626', marginTop: 5 }}>{st.error}</div>}

            {env.needsBluefy ? (
                <div className="laser-ios-card">
                    <b>iPhone / iPad (Safari chặn Bluetooth):</b> Apple không mở Web Bluetooth cho Safari/Chrome iOS. Để dùng trực tiếp FNIRSI IR40 / Leica / Bosch: tải app miễn phí <b>Bluefy</b> trên App Store và mở lại trang này trong Bluefy.
                    <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                        <button type="button" className="btn" style={{ minHeight: 32, padding: '0 10px', fontSize: 11.5, background: '#fff' }} onClick={copyUrlForBluefy}>
                            <Copy size={13} /> Copy link cho Bluefy
                        </button>
                        <button type="button" className="btn" style={{ minHeight: 32, padding: '0 10px', fontSize: 11.5, background: '#fff' }} onClick={doPasteClipboard}>
                            <ClipboardPaste size={13} /> Dán số đo
                        </button>
                    </div>
                </div>
            ) : (
                <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                    {!isConnected ? (
                        <button type="button" className="btn btn-primary" style={{ flex: 1, minHeight: 36, fontSize: 12.5 }} onClick={doConnect}>
                            <Bluetooth size={14} /> {isReconnecting ? 'Thử nối lại ngay' : (st.deviceName ? 'Kết nối lại nhanh' : 'Kết nối Thước Laser')}
                        </button>
                    ) : (
                        <>
                            {st.canSync && (
                                <button type="button" className="btn" style={{ minHeight: 36, fontSize: 12 }} onClick={syncBluetoothLaserHandshake}>
                                    Đồng bộ lại
                                </button>
                            )}
                            <button type="button" className="btn" style={{ flex: 1, minHeight: 36, fontSize: 12 }} onClick={disconnectBluetoothLaser}>
                                Ngắt kết nối
                            </button>
                        </>
                    )}
                </div>
            )}
        </div>
    );
}

export function LaserMeterModal({ open, onClose }) {
    const [st, setSt] = useState({ status: 'disconnected', logs: [], lastReading: null, deviceName: '', brand: '', error: '' });
    const [simVal, setSimVal] = useState('3450');

    useEffect(() => {
        if (!open) return undefined;
        return subscribeLaser(setSt);
    }, [open]);

    if (!open) return null;
    const supported = isWebBluetoothSupported();
    const env = getLaserEnvironmentInfo();
    const buffered = getBufferedLaserReading();

    return (
        <div className="sheet-backdrop" onClick={onClose} style={{ zIndex: 120, justifyContent: 'center', alignItems: 'center', padding: 12 }}>
            <div className="sheet" onClick={e => e.stopPropagation()} style={{ maxWidth: 500, width: '95vw', borderRadius: 18, marginBottom: 0 }}>
                <div className="sheet-hdr" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <Bluetooth size={20} color="#0284c7" />
                    <div style={{ flex: 1 }}>
                        <div className="sheet-title">Thước Laser Bluetooth</div>
                        <div className="sheet-sub">FNIRSI IR40, Leica DISTO, Bosch GLM, Mileseey · Tự nối lại + Bộ đệm 30s</div>
                    </div>
                    <button className="icon-btn" onClick={onClose}><X size={18} /></button>
                </div>

                <div style={{
                    padding: '10px 12px', borderRadius: 10, marginBottom: 10,
                    background: st.status === 'connected' ? '#ecfdf5' : st.status === 'reconnecting' ? '#fffbeb' : '#f8fafc',
                    border: `1px solid ${st.status === 'connected' ? '#a7f3d0' : st.status === 'reconnecting' ? '#fde68a' : '#cbd5e1'}`,
                }}>
                    <div style={{ fontSize: 13, fontWeight: 700, color: st.status === 'connected' ? '#047857' : st.status === 'reconnecting' ? '#b45309' : '#334155' }}>
                        {st.status === 'connected'
                            ? `Đã kết nối: ${st.deviceName} (${st.brand})`
                            : st.status === 'reconnecting'
                                ? `Đang tự kết nối lại tới ${st.deviceName || 'thước laser'}…`
                                : st.status === 'connecting'
                                    ? 'Đang tìm thiết bị Bluetooth…'
                                    : 'Chưa kết nối thước laser'}
                    </div>
                    {buffered && (
                        <div style={{ fontSize: 12, color: '#0369a1', marginTop: 4 }}>
                            Số đo gần nhất: <strong>{buffered.mm} mm</strong> ({buffered.metersText}m) — tự điền khi mở ô nhập trong 30s.
                        </div>
                    )}
                    {st.error && <div style={{ fontSize: 12, color: '#dc2626', marginTop: 4 }}>{st.error}</div>}
                    <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                        {st.status !== 'connected' ? (
                            <button
                                className="btn btn-primary"
                                style={{ flex: 1 }}
                                onClick={() => (st.deviceName ? reconnectBluetoothLaser() : connectBluetoothLaser()).catch(err => toast(err.message, 'err'))}
                            >
                                <Bluetooth size={15} /> {env.needsBluefy ? 'Mở bằng Bluefy trên iOS' : (supported ? (st.deviceName ? 'Kết nối lại nhanh' : 'Kết nối Thước Laser') : 'Thử kết nối BLE')}
                            </button>
                        ) : (
                            <>
                                {st.canSync && (
                                    <button className="btn" onClick={syncBluetoothLaserHandshake}>
                                        Đồng bộ lại
                                    </button>
                                )}
                                <button className="btn" style={{ flex: 1 }} onClick={disconnectBluetoothLaser}>
                                    Ngắt kết nối
                                </button>
                            </>
                        )}
                    </div>
                    {env.needsBluefy && (
                        <div className="laser-ios-card">
                            <b>Hướng dẫn dùng trên iPhone / iPad:</b> Safari/Chrome iOS không hỗ trợ Web Bluetooth. Hãy cài app <b>Bluefy - Web BLE Browser</b> (miễn phí trên App Store), bấm nút Copy bên dưới và dán link vào Bluefy để bắn thước laser trực tiếp vào bản vẽ.
                            <div style={{ marginTop: 6 }}>
                                <button type="button" className="btn" style={{ minHeight: 32, padding: '0 10px', fontSize: 12, background: '#fff' }} onClick={copyUrlForBluefy}>
                                    <Copy size={13} /> Copy link web để mở trong Bluefy
                                </button>
                            </div>
                        </div>
                    )}
                </div>

                <div style={{ padding: '8px 10px', borderRadius: 9, border: '1px dashed #cbd5e1', marginBottom: 10 }}>
                    <div style={{ fontSize: 11.5, fontWeight: 700, color: '#475569', marginBottom: 6 }}>
                        Thử nhanh / Giả lập bắn laser (khi test không có máy cầm tay):
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                        <input
                            type="number"
                            className="input"
                            style={{ flex: 1 }}
                            value={simVal}
                            onChange={e => setSimVal(e.target.value)}
                            placeholder="Nhập mm..."
                        />
                        <button
                            className="btn"
                            onClick={() => {
                                const r = emitSimulatedLaserReading(simVal);
                                if (r) toast(`Đã nhận số đo laser ${r.mm} mm`, 'ok');
                            }}
                        >
                            Gửi {simVal || 0}mm
                        </button>
                    </div>
                </div>

                <div style={{ fontSize: 12, fontWeight: 700, color: '#475569', marginBottom: 4 }}>Nhật ký gói đo gần đây:</div>
                <div style={{
                    maxHeight: 150, overflowY: 'auto', background: '#0f172a', color: '#e2e8f0',
                    borderRadius: 8, padding: '8px 10px', fontSize: 11.5, fontFamily: 'monospace',
                }}>
                    {st.logs.length === 0
                        ? <div style={{ color: '#94a3b8' }}>Chưa có dữ liệu packet…</div>
                        : st.logs.map(l => <div key={l.id}>[{l.time}] {l.msg}</div>)}
                </div>
            </div>
        </div>
    );
}

// ===== 2. Tổng kết khảo sát & Kiểm tra sai số =====
export function SummaryModal({ open, doc, onJumpToWall, onOpenBoq, onClose }) {
    const summary = useMemo(() => computePlanSummary(doc), [doc]);
    if (!open) return null;

    return (
        <div className="sheet-backdrop" onClick={onClose} style={{ zIndex: 115, justifyContent: 'center', alignItems: 'center', padding: 12 }}>
            <div className="sheet" onClick={e => e.stopPropagation()} style={{ maxWidth: 620, width: '96vw', maxHeight: '88vh', borderRadius: 18, marginBottom: 0, display: 'flex', flexDirection: 'column' }}>
                <div className="sheet-hdr" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <div style={{ flex: 1 }}>
                        <div className="sheet-title">Tổng kết khảo sát · {doc?.name}</div>
                        <div className="sheet-sub">
                            {summary.rooms.length} phòng ({summary.totalAreaM2.toFixed(1)} m²) · {summary.measuredCount}/{summary.totalWalls} tường đã đo
                        </div>
                    </div>
                    <button className="btn" style={{ padding: '6px 10px', fontSize: 12 }} onClick={() => { onClose(); onOpenBoq(); }}>
                        🧾 Dự toán
                    </button>
                    <button className="icon-btn" onClick={onClose}><X size={18} /></button>
                </div>

                <div style={{ overflowY: 'auto', flex: 1 }}>
                    {/* Cảnh báo sai số khép & tường còn ≈ ước */}
                    {summary.unmeasuredCount > 0 && (
                        <div style={{ padding: '8px 10px', borderRadius: 9, background: '#fffbeb', border: '1px solid #fde68a', marginBottom: 10, fontSize: 12.5, color: '#92400e', display: 'flex', gap: 8, alignItems: 'center' }}>
                            <AlertTriangle size={16} />
                            <span>Còn <strong>{summary.unmeasuredCount} tường</strong> đang ở trạng thái ước lượng (<code>≈</code>). Chạm tường bên dưới để đo chốt.</span>
                        </div>
                    )}

                    {summary.openEndpoints.map(ep => ep.closureGap && (
                        <div key={ep.nodeId} style={{ padding: '8px 10px', borderRadius: 9, background: '#f0f9ff', border: '1px solid #bae6fd', marginBottom: 8, fontSize: 12, color: '#0369a1' }}>
                            Đầu tường hở <strong>{ep.label}</strong> cách đỉnh <strong>{ep.closureGap.toLabel}</strong>:
                            ngang <strong>{ep.closureGap.dx} mm</strong> · dọc <strong>{ep.closureGap.dy} mm</strong> (đường chéo {ep.closureGap.dist} mm)
                        </div>
                    ))}

                    {summary.rooms.length > 0 && (
                        <div style={{ marginBottom: 12 }}>
                            <div style={{ fontSize: 12, fontWeight: 800, color: '#475569', marginBottom: 6 }}>CÁC PHÒNG ({summary.rooms.length})</div>
                            {summary.rooms.map(r => (
                                <div key={r.id} style={{ padding: '8px 10px', borderRadius: 9, border: '1px solid var(--line)', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <div style={{ flex: 1 }}>
                                        <div style={{ fontWeight: 700, fontSize: 13 }}>{r.name}</div>
                                        <div style={{ fontSize: 11.5, color: '#64748b' }}>
                                            {r.areaM2.toFixed(2)} m² · chu vi {r.perimM.toFixed(2)} m · trần {Math.round(r.ceilingH)} mm
                                            {r.nonOrthoCount > 0 && <span style={{ color: '#d97706', fontWeight: 700 }}> · {r.nonOrthoCount} góc xiên</span>}
                                        </div>
                                    </div>
                                    <span style={{ fontSize: 11.5, fontWeight: 700, color: '#059669' }}>Khép kín ✓</span>
                                </div>
                            ))}
                        </div>
                    )}

                    <div style={{ fontSize: 12, fontWeight: 800, color: '#475569', marginBottom: 6 }}>DANH SÁCH TƯỜNG (CHẠM ĐỂ ĐO)</div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))', gap: 6 }}>
                        {summary.walls.map(w => (
                            <button
                                key={w.id}
                                className="sheet-row"
                                style={{
                                    border: `1px solid ${w.measured ? '#cbd5e1' : '#fcd34d'}`,
                                    background: w.measured ? '#fff' : '#fffbeb',
                                    borderRadius: 9, padding: '8px 10px', margin: 0,
                                }}
                                onClick={() => { onClose(); onJumpToWall(w.id); }}
                            >
                                <div style={{ flex: 1, textAlign: 'left' }}>
                                    <div style={{ fontWeight: 700, fontSize: 13 }}>Tường {w.name}</div>
                                    <div style={{ fontSize: 12, color: w.measured ? '#0f172a' : '#b45309', fontWeight: 700 }}>
                                        {w.measured ? `${w.len} mm ✓` : `≈${w.len} mm`}
                                    </div>
                                </div>
                            </button>
                        ))}
                    </div>
                </div>
            </div>
        </div>
    );
}

// ===== 3. Dự toán & Bảng giá cá nhân (BOQ) =====
export function BoqModal({ open, doc, projectName, onUpdateDoc, onClose }) {
    const [tab, setTab] = useState('boq'); // 'boq' | 'pricebook'
    const [groupBy, setGroupBy] = useState('group'); // 'group' | 'room'
    const [priceBook, setPriceBook] = useState(() => loadPriceBook());
    const [newItemName, setNewItemName] = useState('');
    const [newItemPrice, setNewItemPrice] = useState('1500000');

    const estimate = useMemo(() => computeBoqEstimate(doc, priceBook), [doc, priceBook]);
    if (!open) return null;

    const overrides = doc?.boqOverrides || {};
    const updateOverrides = (patch) => {
        onUpdateDoc({
            ...doc,
            boqOverrides: { ...overrides, ...patch },
            updatedAt: Date.now(),
        });
    };

    const toggleRow = (id) => {
        const cur = new Set(overrides.excludedIds || []);
        if (cur.has(id)) cur.delete(id);
        else cur.add(id);
        updateOverrides({ excludedIds: [...cur] });
    };

    const setRowOverride = (id, field, val) => {
        const mapKey = field === 'qty' ? 'qtyOverrides' : 'priceOverrides';
        updateOverrides({ [mapKey]: { ...(overrides[mapKey] || {}), [id]: Number(val) || 0 } });
    };

    const addCustomItem = () => {
        if (!newItemName.trim()) return;
        const item = {
            id: `custom_${Date.now()}`,
            name: newItemName.trim(),
            unit: 'gói',
            qty: 1,
            price: Number(newItemPrice) || 0,
            group: 'Phát sinh / Nhập tay',
            roomName: 'Hạng mục thêm',
        };
        updateOverrides({ customItems: [...(overrides.customItems || []), item] });
        setNewItemName('');
    };

    const grouped = new Map();
    for (const r of estimate.rows) {
        const k = groupBy === 'room' ? r.roomName : r.group;
        if (!grouped.has(k)) grouped.set(k, []);
        grouped.get(k).push(r);
    }

    const fmt = (n) => Number(n || 0).toLocaleString('vi-VN');

    const exportExcelCsv = () => {
        const csv = buildBoqCsv(doc, estimate);
        downloadText(csv, `DuToan_${doc?.name || 'MKG'}_${stamp()}.csv`, 'text/csv;charset=utf-8');
        toast('Đã tải bảng dự toán CSV (mở bằng Excel)', 'ok');
    };

    const printBoq = () => {
        const w = window.open('', '_blank', 'width=920,height=740');
        if (!w) { toast('Hãy cho phép popup để in A4', 'err'); return; }
        w.document.open();
        w.document.write(buildBoqPrintHtml(doc, estimate, projectName));
        w.document.close();
        w.focus();
        setTimeout(() => w.print(), 250);
    };

    return (
        <div className="sheet-backdrop" onClick={onClose} style={{ zIndex: 120, justifyContent: 'center', alignItems: 'center', padding: 12 }}>
            <div className="sheet" onClick={e => e.stopPropagation()} style={{ maxWidth: 760, width: '96vw', maxHeight: '90vh', borderRadius: 18, marginBottom: 0, display: 'flex', flexDirection: 'column' }}>
                <div className="sheet-hdr" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <div style={{ flex: 1 }}>
                        <div className="sheet-title">Dự toán sơ bộ · {fmt(estimate.totalAmount)} đ</div>
                        <div className="sheet-sub">Tự bóc khối lượng từ sàn, trần, cửa, đồ nội thất &amp; điện nước</div>
                    </div>
                    <button className="btn" style={{ padding: '6px 10px', fontSize: 12 }} onClick={exportExcelCsv}>
                        <FileSpreadsheet size={14} /> Excel (.csv)
                    </button>
                    <button className="btn btn-primary" style={{ padding: '6px 10px', fontSize: 12 }} onClick={printBoq}>
                        <Printer size={14} /> In / PDF A4
                    </button>
                    <button className="icon-btn" onClick={onClose}><X size={18} /></button>
                </div>

                <div style={{ display: 'flex', gap: 6, marginBottom: 10, flexWrap: 'wrap' }}>
                    <button className={`chip ${tab === 'boq' ? 'on' : ''}`} onClick={() => setTab('boq')}>Bảng dự toán</button>
                    <button className={`chip ${tab === 'pricebook' ? 'on' : ''}`} onClick={() => setTab('pricebook')}>Bảng giá của tôi</button>
                    {tab === 'boq' && (
                        <>
                            <span style={{ flex: 1 }} />
                            <button className={`chip ${groupBy === 'group' ? 'on' : ''}`} onClick={() => setGroupBy('group')}>Theo nhóm</button>
                            <button className={`chip ${groupBy === 'room' ? 'on' : ''}`} onClick={() => setGroupBy('room')}>Theo phòng</button>
                        </>
                    )}
                </div>

                <div style={{ overflowY: 'auto', flex: 1 }}>
                    {tab === 'boq' ? (
                        <>
                            {estimate.rows.length === 0 ? (
                                <div style={{ padding: 24, textAlign: 'center', color: '#64748b' }}>
                                    Chưa có sàn/trần/đồ nội thất nào để bóc khối lượng. Hãy chọn vật liệu phòng hoặc đặt nội thất trước.
                                </div>
                            ) : [...grouped.entries()].map(([gName, gRows]) => (
                                <div key={gName} style={{ marginBottom: 12 }}>
                                    <div style={{ fontSize: 12, fontWeight: 800, color: '#334155', background: '#f1f5f9', padding: '5px 8px', borderRadius: 6, marginBottom: 4 }}>
                                        {gName}
                                    </div>
                                    {gRows.map(r => (
                                        <div key={r.id} style={{
                                            display: 'grid', gridTemplateColumns: '24px 1fr 68px 105px 100px', gap: 6, alignItems: 'center',
                                            padding: '6px 4px', borderBottom: '1px solid #f1f5f9', opacity: r.included ? 1 : 0.45,
                                            fontSize: 12.5,
                                        }}>
                                            <input type="checkbox" checked={r.included} onChange={() => toggleRow(r.id)} />
                                            <div>
                                                <div style={{ fontWeight: 600 }}>{r.name}</div>
                                                <div style={{ fontSize: 11, color: '#64748b' }}>{r.roomName} · ĐVT: {r.unit}</div>
                                            </div>
                                            <input
                                                type="number"
                                                className="input"
                                                style={{ padding: '4px 6px', textAlign: 'right', borderColor: r.overridden ? '#f97316' : undefined }}
                                                value={r.qty}
                                                onChange={e => setRowOverride(r.id, 'qty', e.target.value)}
                                            />
                                            <input
                                                type="number"
                                                className="input"
                                                style={{ padding: '4px 6px', textAlign: 'right', borderColor: r.overridden ? '#f97316' : undefined }}
                                                value={r.unitPrice}
                                                onChange={e => setRowOverride(r.id, 'price', e.target.value)}
                                            />
                                            <div style={{ textAlign: 'right', fontWeight: 700, color: '#0f172a' }}>{fmt(r.amount)}</div>
                                        </div>
                                    ))}
                                </div>
                            ))}

                            <div style={{ display: 'flex', gap: 6, marginTop: 10, paddingTop: 10, borderTop: '1px dashed #cbd5e1' }}>
                                <input className="input" style={{ flex: 2 }} placeholder="+ Tên hạng mục thêm (VD: Tháo dỡ cũ)..." value={newItemName} onChange={e => setNewItemName(e.target.value)} />
                                <input type="number" className="input" style={{ flex: 1 }} placeholder="Đơn giá" value={newItemPrice} onChange={e => setNewItemPrice(e.target.value)} />
                                <button className="btn" onClick={addCustomItem}><Plus size={15} /> Thêm</button>
                            </div>
                        </>
                    ) : (
                        <div>
                            <div style={{ fontSize: 12, color: '#64748b', marginBottom: 8 }}>
                                Thay đổi đơn giá mặc định dùng lại cho mọi công trình trên máy này:
                            </div>
                            {Object.entries(priceBook.surface).map(([k, item]) => (
                                <div key={k} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderBottom: '1px solid #f1f5f9' }}>
                                    <div style={{ flex: 1, fontSize: 12.5, fontWeight: 600 }}>{item.name} ({item.unit})</div>
                                    <input
                                        type="number"
                                        className="input"
                                        style={{ width: 130, textAlign: 'right' }}
                                        value={item.price}
                                        onChange={e => {
                                            const next = {
                                                ...priceBook,
                                                surface: { ...priceBook.surface, [k]: { ...item, price: Number(e.target.value) || 0 } },
                                            };
                                            setPriceBook(next);
                                            savePriceBook(next);
                                        }}
                                    />
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}

// ===== 4. Chỉnh góc tường xiên phòng =====
export function CornerAnglesModal({ open, plan, room, onApplyPlan, onClose }) {
    const angles = useMemo(() => (open && room ? computeRoomCornerAngles(plan, room.id) : []), [open, plan, room]);
    const [editAngle, setEditAngle] = useState(null);

    if (!open || !room) return null;

    return (
        <div className="sheet-backdrop" onClick={onClose} style={{ zIndex: 120, justifyContent: 'center', alignItems: 'center', padding: 12 }}>
            <div className="sheet" onClick={e => e.stopPropagation()} style={{ maxWidth: 460, width: '94vw', borderRadius: 18, marginBottom: 0 }}>
                <div className="sheet-hdr" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <div style={{ flex: 1 }}>
                        <div className="sheet-title">Góc tường xiên · {room.name}</div>
                        <div className="sheet-sub">Chỉnh từng góc đỉnh A, B, C... (giữ chiều dài cạnh kế)</div>
                    </div>
                    <button className="icon-btn" onClick={onClose}><X size={18} /></button>
                </div>

                <div style={{ maxHeight: '50vh', overflowY: 'auto', marginBottom: 10 }}>
                    {angles.map(c => (
                        <div key={c.nodeId} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderBottom: '1px solid #f1f5f9' }}>
                            <div style={{ width: 32, height: 32, borderRadius: 8, background: '#eff6ff', color: '#1d4ed8', fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                {c.label}
                            </div>
                            <div style={{ flex: 1 }}>
                                <div style={{ fontWeight: 700, fontSize: 13 }}>Góc đỉnh {c.label}: {c.angle}°</div>
                                <div style={{ fontSize: 11.5, color: '#64748b' }}>Cạnh vào {c.edgeInLen}mm · Cạnh ra {c.edgeOutLen}mm</div>
                            </div>
                            {editAngle?.idx === c.index ? (
                                <div style={{ display: 'flex', gap: 4 }}>
                                    <input
                                        type="number"
                                        step="0.5"
                                        className="input"
                                        style={{ width: 76, padding: '5px 6px' }}
                                        value={editAngle.val}
                                        onChange={e => setEditAngle({ idx: c.index, val: e.target.value })}
                                    />
                                    <button
                                        className="btn btn-primary"
                                        style={{ padding: '5px 10px' }}
                                        onClick={() => {
                                            const next = recomputeRooms(applyRoomCornerAngle(plan, room.id, c.index, Number(editAngle.val)));
                                            onApplyPlan(next);
                                            setEditAngle(null);
                                        }}
                                    >
                                        <Check size={14} />
                                    </button>
                                </div>
                            ) : (
                                <button className="btn" style={{ padding: '5px 10px', fontSize: 12 }} onClick={() => setEditAngle({ idx: c.index, val: String(c.angle) })}>
                                    Sửa góc
                                </button>
                            )}
                        </div>
                    ))}
                </div>

                <div style={{ display: 'flex', gap: 8 }}>
                    <button
                        className="btn"
                        style={{ flex: 1 }}
                        onClick={() => {
                            const next = recomputeRooms(squareRoomAngles(plan, room.id));
                            onApplyPlan(next);
                            toast('Đã chỉnh các góc phòng về vuông 90°', 'ok');
                        }}
                    >
                        Về vuông 90° hết
                    </button>
                    <button className="btn btn-primary" onClick={onClose}>Xong</button>
                </div>
            </div>
        </div>
    );
}

// ===== 5. Hoàn thiện Trần / Tường / Sàn & Rải đèn trần =====
export function RoomFinishesModal({ open, plan, settings, room, onCommitFinish, onAddAutoLights, onClose }) {
    const [ceilH, setCeilH] = useState(() => String(Math.round(room?.h || settings?.ceilingH || 2700)));
    const [ceilType, setCeilType] = useState(() => room?.ceilingType || 'flat');
    const [baseboard, setBaseboard] = useState(() => room?.baseboard !== false);
    const [floorMat, setFloorMat] = useState(() => resolveRoomFloorMat(room));
    const [paintNote, setPaintNote] = useState(() => room?.paintNotes?.wall || '');
    const [lightCols, setLightCols] = useState('2');
    const [lightRows, setLightRows] = useState('2');

    useEffect(() => {
        if (!room) return;
        setCeilH(String(Math.round(room.h || settings?.ceilingH || 2700)));
        setCeilType(room.ceilingType || 'flat');
        setBaseboard(room.baseboard !== false);
        setFloorMat(resolveRoomFloorMat(room));
        setPaintNote(room.paintNotes?.wall || '');
    }, [room?.id]);

    if (!open || !room) return null;

    const saveFinishes = () => {
        const next = updateRoomProps(plan, room.id, {
            h: Math.max(1200, Number(ceilH) || 2700),
            ceilingType: ceilType,
            baseboard,
            floorMat,
            paintNotes: { ...(room.paintNotes || {}), wall: paintNote.trim() },
        });
        onCommitFinish(next);
        toast(`Đã lưu hoàn thiện phòng ${room.name}`, 'ok');
        onClose();
    };

    const distributeLights = () => {
        const items = buildAutoCeilingLights(plan, room, {
            kind: 'spotlight',
            cols: Number(lightCols) || 2,
            rows: Number(lightRows) || 2,
            z: Math.max(2000, Number(ceilH) || 2700),
        });
        if (!items.length) {
            toast('Không rải được đèn trong phòng này', 'err');
            return;
        }
        onAddAutoLights(items, room.name);
    };

    return (
        <div className="sheet-backdrop" onClick={onClose} style={{ zIndex: 120, justifyContent: 'center', alignItems: 'center', padding: 12 }}>
            <div className="sheet" onClick={e => e.stopPropagation()} style={{ maxWidth: 500, width: '95vw', maxHeight: '88vh', borderRadius: 18, marginBottom: 0, overflowY: 'auto' }}>
                <div className="sheet-hdr" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <div style={{ flex: 1 }}>
                        <div className="sheet-title">Hoàn thiện · {room.name}</div>
                        <div className="sheet-sub">Trần, Vật liệu sàn, Len chân tường, Mã sơn &amp; Rải đèn</div>
                    </div>
                    <button className="icon-btn" onClick={onClose}><X size={18} /></button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 10 }}>
                    <label style={{ fontSize: 12, fontWeight: 700 }}>
                        Cao trần phòng (mm)
                        <input type="number" className="input" style={{ marginTop: 4 }} value={ceilH} onChange={e => setCeilH(e.target.value)} />
                    </label>
                    <label style={{ fontSize: 12, fontWeight: 700 }}>
                        Mã màu sơn / Ghi chú tường
                        <input className="input" style={{ marginTop: 4 }} placeholder="VD: Dulux 30YY 72/038" value={paintNote} onChange={e => setPaintNote(e.target.value)} />
                    </label>
                </div>

                <div style={{ marginBottom: 10 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 5 }}>Loại trần thạch cao:</div>
                    <div className="chip-row">
                        {[['none', 'Không tính'], ['flat', 'Trần phẳng'], ['coffer', 'Giật cấp']].map(([k, lbl]) => (
                            <button key={k} className={`chip ${ceilType === k ? 'on' : ''}`} onClick={() => setCeilType(k)}>{lbl}</button>
                        ))}
                    </div>
                </div>

                <div style={{ marginBottom: 10 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 5 }}>Vật liệu sàn:</div>
                    <div className="chip-row">
                        {FLOOR_MATERIALS.map(m => (
                            <button key={m.key} className={`chip ${floorMat === m.key ? 'on' : ''}`} onClick={() => setFloorMat(m.key)}>
                                {m.name}
                            </button>
                        ))}
                    </div>
                </div>

                <button className="sheet-row" onClick={() => setBaseboard(v => !v)}>
                    <div style={{ flex: 1 }}>Ốp len chân tường (m dài)<div className="sub">Tính theo chu vi {((room.perimeter || 0) / 1000).toFixed(1)} m</div></div>
                    <div className={`sync-chip ${baseboard ? 'on' : 'off'}`}>{baseboard ? 'CÓ LEN' : 'KHÔNG'}</div>
                </button>

                <div style={{ padding: 10, borderRadius: 10, background: '#fffbeb', border: '1px solid #fde68a', marginTop: 10, marginBottom: 12 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: '#92400e', display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                        <Lightbulb size={15} /> Rải đèn âm trần tự động vào phòng
                    </div>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                        <label style={{ fontSize: 12 }}>Cột: <input type="number" className="input" style={{ width: 60 }} value={lightCols} onChange={e => setLightCols(e.target.value)} /></label>
                        <label style={{ fontSize: 12 }}>Hàng: <input type="number" className="input" style={{ width: 60 }} value={lightRows} onChange={e => setLightRows(e.target.value)} /></label>
                        <button className="btn" style={{ marginLeft: 'auto' }} onClick={distributeLights}>
                            + Rải {(Number(lightCols) || 2) * (Number(lightRows) || 2)} đèn
                        </button>
                    </div>
                </div>

                <div style={{ display: 'flex', gap: 8 }}>
                    <button className="btn" onClick={onClose}>Hủy</button>
                    <button className="btn btn-primary" style={{ flex: 1 }} onClick={saveFinishes}><Check size={16} /> Lưu cấu hình phòng</button>
                </div>
            </div>
        </div>
    );
}

// ===== 6. Sắp xếp & Ghép các cụm phòng =====
export function RoomArrangeModal({ open, plan, furniture, onApply, onClose }) {
    const components = useMemo(() => (open ? listPlanComponents(plan, furniture) : []), [open, plan, furniture]);
    const [selId, setSelId] = useState(null);
    const activeComp = components.find(c => c.id === selId) || components[0] || null;
    const [stepMm, setStepMm] = useState(500);

    if (!open) return null;

    const applyTransform = (op) => {
        if (!activeComp) return;
        const res = transformPlanComponent(plan, furniture, activeComp.nodeIds, {
            ...op,
            furnitureIds: activeComp.furnitureIds,
        });
        onApply(recomputeRooms(res.plan), res.furniture);
    };

    const snapShared = () => {
        if (!activeComp) return;
        const snap = snapComponentSharedWall(plan, activeComp.nodeIds, 400);
        if (!snap.snapped) {
            toast('Chưa có tường nào đủ gần (<=400mm) để tự hít chung vách', 'err');
            return;
        }
        applyTransform({ dx: snap.dx, dy: snap.dy });
        toast('Đã tự hít chung vách với cụm phòng lân cận!', 'ok');
    };

    return (
        <div className="sheet-backdrop" onClick={onClose} style={{ zIndex: 120, justifyContent: 'center', alignItems: 'center', padding: 12 }}>
            <div className="sheet" onClick={e => e.stopPropagation()} style={{ maxWidth: 520, width: '95vw', borderRadius: 18, marginBottom: 0 }}>
                <div className="sheet-hdr" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <div style={{ flex: 1 }}>
                        <div className="sheet-title">Sắp xếp &amp; Ghép cụm phòng ({components.length})</div>
                        <div className="sheet-sub">Dịch chuyển, xoay 90°, lật &amp; tự hít chung vách giữa các phòng/nhánh tường</div>
                    </div>
                    <button className="icon-btn" onClick={onClose}><X size={18} /></button>
                </div>

                {components.length === 0 ? (
                    <div style={{ padding: 20, textAlign: 'center', color: '#64748b' }}>Mặt bằng chưa có tường để sắp xếp.</div>
                ) : (
                    <>
                        <div className="chip-row" style={{ marginBottom: 10 }}>
                            {components.map(c => (
                                <button
                                    key={c.id}
                                    className={`chip ${activeComp?.id === c.id ? 'on' : ''}`}
                                    onClick={() => setSelId(c.id)}
                                >
                                    {c.label}
                                </button>
                            ))}
                        </div>

                        {activeComp && (
                            <div style={{ padding: 12, borderRadius: 10, background: '#f8fafc', border: '1px solid #cbd5e1', marginBottom: 10 }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                                    <strong style={{ fontSize: 13 }}>{activeComp.label}</strong>
                                    <div style={{ display: 'flex', gap: 4 }}>
                                        {[100, 500, 1000].map(st => (
                                            <button key={st} className={`chip ${stepMm === st ? 'on' : ''}`} onClick={() => setStepMm(st)}>
                                                Bước {st}mm
                                            </button>
                                        ))}
                                    </div>
                                </div>

                                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', marginBottom: 10 }}>
                                    <button className="btn" onClick={() => applyTransform({ dx: -stepMm, dy: 0 })}><ArrowLeft size={15} /></button>
                                    <button className="btn" onClick={() => applyTransform({ dx: 0, dy: -stepMm })}><ArrowUp size={15} /></button>
                                    <button className="btn" onClick={() => applyTransform({ dx: 0, dy: stepMm })}><ArrowDown size={15} /></button>
                                    <button className="btn" onClick={() => applyTransform({ dx: stepMm, dy: 0 })}><ArrowRight size={15} /></button>
                                </div>

                                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                    <button className="btn" style={{ flex: 1 }} onClick={() => applyTransform({ rotateDeg: 90 })}>
                                        <RotateCw size={15} /> Xoay 90°
                                    </button>
                                    <button className="btn" style={{ flex: 1 }} onClick={() => applyTransform({ flipH: true })}>
                                        <FlipHorizontal2 size={15} /> Lật ngang
                                    </button>
                                    <button className="btn" style={{ flex: 1 }} onClick={() => applyTransform({ flipV: true })}>
                                        <FlipVertical2 size={15} /> Lật dọc
                                    </button>
                                </div>
                                <button className="btn btn-primary btn-block" style={{ marginTop: 8 }} onClick={snapShared}>
                                    <Magnet size={15} /> Tự hít chung vách với cụm khác
                                </button>
                            </div>
                        )}
                    </>
                )}

                <button className="btn btn-primary btn-block" onClick={onClose}>✓ Xong</button>
            </div>
        </div>
    );
}
