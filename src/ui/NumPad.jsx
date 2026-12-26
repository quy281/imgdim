import React, { useState, useEffect, useRef } from 'react';
import {
    Delete, Bluetooth, ChevronLeft, SkipForward, Keyboard, Minimize2, Maximize2, X, ClipboardPaste, Check,
} from 'lucide-react';
import Sheet from './Sheet';
import { toast } from './Toast';
import {
    subscribeLaser,
    getBufferedLaserReading,
    consumeBufferedLaserReading,
    parseLaserClipboardText,
    connectBluetoothLaser,
    reconnectBluetoothLaser,
} from '../lib/bluetoothLaser';

/**
 * Ô kích thước gọn nhẹ & Bàn phím số mở rộng để điền tay:
 *  - Mặc định khi đo khảo sát: chỉ hiện ô KT gọn ở đáy màn hình, tối ưu không gian nhìn Mặt bằng / Mặt đứng
 *  - Có nút `Mở rộng` (Điền tay) để bung bàn phím số lớn khi cần, và nút `Thu gọn` để thu lại
 *  - Hỗ trợ nhận phát bắn Thước Laser Bluetooth (tự điền & nhảy tiếp trong Đo lần lượt) + dán clipboard (iOS)
 */
export default function NumPad({ cfg, onClose }) {
    const [val, setVal] = useState('');
    const [laser, setLaser] = useState({ status: 'disconnected', lastReading: null, deviceName: '' });
    const [buffered, setBuffered] = useState(null);
    const [forceFullKeypad, setForceFullKeypad] = useState(false);
    const seenReadingIdRef = useRef(null);
    const wasOpenRef = useRef(false);
    const wasSeqRef = useRef(false);
    const cfgRef = useRef(cfg);
    cfgRef.current = cfg;

    const isLaserReady = laser.status === 'connected' || laser.status === 'reconnecting';

    useEffect(() => {
        setVal('');
        if (!cfg) {
            setForceFullKeypad(false);
            wasOpenRef.current = false;
            wasSeqRef.current = false;
            return;
        }
        const isSeq = !!cfg.seqInfo;
        // Giữ trạng thái mở/thu gọn trong suốt một lượt Đo tuần tự; mở phiên mới thì mặc định thu gọn
        if (!wasOpenRef.current || (!isSeq && !wasSeqRef.current)) {
            setForceFullKeypad(cfg.compact === false);
        }
        wasOpenRef.current = true;
        wasSeqRef.current = isSeq;

        const b = getBufferedLaserReading();
        setBuffered(b);
        seenReadingIdRef.current = b?.id || null;
    }, [cfg]);

    useEffect(() => {
        if (!cfg) return undefined;
        const unsub = subscribeLaser((st) => {
            setLaser(st);
            const c = cfgRef.current;
            if (!c || c.disableLaser) return;
            const r = st.lastReading;
            if (!r || r.id === seenReadingIdRef.current) return;
            if (Date.now() - r.ts <= 5000) {
                seenReadingIdRef.current = r.id;
                setVal(String(r.mm));
                setBuffered(r);
                if (c.autoSubmitOnLaser && typeof c.onOK === 'function') {
                    consumeBufferedLaserReading();
                    const cb = c.onOK;
                    if (!c.keepOpenOnSeq) onClose();
                    cb(r.mm, { fromLaser: true });
                }
            }
        });
        return unsub;
    }, [!!cfg, onClose]);

    if (!cfg) return null;

    const unit = cfg.unit || 'mm';
    const allowDec = !!cfg.allowDecimal;
    const press = (d) => setVal(v => {
        if (v.length >= 7) return v;
        if (d === '.') {
            if (!allowDec || v.includes('.')) return v;
            return v === '' ? '0.' : `${v}.`;
        }
        return v === '0' ? d : v + d;
    });
    const back = () => setVal(v => v.slice(0, -1));
    const num = parseFloat(String(val).replace(',', '.'));
    const valid = Number.isFinite(num) && (num > 0 || (cfg.allowZero && num === 0));

    const submit = (overrideNum = null, meta = { fromLaser: false }) => {
        const finalNum = overrideNum != null ? overrideNum : num;
        if (!Number.isFinite(finalNum) || (!cfg.allowZero && finalNum <= 0)) return;
        const cb = cfg.onOK;
        if (!cfg.keepOpenOnSeq) onClose();
        cb(finalNum, meta);
    };

    const applyBuffered = () => {
        const b = buffered || getBufferedLaserReading();
        if (!b) return;
        consumeBufferedLaserReading();
        setBuffered(null);
        if (cfg.autoSubmitOnLaser) {
            submit(b.mm, { fromLaser: true });
        } else {
            setVal(String(b.mm));
        }
    };

    const pasteClipboard = async () => {
        try {
            const text = await navigator.clipboard.readText();
            const mm = parseLaserClipboardText(text);
            if (!mm) {
                toast('Clipboard không có số đo hợp lệ (vd: 2.750 hoặc 2750)', 'err');
                return;
            }
            setVal(String(mm));
        } catch {
            toast('Nhấn giữ vào ô số để Dán trực tiếp', 'err');
        }
    };

    const handleQuickConnect = () => {
        if (cfg.onOpenLaserModal) {
            cfg.onOpenLaserModal();
            return;
        }
        const fn = laser.deviceName ? reconnectBluetoothLaser : connectBluetoothLaser;
        fn().catch(err => toast(err.message, 'err'));
    };

    const seq = cfg.seqInfo;
    const allowCompact = cfg.compact !== false;
    const useCompactDock = allowCompact && !forceFullKeypad;

    const statusCls = laser.status === 'connected' ? 'on' : laser.status === 'reconnecting' ? 'warn' : '';
    const statusLabel = laser.status === 'connected'
        ? (laser.brand || 'Laser BẬT')
        : laser.status === 'reconnecting'
            ? 'Đang nối…'
            : 'Laser';

    // ===== 1. Ô KT siêu gọn dưới đáy (mặc định tối ưu diện tích hiển thị khi đo) =====
    if (useCompactDock) {
        return (
            <div className="laser-dock-wrap" data-testid="laser-compact-dock">
                <div className="laser-dock">
                    <div className="laser-dock-top">
                        <span className={`laser-dock-badge${seq ? ' is-seq' : ''}`} title={cfg.title}>
                            {seq ? `${seq.index + 1}/${seq.total} · ${seq.wallName}` : cfg.title}
                        </span>
                        {cfg.initial != null && (
                            <span className="laser-dock-cur">
                                {cfg.measured ? `${cfg.initial}` : `≈${cfg.initial}`} {unit}
                            </span>
                        )}
                        <button
                            type="button"
                            className={`laser-dock-status ${statusCls}`}
                            onClick={handleQuickConnect}
                            title="Trạng thái & Kết nối Thước Laser Bluetooth"
                        >
                            <Bluetooth size={11} />
                            <span>{statusLabel}</span>
                        </button>
                        <button
                            type="button"
                            className="laser-dock-expand"
                            title="Mở rộng bàn phím số để điền tay"
                            onClick={() => setForceFullKeypad(true)}
                            data-testid="kt-dock-expand"
                        >
                            <Maximize2 size={11} />
                            <span>Mở rộng</span>
                        </button>
                        <button type="button" className="laser-dock-icon" title="Đóng" onClick={onClose}>
                            <X size={14} />
                        </button>
                    </div>

                    <div className="laser-dock-row">
                        {seq && (
                            <button
                                type="button"
                                className="btn laser-dock-prev"
                                onClick={seq.onPrev}
                                title="Quay lại kích thước trước để đo lại"
                            >
                                <ChevronLeft size={16} />
                                <span className="laser-btn-lbl">Đo lại</span>
                            </button>
                        )}
                        <div className="laser-dock-input-wrap">
                            <input
                                type="text"
                                inputMode={allowDec ? 'decimal' : 'numeric'}
                                className="laser-dock-input"
                                value={val}
                                placeholder={cfg.initial != null ? String(cfg.initial) : 'Nhập KT…'}
                                onChange={(e) => {
                                    const cleaned = e.target.value.replace(allowDec ? /[^0-9.,]/g : /[^0-9]/g, '').replace(',', '.');
                                    setVal(cleaned);
                                }}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter' && valid) submit();
                                    if (e.key === 'Escape') onClose();
                                }}
                                data-testid="kt-dock-input"
                            />
                            <span className="laser-dock-unit">{unit}</span>
                            {!cfg.disableLaser && buffered ? (
                                <button type="button" className="laser-dock-paste" onClick={applyBuffered}>
                                    Điền {buffered.mm}
                                </button>
                            ) : (
                                <button type="button" className="laser-dock-paste" onClick={pasteClipboard} title="Dán số đo từ clipboard">
                                    <ClipboardPaste size={12} />
                                </button>
                            )}
                        </div>
                        {valid ? (
                            <button type="button" className="btn btn-primary" onClick={() => submit()} data-testid="kt-dock-submit">
                                <Check size={15} /> {seq ? 'Tiếp' : 'OK'}
                            </button>
                        ) : seq ? (
                            <button type="button" className="btn" onClick={seq.onSkip} title="Giữ nguyên và sang bước tiếp theo" data-testid="kt-dock-skip">
                                <span className="laser-btn-lbl">Bỏ qua</span>
                                <SkipForward size={14} />
                            </button>
                        ) : (
                            <button type="button" className="btn" onClick={onClose}>Đóng</button>
                        )}
                    </div>
                </div>
            </div>
        );
    }

    // ===== 2. Bàn phím điền tay mở rộng (kèm nút Thu gọn về ô KT) =====
    return (
        <Sheet open onClose={onClose} title={cfg.title}>
            <div className="numpad-expand-bar" data-testid="kt-expanded-sheet">
                <span className="numpad-expand-meta">
                    {seq
                        ? `Đo ${seq.index + 1}/${seq.total} · ${seq.wallName}`
                        : (cfg.initial != null ? `Hiện tại: ${cfg.measured ? '' : '≈'}${cfg.initial} ${unit}` : 'Nhập kích thước bằng tay')}
                </span>
                {isLaserReady ? (
                    <span style={{ marginLeft: 'auto', color: '#15803d', display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 11, fontWeight: 700 }}>
                        <Bluetooth size={12} /> Laser sẵn sàng
                    </span>
                ) : (
                    <button
                        type="button"
                        onClick={handleQuickConnect}
                        style={{
                            marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 3,
                            padding: '3px 8px', borderRadius: 7, background: '#eff6ff', color: '#1d4ed8', fontSize: 11, fontWeight: 700,
                        }}
                    >
                        <Bluetooth size={12} /> Kết nối Laser
                    </button>
                )}
                {allowCompact && (
                    <button
                        type="button"
                        onClick={() => setForceFullKeypad(false)}
                        title="Thu gọn thành ô KT nhỏ dưới đáy để dễ nhìn bản vẽ"
                        data-testid="kt-dock-collapse"
                        style={{
                            display: 'inline-flex', alignItems: 'center', gap: 3,
                            padding: '3px 8px', borderRadius: 7, background: '#ffffff', color: '#334155', fontSize: 11, fontWeight: 700,
                            border: '1px solid #cbd5e1', cursor: 'pointer',
                        }}
                    >
                        <Minimize2 size={12} /> Thu gọn
                    </button>
                )}
            </div>

            {!cfg.disableLaser && buffered && (
                <button
                    type="button"
                    onClick={applyBuffered}
                    style={{
                        width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                        padding: '8px 11px', marginBottom: 8, borderRadius: 9,
                        border: '1px solid #bae6fd', background: '#f0f9ff', color: '#0369a1',
                        fontSize: 12.5, fontWeight: 700, cursor: 'pointer',
                    }}
                >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <Bluetooth size={15} /> Laser mới đọc: <b>{buffered.mm} mm</b> ({buffered.metersText}m)
                    </span>
                    <span style={{ background: '#0284c7', color: '#fff', padding: '2px 8px', borderRadius: 6, fontSize: 11 }}>
                        Điền ngay
                    </span>
                </button>
            )}

            <div className="numpad-display">
                <div className={`numpad-value ${val ? '' : 'empty'}`}>
                    {val || (cfg.initial != null ? String(cfg.initial) : '0')}
                </div>
                <div className="numpad-unit">{unit}</div>
            </div>
            {cfg.hint && <div className="numpad-hint">{cfg.hint}</div>}
            <div className="numpad-grid">
                {['7', '8', '9', '4', '5', '6', '1', '2', '3'].map(d => (
                    <button key={d} className="numpad-key" onClick={() => press(d)}>{d}</button>
                ))}
                <button className="numpad-key fn" onClick={() => setVal('')}>C</button>
                <button className="numpad-key" onClick={() => press('0')}>0</button>
                {allowDec ? (
                    <button className="numpad-key fn" onClick={() => press('.')}>.</button>
                ) : (
                    <button className="numpad-key fn" onClick={back}><Delete size={22} /></button>
                )}
            </div>
            {allowDec && (
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 6 }}>
                    <button className="btn" style={{ padding: '6px 14px', fontSize: 12 }} onClick={back}>
                        <Delete size={16} /> Xóa lùi
                    </button>
                </div>
            )}

            <div className="numpad-actions" style={seq ? { gap: 6 } : undefined}>
                {seq ? (
                    <>
                        <button className="btn" style={{ flex: '0 0 auto', padding: '0 12px' }} onClick={seq.onPrev}>
                            <ChevronLeft size={16} /> Đo lại
                        </button>
                        <button className="btn" style={{ flex: '0 0 auto', padding: '0 12px' }} onClick={seq.onSkip}>
                            Bỏ qua <SkipForward size={15} />
                        </button>
                        <button className="btn btn-primary" disabled={!valid} style={!valid ? { opacity: .45 } : {}} onClick={() => submit()}>
                            ✓ Tiếp
                        </button>
                    </>
                ) : (
                    <>
                        <button className="btn" onClick={onClose}>Hủy</button>
                        <button className="btn btn-primary" disabled={!valid} style={!valid ? { opacity: .45 } : {}} onClick={() => submit()}>
                            ✓ Xác nhận
                        </button>
                    </>
                )}
            </div>
        </Sheet>
    );
}
