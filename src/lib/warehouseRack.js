// Smart Warehouse Rack Engine — Kho A, B, C (mỗi kệ 12 ô: 1..12)
// Quy tắc sức chứa:
// - 1 ô chứa tối đa 1 tấm dày (> 12mm, vd: 15mm, 17mm, 18mm, 25mm) -> mã ô: A4
// - HOẶC 2 tấm mỏng (<= 12mm, vd: 5mm, 9mm, 12mm) -> mã ô: A4a & A4b

export const RACK_LETTERS = ['A', 'B', 'C'];
export const RACK_SLOTS_PER_RACK = 12;
export const RACK_SLOT_NUMBERS = Array.from({ length: RACK_SLOTS_PER_RACK }, (_, i) => i + 1);
export const THIN_BOARD_MAX_MM = 12;

export function isThinBoardThickness(thickness) {
    const t = Number(thickness);
    return Number.isFinite(t) && t > 0 && t <= THIN_BOARD_MAX_MM;
}

/**
 * Parse strings like "A1", "A-4a", "a - 4 b", "B 12", "c03a" -> normalized slot metadata.
 * Custom locations like "D1" or "Kho phu" return { isStandard: false, canonical: trimmed }.
 */
export function parseRackSlot(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) {
        return {
            raw: '',
            canonical: '',
            base: '',
            display: '',
            rack: '',
            num: 0,
            sub: '',
            isStandard: false,
        };
    }
    const m = trimmed.match(/^\s*([A-Ca-c])\s*[-–—.\s_]*0?(\d{1,2})\s*[-–—.\s_]*([AaBb])?\s*$/);
    if (m) {
        const rack = m[1].toUpperCase();
        const num = parseInt(m[2], 10);
        const sub = m[3] ? m[3].toLowerCase() : '';
        if (num >= 1 && num <= RACK_SLOTS_PER_RACK) {
            const base = `${rack}${num}`;
            const canonical = sub ? `${base}${sub}` : base;
            const display = sub ? `${rack}-${num}${sub}` : `${rack}-${num}`;
            return {
                raw: trimmed,
                canonical,
                base,
                display,
                rack,
                num,
                sub,
                isStandard: true,
            };
        }
    }
    const compactCustom = trimmed.replace(/\s+/g, ' ');
    return {
        raw: trimmed,
        canonical: compactCustom,
        base: '',
        display: compactCustom,
        rack: '',
        num: 0,
        sub: '',
        isStandard: false,
    };
}

export function formatRackDisplay(raw) {
    const parsed = parseRackSlot(raw);
    return parsed.display || 'Chưa xếp kệ';
}

export function normalizeRackSearchKey(raw) {
    return String(raw || '')
        .toLowerCase()
        .replace(/[-–—._\s]+/g, '');
}

export function normalizeRackOccupant(item) {
    const b = item?.board && typeof item.board === 'object' ? item.board : (item || {});
    const id = String(item?.id || item?.doc_id || item?.qr_id || b?.qrId || '');
    const docId = String(item?.doc_id || item?.id || '');
    const qrId = String(b?.qrId || item?.qr_id || '');
    const location = String(b?.location ?? item?.location ?? '').trim();
    const thickness = Number(b?.thickness ?? item?.thickness ?? 18) || 18;
    const code = String(b?.code || item?.board_code || item?.title || b?.material || '').trim();
    const material = String(b?.material || item?.material || '').trim();
    const color = String(b?.color || item?.color || '').trim();
    const w = Number(b?.w ?? item?.w_mm ?? 0) || 0;
    const h = Number(b?.h ?? item?.h_mm ?? 0) || 0;
    const status = String(item?.market_status || b?.market?.status || b?.status || 'available').toLowerCase();
    const active = status !== 'sold' && status !== 'used';
    const parsed = parseRackSlot(location);
    return {
        id,
        docId,
        qrId,
        location,
        canonicalLocation: parsed.canonical || location,
        parsed,
        thickness,
        isThin: isThinBoardThickness(thickness),
        code,
        material,
        color,
        w,
        h,
        status,
        active,
    };
}

function sameOccupant(occ, excludeId) {
    if (!excludeId) return false;
    const target = String(excludeId);
    return occ.id === target || occ.docId === target || occ.qrId === target;
}

/**
 * Analyze occupancy across all 36 standard cells (A1..A12, B1..B12, C1..C12).
 */
export function analyzeRackOccupancy(items = [], excludeId = null) {
    const slots = {};
    for (const rack of RACK_LETTERS) {
        for (const num of RACK_SLOT_NUMBERS) {
            const base = `${rack}${num}`;
            slots[base] = {
                base,
                rack,
                num,
                displayBase: `${rack}-${num}`,
                occupants: [],
                subA: null,
                subB: null,
                thickCount: 0,
                thinCount: 0,
                load: 0,
                status: 'empty', // 'empty' | 'half' | 'full'
                freeSubs: ['a', 'b'],
            };
        }
    }

    const customOccupants = [];
    for (const rawItem of items || []) {
        if (!rawItem) continue;
        const occ = normalizeRackOccupant(rawItem);
        if (!occ.active || !occ.location) continue;
        if (sameOccupant(occ, excludeId)) continue;
        if (!occ.parsed.isStandard) {
            customOccupants.push(occ);
            continue;
        }
        const slot = slots[occ.parsed.base];
        if (!slot) continue;
        slot.occupants.push(occ);
        if (occ.isThin) {
            slot.thinCount += 1;
            if (occ.parsed.sub === 'b' && !slot.subB) {
                slot.subB = occ;
            } else if (!slot.subA) {
                slot.subA = occ;
            } else if (!slot.subB) {
                slot.subB = occ;
            }
        } else {
            slot.thickCount += 1;
        }
    }

    for (const base of Object.keys(slots)) {
        const slot = slots[base];
        slot.load = slot.thickCount * 1.0 + slot.thinCount * 0.5;
        const freeSubs = [];
        if (slot.thickCount === 0) {
            if (!slot.subA) freeSubs.push('a');
            if (!slot.subB) freeSubs.push('b');
        }
        slot.freeSubs = freeSubs;
        if (slot.load <= 0) {
            slot.status = 'empty';
        } else if (slot.thickCount === 0 && slot.thinCount === 1 && freeSubs.length > 0) {
            slot.status = 'half';
        } else {
            slot.status = 'full';
        }
    }

    return { slots, customOccupants };
}

/**
 * Evaluate whether a board of `thickness` mm can be placed into a given slot object.
 */
export function evaluateSlotForThickness(slot, thickness = 18) {
    if (!slot) {
        return {
            state: 'full',
            canPlace: false,
            suggestedCanonical: '',
            reason: 'Không tìm thấy ô',
        };
    }
    const thin = isThinBoardThickness(thickness);
    if (slot.status === 'empty') {
        return {
            state: 'empty',
            canPlace: true,
            suggestedCanonical: thin ? `${slot.base}a` : slot.base,
            reason: thin ? `Trống — đặt vào ${slot.rack}-${slot.num}a` : `Trống — 1 tấm dày`,
        };
    }
    if (slot.status === 'half') {
        if (thin && slot.freeSubs.length > 0) {
            const sub = slot.freeSubs[0];
            return {
                state: 'half',
                canPlace: true,
                suggestedCanonical: `${slot.base}${sub}`,
                reason: `Còn trống nửa ô ${slot.rack}-${slot.num}${sub}`,
            };
        }
        return {
            state: 'incompatible',
            canPlace: false,
            suggestedCanonical: '',
            reason: 'Đang chứa tấm mỏng — không đủ chỗ cho tấm dày',
        };
    }
    return {
        state: 'full',
        canPlace: false,
        suggestedCanonical: '',
        reason: slot.thickCount > 0 ? 'Đã đủ (1/1 tấm dày)' : 'Đã đủ (2/2 tấm mỏng)',
    };
}

/**
 * Auto-detect the best available rack slot for a board with `thickness` mm.
 * - For thin boards (<= 12mm): prefers pairing into an existing half-occupied slot (e.g. A4b)
 *   before opening a fresh slot (A1a).
 * - For thick boards (> 12mm): picks first empty slot (A1).
 */
export function suggestNextRackSlot(items = [], thickness = 18, options = {}) {
    const { excludeId = null, preferredRack = '' } = options || {};
    const { slots } = analyzeRackOccupancy(items, excludeId);
    const thin = isThinBoardThickness(thickness);
    const pref = RACK_LETTERS.includes(String(preferredRack || '').toUpperCase())
        ? String(preferredRack).toUpperCase()
        : '';
    const racksOrder = pref
        ? [pref, ...RACK_LETTERS.filter(r => r !== pref)]
        : RACK_LETTERS;

    if (thin) {
        for (const rack of racksOrder) {
            for (const num of RACK_SLOT_NUMBERS) {
                const slot = slots[`${rack}${num}`];
                const ev = evaluateSlotForThickness(slot, thickness);
                if (ev.state === 'half' && ev.canPlace) {
                    return {
                        canonical: ev.suggestedCanonical,
                        display: formatRackDisplay(ev.suggestedCanonical),
                        base: slot.base,
                        rack,
                        num,
                        sub: ev.suggestedCanonical.slice(slot.base.length),
                        state: ev.state,
                        overflow: false,
                        reason: ev.reason,
                    };
                }
            }
        }
    }

    for (const rack of racksOrder) {
        for (const num of RACK_SLOT_NUMBERS) {
            const slot = slots[`${rack}${num}`];
            const ev = evaluateSlotForThickness(slot, thickness);
            if (ev.state === 'empty' && ev.canPlace) {
                return {
                    canonical: ev.suggestedCanonical,
                    display: formatRackDisplay(ev.suggestedCanonical),
                    base: slot.base,
                    rack,
                    num,
                    sub: thin ? 'a' : '',
                    state: ev.state,
                    overflow: false,
                    reason: ev.reason,
                };
            }
        }
    }

    const fallbackRack = pref || 'A';
    const fallback = thin ? `${fallbackRack}1a` : `${fallbackRack}1`;
    return {
        canonical: fallback,
        display: formatRackDisplay(fallback),
        base: `${fallbackRack}1`,
        rack: fallbackRack,
        num: 1,
        sub: thin ? 'a' : '',
        state: 'full',
        overflow: true,
        reason: 'Kho A-B-C đã kín 36 ô — vui lòng chọn hoặc nhập tay vị trí',
    };
}

/**
 * Allocate sequential non-colliding slots across a batch of new boards/remnants.
 */
export function allocateSlotsSequentially(existingItems = [], newItems = [], options = {}) {
    const working = [...(existingItems || [])];
    return (newItems || []).map((item, idx) => {
        const thickness = Number(item?.thickness ?? item?.board?.thickness ?? 18) || 18;
        const explicitRaw = String(item?.location || item?.board?.location || '').trim();
        let chosen = '';
        let meta = null;
        if (explicitRaw) {
            const parsed = parseRackSlot(explicitRaw);
            if (parsed.isStandard) {
                const { slots } = analyzeRackOccupancy(working);
                const slot = slots[parsed.base];
                const ev = evaluateSlotForThickness(slot, thickness);
                if (parsed.sub && (!slot || (parsed.sub === 'a' && !slot.subA && slot.thickCount === 0) || (parsed.sub === 'b' && !slot.subB && slot.thickCount === 0 && isThinBoardThickness(thickness)))) {
                    chosen = parsed.canonical;
                    meta = { canonical: chosen, display: formatRackDisplay(chosen), overflow: false, state: slot?.status || 'empty' };
                } else if (!parsed.sub && ev.canPlace) {
                    chosen = ev.suggestedCanonical;
                    meta = { canonical: chosen, display: formatRackDisplay(chosen), overflow: false, state: ev.state };
                } else if (ev.canPlace) {
                    chosen = ev.suggestedCanonical;
                    meta = { canonical: chosen, display: formatRackDisplay(chosen), overflow: false, state: ev.state };
                }
            } else {
                chosen = parsed.canonical;
                meta = { canonical: chosen, display: chosen, overflow: false, state: 'custom' };
            }
        }
        if (!chosen) {
            meta = suggestNextRackSlot(working, thickness, options);
            chosen = meta.canonical;
        }
        working.push({
            id: `__batch_${idx}`,
            location: chosen,
            thickness,
            market_status: 'available',
        });
        return {
            ...item,
            location: chosen,
            _rackAlloc: meta,
        };
    });
}

export function summarizeRackStats(items = [], excludeId = null) {
    const { slots, customOccupants } = analyzeRackOccupancy(items, excludeId);
    const byRack = {};
    let totalEmpty = 0;
    let totalHalf = 0;
    let totalFull = 0;
    let totalBoards = customOccupants.length;

    for (const rack of RACK_LETTERS) {
        let empty = 0;
        let half = 0;
        let full = 0;
        let boards = 0;
        for (const num of RACK_SLOT_NUMBERS) {
            const s = slots[`${rack}${num}`];
            boards += s.occupants.length;
            if (s.status === 'empty') empty += 1;
            else if (s.status === 'half') half += 1;
            else full += 1;
        }
        byRack[rack] = { rack, total: RACK_SLOTS_PER_RACK, empty, half, full, boards };
        totalEmpty += empty;
        totalHalf += half;
        totalFull += full;
        totalBoards += boards;
    }

    return {
        byRack,
        totalSlots: RACK_LETTERS.length * RACK_SLOTS_PER_RACK,
        totalEmpty,
        totalHalf,
        totalFull,
        totalBoards,
        customCount: customOccupants.length,
    };
}
