import React, { useEffect, useRef, useState } from 'react';
import {
    AlertCircle, ArrowLeft, Box, Camera, Check, FileDown, Grid3X3, MapPin, PackageOpen,
    Printer, RefreshCw, UploadCloud,
} from 'lucide-react';
import * as pb from '../lib/pb';
import { BOARD_STATUS_LABELS, WAREHOUSE_LOCATIONS, boardOutlineSvgData } from '../lib/boardQr';
import { generateBoardDxf, boardFileName } from '../lib/boardDxf';
import { dist } from '../lib/geometry';
import { downloadText } from '../lib/export';
import { fileToPhoto } from '../lib/image';
import { formatRackDisplay, parseRackSlot } from '../lib/warehouseRack';
import { toast } from '../ui/Toast';
import BoardQrLabelModal from '../plan/BoardQrLabelModal';
import RackSlotPickerModal from '../ui/RackSlotPickerModal';

function BoardOutlineDiagram({ outline }) {
    const pts = Array.isArray(outline) && outline.length >= 3
        ? outline
        : [{ x: 0, y: 0 }, { x: 1220, y: 0 }, { x: 1220, y: 2440 }, { x: 0, y: 2440 }];
    const geo = boardOutlineSvgData(pts);
    const segs = pts.map((p, i) => {
        const q = pts[(i + 1) % pts.length];
        return {
            x1: p.x,
            y1: p.y,
            x2: q.x,
            y2: q.y,
            mx: (p.x + q.x) / 2,
            my: (p.y + q.y) / 2,
            len: Math.round(dist(p, q)),
        };
    });
    const fontPx = Math.max(40, Math.min(110, Math.max(geo.widthMm, geo.heightMm) * 0.042));

    return (
        <svg className="qr-cad-svg" viewBox={geo.viewBox} preserveAspectRatio="xMidYMid meet">
            <polygon
                points={geo.pointsAttr}
                fill="#dbeafe"
                fillOpacity="0.45"
                stroke="#1e293b"
                strokeWidth="3"
                vectorEffect="non-scaling-stroke"
            />
            {segs.map((s, idx) => s.len >= 30 && (
                <g key={idx}>
                    <text
                        x={s.mx}
                        y={s.my}
                        textAnchor="middle"
                        dominantBaseline="central"
                        fontSize={fontPx}
                        fontWeight="800"
                        fill="#0f172a"
                        stroke="#ffffff"
                        strokeWidth={fontPx * 0.24}
                        paintOrder="stroke"
                    >
                        {s.len}
                    </text>
                </g>
            ))}
        </svg>
    );
}

export default function BoardQrViewer({ qrId, onBackToApp }) {
    const [loading, setLoading] = useState(true);
    const [err, setErr] = useState('');
    const [boardMeta, setBoardMeta] = useState(null);
    const [busyAction, setBusyAction] = useState(false);
    const [locInput, setLocInput] = useState('');
    const [showLabelModal, setShowLabelModal] = useState(false);
    const [showRackModal, setShowRackModal] = useState(false);
    const [warehouseBoards, setWarehouseBoards] = useState([]);
    const [queuedBanner, setQueuedBanner] = useState(false);
    const [autoEnqueueOpen, setAutoEnqueueOpen] = useState(() => localStorage.getItem('ks_qr_open_auto_enqueue') === '1');
    const photoInputRef = useRef(null);

    const isStaffLoggedIn = pb.isLoggedIn() && !pb.isCustomer();

    const refreshWarehouseSlots = async () => {
        if (!isStaffLoggedIn) return;
        try {
            const bridge = await pb.fetchSketchupBridge();
            if (Array.isArray(bridge?.boards)) {
                setWarehouseBoards(bridge.boards);
            }
        } catch { /* ignore */ }
    };

    const loadBoard = async () => {
        setLoading(true);
        setErr('');
        setQueuedBanner(false);
        try {
            const res = await pb.fetchPublicBoardQr(qrId);
            setBoardMeta(res);
            setLocInput(res.location || 'A1');
            const sp = new URLSearchParams(window.location.search);
            const forceAuto = sp.get('autoqueue') === '1' || sp.get('enqueue') === '1';
            if (isStaffLoggedIn && res?.doc_id && (forceAuto || localStorage.getItem('ks_qr_open_auto_enqueue') === '1')) {
                pb.enqueueSketchUp('board', res.doc_id, '', res.code).then(() => {
                    setQueuedBanner(true);
                    toast(`Đã tự động đưa "${res.code}" vào hàng chờ tải xuống SketchUp!`, 'ok');
                }).catch(() => {});
            }
        } catch (e) {
            setErr(e.message || 'Không tải được hồ sơ tấm ván');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => { loadBoard(); }, [qrId]);

    const handleDownloadDxf = () => {
        if (!boardMeta) return;
        const pseudoDoc = {
            name: boardMeta.title || boardMeta.code,
            board: {
                code: boardMeta.code,
                material: boardMeta.material,
                thickness: boardMeta.thickness,
                color: boardMeta.color,
                location: boardMeta.location,
                grain: boardMeta.grain,
                outline: boardMeta.outline,
            },
        };
        downloadText(generateBoardDxf(pseudoDoc), boardFileName(pseudoDoc.board), 'application/dxf');
        toast('Đã tải file DXF 2D cắt CNC', 'ok');
    };

    const handleDownloadSkp = () => {
        if (!boardMeta?.has_skp) return;
        const url = pb.boardQrFileUrl(qrId, 'skp');
        const a = document.createElement('a');
        a.href = url;
        a.download = boardMeta.skp_filename || `${boardMeta.code}.skp`;
        a.click();
        toast('Đang tải file SketchUp (.skp)', 'ok');
    };

    const handlePushSketchUp = async () => {
        if (!boardMeta) return;
        if (!isStaffLoggedIn) {
            toast('Hãy đăng nhập tài khoản MKG trên trình duyệt này để đẩy thẳng vào SketchUp', 'err');
            return;
        }
        setBusyAction(true);
        try {
            await pb.enqueueSketchUp('board', boardMeta.doc_id, '', boardMeta.code);
            setQueuedBanner(true);
            toast('Đã gửi tấm ván vào hàng chờ SketchUp — mở SketchUp bấm Nhận từ Cloud là đặt vào ngay!', 'ok');
        } catch (e) {
            toast('Không gửi được: ' + e.message, 'err');
        } finally {
            setBusyAction(false);
        }
    };

    const handleUpdateStatus = async (nextStatus, nextLocation, nextPhoto) => {
        if (!isStaffLoggedIn || !boardMeta) return;
        setBusyAction(true);
        try {
            const payload = {
                market_status: nextStatus || boardMeta.market_status,
                location: nextLocation ?? locInput,
            };
            if (nextPhoto !== undefined) payload.photo_data_url = nextPhoto;
            const updated = await pb.updateBoardQrStatus(qrId, payload);
            setBoardMeta(updated);
            if (updated?.location) setLocInput(updated.location);
            toast(nextPhoto !== undefined ? 'Đã cập nhật ảnh thực tế Kho Ván' : 'Đã cập nhật Kho Ván', 'ok');
            refreshWarehouseSlots();
        } catch (e) {
            toast('Lỗi cập nhật: ' + e.message, 'err');
        } finally {
            setBusyAction(false);
        }
    };

    const handlePickPhoto = async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        try {
            const p = await fileToPhoto(file);
            await handleUpdateStatus(boardMeta?.market_status, locInput, p.thumb);
        } catch (err) {
            toast('Không đọc được ảnh chụp: ' + err.message, 'err');
        }
    };

    if (loading) {
        return (
            <div className="loading-screen">
                <div className="loading-spinner" />
                <div>Đang tải hồ sơ ván QR…</div>
            </div>
        );
    }

    if (err || !boardMeta) {
        return (
            <div className="qr-viewer-wrap">
                <div className="qr-viewer-card mkg-folder-card" style={{ textAlign: 'center', padding: 28 }}>
                    <AlertCircle size={40} style={{ color: 'var(--red)', marginBottom: 10 }} />
                    <h2 style={{ margin: '0 0 8px' }}>Không tìm thấy tấm ván</h2>
                    <p style={{ color: 'var(--ink-2)', fontSize: 13.5 }}>{err || 'Mã QR không hợp lệ hoặc đã bị xoá.'}</p>
                    <button type="button" className="btn btn-primary" onClick={onBackToApp}>
                        <ArrowLeft size={15} /> Về MKG Khảo Sát
                    </button>
                </div>
            </div>
        );
    }

    const statusText = BOARD_STATUS_LABELS[boardMeta.market_status] || boardMeta.market_status;
    const locText = boardMeta.location || 'A1';
    const routeHint = boardMeta.market_status === 'reserved'
        ? `Đang giữ cắt — phần dư trả lại kệ KHO ${locText}`
        : (boardMeta.market_status === 'used' || boardMeta.market_status === 'sold')
            ? `Tấm ván đã xuất / dùng hết (vị trí cũ: KHO ${locText})`
            : `Nhân viên đặt / lấy tấm ván tại đúng kệ KHO ${locText}`;

    return (
        <div className="qr-viewer-wrap">
            <header className="qr-viewer-hdr">
                <button type="button" className="icon-btn" onClick={onBackToApp} title="Về trang chủ">
                    <ArrowLeft size={20} />
                </button>
                <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="hdr-title">{boardMeta.code}</div>
                    <div className="hdr-sub">
                        QR: {boardMeta.qr_id} · Cập nhật {boardMeta.updated_ms ? new Date(boardMeta.updated_ms).toLocaleString('vi-VN') : ''}
                    </div>
                </div>
                <button type="button" className="icon-btn" onClick={loadBoard} title="Làm mới">
                    <RefreshCw size={18} />
                </button>
            </header>

            <main className="qr-viewer-body">
                <div className="qr-viewer-card mkg-folder-card">
                    <div className="qr-route-banner">
                        <div className="qr-route-kicker"><MapPin size={16} /> VỊ TRÍ TRONG KHO (MANG TỚI)</div>
                        <div className="qr-route-main">
                            <strong>KHO {locText}</strong>
                            <span>{routeHint}</span>
                        </div>
                    </div>

                    <div className="qr-viewer-badges">
                        <span className={`qr-status-pill st-${boardMeta.market_status}`}>{statusText}</span>
                        <span className="qr-loc-pill"><MapPin size={13} /> Kho {locText}</span>
                        {boardMeta.has_skp && <span className="qr-skp-pill"><Box size={13} /> Có file .SKP</span>}
                    </div>

                    <div className="qr-spec-grid">
                        <div><span>Vật liệu</span><b>{boardMeta.material} · {boardMeta.thickness}mm</b></div>
                        <div><span>Màu sắc</span><b>{boardMeta.color || 'Chưa ghi'}</b></div>
                        <div><span>Phủ bì</span><b>{boardMeta.width_mm} × {boardMeta.height_mm} mm</b></div>
                        <div><span>Diện tích / Vân</span><b>{boardMeta.area_m2} m² · {boardMeta.grain === 'cross' ? 'Vân ngang' : 'Vân dọc'}</b></div>
                    </div>

                    {boardMeta.description && (
                        <div className="qr-scan-desc" style={{ marginBottom: 12 }}>
                            {boardMeta.description}
                        </div>
                    )}

                    {queuedBanner && (
                        <div className="qr-scan-result is-queued" style={{ marginBottom: 12, padding: '8px 10px' }}>
                            <span className="qr-scan-badge ok">
                                <Check size={14} /> ĐÃ ĐƯA VÀO HÀNG CHỜ TẢI XUỐNG SKETCHUP
                            </span>
                        </div>
                    )}

                    <div className="qr-cad-box">
                        <BoardOutlineDiagram outline={boardMeta.outline} />
                    </div>

                    {boardMeta.photo_data_url && (
                        <div className="qr-photo-box">
                            <img src={boardMeta.photo_data_url} alt={boardMeta.code} />
                        </div>
                    )}

                    <div className="qr-download-grid">
                        <button type="button" className="btn" onClick={handleDownloadDxf}>
                            <FileDown size={16} /> Tải file DXF 2D
                        </button>
                        {boardMeta.has_skp && (
                            <button type="button" className="btn btn-primary" onClick={handleDownloadSkp}>
                                <Box size={16} /> Tải file .SKP gốc
                            </button>
                        )}
                        <button type="button" className="btn" onClick={handlePushSketchUp} disabled={busyAction}>
                            <UploadCloud size={16} /> Đẩy sang SketchUp
                        </button>
                        <button type="button" className="btn" onClick={() => setShowLabelModal(true)}>
                            <Printer size={16} /> In tem QR
                        </button>
                    </div>
                </div>

                {isStaffLoggedIn && (
                    <div className="qr-viewer-card mkg-folder-card" style={{ marginTop: 12 }}>
                        <label className="qr-scan-toggle" style={{ marginBottom: 12 }}>
                            <input
                                type="checkbox"
                                checked={autoEnqueueOpen}
                                onChange={(e) => {
                                    const on = e.target.checked;
                                    setAutoEnqueueOpen(on);
                                    localStorage.setItem('ks_qr_open_auto_enqueue', on ? '1' : '0');
                                    toast(on ? 'Sẽ tự đẩy vào hàng chờ SketchUp mỗi khi quét mở QR' : 'Đã tắt tự đẩy hàng chờ khi mở link QR', 'ok');
                                }}
                            />
                            <span>Tự động nhảy vào <b>Hàng chờ SketchUp</b> khi quét QR mở trang này</span>
                        </label>
                        <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
                            <PackageOpen size={16} style={{ color: 'var(--blue)' }} />
                            Cập nhật nhanh Kho Ván
                        </div>
                        <div className="qr-staff-row">
                            <input
                                type="text"
                                value={locInput}
                                onChange={e => setLocInput(e.target.value)}
                                placeholder="Nhập tay vị trí (A-4b, B2...)"
                            />
                            <button
                                type="button"
                                className="btn"
                                disabled={busyAction}
                                onClick={() => {
                                    const p = parseRackSlot(locInput);
                                    const clean = p.isStandard ? p.canonical : String(locInput || '').trim();
                                    if (!clean) return;
                                    setLocInput(clean);
                                    handleUpdateStatus(boardMeta.market_status, clean);
                                }}
                            >
                                <Check size={14} /> Lưu
                            </button>
                            <button
                                type="button"
                                className="btn btn-primary"
                                disabled={busyAction}
                                onClick={() => {
                                    refreshWarehouseSlots();
                                    setShowRackModal(true);
                                }}
                            >
                                <Grid3X3 size={14} /> Kệ 12 ô
                            </button>
                        </div>
                        <input
                            ref={photoInputRef}
                            type="file"
                            accept="image/*"
                            style={{ display: 'none' }}
                            onChange={handlePickPhoto}
                        />
                        <div className="qr-staff-row" style={{ marginBottom: 10 }}>
                            <button
                                type="button"
                                className="btn"
                                style={{ width: '100%' }}
                                disabled={busyAction}
                                onClick={() => photoInputRef.current?.click()}
                            >
                                <Camera size={15} /> {boardMeta.photo_data_url ? 'Chụp / Đổi ảnh thực tế tấm ván' : 'Thêm ảnh thực tế tấm ván'}
                            </button>
                        </div>
                        <div className="chip-preset-row" style={{ marginBottom: 10 }}>
                            {WAREHOUSE_LOCATIONS.slice(0, 12).map(locOpt => (
                                <button
                                    key={locOpt}
                                    type="button"
                                    disabled={busyAction}
                                    className={`chip ${parseRackSlot(locText).canonical.toUpperCase() === locOpt ? 'on' : ''}`}
                                    onClick={() => { setLocInput(locOpt); handleUpdateStatus(boardMeta.market_status, locOpt); }}
                                >
                                    {formatRackDisplay(locOpt)}
                                </button>
                            ))}
                        </div>
                        <div className="qr-status-actions">
                            {[
                                ['available', 'Còn trong kho'],
                                ['reserved', 'Đang giữ cắt'],
                                ['used', 'Đã dùng hết'],
                            ].map(([st, lbl]) => (
                                <button
                                    key={st}
                                    type="button"
                                    disabled={busyAction}
                                    className={`chip ${boardMeta.market_status === st ? 'on' : ''}`}
                                    onClick={() => handleUpdateStatus(st)}
                                >
                                    {lbl}
                                </button>
                            ))}
                        </div>
                    </div>
                )}
            </main>

            <BoardQrLabelModal
                open={showLabelModal}
                onClose={() => setShowLabelModal(false)}
                presetMeta={boardMeta}
            />
            <RackSlotPickerModal
                open={showRackModal}
                onClose={() => setShowRackModal(false)}
                value={locInput || boardMeta.location || 'A1'}
                thickness={boardMeta.thickness || 18}
                boards={warehouseBoards.length ? warehouseBoards : [boardMeta]}
                excludeId={boardMeta.qr_id || boardMeta.doc_id}
                onSelect={(nextLoc) => {
                    setLocInput(nextLoc);
                    handleUpdateStatus(boardMeta.market_status, nextLoc);
                }}
            />
        </div>
    );
}
