import React, { useEffect, useMemo, useState } from 'react';
import { Copy, Download, ExternalLink, Printer, QrCode, X } from 'lucide-react';
import * as pb from '../lib/pb';
import {
    THERMAL_LABEL_FORMATS,
    boardOutlineSvgData,
    buildBoardQrUrl,
    buildThermalLabelPrintHtml,
    renderQrSvgString,
    renderThermalLabelPngBlob,
} from '../lib/boardQr';
import { downloadDataURL } from '../lib/export';
import { toast } from '../ui/Toast';

export default function BoardQrLabelModal({ open, onClose, doc, presetMeta = null, onQrSynced }) {
    const [formatKey, setFormatKey] = useState(() => {
        try { return localStorage.getItem('mkg_qr_label_fmt') || '80x50'; } catch { return '80x50'; }
    });
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    const [meta, setMeta] = useState(presetMeta);

    useEffect(() => {
        if (!open) return;
        setErr('');
        if (presetMeta) {
            setMeta(presetMeta);
            return;
        }
        if (!doc?.board) return;
        const localFallback = doc.board.qrId ? {
            qr_id: doc.board.qrId,
            doc_id: doc.id,
            code: doc.board.code || doc.name,
            title: doc.name,
            material: doc.board.material || 'MDF',
            thickness: Number(doc.board.thickness || 18),
            color: doc.board.color || '',
            location: doc.board.location || 'A1',
            grain: doc.board.grain || 'long',
            outline: doc.board.outline || [],
            has_skp: !!doc.board.skpR2Key,
            qr_url: buildBoardQrUrl(doc.board.qrId),
            qr_svg: renderQrSvgString(buildBoardQrUrl(doc.board.qrId)),
        } : null;
        if (localFallback) setMeta(localFallback);

        if (!pb.isLoggedIn()) {
            if (!localFallback) setErr('Cần đăng nhập Cloud để tạo và lưu mã QR vĩnh viễn cho tấm ván.');
            return;
        }
        let cancelled = false;
        setBusy(true);
        pb.syncBoardQr(doc)
            .then((res) => {
                if (cancelled) return;
                setMeta(res);
                onQrSynced?.(res);
            })
            .catch((e) => {
                if (!cancelled && !localFallback) setErr(e.message || 'Không tạo được mã QR');
            })
            .finally(() => { if (!cancelled) setBusy(false); });
        return () => { cancelled = true; };
    }, [open, doc?.id, presetMeta]);

    const fmt = useMemo(
        () => THERMAL_LABEL_FORMATS.find(f => f.key === formatKey) || THERMAL_LABEL_FORMATS[1],
        [formatKey]
    );
    const geo = useMemo(() => boardOutlineSvgData(meta?.outline), [meta?.outline]);

    if (!open) return null;

    const changeFormat = (k) => {
        setFormatKey(k);
        try { localStorage.setItem('mkg_qr_label_fmt', k); } catch { /* ignore */ }
    };

    const printThermal = () => {
        if (!meta?.qr_id) return;
        const win = window.open('', '_blank', 'width=560,height=440');
        if (!win) {
            toast('Trình duyệt đang chặn popup — hãy tải ảnh tem PNG bên dưới để in', 'err');
            return;
        }
        win.document.open();
        win.document.write(buildThermalLabelPrintHtml(meta, formatKey));
        win.document.close();
    };

    const downloadPng = async () => {
        if (!meta?.qr_id) return;
        try {
            const blob = await renderThermalLabelPngBlob(meta, formatKey);
            if (!blob) throw new Error('Không dựng được ảnh PNG');
            const reader = new FileReader();
            reader.onload = async () => {
                await downloadDataURL(String(reader.result), `TEM-QR-${meta.code || meta.qr_id}-${formatKey}.png`);
                toast('Đã tải ảnh tem QR độ nét cao (300 DPI)', 'ok');
            };
            reader.readAsDataURL(blob);
        } catch (e) {
            toast('Lỗi tải ảnh tem: ' + e.message, 'err');
        }
    };

    const copyLink = async () => {
        if (!meta?.qr_url) return;
        try {
            await navigator.clipboard.writeText(meta.qr_url);
            toast('Đã copy link QR: ' + meta.qr_url, 'ok');
        } catch {
            toast(meta.qr_url, 'ok');
        }
    };

    return (
        <div className="qr-modal-backdrop" onClick={onClose}>
            <div className="qr-modal-card mkg-folder-card" role="dialog" aria-label="In tem mã QR ván tồn" onClick={e => e.stopPropagation()}>
                <div className="qr-modal-hdr">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <QrCode size={18} style={{ color: 'var(--blue)' }} />
                        <div>
                            <div style={{ fontWeight: 800, fontSize: 15 }}>Tem QR Kho Ván Tồn</div>
                            <div style={{ fontSize: 11.5, color: 'var(--ink-2)' }}>
                                Mã QR cố định theo tấm — cắt lại vẫn giữ nguyên QR khi cập nhật kho
                            </div>
                        </div>
                    </div>
                    <button type="button" className="mkg-icon-btn" onClick={onClose}><X size={16} /></button>
                </div>

                <div className="qr-fmt-row">
                    <label>Khổ tem máy in nhiệt:</label>
                    <select value={formatKey} onChange={e => changeFormat(e.target.value)}>
                        {THERMAL_LABEL_FORMATS.map(f => (
                            <option key={f.key} value={f.key}>{f.label}</option>
                        ))}
                    </select>
                </div>

                {busy && !meta && (
                    <div className="qr-loading">Đang tạo mã QR & đồng bộ kho ván…</div>
                )}
                {err && (
                    <div className="qr-err-box">{err}</div>
                )}

                {meta?.qr_id && (
                    <div className="qr-preview-stage">
                        <div
                            className={`qr-sticker-preview ${fmt.compact ? 'is-compact' : ''}`}
                            style={{ aspectRatio: `${fmt.wMm} / ${fmt.hMm}` }}
                        >
                            <div className="qr-sticker-left">
                                <div
                                    className="qr-sticker-svg"
                                    dangerouslySetInnerHTML={{ __html: meta.qr_svg || renderQrSvgString(meta.qr_url) }}
                                />
                                <div className="qr-sticker-id">{meta.qr_id}</div>
                            </div>
                            <div className="qr-sticker-right">
                                <div className="qr-sticker-top">
                                    <div className="qr-sticker-code">{meta.code}</div>
                                    <span className="qr-sticker-loc">KHO {meta.location || 'A1'}</span>
                                </div>
                                <div className="qr-sticker-spec">
                                    {meta.material || 'MDF'} {Number(meta.thickness || 18)}mm
                                    {meta.color ? ` · ${meta.color}` : ''}
                                </div>
                                {meta.description && (
                                    <div style={{ fontSize: 10, fontWeight: 700, color: '#92400e', background: '#fef3c7', padding: '1px 4px', borderRadius: 3, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                        {meta.description}
                                    </div>
                                )}
                                <div className="qr-sticker-bottom">
                                    <div className="qr-sticker-dims">
                                        <b>{geo.widthMm}×{geo.heightMm} mm</b>
                                        <span>{geo.areaM2} m² · {meta.grain === 'cross' ? 'Vân ngang' : 'Vân dọc'}</span>
                                    </div>
                                    <svg className="qr-sticker-outline" viewBox={geo.viewBox} preserveAspectRatio="xMidYMid meet">
                                        <polygon points={geo.pointsAttr} fill="#e2e8f0" stroke="#0f172a" strokeWidth="20" vectorEffect="non-scaling-stroke" />
                                    </svg>
                                </div>
                            </div>
                        </div>
                        <div className="qr-link-bar">
                            <span>{meta.qr_url}</span>
                            <button type="button" onClick={copyLink} title="Copy link QR"><Copy size={13} /></button>
                            <a href={meta.qr_url} target="_blank" rel="noreferrer" title="Mở trang quét QR"><ExternalLink size={13} /></a>
                        </div>
                    </div>
                )}

                <div className="qr-modal-actions">
                    <button type="button" className="btn" disabled={!meta?.qr_id} onClick={downloadPng}>
                        <Download size={15} /> Tải ảnh tem PNG
                    </button>
                    <button type="button" className="btn btn-primary" disabled={!meta?.qr_id} onClick={printThermal}>
                        <Printer size={15} /> In tem nhiệt ({fmt.wMm}×{fmt.hMm})
                    </button>
                </div>
            </div>
        </div>
    );
}
