// Bóc khối lượng & Dự toán nhanh từ mặt bằng khảo sát (sàn, trần, tường, cửa, nội thất, điện nước).
import { catalogItem } from './furnitureCatalog.js';
import { ceilingHeight, dist } from './geometry.js';

const PRICE_BOOK_KEY = 'mkg_boq_pricebook_v1';

export const DEFAULT_PRICE_BOOK = {
    surface: {
        floor_wood: { name: 'Sàn gỗ công nghiệp / tự nhiên', unit: 'm²', price: 380000 },
        floor_tile: { name: 'Sàn gạch Ceramic / Terrazzo', unit: 'm²', price: 320000 },
        floor_stone: { name: 'Đá / Thảm / Cỏ hoàn thiện', unit: 'm²', price: 450000 },
        ceiling_flat: { name: 'Trần thạch cao phẳng (nhân công + vật tư)', unit: 'm²', price: 185000 },
        ceiling_coffer: { name: 'Trần thạch cao giật cấp', unit: 'm²', price: 245000 },
        baseboard: { name: 'Nẹp / Len chân tường', unit: 'm dài', price: 65000 },
        wall_cladding: { name: 'Ốp vách / lam tường hoàn thiện', unit: 'm²', price: 650000 },
        door: { name: 'Cửa đi hoàn thiện', unit: 'bộ', price: 4500000 },
        window: { name: 'Cửa sổ hoàn thiện', unit: 'bộ', price: 2800000 },
    },
    items: {
        bed12: 4500000,
        bed16: 5800000,
        bed18: 6500000,
        bed20: 7500000,
        wardrobe: 2800000,       // đ/m² hoặc cái tuỳ chọn (mặc định tính m2 mặt tiền hoặc bộ)
        wardrobe_slide: 3100000,
        kitchen15: 3200000,
        kitchen24: 3200000,
        kitchen30: 3200000,
        kitchenup24: 2600000,
        kitchenup30: 2600000,
        island: 7500000,
        sofa3: 11500000,
        sofaL: 16500000,
        table4: 6500000,
        table6: 8500000,
        tvstand: 4200000,
        shoecab: 3800000,
        socket: 280000,
        socket_hi: 280000,
        switch: 250000,
        spotlight: 220000,
        chandelier: 3500000,
        ceiling_fan: 2900000,
        ac_wall: 9500000,
        ac_cass: 24000000,
        toilet: 4800000,
        lavabo1: 3200000,
        stairs: 22000000,
    },
};

export function loadPriceBook() {
    if (typeof localStorage === 'undefined') return structuredClone(DEFAULT_PRICE_BOOK);
    try {
        const raw = localStorage.getItem(PRICE_BOOK_KEY);
        if (!raw) return structuredClone(DEFAULT_PRICE_BOOK);
        const parsed = JSON.parse(raw);
        return {
            surface: { ...DEFAULT_PRICE_BOOK.surface, ...(parsed.surface || {}) },
            items: { ...DEFAULT_PRICE_BOOK.items, ...(parsed.items || {}) },
        };
    } catch {
        return structuredClone(DEFAULT_PRICE_BOOK);
    }
}

export function savePriceBook(book) {
    if (typeof localStorage === 'undefined') return;
    try {
        localStorage.setItem(PRICE_BOOK_KEY, JSON.stringify(book));
    } catch { /* ignore */ }
}

function surfaceKeyForFloorMat(matKey) {
    if (!matKey || matKey === 'white') return null;
    if (matKey.startsWith('wood')) return 'floor_wood';
    if (matKey === 'terrazzo' || matKey.startsWith('tile')) return 'floor_tile';
    return 'floor_stone';
}

function groupLabelOfItem(cat) {
    if (!cat) return 'Nội thất';
    if (cat.group === 'elec') return 'Điện & Chiếu sáng';
    if (cat.group === 'wc') return 'Thiết bị WC & Nước';
    if (cat.group === 'kitchen') return 'Khu Bếp';
    if (cat.group === 'bedroom') return 'Phòng Ngủ';
    if (cat.group === 'living') return 'Khách & Ăn';
    return 'Hạng mục khác';
}

export function computeBoqEstimate(doc, priceBook = loadPriceBook()) {
    const plan = doc?.plan || { nodes: [], walls: [], rooms: [] };
    const settings = doc?.settings || {};
    const overrides = doc?.boqOverrides || {};
    const excluded = new Set(overrides.excludedIds || []);
    const qtyOver = overrides.qtyOverrides || {};
    const priceOver = overrides.priceOverrides || {};

    const rows = [];
    const nodeById = new Map((plan.nodes || []).map(n => [n.id, n]));

    // 1. Khối lượng hoàn thiện theo từng phòng
    for (const r of (plan.rooms || [])) {
        const areaM2 = Math.round(((r.area || 0) / 1e6) * 100) / 100;
        const perimM = Math.round(((r.perimeter || 0) / 1000) * 100) / 100;

        const floorKey = surfaceKeyForFloorMat(r.floorMat);
        if (floorKey && areaM2 > 0) {
            const p = priceBook.surface[floorKey] || DEFAULT_PRICE_BOOK.surface[floorKey];
            rows.push({
                id: `room_${r.id}_${floorKey}`,
                group: 'Hoàn thiện Sàn & Trần',
                roomId: r.id,
                roomName: r.name,
                name: `${p.name} (${r.floorMat})`,
                unit: p.unit,
                autoQty: areaM2,
                autoPrice: p.price,
            });
        }

        if (r.ceilingType && r.ceilingType !== 'none' && areaM2 > 0) {
            const cKey = r.ceilingType === 'coffer' ? 'ceiling_coffer' : 'ceiling_flat';
            const p = priceBook.surface[cKey];
            rows.push({
                id: `room_${r.id}_${cKey}`,
                group: 'Hoàn thiện Sàn & Trần',
                roomId: r.id,
                roomName: r.name,
                name: p.name,
                unit: p.unit,
                autoQty: areaM2,
                autoPrice: p.price,
            });
        }

        if (r.baseboard && perimM > 0) {
            const p = priceBook.surface.baseboard;
            rows.push({
                id: `room_${r.id}_baseboard`,
                group: 'Hoàn thiện Sàn & Trần',
                roomId: r.id,
                roomName: r.name,
                name: p.name,
                unit: p.unit,
                autoQty: perimM,
                autoPrice: p.price,
            });
        }
    }

    // 2. Tường có đánh dấu ốp vách
    let cladArea = 0;
    for (const w of (plan.walls || [])) {
        const sides = (w.claddingInner ? 1 : 0) + (w.claddingOuter ? 1 : 0);
        if (!sides) continue;
        const a = nodeById.get(w.a), b = nodeById.get(w.b);
        if (!a || !b) continue;
        const lenM = dist(a, b) / 1000;
        const hM = ceilingHeight(null, settings) / 1000;
        cladArea += lenM * hM * sides;
    }
    if (cladArea > 0) {
        const p = priceBook.surface.wall_cladding;
        rows.push({
            id: 'walls_cladding_total',
            group: 'Hoàn thiện Sàn & Trần',
            roomId: '__all__',
            roomName: 'Chung mặt bằng',
            name: p.name,
            unit: p.unit,
            autoQty: Math.round(cladArea * 100) / 100,
            autoPrice: p.price,
        });
    }

    // 3. Cửa đi / Cửa sổ
    const doors = [];
    const windows = [];
    for (const w of (plan.walls || [])) {
        for (const op of (w.openings || [])) {
            if (op.type === 'door') doors.push(op);
            else windows.push(op);
        }
    }
    if (doors.length) {
        rows.push({
            id: 'openings_door',
            group: 'Cửa & Kết cấu',
            roomId: '__all__',
            roomName: 'Chung mặt bằng',
            name: priceBook.surface.door.name,
            unit: 'bộ',
            autoQty: doors.length,
            autoPrice: priceBook.surface.door.price,
        });
    }
    if (windows.length) {
        rows.push({
            id: 'openings_window',
            group: 'Cửa & Kết cấu',
            roomId: '__all__',
            roomName: 'Chung mặt bằng',
            name: priceBook.surface.window.name,
            unit: 'bộ',
            autoQty: windows.length,
            autoPrice: priceBook.surface.window.price,
        });
    }

    // 4. Đồ nội thất & thiết bị đặt trên mặt bằng (gom theo kind + quy cách R×S)
    const furnBuckets = new Map();
    for (const f of (doc?.furniture || [])) {
        const cat = catalogItem(f.kind);
        const dimTag = `${Math.round(f.w || cat?.w || 0)}×${Math.round(f.d || cat?.d || 0)}`;
        const key = `furn_${f.kind}_${dimTag}`;
        if (!furnBuckets.has(key)) {
            const isLinearCabinet = ['kitchen_base', 'cab_wall', 'cove', 'curtain'].includes(cat?.sym);
            const unit = isLinearCabinet ? 'm dài' : 'cái';
            const unitQty = isLinearCabinet ? Math.round(((f.w || 1000) / 1000) * 100) / 100 : 1;
            const unitPrice = priceBook.items[f.kind] ?? cat?.price ?? 0;
            furnBuckets.set(key, {
                id: key,
                group: groupLabelOfItem(cat),
                roomId: '__all__',
                roomName: 'Nội thất & TB',
                name: `${cat?.name || f.kind} (${dimTag}mm)`,
                unit,
                autoQty: unitQty,
                autoPrice: unitPrice,
            });
        } else {
            const b = furnBuckets.get(key);
            const cat2 = catalogItem(f.kind);
            const isLinearCabinet = ['kitchen_base', 'cab_wall', 'cove', 'curtain'].includes(cat2?.sym);
            b.autoQty = Math.round((b.autoQty + (isLinearCabinet ? (f.w || 1000) / 1000 : 1)) * 100) / 100;
        }
    }
    for (const b of furnBuckets.values()) rows.push(b);

    // 5. Hạng mục nhập tay thêm
    for (const custom of (overrides.customItems || [])) {
        rows.push({
            id: custom.id,
            group: custom.group || 'Phát sinh / Nhập tay',
            roomId: custom.roomId || '__all__',
            roomName: custom.roomName || 'Hạng mục thêm',
            name: custom.name || 'Hạng mục mới',
            unit: custom.unit || 'gói',
            autoQty: Number(custom.qty) || 1,
            autoPrice: Number(custom.price) || 0,
            isCustom: true,
        });
    }

    const enriched = rows.map(row => {
        const included = !excluded.has(row.id);
        const hasQtyOverride = Object.prototype.hasOwnProperty.call(qtyOver, row.id);
        const hasPriceOverride = Object.prototype.hasOwnProperty.call(priceOver, row.id);
        const qty = hasQtyOverride ? Number(qtyOver[row.id]) : row.autoQty;
        const unitPrice = hasPriceOverride ? Number(priceOver[row.id]) : row.autoPrice;
        const amount = included ? Math.round(qty * unitPrice) : 0;
        return {
            ...row,
            included,
            qty,
            unitPrice,
            amount,
            overridden: hasQtyOverride || hasPriceOverride,
        };
    });

    const totalAmount = enriched.reduce((s, r) => s + r.amount, 0);
    return { rows: enriched, totalAmount };
}

export function buildBoqCsv(doc, estimate) {
    const title = doc?.name || 'Du toan';
    const header = ['STT', 'Nhóm', 'Phòng', 'Hạng mục', 'ĐVT', 'Khối lượng', 'Đơn giá (VNĐ)', 'Thành tiền (VNĐ)'];
    const lines = [
        `"BẢNG DỰ TOÁN SƠ BỘ — ${title.replace(/"/g, '""')}"`,
        header.map(h => `"${h}"`).join(','),
    ];
    let idx = 1;
    for (const r of estimate.rows) {
        if (!r.included) continue;
        lines.push([
            idx++,
            `"${r.group.replace(/"/g, '""')}"`,
            `"${r.roomName.replace(/"/g, '""')}"`,
            `"${r.name.replace(/"/g, '""')}"`,
            `"${r.unit}"`,
            r.qty,
            r.unitPrice,
            r.amount,
        ].join(','));
    }
    lines.push(`"","","","","","","TỔNG CỘNG",${estimate.totalAmount}`);
    return '\ufeff' + lines.join('\r\n');
}

export function buildBoqPrintHtml(doc, estimate, projectName = '') {
    const esc = (s) => String(s || '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
    const fmt = (n) => Number(n || 0).toLocaleString('vi-VN');
    const activeRows = estimate.rows.filter(r => r.included);
    const bodyRows = activeRows.map((r, i) => `
        <tr>
            <td style="text-align:center">${i + 1}</td>
            <td><strong>${esc(r.name)}</strong><br><span style="color:#64748b;font-size:11px">${esc(r.group)} · ${esc(r.roomName)}</span></td>
            <td style="text-align:center">${esc(r.unit)}</td>
            <td style="text-align:right">${r.qty}</td>
            <td style="text-align:right">${fmt(r.unitPrice)}</td>
            <td style="text-align:right;font-weight:700">${fmt(r.amount)}</td>
        </tr>`).join('');
    return `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><title>Báo giá - ${esc(doc?.name || '')}</title>
<style>
@page { size: A4 portrait; margin: 14mm; }
body { font-family: Arial, sans-serif; color: #0f172a; margin: 0; font-size: 12px; }
h1 { font-size: 18px; margin: 0 0 4px; }
.meta { color: #475569; margin-bottom: 14px; font-size: 12px; }
table { width: 100%; border-collapse: collapse; }
th, td { border: 1px solid #cbd5e1; padding: 6px 8px; }
th { background: #f1f5f9; text-align: left; }
.tot { font-size: 15px; font-weight: 800; color: #1d4ed8; }
</style></head><body>
<h1>BẢNG DỰ TOÁN KHỐI LƯỢNG SƠ BỘ</h1>
<div class="meta">Công trình: <strong>${esc(projectName || doc?.name || 'Khảo sát')}</strong> · Ngày: ${new Date().toLocaleDateString('vi-VN')}</div>
<table>
<thead><tr><th style="width:36px">STT</th><th>Hạng mục</th><th style="width:58px">ĐVT</th><th style="width:65px">SL</th><th style="width:95px">Đơn giá</th><th style="width:110px">Thành tiền</th></tr></thead>
<tbody>${bodyRows}</tbody>
<tfoot><tr><td colspan="5" style="text-align:right;font-weight:700">TỔNG CỘNG DỰ KIẾN</td><td class="tot" style="text-align:right">${fmt(estimate.totalAmount)} đ</td></tr></tfoot>
</table>
</body></html>`;
}
