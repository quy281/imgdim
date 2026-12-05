// Tiện ích tạo mã QR vĩnh viễn cho tấm ván, hình thu nhỏ biên khuyết & in tem nhiệt (50x30 / 80x50 / 100x70mm).
import QRCore from 'qrcode/lib/core/qrcode.js';
import { boardArea, boardBounds } from './boardModel.js';

export const THERMAL_LABEL_FORMATS = [
    { key: '50x30', label: 'Tem nhiệt 50 × 30 mm', wMm: 50, hMm: 30, compact: true },
    { key: '80x50', label: 'Tem nhiệt 80 × 50 mm (Khuyên dùng)', wMm: 80, hMm: 50, compact: false },
    { key: '100x70', label: 'Tem nhiệt 100 × 70 mm (Xưởng lớn)', wMm: 100, hMm: 70, compact: false },
];

export const WAREHOUSE_LOCATIONS = [
    ...Array.from({ length: 12 }, (_, i) => `A${i + 1}`),
    ...Array.from({ length: 12 }, (_, i) => `B${i + 1}`),
    ...Array.from({ length: 12 }, (_, i) => `C${i + 1}`),
];

export const BOARD_STATUS_LABELS = {
    available: 'Còn trong kho',
    reserved: 'Đang giữ / sắp cắt',
    sold: 'Đã xuất / trao đổi',
    used: 'Đã dùng hết',
};

export function buildBoardQrUrl(qrId, baseOrigin) {
    const origin = (baseOrigin || (typeof window !== 'undefined' && window.location?.origin) || 'https://do.mkg.vn')
        .replace(/\/+$/, '');
    return `${origin}/?qr=${encodeURIComponent(String(qrId || '').trim())}`;
}

export function renderQrSvgString(text, { margin = 1 } = {}) {
    const qr = QRCore.create(String(text || 'https://do.mkg.vn'), { errorCorrectionLevel: 'M' });
    const sz = qr.modules.size;
    const data = qr.modules.data;
    const full = sz + margin * 2;
    let d = '';
    for (let y = 0; y < sz; y++) {
        for (let x = 0; x < sz; x++) {
            if (data[y * sz + x]) {
                d += `M${x + margin},${y + margin}h1v1h-1z`;
            }
        }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges"><rect width="${full}" height="${full}" fill="#ffffff"/><path d="${d}" fill="#0f172a"/></svg>`;
}

export function boardOutlineSvgData(outline) {
    const pts = Array.isArray(outline) && outline.length >= 3
        ? outline
        : [{ x: 0, y: 0 }, { x: 1220, y: 0 }, { x: 1220, y: 2440 }, { x: 0, y: 2440 }];
    const bb = boardBounds({ outline: pts });
    const w = Math.max(10, bb.width || 1220);
    const h = Math.max(10, bb.height || 2440);
    const pad = Math.max(w, h) * 0.08;
    const vx = bb.x - pad;
    const vy = bb.y - pad;
    const vw = w + pad * 2;
    const vh = h + pad * 2;
    const pointsAttr = pts.map(p => `${Math.round(p.x)},${Math.round(p.y)}`).join(' ');
    return {
        viewBox: `${vx} ${vy} ${vw} ${vh}`,
        pointsAttr,
        widthMm: Math.round(w),
        heightMm: Math.round(h),
        areaM2: Number((boardArea({ outline: pts }) / 1e6).toFixed(3)),
    };
}

function escapeHtml(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function buildThermalLabelPrintHtml(meta, formatKey = '80x50') {
    const fmt = THERMAL_LABEL_FORMATS.find(f => f.key === formatKey) || THERMAL_LABEL_FORMATS[1];
    const qrUrl = meta.qr_url || buildBoardQrUrl(meta.qr_id);
    const qrSvg = meta.qr_svg || renderQrSvgString(qrUrl);
    const geo = boardOutlineSvgData(meta.outline);
    const padMm = fmt.compact ? 2 : 3;
    const qrSizeMm = fmt.compact ? 21 : fmt.wMm >= 100 ? 40 : 30;
    const grainText = meta.grain === 'cross' ? 'Vân ngang' : 'Vân dọc';

    return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8" />
<title>Tem QR ${escapeHtml(meta.code)}</title>
<style>
  @page { size: ${fmt.wMm}mm ${fmt.hMm}mm; margin: 0; }
  * { box-sizing: border-box; margin: 0; padding: 0; font-family: Arial, Helvetica, sans-serif; color: #0f172a; }
  html, body { width: ${fmt.wMm}mm; height: ${fmt.hMm}mm; overflow: hidden; background: #fff; }
  .lbl {
    width: ${fmt.wMm}mm;
    height: ${fmt.hMm}mm;
    padding: ${padMm}mm;
    display: flex;
    gap: ${fmt.compact ? 2 : 3}mm;
    align-items: stretch;
    border: 0.25mm solid #0f172a;
  }
  .qr-col {
    width: ${qrSizeMm}mm;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .qr-box { width: ${qrSizeMm}mm; height: ${qrSizeMm}mm; }
  .qr-box svg { width: 100%; height: 100%; display: block; }
  .qr-id { font-size: ${fmt.compact ? 5.5 : 6.5}pt; font-family: monospace; margin-top: 0.6mm; letter-spacing: 0.3px; }
  .info-col {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }
  .top-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 1.5mm; }
  .code {
    font-size: ${fmt.compact ? 8 : fmt.wMm >= 100 ? 12 : 9.5}pt;
    font-weight: 800;
    line-height: 1.15;
    word-break: break-word;
  }
  .loc {
    font-size: ${fmt.compact ? 8 : 10}pt;
    font-weight: 900;
    padding: 0.7mm 2mm;
    background: #0f172a;
    color: #ffffff;
    border: 0.4mm solid #0f172a;
    border-radius: 1mm;
    white-space: nowrap;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .spec { font-size: ${fmt.compact ? 6.5 : 8}pt; font-weight: 700; color: #1e293b; line-height: 1.25; }
  .dim-row {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 2mm;
    border-top: 0.25mm dashed #64748b;
    padding-top: 1mm;
  }
  .dims { font-size: ${fmt.compact ? 7 : 8.5}pt; font-weight: 800; line-height: 1.25; }
  .dims small { display: block; font-weight: 600; font-size: ${fmt.compact ? 5.8 : 7}pt; }
  .outline-mini {
    width: ${fmt.compact ? 9 : 14}mm;
    height: ${fmt.compact ? 9 : 14}mm;
    flex-shrink: 0;
  }
</style>
</head>
<body>
  <div class="lbl">
    <div class="qr-col">
      <div class="qr-box">${qrSvg}</div>
      <div class="qr-id">${escapeHtml(meta.qr_id)}</div>
    </div>
    <div class="info-col">
      <div>
        <div class="top-row">
          <div class="code">${escapeHtml(meta.code)}</div>
          <div class="loc">KHO ${escapeHtml(meta.location || 'A1')}</div>
        </div>
        <div class="spec">${escapeHtml(meta.material || 'MDF')} ${Number(meta.thickness || 18)}mm${meta.color ? ` · ${escapeHtml(meta.color)}` : ''}</div>
      </div>
      <div class="dim-row">
        <div class="dims">
          ${geo.widthMm}×${geo.heightMm} mm
          <small>${geo.areaM2} m² · ${grainText}</small>
        </div>
        <svg class="outline-mini" viewBox="${geo.viewBox}" preserveAspectRatio="xMidYMid meet">
          <polygon points="${geo.pointsAttr}" fill="#e2e8f0" stroke="#0f172a" stroke-width="24" vector-effect="non-scaling-stroke" />
        </svg>
      </div>
    </div>
  </div>
  <script>window.onload = function () { setTimeout(function () { window.print(); }, 180); };</script>
</body>
</html>`;
}

export async function renderThermalLabelPngBlob(meta, formatKey = '80x50') {
    const fmt = THERMAL_LABEL_FORMATS.find(f => f.key === formatKey) || THERMAL_LABEL_FORMATS[1];
    // 11.81 px/mm (~300 DPI net sac net tren may in nhiet)
    const dpm = 12;
    const W = fmt.wMm * dpm;
    const H = fmt.hMm * dpm;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 3;
    ctx.strokeRect(2, 2, W - 4, H - 4);

    const pad = (fmt.compact ? 2.2 : 3) * dpm;
    const qrPx = (fmt.compact ? 21 : fmt.wMm >= 100 ? 40 : 30) * dpm;

    const qrUrl = meta.qr_url || buildBoardQrUrl(meta.qr_id);
    const qrSvg = meta.qr_svg || renderQrSvgString(qrUrl);
    const img = new Image();
    await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(qrSvg);
    });
    const qrY = Math.round((H - qrPx - 16) / 2);
    ctx.drawImage(img, pad, Math.max(pad, qrY), qrPx, qrPx);

    ctx.fillStyle = '#0f172a';
    ctx.font = `bold ${Math.round(dpm * 2.1)}px monospace`;
    ctx.textAlign = 'center';
    ctx.fillText(String(meta.qr_id || ''), pad + qrPx / 2, Math.min(H - pad / 2, Math.max(pad, qrY) + qrPx + dpm * 2.2));

    const ix = pad + qrPx + pad * 0.9;
    const iw = W - ix - pad;
    ctx.textAlign = 'left';

    const locText = `KHO ${meta.location || 'A1'}`;
    ctx.font = `800 ${Math.round(dpm * (fmt.compact ? 2.9 : 3.6))}px Arial, sans-serif`;
    const locW = Math.min(iw * 0.44, ctx.measureText(locText).width + dpm * 2.8);
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(W - pad - locW, pad, locW, dpm * (fmt.compact ? 4.8 : 5.8));
    ctx.fillStyle = '#ffffff';
    ctx.fillText(locText, W - pad - locW + dpm * 1.1, pad + dpm * (fmt.compact ? 3.5 : 4.2), locW - dpm * 1.8);
    ctx.fillStyle = '#0f172a';

    ctx.font = `800 ${Math.round(dpm * (fmt.compact ? 3.1 : 3.9))}px Arial, sans-serif`;
    ctx.fillText(String(meta.code || ''), ix, pad + dpm * 3.8, Math.max(40, iw - locW - dpm * 1.5));

    ctx.font = `600 ${Math.round(dpm * (fmt.compact ? 2.5 : 3.1))}px Arial, sans-serif`;
    ctx.fillStyle = '#334155';
    const spec = `${meta.material || 'MDF'} ${Number(meta.thickness || 18)}mm${meta.color ? ` · ${meta.color}` : ''}`;
    ctx.fillText(spec, ix, pad + dpm * (fmt.compact ? 7.8 : 9.4), iw);

    const geo = boardOutlineSvgData(meta.outline);
    const miniSz = (fmt.compact ? 9 : 14) * dpm;
    const miniX = W - pad - miniSz;
    const miniY = H - pad - miniSz;
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(ix, miniY - dpm * 1.2);
    ctx.lineTo(W - pad, miniY - dpm * 1.2);
    ctx.stroke();

    ctx.fillStyle = '#0f172a';
    ctx.font = `800 ${Math.round(dpm * (fmt.compact ? 2.7 : 3.3))}px Arial, sans-serif`;
    ctx.fillText(`${geo.widthMm}×${geo.heightMm} mm`, ix, H - pad - dpm * (fmt.compact ? 3.8 : 5.2), iw - miniSz - dpm);
    ctx.font = `600 ${Math.round(dpm * (fmt.compact ? 2.2 : 2.7))}px Arial, sans-serif`;
    ctx.fillText(`${geo.areaM2} m² · ${meta.grain === 'cross' ? 'Vân ngang' : 'Vân dọc'}`, ix, H - pad - dpm * 1.2, iw - miniSz - dpm);

    // Ve thu nho bien dang polygon thuc te
    const pts = Array.isArray(meta.outline) && meta.outline.length >= 3
        ? meta.outline
        : [{ x: 0, y: 0 }, { x: geo.widthMm, y: 0 }, { x: geo.widthMm, y: geo.heightMm }, { x: 0, y: geo.heightMm }];
    const xs = pts.map(p => p.x);
    const ys = pts.map(p => p.y);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    const sc = Math.min((miniSz - 8) / Math.max(1, geo.widthMm), (miniSz - 8) / Math.max(1, geo.heightMm));
    const ox = miniX + (miniSz - geo.widthMm * sc) / 2;
    const oy = miniY + (miniSz - geo.heightMm * sc) / 2;
    ctx.fillStyle = '#e2e8f0';
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    pts.forEach((p, idx) => {
        const px = ox + (p.x - minX) * sc;
        const py = oy + (p.y - minY) * sc;
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}
