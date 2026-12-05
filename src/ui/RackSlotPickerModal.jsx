import React, { useEffect, useMemo, useState } from 'react';
import { Sparkles, Check, Layers, AlertTriangle } from 'lucide-react';
import Sheet from './Sheet';
import {
    RACK_LETTERS,
    RACK_SLOT_NUMBERS,
    analyzeRackOccupancy,
    evaluateSlotForThickness,
    formatRackDisplay,
    isThinBoardThickness,
    parseRackSlot,
    suggestNextRackSlot,
    summarizeRackStats,
} from '../lib/warehouseRack';

export default function RackSlotPickerModal({
    open,
    onClose,
    value = '',
    thickness = 18,
    boards = [],
    excludeId = null,
    title = 'Chọn vị trí Kho Ván (Kệ A · B · C)',
    onSelect,
}) {
    const initialParsed = useMemo(() => parseRackSlot(value), [value]);
    const suggestion = useMemo(
        () => suggestNextRackSlot(boards, thickness, { excludeId }),
        [boards, thickness, excludeId],
    );
    const [activeRack, setActiveRack] = useState(
        () => (initialParsed.isStandard ? initialParsed.rack : (suggestion?.rack || 'A')),
    );
    const [manualText, setManualText] = useState(String(value || ''));

    useEffect(() => {
        if (!open) return;
        const p = parseRackSlot(value);
        setManualText(String(value || ''));
        if (p.isStandard) setActiveRack(p.rack);
        else if (suggestion?.rack) setActiveRack(suggestion.rack);
    }, [open, value, suggestion?.rack]);

    const { slots } = useMemo(
        () => analyzeRackOccupancy(boards, excludeId),
        [boards, excludeId],
    );
    const stats = useMemo(
        () => summarizeRackStats(boards, excludeId),
        [boards, excludeId],
    );
    const rackSuggestion = useMemo(
        () => suggestNextRackSlot(boards, thickness, { excludeId, preferredRack: activeRack }),
        [boards, thickness, excludeId, activeRack],
    );

    if (!open) return null;

    const isThin = isThinBoardThickness(thickness);
    const currentCanonical = initialParsed.canonical;

    const handlePick = (loc) => {
        const clean = parseRackSlot(loc).canonical || String(loc || '').trim();
        if (!clean) return;
        onSelect?.(clean);
        onClose?.();
    };

    const handleManualSubmit = (e) => {
        e?.preventDefault?.();
        const trimmed = String(manualText || '').trim();
        if (!trimmed) return;
        const parsed = parseRackSlot(trimmed);
        handlePick(parsed.isStandard ? parsed.canonical : trimmed);
    };

    return (
        <Sheet
            open={open}
            onClose={onClose}
            title={title}
            sub={`Độ dày tấm: ${Number(thickness) || 18}mm (${isThin ? 'tấm mỏng — xếp 2 tấm/ô: a & b' : 'tấm dày — 1 tấm/ô'})`}
        >
            <div className="rack-picker">
                {suggestion && (
                    <button
                        type="button"
                        className={`rack-suggest-btn ${suggestion.overflow ? 'warn' : ''}`}
                        onClick={() => handlePick(suggestion.canonical)}
                    >
                        <Sparkles size={16} />
                        <div className="rack-suggest-copy">
                            <b>
                                {suggestion.overflow
                                    ? 'Kho A-B-C đã đầy 36 ô'
                                    : `Tự chọn ô trống: ${suggestion.display}`}
                            </b>
                            <span>{suggestion.reason}</span>
                        </div>
                        <span className="rack-suggest-pill">{suggestion.canonical}</span>
                    </button>
                )}

                <div className="rack-tabs" role="tablist">
                    {RACK_LETTERS.map((rack) => {
                        const rs = stats.byRack[rack];
                        const openCount = rs ? (rs.empty + (isThin ? rs.half : 0)) : 0;
                        return (
                            <button
                                key={rack}
                                type="button"
                                role="tab"
                                aria-selected={activeRack === rack}
                                className={`rack-tab ${activeRack === rack ? 'on' : ''}`}
                                onClick={() => setActiveRack(rack)}
                            >
                                <span>Kệ {rack}</span>
                                <small>{openCount}/{rs?.total || 12} trống</small>
                            </button>
                        );
                    })}
                </div>

                {rackSuggestion && !rackSuggestion.overflow && rackSuggestion.rack === activeRack && rackSuggestion.canonical !== suggestion?.canonical && (
                    <button
                        type="button"
                        className="rack-local-hint"
                        onClick={() => handlePick(rackSuggestion.canonical)}
                    >
                        <span>Ô trống kế tiếp tại Kệ {activeRack}: <b>{rackSuggestion.display}</b></span>
                        <span className="link">Chọn nhanh →</span>
                    </button>
                )}

                <div className="rack-grid">
                    {RACK_SLOT_NUMBERS.map((num) => {
                        const base = `${activeRack}${num}`;
                        const slot = slots[base];
                        const ev = evaluateSlotForThickness(slot, thickness);
                        const isSelected = currentCanonical === base
                            || (initialParsed.isStandard && initialParsed.base === base);
                        const isSuggested = suggestion && !suggestion.overflow && suggestion.base === base;

                        const stateClass = ev.canPlace
                            ? (ev.state === 'half' ? 'half' : 'empty')
                            : (ev.state === 'incompatible' ? 'incompat' : 'full');

                        return (
                            <div
                                key={base}
                                className={`rack-cell ${stateClass} ${isSelected ? 'selected' : ''} ${isSuggested ? 'suggested' : ''}`}
                            >
                                <button
                                    type="button"
                                    className="rack-cell-main"
                                    onClick={() => {
                                        if (ev.canPlace) {
                                            handlePick(ev.suggestedCanonical);
                                        }
                                    }}
                                    disabled={!ev.canPlace}
                                    title={ev.reason}
                                >
                                    <div className="rack-cell-top">
                                        <span className="rack-cell-code">{activeRack}-{num}</span>
                                        {isSelected && <Check size={13} className="rack-check-ico" />}
                                        {!isSelected && isSuggested && <span className="rack-badge-auto">Gợi ý</span>}
                                    </div>
                                    <div className="rack-cell-status">
                                        {ev.state === 'empty' && (
                                            <span className="st-ok">{isThin ? 'Trống (a·b)' : 'Trống'}</span>
                                        )}
                                        {ev.state === 'half' && (
                                            <span className="st-half">
                                                Còn {slot.freeSubs[0]?.toUpperCase()} ({slot.occupants[0]?.thickness}mm)
                                            </span>
                                        )}
                                        {ev.state === 'incompatible' && (
                                            <span className="st-warn">
                                                <AlertTriangle size={11} /> Có {slot.occupants[0]?.thickness}mm
                                            </span>
                                        )}
                                        {ev.state === 'full' && (
                                            <span className="st-full">
                                                {slot.occupants.length > 1
                                                    ? `Đủ 2 (${slot.occupants[0]?.thickness}+${slot.occupants[1]?.thickness}mm)`
                                                    : `Đầy (${slot.occupants[0]?.thickness || 18}mm)`}
                                            </span>
                                        )}
                                    </div>
                                </button>

                                {isThin && (slot.status === 'empty' || slot.status === 'half') && (
                                    <div className="rack-sub-row">
                                        {['a', 'b'].map((sub) => {
                                            const occ = sub === 'a' ? slot.subA : slot.subB;
                                            const subCode = `${base}${sub}`;
                                            const chosenSub = currentCanonical === subCode;
                                            return (
                                                <button
                                                    key={sub}
                                                    type="button"
                                                    disabled={!!occ}
                                                    className={`rack-sub-btn ${occ ? 'used' : 'free'} ${chosenSub ? 'on' : ''}`}
                                                    onClick={() => handlePick(subCode)}
                                                    title={occ ? `${subCode}: ${occ.code || occ.material} (${occ.thickness}mm)` : `Đặt vào ${activeRack}-${num}${sub}`}
                                                >
                                                    {occ ? `${sub}: ${occ.thickness}mm` : `+ ${num}${sub}`}
                                                </button>
                                            );
                                        })}
                                    </div>
                                )}

                                {!isThin && slot.occupants.length > 0 && (
                                    <div className="rack-cell-occ" title={slot.occupants.map(o => o.code || o.material).join(', ')}>
                                        <Layers size={11} />
                                        <span>{slot.occupants.map(o => o.code || `${o.material} ${o.thickness}mm`).join(' / ')}</span>
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>

                <form className="rack-manual-form" onSubmit={handleManualSubmit}>
                    <label>Hoặc nhập tay vị trí (kể cả ngoài kệ A-B-C):</label>
                    <div className="rack-manual-row">
                        <input
                            type="text"
                            value={manualText}
                            onChange={(e) => setManualText(e.target.value)}
                            placeholder="VD: A-4b, B12, Kệ ngoài..."
                        />
                        <button type="submit" className="btn btn-primary" disabled={!String(manualText || '').trim()}>
                            Xác nhận
                        </button>
                    </div>
                    {String(manualText || '').trim() && (
                        <div className="rack-manual-preview">
                            Chuẩn hóa: <b>{formatRackDisplay(manualText)}</b>
                            {parseRackSlot(manualText).isStandard ? ` (mã lưu: ${parseRackSlot(manualText).canonical})` : ' (vị trí tùy chỉnh)'}
                        </div>
                    )}
                </form>
            </div>
        </Sheet>
    );
}
