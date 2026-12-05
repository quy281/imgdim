import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
    Camera, CheckCircle2, ImagePlus, QrCode, RefreshCw, Send, UploadCloud, X, AlertTriangle, ExternalLink,
} from 'lucide-react';
import * as pb from '../lib/pb';
import { boardOutlineSvgData } from '../lib/boardQr';
import { parseBoardQrScanTarget } from '../lib/boardQrScan';
import { toast } from './Toast';

function playScanBeep() {
    try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(880, ctx.currentTime);
        osc.frequency.setValueAtTime(1175, ctx.currentTime + 0.08);
        gain.gain.setValueAtTime(0.08, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.2);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.22);
        if (navigator.vibrate) navigator.vibrate(70);
    } catch { /* ignore */ }
}

/**
 * Bộ quét QR trực tiếp trong App Đo (do.mkg.vn):
 * Quét tem QR tấm ván -> Tự động đẩy ngay vào Hàng chờ tải xuống SketchUp (`sketchup_queue`).
 */
export default function QrScannerModal({ open, onClose, onOpenBoardUrl, onQueued }) {
    const videoRef = useRef(null);
    const canvasRef = useRef(null);
    const streamRef = useRef(null);
    const timerRef = useRef(null);
    const detectorRef = useRef(null);
    const busyRef = useRef(false);
    const lastScanRef = useRef({ raw: '', ts: 0 });

    const [camActive, setCamActive] = useState(false);
    const [camErr, setCamErr] = useState('');
    const [manualCode, setManualCode] = useState('');
    const [busy, setBusy] = useState(false);
    const [autoEnqueue, setAutoEnqueue] = useState(() => localStorage.getItem('ks_qr_auto_enqueue') !== '0');
    const [lastScan, setLastScan] = useState(null);
    const [scanErr, setScanErr] = useState('');
    const [recentScans, setRecentScans] = useState([]);

    const stopCamera = useCallback(() => {
        if (timerRef.current) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
        }
        if (streamRef.current) {
            try { streamRef.current.getTracks().forEach(t => t.stop()); } catch { /* ignore */ }
            streamRef.current = null;
        }
        if (videoRef.current) {
            try { videoRef.current.srcObject = null; } catch { /* ignore */ }
        }
        setCamActive(false);
    }, []);

    const handleDetectedRaw = useCallback(async (rawText, { force = false } = {}) => {
        const clean = String(rawText || '').trim();
        if (!clean || busyRef.current) return;

        const now = Date.now();
        if (!force && lastScanRef.current.raw === clean && now - lastScanRef.current.ts < 2500) {
            return;
        }
        lastScanRef.current = { raw: clean, ts: now };

        const parsed = parseBoardQrScanTarget(clean);
        if (parsed.isUnpushedRemnant) {
            setScanErr(`Tem "${parsed.code || 'Ván dư'}" chưa đẩy .SKP lên Kho Ván Cloud. Hãy bấm "Đẩy Kho & Lấy QR" trong SketchUp trước khi quét.`);
            return;
        }
        if (!parsed.valid) {
            setScanErr(`Mã QR không phải tem Kho Ván do.mkg.vn (${clean.slice(0, 60)}).`);
            return;
        }

        busyRef.current = true;
        setBusy(true);
        setScanErr('');
        try {
            const targetId = parsed.qrId || parsed.docId;
            let boardMeta = null;
            let queueRes = null;

            if (autoEnqueue) {
                queueRes = await pb.enqueueSketchUp('board', targetId, '', '');
                boardMeta = queueRes?.board || null;
            }
            if (!boardMeta && parsed.qrId) {
                boardMeta = await pb.fetchPublicBoardQr(parsed.qrId).catch(() => null);
            }

            if (!boardMeta && !queueRes?.ok) {
                throw new Error('Không tìm thấy thông tin tấm ván từ mã QR này.');
            }

            const entry = {
                qr_id: boardMeta?.qr_id || parsed.qrId || '',
                doc_id: boardMeta?.doc_id || queueRes?.item_id || parsed.docId || '',
                code: boardMeta?.code || targetId,
                location: boardMeta?.location || 'A1',
                material: boardMeta?.material || 'MDF',
                thickness: Number(boardMeta?.thickness || 18),
                color: boardMeta?.color || '',
                width_mm: Number(boardMeta?.width_mm || 0),
                height_mm: Number(boardMeta?.height_mm || 0),
                area_m2: Number(boardMeta?.area_m2 || 0),
                outline: boardMeta?.outline || [],
                description: boardMeta?.description || '',
                has_skp: !!boardMeta?.has_skp,
                qr_url: boardMeta?.qr_url || (parsed.qrId ? `${window.location.origin}/?qr=${encodeURIComponent(parsed.qrId)}` : ''),
                queued: !!autoEnqueue,
                deduped: !!queueRes?.deduped,
                scannedAt: now,
            };

            playScanBeep();
            setLastScan(entry);
            setRecentScans(prev => [entry, ...prev.filter(x => x.doc_id !== entry.doc_id || x.qr_id !== entry.qr_id)].slice(0, 6));
            if (autoEnqueue) {
                toast(`Đã đưa "${entry.code}" (Kho ${entry.location}) vào hàng chờ tải SketchUp!`, 'ok');
                onQueued?.(entry);
            } else {
                toast(`Đã quét tấm "${entry.code}" (Kho ${entry.location})`, 'ok');
            }
        } catch (err) {
            setScanErr(err?.message || 'Không xử lý được mã QR tấm ván.');
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
    }, [autoEnqueue, onQueued]);

    const manualPushLast = async () => {
        if (!lastScan || busy) return;
        setBusy(true);
        try {
            const targetId = lastScan.doc_id || lastScan.qr_id;
            const res = await pb.enqueueSketchUp('board', targetId, '', lastScan.code);
            const updated = { ...lastScan, queued: true, deduped: !!res?.deduped };
            setLastScan(updated);
            toast(`Đã đẩy "${updated.code}" vào hàng chờ tải xuống SketchUp!`, 'ok');
            onQueued?.(updated);
        } catch (err) {
            toast(err?.message || 'Lỗi đẩy vào hàng chờ SketchUp', 'err');
        } finally {
            setBusy(false);
        }
    };

    const startCamera = useCallback(async () => {
        stopCamera();
        setCamErr('');
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            setCamErr('Trình duyệt không hỗ trợ camera trực tiếp — hãy chụp ảnh QR hoặc nhập mã.');
            return;
        }
        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
                audio: false,
            });
            streamRef.current = stream;
            const vid = videoRef.current;
            if (!vid) return;
            vid.srcObject = stream;
            await vid.play();
            setCamActive(true);

            if (!detectorRef.current && typeof window.BarcodeDetector === 'function') {
                try { detectorRef.current = new window.BarcodeDetector({ formats: ['qr_code'] }); } catch { detectorRef.current = null; }
            }

            const tick = async () => {
                if (!streamRef.current || !videoRef.current) return;
                const v = videoRef.current;
                if (v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0 && !busyRef.current) {
                    let hitText = '';
                    if (detectorRef.current) {
                        try {
                            const codes = await detectorRef.current.detect(v);
                            if (codes && codes.length && codes[0]?.rawValue) hitText = codes[0].rawValue;
                        } catch { /* fallback to jsQR */ }
                    }
                    if (!hitText) {
                        const cvs = canvasRef.current || document.createElement('canvas');
                        canvasRef.current = cvs;
                        const maxDim = 640;
                        const sc = Math.min(1, maxDim / Math.max(v.videoWidth, v.videoHeight));
                        const w = Math.max(120, Math.round(v.videoWidth * sc));
                        const h = Math.max(120, Math.round(v.videoHeight * sc));
                        if (cvs.width !== w) cvs.width = w;
                        if (cvs.height !== h) cvs.height = h;
                        const ctx = cvs.getContext('2d', { willReadFrequently: true });
                        if (ctx) {
                            ctx.drawImage(v, 0, 0, w, h);
                            const img = ctx.getImageData(0, 0, w, h);
                            const decoded = jsQR(img.data, w, h, { inversionAttempts: 'attemptBoth' });
                            if (decoded && decoded.data) hitText = decoded.data;
                        }
                    }
                    if (hitText) {
                        handleDetectedRaw(hitText);
                    }
                }
                if (streamRef.current) {
                    timerRef.current = setTimeout(tick, 140);
                }
            };
            timerRef.current = setTimeout(tick, 180);
        } catch (err) {
            setCamErr(err?.name === 'NotAllowedError'
                ? 'Chưa được cấp quyền Camera — bạn có thể chụp ảnh QR hoặc nhập mã bên dưới.'
                : 'Không mở được Camera (' + (err?.message || 'lỗi thiết bị') + ').');
        }
    }, [handleDetectedRaw, stopCamera]);

    useEffect(() => {
        if (!open) {
            stopCamera();
            return undefined;
        }
        setScanErr('');
        startCamera();
        return () => stopCamera();
    }, [open, startCamera, stopCamera]);

    const onPickPhoto = (ev) => {
        const file = ev.target.files?.[0];
        ev.target.value = '';
        if (!file) return;
        const img = new Image();
        const url = URL.createObjectURL(file);
        img.onload = () => {
            try {
                const maxDim = 1024;
                const sc = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
                const w = Math.max(64, Math.round((img.width || 1) * sc));
                const h = Math.max(64, Math.round((img.height || 1) * sc));
                const c = document.createElement('canvas');
                c.width = w; c.height = h;
                const ctx = c.getContext('2d', { willReadFrequently: true });
                ctx.drawImage(img, 0, 0, w, h);
                const data = ctx.getImageData(0, 0, w, h);
                const res = jsQR(data.data, w, h, { inversionAttempts: 'attemptBoth' });
                if (res && res.data) {
                    handleDetectedRaw(res.data, { force: true });
                } else {
                    setScanErr('Không nhận diện được mã QR trong ảnh — hãy chụp rõ & đủ sáng hơn.');
                }
            } finally {
                URL.revokeObjectURL(url);
            }
        };
        img.onerror = () => URL.revokeObjectURL(url);
        img.src = url;
    };

    const toggleAutoEnqueue = (checked) => {
        setAutoEnqueue(checked);
        localStorage.setItem('ks_qr_auto_enqueue', checked ? '1' : '0');
    };

    if (!open) return null;
    const outlineStat = lastScan ? boardOutlineSvgData(lastScan.outline) : null;

    return (
        <div className="qr-modal-backdrop" onClick={onClose}>
            <div className="qr-modal-card qr-scanner-card" onClick={e => e.stopPropagation()}>
                <div className="qr-modal-hdr">
                    <div>
                        <b style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <QrCode size={17} /> Quét QR Kho Ván → Hàng chờ SketchUp
                        </b>
                        <div className="hint" style={{ marginTop: 2 }}>
                            Quét tem ván dư để tự động đẩy ngay vào danh sách chờ tải về trong SketchUp
                        </div>
                    </div>
                    <button type="button" className="icon-btn" onClick={onClose}><X size={18} /></button>
                </div>

                <label className="qr-scan-toggle">
                    <input type="checkbox" checked={autoEnqueue} onChange={e => toggleAutoEnqueue(e.target.checked)} />
                    <span>Tự động nhảy vào <b>Hàng chờ tải xuống SketchUp</b> ngay khi quét</span>
                </label>

                <div className="qr-cam-box">
                    <video ref={videoRef} playsInline muted className="qr-cam-video" />
                    {camActive && <div className="qr-cam-reticle" />}
                    {!camActive && (
                        <div className="qr-cam-fallback">
                            <Camera size={28} />
                            <div>{camErr || 'Đang khởi động camera...'}</div>
                            <button type="button" className="btn btn-sm" onClick={startCamera}>
                                <RefreshCw size={14} /> Thử lại camera
                            </button>
                        </div>
                    )}
                </div>

                <div className="qr-scan-manual">
                    <input
                        type="text"
                        value={manualCode}
                        placeholder="Hoặc dán link QR / nhập mã QR (Enter)..."
                        onChange={e => setManualCode(e.target.value)}
                        onKeyDown={e => {
                            if (e.key === 'Enter' && manualCode.trim()) {
                                handleDetectedRaw(manualCode.trim(), { force: true });
                            }
                        }}
                    />
                    <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busy || !manualCode.trim()}
                        onClick={() => handleDetectedRaw(manualCode.trim(), { force: true })}
                    >
                        {busy ? <RefreshCw size={14} className="spin" /> : <Send size={14} />} Đẩy
                    </button>
                    <label className="btn" style={{ cursor: 'pointer', flexShrink: 0 }} title="Chọn ảnh / Chụp ảnh QR">
                        <ImagePlus size={15} /> Ảnh QR
                        <input type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={onPickPhoto} />
                    </label>
                </div>

                {scanErr && (
                    <div className="qr-err-box">
                        <AlertTriangle size={15} style={{ flexShrink: 0 }} />
                        <span>{scanErr}</span>
                    </div>
                )}

                {lastScan && (
                    <div className={`qr-scan-result ${lastScan.queued ? 'is-queued' : ''}`}>
                        <div className="qr-scan-result-top">
                            {lastScan.queued ? (
                                <span className="qr-scan-badge ok">
                                    <CheckCircle2 size={14} /> ĐÃ VÀO HÀNG CHỜ SKETCHUP {lastScan.deduped ? '(Cập nhật)' : ''}
                                </span>
                            ) : (
                                <span className="qr-scan-badge info">Đã nhận diện QR</span>
                            )}
                            <span className="qr-loc-pill">KHO {lastScan.location}</span>
                        </div>

                        <div className="qr-scan-result-body">
                            {outlineStat && (
                                <svg className="qr-scan-mini-svg" viewBox={outlineStat.viewBox} preserveAspectRatio="xMidYMid meet">
                                    <polygon points={outlineStat.pointsAttr} fill="#cbd5e1" stroke="#0f172a" strokeWidth="18" vectorEffect="non-scaling-stroke" />
                                </svg>
                            )}
                            <div style={{ flex: 1, minWidth: 0 }}>
                                <div className="qr-scan-code">{lastScan.code}</div>
                                <div className="qr-scan-spec">
                                    {lastScan.material} {lastScan.thickness}mm{lastScan.color ? ` · ${lastScan.color}` : ''}
                                    {' · '}<b>{lastScan.width_mm}×{lastScan.height_mm} mm</b> ({lastScan.area_m2} m²)
                                    {lastScan.has_skp && ' · Có .SKP'}
                                </div>
                                {lastScan.description && (
                                    <div className="qr-scan-desc">{lastScan.description}</div>
                                )}
                            </div>
                        </div>

                        <div className="qr-modal-actions" style={{ marginTop: 8 }}>
                            {!lastScan.queued && (
                                <button type="button" className="btn btn-primary" disabled={busy} onClick={manualPushLast}>
                                    <UploadCloud size={14} /> Đẩy vào hàng chờ SketchUp
                                </button>
                            )}
                            {lastScan.qr_url && (
                                <button type="button" className="btn" onClick={() => onOpenBoardUrl?.(lastScan.qr_id)}>
                                    <ExternalLink size={14} /> Mở hồ sơ ván
                                </button>
                            )}
                            <button type="button" className="btn" onClick={() => { setLastScan(null); setManualCode(''); }}>
                                Quét tấm khác
                            </button>
                        </div>
                    </div>
                )}

                {recentScans.length > 1 && (
                    <div className="qr-scan-history">
                        <div className="hint" style={{ marginBottom: 4 }}>Vừa quét ({recentScans.length} tấm):</div>
                        <div className="qr-scan-chips">
                            {recentScans.map((it, idx) => (
                                <button key={`${it.qr_id || it.doc_id}_${idx}`} type="button" className="qr-scan-chip" onClick={() => setLastScan(it)}>
                                    {it.queued ? '✓ ' : ''}{it.code} · {it.location}
                                </button>
                            ))}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
