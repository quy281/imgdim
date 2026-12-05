import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Camera, PackagePlus, PenTool, Sparkles, Trash2 } from 'lucide-react';
import Sheet from './Sheet';
import RackSlotPickerModal from './RackSlotPickerModal';
import { rectOutline, standardBoardCode } from '../lib/boardModel';
import { fileToPhoto } from '../lib/image';
import {
    evaluateSlotForThickness,
    formatRackDisplay,
    parseRackSlot,
    analyzeRackOccupancy,
    suggestNextRackSlot,
} from '../lib/warehouseRack';
import { toast } from './Toast';

const MATERIAL_PRESETS = ['MDF', 'MFC', 'HDF', 'Plywood', 'Nhựa PVC', 'Acrylic', 'Khác'];
const THICKNESS_PRESETS = [5, 9, 12, 15, 17, 18, 25];
const SIZE_PRESETS = [
    { label: '1220×2440', w: 1220, h: 2440 },
    { label: '1220×1220', w: 1220, h: 1220 },
    { label: '610×2440', w: 610, h: 2440 },
    { label: '600×1200', w: 600, h: 1200 },
];

export default function BoardQuickAddModal({
    open,
    onClose,
    boards = [],
    onSaveBoard,
}) {
    const fileRef = useRef(null);
    const [w, setW] = useState(1220);
    const [h, setH] = useState(2440);
    const [material, setMaterial] = useState('MDF');
    const [thickness, setThickness] = useState(18);
    const [color, setColor] = useState('');
    const [location, setLocation] = useState('A1');
    const [manualLocTouched, setManualLocTouched] = useState(false);
    const [code, setCode] = useState('');
    const [description, setDescription] = useState('');
    const [photoThumb, setPhotoThumb] = useState('');
    const [pickerOpen, setPickerOpen] = useState(false);
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        if (!open) return;
        const initThickness = 18;
        const sug = suggestNextRackSlot(boards, initThickness);
        setW(1220);
        setH(2440);
        setMaterial('MDF');
        setThickness(initThickness);
        setColor('');
        setLocation(sug?.canonical || 'A1');
        setManualLocTouched(false);
        setCode('');
        setDescription('');
        setPhotoThumb('');
        setPickerOpen(false);
        setSaving(false);
    }, [open]);

    const autoSuggestion = useMemo(
        () => suggestNextRackSlot(boards, Number(thickness) || 18),
        [boards, thickness],
    );

    const handleThicknessChange = (rawVal) => {
        const nextT = Math.max(1, Math.min(80, Number(rawVal) || 18));
        setThickness(nextT);
        const sug = suggestNextRackSlot(boards, nextT);
        if (!manualLocTouched) {
            setLocation(sug?.canonical || 'A1');
            return;
        }
        const parsed = parseRackSlot(location);
        if (parsed.isStandard) {
            const { slots } = analyzeRackOccupancy(boards);
            const ev = evaluateSlotForThickness(slots[parsed.base], nextT);
            if (!ev.canPlace && sug?.canonical) {
                setLocation(sug.canonical);
            } else if (ev.canPlace && !parsed.sub && nextT <= 12) {
                setLocation(ev.suggestedCanonical);
            }
        }
    };

    const previewOutline = useMemo(
        () => rectOutline(Math.max(50, Number(w) || 1220), Math.max(50, Number(h) || 2440)),
        [w, h],
    );

    const effectiveLoc = useMemo(() => {
        const trimmed = String(location || '').trim();
        if (!trimmed) return autoSuggestion?.canonical || 'A1';
        const p = parseRackSlot(trimmed);
        return p.isStandard ? p.canonical : trimmed;
    }, [location, autoSuggestion]);

    const autoCode = useMemo(
        () => standardBoardCode({
            material,
            thickness,
            color,
            location: effectiveLoc,
            outline: previewOutline,
        }),
        [material, thickness, color, effectiveLoc, previewOutline],
    );

    const pickPhoto = async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        try {
            const p = await fileToPhoto(file);
            setPhotoThumb(p.thumb);
            toast('Đã thêm ảnh thực tế tấm ván', 'ok');
        } catch (err) {
            console.warn('quick add photo:', err);
            toast('Không đọc được ảnh chụp', 'err');
        }
    };

    const submit = async (openEditor = false) => {
        const ww = Math.max(50, Math.round(Number(w) || 1220));
        const hh = Math.max(50, Math.round(Number(h) || 2440));
        const tt = Math.max(1, Math.round(Number(thickness) || 18));
        const finalCode = String(code || '').trim() || autoCode;
        setSaving(true);
        try {
            await onSaveBoard?.({
                w: ww,
                h: hh,
                outline: rectOutline(ww, hh),
                material: String(material || 'MDF').trim() || 'MDF',
                thickness: tt,
                color: String(color || '').trim(),
                location: effectiveLoc,
                code: finalCode,
                description: String(description || '').trim(),
                photoThumb: photoThumb || '',
            }, { openEditor });
            onClose?.();
        } finally {
            setSaving(false);
        }
    };

    if (!open) return null;

    return (
        <>
            <Sheet
                open={open}
                onClose={onClose}
                title="Thêm ván mới vào Kho"
                sub="Nhập nhanh thông số, tự phát hiện ô kệ A·B·C còn trống & chụp ảnh thực tế"
            >
                <div className="field">
                    <label>Kích thước nhanh (mm)</label>
                    <div className="chip-row" style={{ flexWrap: 'wrap', marginBottom: 8 }}>
                        {SIZE_PRESETS.map((p) => (
                            <button
                                key={p.label}
                                type="button"
                                className={`chip ${Number(w) === p.w && Number(h) === p.h ? 'on' : ''}`}
                                onClick={() => { setW(p.w); setH(p.h); }}
                            >
                                {p.label}
                            </button>
                        ))}
                    </div>
                    <div className="board-quick-grid-2">
                        <div>
                            <label>Rộng (mm)</label>
                            <input type="number" min={50} max={5000} value={w} onChange={(e) => setW(e.target.value)} />
                        </div>
                        <div>
                            <label>Dài / Cao (mm)</label>
                            <input type="number" min={50} max={5000} value={h} onChange={(e) => setH(e.target.value)} />
                        </div>
                    </div>
                </div>

                <div className="field">
                    <label>Vật liệu & Độ dày (mm)</label>
                    <div className="chip-row" style={{ flexWrap: 'wrap', marginBottom: 8 }}>
                        {MATERIAL_PRESETS.map((m) => (
                            <button
                                key={m}
                                type="button"
                                className={`chip ${material === m ? 'on' : ''}`}
                                onClick={() => setMaterial(m)}
                            >
                                {m}
                            </button>
                        ))}
                    </div>
                    <div className="chip-row" style={{ flexWrap: 'wrap', marginBottom: 8 }}>
                        {THICKNESS_PRESETS.map((t) => (
                            <button
                                key={t}
                                type="button"
                                className={`chip ${Number(thickness) === t ? 'on' : ''}`}
                                onClick={() => handleThicknessChange(t)}
                            >
                                {t}mm
                            </button>
                        ))}
                    </div>
                    <div className="board-quick-grid-2">
                        <div>
                            <label>Vật liệu</label>
                            <input type="text" value={material} onChange={(e) => setMaterial(e.target.value)} placeholder="MDF, MFC..." />
                        </div>
                        <div>
                            <label>Độ dày (mm)</label>
                            <input
                                type="number"
                                min={1}
                                max={80}
                                value={thickness}
                                onChange={(e) => handleThicknessChange(e.target.value)}
                            />
                        </div>
                    </div>
                </div>

                <div className="field">
                    <div className="board-quick-grid-2">
                        <div>
                            <label>Màu / Bề mặt</label>
                            <input type="text" value={color} onChange={(e) => setColor(e.target.value)} placeholder="VD: 388 EV, Trắng..." />
                        </div>
                        <div>
                            <label>Mã ván (tùy chọn)</label>
                            <input type="text" value={code} onChange={(e) => setCode(e.target.value)} placeholder={autoCode} />
                        </div>
                    </div>
                </div>

                <div className="field">
                    <label>
                        Vị trí kệ kho A · B · C (gợi ý: <b>{autoSuggestion?.display || 'A-1'}</b> — {autoSuggestion?.reason})
                    </label>
                    <div className="rack-manual-row" style={{ marginBottom: 7 }}>
                        <input
                            type="text"
                            value={location}
                            onChange={(e) => { setManualLocTouched(true); setLocation(e.target.value); }}
                            placeholder="VD: A-4b, B2..."
                        />
                        <button
                            type="button"
                            className="btn"
                            onClick={() => {
                                const sug = suggestNextRackSlot(boards, Number(thickness) || 18);
                                setManualLocTouched(false);
                                setLocation(sug?.canonical || 'A1');
                            }}
                            title="Tự chọn ô còn trống"
                        >
                            <Sparkles size={14} /> Tự chọn
                        </button>
                        <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => setPickerOpen(true)}
                        >
                            Bảng 12 ô ({formatRackDisplay(effectiveLoc)})
                        </button>
                    </div>
                </div>

                <div className="field">
                    <label>Ảnh thực tế tấm ván</label>
                    <input
                        ref={fileRef}
                        type="file"
                        accept="image/*"
                        style={{ display: 'none' }}
                        onChange={pickPhoto}
                    />
                    <div className="board-photo-preview-box">
                        {photoThumb ? (
                            <img src={photoThumb} alt="Ảnh thực tế ván" />
                        ) : (
                            <Camera size={24} style={{ color: 'var(--muted)', flexShrink: 0 }} />
                        )}
                        <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontSize: 13, fontWeight: 700 }}>
                                {photoThumb ? 'Đã gắn ảnh thực tế tấm ván' : 'Chưa có ảnh chụp thực tế'}
                            </div>
                            <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                                Hiển thị trên Grid/List kho ván & trang quét mã QR
                            </div>
                        </div>
                        <button type="button" className="btn" onClick={() => fileRef.current?.click()}>
                            <Camera size={14} /> {photoThumb ? 'Đổi ảnh' : 'Chụp / Tải'}
                        </button>
                        {photoThumb && (
                            <button type="button" className="btn btn-danger" onClick={() => setPhotoThumb('')}>
                                <Trash2 size={14} />
                            </button>
                        )}
                    </div>
                </div>

                <div className="field">
                    <label>Ghi chú thêm (tùy chọn)</label>
                    <input
                        type="text"
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        placeholder="VD: Dư từ công trình chị Hương, cạnh còn nguyên"
                    />
                </div>

                <div className="numpad-actions" style={{ marginTop: 14 }}>
                    <button type="button" className="btn" disabled={saving} onClick={() => submit(true)}>
                        <PenTool size={15} /> Vẽ CAD
                    </button>
                    <button type="button" className="btn btn-primary" disabled={saving} onClick={() => submit(false)}>
                        <PackagePlus size={15} /> {saving ? 'Đang lưu...' : 'Lưu vào Kho'}
                    </button>
                </div>
            </Sheet>

            <RackSlotPickerModal
                open={pickerOpen}
                onClose={() => setPickerOpen(false)}
                value={effectiveLoc}
                thickness={thickness}
                boards={boards}
                onSelect={(nextLoc) => {
                    setManualLocTouched(true);
                    setLocation(nextLoc);
                }}
            />
        </>
    );
}
