// Đóng gói SketchUp Extension trong sketchup-plugin/ thành file chuẩn .rbz (ZIP) tại public/mkg_khaosat_exporter.rbz
// Mặc định đồng bộ thêm bản kèm đuôi version (_v<version>.rbz) sang G:\My Drive\CNC2\su_plugin và bản tại D:\kdt khi thư mục tồn tại.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PLUGIN_DIR = path.join(ROOT, 'sketchup-plugin');
const LOADER_RB = path.join(PLUGIN_DIR, 'mkg_khaosat_exporter.rb');
const ICONS_DIR = path.join(PLUGIN_DIR, 'mkg_khaosat_exporter', 'icons');
const OUT_RBZ = path.join(ROOT, 'public', 'mkg_khaosat_exporter.rbz');
const KDT_SYNC_DIR = 'D:\\kdt';
const GDRIVE_SU_PLUGIN_DIR = 'G:\\My Drive\\CNC2\\su_plugin';

// Bảng CRC-32 chuẩn IEEE 802.3 cho cả PNG và ZIP
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcInput = Buffer.concat([typeBuf, data]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(crcInput), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, pixels) {
    const stride = width * 4;
    const raw = Buffer.alloc((stride + 1) * height);
    for (let y = 0; y < height; y++) {
        const rowOff = y * (stride + 1);
        raw[rowOff] = 0; // filter None
        pixels.copy(raw, rowOff + 1, y * stride, (y + 1) * stride);
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const idat = zlib.deflateSync(raw, { level: 9 });
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', idat),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}

/** Vẽ icon toolbar MKG sắc nét theo từng chức năng (pkg / plan / board) */
function renderPluginIcon(size, variant = 'pkg') {
    const pixels = Buffer.alloc(size * size * 4);
    const cx = size / 2;
    const cy = size / 2;

    const blend = (x, y, r, g, b, a = 255) => {
        if (x < 0 || y < 0 || x >= size || y >= size) return;
        const idx = (y * size + x) * 4;
        pixels[idx] = r;
        pixels[idx + 1] = g;
        pixels[idx + 2] = b;
        pixels[idx + 3] = a;
    };

    const bg = variant === 'plan'
        ? [5, 150, 105]      // #059669 Xanh ngoc — Mat bang Web <-> SketchUp
        : variant === 'board'
            ? [217, 119, 6]  // #D97706 Cam ho phach — Kho Van & Tem QR
            : [29, 78, 216]; // #1D4ED8 Xanh duong — Xuat Mau 3D

    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            // Nền bo tròn theo từng module
            const nx = (x + 0.5 - cx) / (size * 0.46);
            const ny = (y + 0.5 - cy) / (size * 0.46);
            const rr = Math.max(Math.abs(nx), Math.abs(ny));
            const corner = Math.hypot(Math.max(0, Math.abs(nx) - 0.62), Math.max(0, Math.abs(ny) - 0.62));
            if (rr <= 1 && corner <= 0.38) {
                blend(x, y, bg[0], bg[1], bg[2], 255);
            } else {
                blend(x, y, 0, 0, 0, 0);
                continue;
            }

            const dx = (x + 0.5 - cx) / (size * 0.32);
            const dy = (y + 0.5 - cy) / (size * 0.32);

            if (variant === 'plan') {
                // Mặt bằng kiến trúc: khung tường trắng + vách ngăn + cửa vàng sáng
                const inBox = Math.abs(dx) <= 0.88 && Math.abs(dy) <= 0.88;
                if (!inBox) continue;
                const outer = Math.abs(dx) >= 0.62 || Math.abs(dy) >= 0.62;
                const inner = (Math.abs(dx + 0.05) <= 0.14 && dy <= 0.15) || (Math.abs(dy - 0.08) <= 0.14 && dx >= -0.05);
                const doorGap = dy >= 0.56 && dx >= 0.1 && dx <= 0.52;
                const winGap = dx <= -0.56 && Math.abs(dy + 0.15) <= 0.25;
                if (doorGap) {
                    blend(x, y, 253, 224, 71, 255); // Cửa đi vàng nổi bật
                } else if (winGap) {
                    blend(x, y, 110, 231, 183, 255); // Cửa sổ
                } else if (outer || inner) {
                    blend(x, y, 255, 255, 255, 255); // Tường trắng sắc nét
                }
            } else if (variant === 'board') {
                // Kho Ván + Tem QR: tấm ván khuyết trắng góc trái dưới + tem QR đậm góc phải trên
                const inQr = dx >= -0.02 && dx <= 0.9 && dy >= -0.9 && dy <= 0.02;
                const inPanel = dx >= -0.88 && dx <= 0.86 && dy >= -0.86 && dy <= 0.88 && !(dx >= -0.1 && dy <= 0.1);
                if (inQr) {
                    const qx = Math.floor(((dx + 0.02) / 0.92) * 5);
                    const qy = Math.floor(((dy + 0.9) / 0.92) * 5);
                    const isDark = (qx === 0 || qx === 4 || qy === 0 || qy === 4 || (qx === 2 && qy === 2));
                    if (isDark) blend(x, y, 15, 23, 42, 255);
                    else blend(x, y, 255, 255, 255, 255);
                } else if (inPanel) {
                    blend(x, y, 248, 250, 252, 255);
                }
            } else {
                // Hộp isometric 3D trắng / xanh nhạt / đỏ ở giữa (Xuất Thư viện)
                if (Math.abs(dx) <= 0.88 && dy >= -0.95 && dy <= 0.95) {
                    const topHalf = 0.88 * (1 - Math.abs(dy + 0.45) / 0.5);
                    if (dy >= -0.95 && dy <= 0.05 && Math.abs(dx) <= topHalf) {
                        blend(x, y, 248, 250, 252, 255);
                    } else {
                        const sideTop = -0.45 + Math.abs(dx) * 0.56;
                        const sideBot = 0.92 - (0.88 - Math.abs(dx)) * 0.52;
                        if (dy >= sideTop && dy <= sideBot && Math.abs(dx) <= 0.86) {
                            if (dx < 0) {
                                blend(x, y, 191, 219, 254, 255); // mặt trái sáng
                            } else {
                                blend(x, y, 225, 29, 72, 255); // mặt phải nhấn đỏ MKG
                            }
                        }
                    }
                }
            }
        }
    }
    return encodePngRgba(size, size, pixels);
}

function collectFiles(dir, baseDir = dir) {
    const out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
            out.push(...collectFiles(full, baseDir));
        } else if (ent.isFile()) {
            const rel = path.relative(baseDir, full).split(path.sep).join('/');
            out.push({ rel, full });
        }
    }
    out.sort((a, b) => a.rel.localeCompare(b.rel));
    return out;
}

function dosTimeDate(date = new Date()) {
    const year = Math.max(1980, date.getFullYear());
    const dosTime = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | ((date.getSeconds() >> 1) & 0x1f);
    const dosDate = (((year - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f);
    return { dosTime, dosDate };
}

function createZip(entries) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const { name, data, mtime } of entries) {
        const nameBuf = Buffer.from(name, 'utf8');
        const crc = crc32(data);
        const compressed = zlib.deflateRawSync(data, { level: 9 });
        const useStore = compressed.length >= data.length;
        const payload = useStore ? data : compressed;
        const method = useStore ? 0 : 8;
        const { dosTime, dosDate } = dosTimeDate(mtime);

        // Local file header (30 bytes + name)
        const lfh = Buffer.alloc(30);
        lfh.writeUInt32LE(0x04034b50, 0);
        lfh.writeUInt16LE(20, 4); // version needed
        lfh.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
        lfh.writeUInt16LE(method, 8);
        lfh.writeUInt16LE(dosTime, 10);
        lfh.writeUInt16LE(dosDate, 12);
        lfh.writeUInt32LE(crc, 14);
        lfh.writeUInt32LE(payload.length, 18);
        lfh.writeUInt32LE(data.length, 22);
        lfh.writeUInt16LE(nameBuf.length, 26);
        lfh.writeUInt16LE(0, 28);

        localParts.push(lfh, nameBuf, payload);

        // Central directory file header (46 bytes + name)
        const cdfh = Buffer.alloc(46);
        cdfh.writeUInt32LE(0x02014b50, 0);
        cdfh.writeUInt16LE(20, 4); // version made by
        cdfh.writeUInt16LE(20, 6); // version needed
        cdfh.writeUInt16LE(0x0800, 8); // UTF-8
        cdfh.writeUInt16LE(method, 10);
        cdfh.writeUInt16LE(dosTime, 12);
        cdfh.writeUInt16LE(dosDate, 14);
        cdfh.writeUInt32LE(crc, 16);
        cdfh.writeUInt32LE(payload.length, 20);
        cdfh.writeUInt32LE(data.length, 24);
        cdfh.writeUInt16LE(nameBuf.length, 28);
        cdfh.writeUInt16LE(0, 30);
        cdfh.writeUInt16LE(0, 32);
        cdfh.writeUInt16LE(0, 34);
        cdfh.writeUInt16LE(0, 36);
        cdfh.writeUInt32LE(0, 38);
        cdfh.writeUInt32LE(offset, 42);

        centralParts.push(cdfh, nameBuf);
        offset += lfh.length + nameBuf.length + payload.length;
    }

    const centralBuf = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localParts, centralBuf, eocd]);
}

function readPluginMetadata(loaderPath) {
    const src = fs.readFileSync(loaderPath, 'utf8');
    const idMatch = src.match(/PLUGIN_ID\s*=\s*['"]([^'"]+)['"]/);
    const verMatch = src.match(/PLUGIN_VERSION\s*=\s*['"]([^'"]+)['"]/);
    if (!verMatch) {
        throw new Error(`Không tìm thấy PLUGIN_VERSION trong ${loaderPath}`);
    }
    return {
        id: idMatch ? idMatch[1] : 'mkg_khaosat_exporter',
        version: verMatch[1].trim(),
    };
}

function writeFileIfChanged(filePath, buf) {
    if (fs.existsSync(filePath)) {
        const existing = fs.readFileSync(filePath);
        if (existing.equals(buf)) return false;
    }
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, buf);
    return true;
}

function syncExternalRbzTargets(rbzBuffer, meta) {
    if (process.env.MKG_SKIP_EXTERNAL_SYNC === '1') return;

    const targets = [];
    if (fs.existsSync(KDT_SYNC_DIR)) {
        targets.push(path.join(KDT_SYNC_DIR, `${meta.id}.rbz`));
    }
    if (fs.existsSync(GDRIVE_SU_PLUGIN_DIR)) {
        targets.push(path.join(GDRIVE_SU_PLUGIN_DIR, `${meta.id}_v${meta.version}.rbz`));
    }

    for (const target of targets) {
        const updated = writeFileIfChanged(target, rbzBuffer);
        const state = updated ? 'Synced' : 'Up-to-date';
        console.log(`[build:skp] ${state} -> ${target} (${rbzBuffer.length} bytes)`);
    }
}

const pluginMeta = readPluginMetadata(LOADER_RB);

fs.mkdirSync(ICONS_DIR, { recursive: true });
for (const [prefix, variant] of [['mkg', 'pkg'], ['mkg_plan', 'plan'], ['mkg_board', 'board']]) {
    for (const sz of [24, 32]) {
        writeFileIfChanged(path.join(ICONS_DIR, `${prefix}_${sz}.png`), renderPluginIcon(sz, variant));
    }
}

const files = collectFiles(PLUGIN_DIR);
const zipEntries = files.map((f) => ({
    name: f.rel,
    data: fs.readFileSync(f.full),
    mtime: fs.statSync(f.full).mtime,
}));

const rbzBuffer = createZip(zipEntries);
const outUpdated = writeFileIfChanged(OUT_RBZ, rbzBuffer);
console.log(`[build:skp] ${outUpdated ? 'Packed' : 'Up-to-date'} v${pluginMeta.version} (${files.length} files) -> ${path.relative(ROOT, OUT_RBZ)} (${rbzBuffer.length} bytes)`);

syncExternalRbzTargets(rbzBuffer, pluginMeta);
