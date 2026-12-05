/**
 * Parse QR payload quét từ camera / máy quét mã vạch (App Đo <-> Kho Ván -> SketchUp queue).
 */
export function parseBoardQrScanTarget(rawInput) {
    const raw = String(rawInput || '').trim();
    if (!raw) return { valid: false, qrId: '', docId: '', raw: '' };

    if (/^VAN-DU\|/i.test(raw)) {
        const parts = raw.split('|');
        return {
            valid: false,
            isUnpushedRemnant: true,
            code: parts[1] || '',
            location: (parts[2] || '').replace(/^KHO-?/i, ''),
            qrId: '',
            docId: '',
            raw,
        };
    }

    // URL kiểu https://do.mkg.vn/?qr=b9x4k2m1p7q3 hoặc /?qr=... hoặc hash
    const qrQueryMatch = raw.match(/[?&#]qr=([^&#\s]+)/i) || raw.match(/^qr=([^&#\s]+)/i);
    if (qrQueryMatch && qrQueryMatch[1]) {
        let val = qrQueryMatch[1];
        try { val = decodeURIComponent(val); } catch { /* ignore */ }
        val = val.trim();
        if (val) return { valid: true, qrId: val, docId: '', raw };
    }

    const pubPathMatch = raw.match(/\/board-qr\/public\/([^/?#\s]+)/i);
    if (pubPathMatch && pubPathMatch[1]) {
        let val = pubPathMatch[1];
        try { val = decodeURIComponent(val); } catch { /* ignore */ }
        val = val.trim();
        if (val) return { valid: true, qrId: val, docId: '', raw };
    }

    const docQueryMatch = raw.match(/[?&#](?:board|doc|id)=([^&#\s]+)/i);
    if (docQueryMatch && docQueryMatch[1]) {
        let val = docQueryMatch[1].trim();
        if (val) return { valid: true, qrId: '', docId: val, raw };
    }

    if (/^d_brd_[a-zA-Z0-9_-]{4,}$/i.test(raw)) {
        return { valid: true, qrId: '', docId: raw, raw };
    }

    if (/^[a-zA-Z0-9_-]{6,32}$/.test(raw)) {
        return { valid: true, qrId: raw, docId: '', raw };
    }

    return { valid: false, qrId: '', docId: '', raw };
}
