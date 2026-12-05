import React, { useState, useEffect, useRef } from 'react';
import { Delete, Bluetooth, ChevronLeft, SkipForward } from 'lucide-react';
import Sheet from './Sheet';
import {
    subscribeLaser,
    getBufferedLaserReading,
    consumeBufferedLaserReading,
} from '../lib/bluetoothLaser';

/**
 * Bàn phím số nhập kích thước (mm hoặc độ °) — hỗ trợ:
 *  - Nhận trực tiếp số đo từ Thước Laser Bluetooth (Leica/Bosch/BLE) + bộ đệm 30s
 *  - Chế độ Đo lần lượt (‹ Trước / Bỏ qua › / tự xác nhận khi bắn laser)
 *  - Hỗ trợ nhập số thập phân khi cfg.allowDecimal = true (ví dụ góc tường xiên 87.5°)
 */
export default function NumPad({ cfg, onClose }) {
    const [val, setVal] = useState('');
    const [laser, setLaser] = useState({ status: 'disconnected', lastReading: null });
    const [buffered, setBuffered] = useState(null);
    const seenReadingIdRef = useRef(null);
    const cfgRef = useRef(cfg);
    cfgRef.current = cfg;

    useEffect(() => {
        setVal('');
        if (!cfg) return;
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
            // Reading mới xuất hiện trong lúc NumPad đang mở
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
    const num = parseFloat(val);
    const valid = Number.isFinite(num) && (num > 0 || (cfg.allowZero && num === 0));

    const submit = () => {
        if (!valid) return;
        const cb = cfg.onOK;
        if (!cfg.keepOpenOnSeq) onClose();
        cb(num, { fromLaser: false });
    };

    const applyBuffered = () => {
        const b = buffered || getBufferedLaserReading();
        if (!b) return;
        consumeBufferedLaserReading();
        setBuffered(null);
        setVal(String(b.mm));
    };

    const seq = cfg.seqInfo;

    return (
        <Sheet open onClose={onClose} title={cfg.title}>
            {seq && (
                <div style={{
                    display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8,
                    padding: '6px 10px', borderRadius: 8, background: '#fef2f2', border: '1px solid #fecaca',
                    fontSize: 12, fontWeight: 700, color: '#b91c1c',
                }}>
                    <span>Đo lần lượt {seq.index + 1}/{seq.total}</span>
                    <span>·</span>
                    <span>Tường {seq.wallName}</span>
                    {laser.status === 'connected' && (
                        <span style={{ marginLeft: 'auto', color: '#15803d', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                            <Bluetooth size={13} /> Bắn laser = tự nhảy tiếp
                        </span>
                    )}
                </div>
            )}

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
                            <ChevronLeft size={16} /> Trước
                        </button>
                        <button className="btn" style={{ flex: '0 0 auto', padding: '0 12px' }} onClick={seq.onSkip}>
                            Bỏ qua <SkipForward size={15} />
                        </button>
                        <button className="btn btn-primary" disabled={!valid} style={!valid ? { opacity: .45 } : {}} onClick={submit}>
                            ✓ Tiếp
                        </button>
                    </>
                ) : (
                    <>
                        <button className="btn" onClick={onClose}>Hủy</button>
                        <button className="btn btn-primary" disabled={!valid} style={!valid ? { opacity: .45 } : {}} onClick={submit}>
                            ✓ Xác nhận
                        </button>
                    </>
                )}
            </div>
        </Sheet>
    );
}
