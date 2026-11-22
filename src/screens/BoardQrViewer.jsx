import React, { useEffect, useState } from 'react';
import {
    AlertCircle, ArrowLeft, Box, Check, FileDown, MapPin, PackageOpen,
    Printer, RefreshCw, UploadCloud,
} from 'lucide-react';
import * as pb from '../lib/pb';
import { BOARD_STATUS_LABELS, WAREHOUSE_LOCATIONS, boardOutlineSvgData } from '../lib/boardQr';
import { generateBoardDxf, boardFileName } from '../lib/boardDxf';
import { dist } from '../lib/geometry';
import { downloadText } from '../lib/export';
import { toast } from '../ui/Toast';
import BoardQrLabelModal from '../plan/BoardQrLabelModal';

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

    const isStaffLoggedIn = pb.isLoggedIn() && !pb.isCustomer();

    const loadBoard = async () => {
        setLoading(true);
        setErr('');
        try {
            const res = await pb.fetchPublicBoardQr(qrId);
            setBoardMeta(res);
            setLocInput(res.location || 'A1');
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
            toast('Đã gửi tấm ván vào hàng chờ SketchUp — mở SketchUp bấm Nhận từ Cloud là đặt vào ngay!', 'ok');
        } catch (e) {
            toast('Không gửi được: ' + e.message, 'err');
        } finally {
            setBusyAction(false);
        }
    };

    const handleUpdateStatus = async (nextStatus, nextLocation) => {
        if (!isStaffLoggedIn || !boardMeta) return;
        setBusyAction(true);
        try {
            const updated = await pb.updateBoardQrStatus(qrId, {
                market_status: nextStatus || boardMeta.market_status,
                location: nextLocation ?? locInput,
            });
            setBoardMeta(updated);
            toast('Đã cập nhật trạng thái Kho Ván', 'ok');
        } catch (e) {
            toast('Lỗi cập nhật: ' + e.message, 'err');
        } finally {
            setBusyAction(false);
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
                        <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
                            <PackageOpen size={16} style={{ color: 'var(--blue)' }} />
                            Cập nhật nhanh Kho Ván
                        </div>
                        <div className="qr-staff-row">
                            <input
                                type="text"
                                value={locInput}
                                onChange={e => setLocInput(e.target.value)}
                                placeholder="Vị trí kho (A1, A2...)"
                            />
                            <button
                                type="button"
                                className="btn"
                                disabled={busyAction}
                                onClick={() => handleUpdateStatus(boardMeta.market_status, locInput)}
                            >
                                <Check size={14} /> Lưu vị trí
                            </button>
                        </div>
                        <div className="chip-preset-row" style={{ marginBottom: 10 }}>
                            {WAREHOUSE_LOCATIONS.map(locOpt => (
                                <button
                                    key={locOpt}
                                    type="button"
                                    disabled={busyAction}
                                    className={`chip ${locText.toUpperCase() === locOpt ? 'on' : ''}`}
                                    onClick={() => { setLocInput(locOpt); handleUpdateStatus(boardMeta.market_status, locOpt); }}
                                >
                                    {locOpt}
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
        </div>
    );
}
