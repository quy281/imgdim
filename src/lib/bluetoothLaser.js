// Kết nối Thước Laser Bluetooth (Web Bluetooth API):
//   - FNIRSI IR40 / Granwin BLE (RangeFinder 0000ee01 / 0000ee02 notify / 0000ee03 write)
//   - Leica DISTO, Bosch GLM C, Mileseey / HOTO / Nordic UART / HM-10 / BLE UART chung.
// Kèm bộ đệm ghép gói >20 byte (MTU), chống dội 500ms, bộ đệm 30 giây và parser thuần để kiểm thử.

const GRANWIN_EE_SERVICE = '0000ee01-0000-1000-8000-00805f9b34fb';
const GRANWIN_EE_NOTIFY = '0000ee02-0000-1000-8000-00805f9b34fb';
const GRANWIN_EE_WRITE = '0000ee03-0000-1000-8000-00805f9b34fb';
const GRANWIN_FF_SERVICE = '0000ff01-0000-1000-8000-00805f9b34fb';

const LEICA_SERVICE = '3ab10100-f831-4395-b29d-570977d5bf94';
const BOSCH_SERVICE = '00005301-0000-0041-5253-534f46540000';
const NORDIC_UART_SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const HM10_SERVICE = '0000ffe0-0000-1000-8000-00805f9b34fb';
const JDY_WRITE_SERVICE = '0000ffe5-0000-1000-8000-00805f9b34fb';
const FFF0_SERVICE = '0000fff0-0000-1000-8000-00805f9b34fb';
const ISSC_UART_SERVICE = '49535343-fe7d-4ae5-8fa9-9fafd205e455';
const JIELI_AE00_SERVICE = '0000ae00-0000-1000-8000-00805f9b34fb';
const JIELI_AE30_SERVICE = '0000ae30-0000-1000-8000-00805f9b34fb';
const MIOT_FEE9_SERVICE = '0000fee9-0000-1000-8000-00805f9b34fb';
const XIAOMI_FE95_SERVICE = '0000fe95-0000-1000-8000-00805f9b34fb';

export const LASER_OPTIONAL_SERVICES = [
    GRANWIN_EE_SERVICE,
    GRANWIN_FF_SERVICE,
    LEICA_SERVICE,
    BOSCH_SERVICE,
    NORDIC_UART_SERVICE,
    HM10_SERVICE,
    FFF0_SERVICE,
    JDY_WRITE_SERVICE,
    ISSC_UART_SERVICE,
    JIELI_AE00_SERVICE,
    JIELI_AE30_SERVICE,
    MIOT_FEE9_SERVICE,
    XIAOMI_FE95_SERVICE,
    '00001800-0000-1000-8000-00805f9b34fb',
    '0000180a-0000-1000-8000-00805f9b34fb',
];

// Lệnh hỏi thông tin / kích hoạt đồng bộ sau kết nối từ RangeFinder APK: siid=2, piid=7, type=0x0e, val=0
const GRANWIN_ASK_INFO_CMD = new Uint8Array([0x00, 0x07, 0x02, 0x07, 0x0e, 0x00, 0x00, 0x00, 0x00]);
const GRANWIN_VAL_BYTES = { 0x01: 1, 0x11: 1, 0x12: 2, 0x14: 4, 0x24: 4, 0x64: 4 };
const GRANWIN_LINEAR_TYPES = new Set([0, 2, 5, 6, 7]); // Distance, Altimetry, Pythagorean (+/-)

export const LASER_BUFFER_TTL_MS = 30_000;

let activeDevice = null;
let connectedGatt = null;
let activeWriteChar = null;
let manualDisconnect = false;
let reconnectTimer = null;
let gattOpAbort = null;
let gattWriteChain = Promise.resolve();
let hasReceivedDevicePacket = false;
let lastBleEmit = { hex: '', mm: 0, ts: 0 };
let state = {
    status: 'disconnected', // 'disconnected' | 'connecting' | 'reconnecting' | 'connected'
    deviceName: '',
    brand: '',
    canSync: false,
    error: '',
    lastReading: null, // { mm, metersText, brand, ts }
    logs: [],
};

const listeners = new Set();

function emit() {
    const snap = { ...state, logs: [...state.logs] };
    for (const fn of listeners) {
        try { fn(snap); } catch { /* ignore */ }
    }
}

function pushLog(msg) {
    const t = new Date().toLocaleTimeString('vi-VN', { hour12: false });
    state.logs = [{ id: `${Date.now()}_${Math.random()}`, time: t, msg }, ...state.logs].slice(0, 40);
}

function getGranwinValSize(type) {
    if (GRANWIN_VAL_BYTES[type]) return GRANWIN_VAL_BYTES[type];
    if (type <= 0x6f) {
        const low = type & 0x0f;
        if (low === 1 || low === 2 || low === 4) return low;
    }
    return 0;
}

/**
 * Giải mã khung TLV của thước laser FNIRSI IR40 / Granwin BLE (RangeFinder APK).
 * Cấu trúc: [uint16BE payloadLen][siid, piid, type, value...]...
 * - type 0x01/0x11 = 1B, 0x12 = 2B, 0x14/0x24/0x64 = 4B int32BE
 * - siid=2, piid=1: loại phép đo (0=Khoảng cách, 1=Góc, 2=Cao góc, 3=Diện tích, 4=Thể tích, 5/6/7=Pythagore)
 * - siid=2, piid=5: giá trị đo chính (đơn vị thô là mm; app APK chia 1000 để ra m)
 * Trả về null nếu KHÔNG phải khung Granwin hợp lệ; trả về object kết quả nếu đúng định dạng Granwin.
 */
export function parseGranwinPacket(input) {
    if (!input) return null;
    const bytes = input instanceof DataView
        ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
        : input instanceof Uint8Array
            ? input
            : new Uint8Array(input);
    if (bytes.length < 6) return null;

    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const payloadLen = dv.getUint16(0, false);
    if (payloadLen < 4 || 2 + payloadLen !== bytes.length) return null;

    let pos = 2;
    const records = [];
    while (pos < bytes.length) {
        if (pos + 3 > bytes.length) return null;
        const siid = bytes[pos++];
        const piid = bytes[pos++];
        const type = bytes[pos++];
        const valSize = getGranwinValSize(type);
        if (!valSize || pos + valSize > bytes.length || siid < 1 || siid > 32 || piid < 1 || piid > 64) {
            return null;
        }
        let val = 0;
        if (valSize === 1) val = bytes[pos];
        else if (valSize === 2) val = dv.getUint16(pos, false);
        else val = dv.getInt32(pos, false);
        pos += valSize;
        records.push({ siid, piid, type, val });
    }
    if (!records.length) return null;

    let measureType = 0;
    let hasMeasureType = false;
    let mainMm = null;
    let liveMm = null;

    for (const r of records) {
        if (r.siid !== 2) continue;
        if (r.piid === 1) {
            measureType = r.val;
            hasMeasureType = true;
        } else if (r.piid === 5) {
            mainMm = r.val;
        } else if (r.piid === 9) {
            liveMm = r.val;
        }
    }

    if (mainMm !== null && mainMm > 0) {
        const isLinear = !hasMeasureType || GRANWIN_LINEAR_TYPES.has(measureType);
        if (isLinear && mainMm >= 20 && mainMm <= 200000) {
            return { mm: Math.round(mainMm), brand: 'FNIRSI IR40', measureType, records };
        }
        return { control: true, brand: 'FNIRSI IR40', measureType, liveMm, records };
    }
    return { control: true, brand: 'FNIRSI IR40', measureType, liveMm, records };
}

/**
 * Bộ ghép gói BLE cho trường hợp:
 *  - 1 khung FNIRSI IR40 (>20 byte MTU) bị chia thành nhiều chunk
 *  - Hoặc nhiều khung dính liền nhau trong 1 notification (MTU >= 64 byte)
 */
export function createLaserStreamParser(hintBrand = '') {
    let rxBuf = new Uint8Array(0);
    let rxAt = 0;

    return function pushChunk(input, now = Date.now()) {
        if (!input) return { reading: null, control: null, readings: [], controls: [] };
        const chunk = input instanceof DataView
            ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
            : input instanceof Uint8Array
                ? input
                : new Uint8Array(input);
        if (!chunk.length) return { reading: null, control: null, readings: [], controls: [] };

        if (rxBuf.length && now - rxAt > 800) {
            rxBuf = new Uint8Array(0);
        }

        let buf = new Uint8Array(rxBuf.length + chunk.length);
        buf.set(rxBuf, 0);
        buf.set(chunk, rxBuf.length);

        const readings = [];
        const controls = [];
        let buffering = false;

        while (buf.length >= 5) {
            const pLen = (buf[0] << 8) | buf[1];
            const firstSiid = buf[2];
            const firstPiid = buf[3];
            const firstType = buf[4];
            const looksGranwinHeader = pLen >= 4 && pLen <= 240
                && firstSiid >= 1 && firstSiid <= 16
                && firstPiid >= 1 && firstPiid <= 32
                && getGranwinValSize(firstType) > 0;

            if (!looksGranwinHeader) break;

            const expectedTotal = 2 + pLen;
            if (buf.length < expectedTotal) {
                rxBuf = buf;
                rxAt = now;
                buffering = true;
                break;
            }

            const frame = buf.slice(0, expectedTotal);
            const gw = parseGranwinPacket(frame);
            if (!gw) break;

            buf = buf.slice(expectedTotal);
            rxBuf = buf;
            rxAt = now;
            if (gw.control) controls.push(gw);
            else readings.push({ mm: gw.mm, brand: gw.brand });
        }

        if (!buffering && (readings.length || controls.length)) {
            if (buf.length > 0 && buf.length < 5) {
                rxBuf = buf;
                rxAt = now;
            } else {
                rxBuf = new Uint8Array(0);
            }
            return {
                reading: readings[readings.length - 1] || null,
                control: controls[controls.length - 1] || null,
                readings,
                controls,
                buffering: false,
            };
        }

        if (buffering) {
            return {
                reading: readings[readings.length - 1] || null,
                control: controls[controls.length - 1] || null,
                readings,
                controls,
                buffering: true,
            };
        }

        rxBuf = new Uint8Array(0);
        const directGw = parseGranwinPacket(chunk);
        if (directGw) {
            if (directGw.control) {
                return { reading: null, control: directGw, readings: [], controls: [directGw], buffering: false };
            }
            const r = { mm: directGw.mm, brand: directGw.brand };
            return { reading: r, control: null, readings: [r], controls: [], buffering: false };
        }

        const parsed = parseLaserPacket(chunk, hintBrand);
        return {
            reading: parsed,
            control: null,
            readings: parsed ? [parsed] : [],
            controls: [],
            buffering: false,
        };
    };
}

/**
 * Tách số đo mm từ chuỗi copy trên điện thoại / máy tính ("3.452m", "3452mm", "3,45", "2850").
 */
export function parseLaserClipboardText(text) {
    const trimmed = String(text || '').trim();
    if (!trimmed) return null;
    const mmExplicit = trimmed.match(/(\d+(?:[.,]\d+)?)\s*mm\b/i);
    if (mmExplicit) {
        const val = parseFloat(mmExplicit[1].replace(',', '.'));
        if (Number.isFinite(val) && val >= 20 && val <= 200000) return Math.round(val);
    }
    const numMatch = trimmed.match(/(\d+(?:[.,]\d+)?)/);
    if (!numMatch) return null;
    const rawStr = numMatch[1].replace(',', '.');
    const val = parseFloat(rawStr);
    if (!Number.isFinite(val) || val <= 0) return null;
    const hasDot = rawStr.includes('.');
    const mm = (hasDot || val <= 120) ? Math.round(val * 1000) : Math.round(val);
    return (mm >= 20 && mm <= 200000) ? mm : null;
}

/**
 * Chuyển đổi gói byte từ thước laser BLE thành số đo (mm).
 * Hỗ trợ:
 *  - Bosch GLM C frame ([0xC0, 0x55, ...] — float32LE mét tại byte 7)
 *  - FNIRSI IR40 / Granwin BLE TLV ([uint16BE len, siid, piid, type, value...])
 *  - Leica DISTO / IEEE-754 float32LE 4 byte (mét: 0.03 .. 150 m)
 *  - Chuỗi ASCII ("3.452m", "3452mm", "D=2.850")
 */
export function parseLaserPacket(input, hintBrand = '') {
    if (!input) return null;
    const bytes = input instanceof DataView
        ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
        : input instanceof Uint8Array
            ? input
            : new Uint8Array(input);
    if (!bytes.length) return null;

    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    // 1. Bosch GLM C mt-protocol binary response (byte 0 = 0xC0, byte 1 = 0x55, payload float32LE ở offset 7)
    if (bytes.length >= 11 && bytes[0] === 0xc0 && bytes[1] === 0x55) {
        const meters = dv.getFloat32(7, true);
        if (Number.isFinite(meters) && meters >= 0.03 && meters <= 150) {
            return { mm: Math.round(meters * 1000), brand: 'Bosch GLM' };
        }
    }

    // 2. FNIRSI IR40 / Granwin BLE TLV binary frame (RangeFinder APK)
    const granwin = parseGranwinPacket(bytes);
    if (granwin) {
        return granwin.control ? null : { mm: granwin.mm, brand: granwin.brand };
    }

    // 3. Leica DISTO / binary Float32LE (4 bytes = meters)
    if (bytes.length === 4 || (hintBrand === 'leica' && bytes.length >= 4)) {
        const meters = dv.getFloat32(0, true);
        if (Number.isFinite(meters) && meters >= 0.03 && meters <= 150) {
            return { mm: Math.round(meters * 1000), brand: hintBrand === 'leica' ? 'Leica DISTO' : 'BLE Float32' };
        }
    }

    // 4. ASCII text protocol (Mileseey / Nordic UART / BLE module)
    let text = '';
    for (let i = 0; i < bytes.length; i++) {
        const ch = bytes[i];
        if (ch >= 32 && ch <= 126) text += String.fromCharCode(ch);
    }
    const trimmed = text.trim();
    if (trimmed) {
        const mmExplicit = trimmed.match(/(\d+(?:[.,]\d+)?)\s*mm\b/i);
        if (mmExplicit) {
            const val = parseFloat(mmExplicit[1].replace(',', '.'));
            if (Number.isFinite(val) && val >= 20 && val <= 200000) {
                return { mm: Math.round(val), brand: hintBrand || 'Laser ASCII' };
            }
        }
        const numMatch = trimmed.match(/(\d+(?:[.,]\d+)?)/);
        if (numMatch) {
            const rawStr = numMatch[1].replace(',', '.');
            const val = parseFloat(rawStr);
            if (Number.isFinite(val) && val > 0) {
                // Nếu có dấu thập phân hoặc <= 120 -> hiểu là mét; ngược lại coi như mm
                const hasDot = rawStr.includes('.');
                const mm = (hasDot || val <= 120) ? Math.round(val * 1000) : Math.round(val);
                if (mm >= 20 && mm <= 200000) {
                    return { mm, brand: hintBrand || 'Laser BLE' };
                }
            }
        }
    }
    return null;
}

export function isWebBluetoothSupported() {
    return typeof navigator !== 'undefined' && !!navigator.bluetooth && typeof navigator.bluetooth.requestDevice === 'function';
}

export function isIOSDevice() {
    if (typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent || '';
    return /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
}

export function getLaserEnvironmentInfo() {
    const supported = isWebBluetoothSupported();
    const ios = isIOSDevice();
    return {
        supported,
        ios,
        needsBluefy: ios && !supported,
    };
}

export function subscribeLaser(listener) {
    listeners.add(listener);
    listener({ ...state, logs: [...state.logs] });
    return () => listeners.delete(listener);
}

export function getLaserState() {
    return { ...state, logs: [...state.logs] };
}

export function getBufferedLaserReading(now = Date.now()) {
    const r = state.lastReading;
    if (!r) return null;
    if (now - r.ts > LASER_BUFFER_TTL_MS) return null;
    return r;
}

export function consumeBufferedLaserReading() {
    const r = getBufferedLaserReading();
    if (!r) return null;
    state.lastReading = null;
    emit();
    return r;
}

function recordIncomingReading(mm, brand, rawHex = '') {
    const reading = {
        id: `${Date.now()}_${Math.random()}`,
        mm: Math.round(mm),
        metersText: (mm / 1000).toFixed(3),
        brand: brand || state.brand || 'Laser',
        ts: Date.now(),
    };
    state.lastReading = reading;
    pushLog(`Nhận ${reading.mm} mm (${reading.metersText}m) · ${reading.brand}${rawHex ? ` [${rawHex}]` : ''}`);
    emit();
    return reading;
}

export function emitSimulatedLaserReading(mm) {
    const val = Math.round(Number(mm));
    if (!Number.isFinite(val) || val < 20 || val > 200000) return null;
    return recordIncomingReading(val, 'Giả lập');
}

function toHex(dv) {
    const u8 = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
    return [...u8].map(b => b.toString(16).padStart(2, '0')).join(' ');
}

function inferBrand(name = '', uuid = '') {
    const s = `${name} ${uuid}`.toLowerCase();
    if (s.includes('ee01') || s.includes('ee02') || s.includes('ee03') || s.includes('fnirsi') || s.includes('ir40') || s.includes('40mpro')) return 'fnirsi';
    if (s.includes('disto') || s.includes('leica') || s.includes('3ab10100')) return 'leica';
    if (s.includes('glm') || s.includes('bosch') || s.includes('5301')) return 'bosch';
    return 'generic';
}

function clearReconnectTimer() {
    if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
    }
}

function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
}

function enqueueGattOp(fn) {
    const next = gattWriteChain.then(fn, fn);
    gattWriteChain = next.catch(() => {});
    return next;
}

async function writeCharacteristicBytes(ch, bytes) {
    if (!ch) return false;
    return enqueueGattOp(async () => {
        if (ch.properties?.write && typeof ch.writeValueWithResponse === 'function') {
            try {
                await ch.writeValueWithResponse(bytes);
                return true;
            } catch { /* fall through to writeWithoutResponse / writeValue */ }
        }
        if (ch.properties?.writeWithoutResponse && typeof ch.writeValueWithoutResponse === 'function') {
            try {
                await ch.writeValueWithoutResponse(bytes);
                return true;
            } catch { /* fall through */ }
        }
        if (typeof ch.writeValue === 'function') {
            await ch.writeValue(bytes);
            return true;
        }
        return false;
    });
}

export async function syncBluetoothLaserHandshake() {
    if (!activeWriteChar) return false;
    try {
        await writeCharacteristicBytes(activeWriteChar, GRANWIN_ASK_INFO_CMD);
        pushLog(`Đã gửi lệnh đồng bộ [${[...GRANWIN_ASK_INFO_CMD].map(b => b.toString(16).padStart(2, '0')).join(' ')}]`);
        emit();
        return true;
    } catch (err) {
        pushLog(`Không gửi được lệnh đồng bộ: ${err?.message || err}`);
        emit();
        return false;
    }
}

function servicePriority(uuid = '') {
    const u = uuid.toLowerCase();
    if (u.includes('ee01')) return 0;
    if (u.includes('3ab10100')) return 1;
    if (u.includes('5301')) return 2;
    if (u.includes('6e400001')) return 3;
    if (u.includes('ffe0')) return 4;
    if (u.includes('fff0')) return 5;
    if (u.includes('1800') || u.includes('180a')) return 99;
    return 10;
}

async function bindGattDevice(device) {
    if (gattOpAbort) {
        try { gattOpAbort.abort(); } catch { /* ignore */ }
    }
    gattOpAbort = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const signal = gattOpAbort?.signal;

    activeWriteChar = null;
    hasReceivedDevicePacket = false;

    const server = await device.gatt.connect();
    connectedGatt = server;

    let services = [];
    try {
        services = await server.getPrimaryServices();
    } catch {
        services = [];
    }
    if (!services.length) {
        for (const uuid of LASER_OPTIONAL_SERVICES) {
            try {
                const s = await server.getPrimaryService(uuid);
                if (s) services.push(s);
            } catch { /* service not present */ }
        }
    }

    services = [...services].sort((a, b) => servicePriority(a.uuid) - servicePriority(b.uuid));

    let notifyCount = 0;
    let hasGranwin = false;

    for (const svc of services) {
        const svcUuid = (svc.uuid || '').toLowerCase();
        // Bỏ qua 1800/180a nếu đã tìm thấy kênh đo thực sự để tránh treo GATT trên chip BLE giá rẻ
        if ((svcUuid.includes('00001800') || svcUuid.includes('0000180a')) && notifyCount > 0) {
            continue;
        }
        if (svcUuid.includes('ee01')) hasGranwin = true;

        let chars = [];
        try {
            chars = await svc.getCharacteristics();
        } catch {
            continue;
        }
        const capSummary = chars.map(c => {
            const flags = [
                c.properties?.notify ? 'N' : '',
                c.properties?.indicate ? 'I' : '',
                c.properties?.write ? 'W' : '',
                c.properties?.writeWithoutResponse ? 'Wnr' : '',
            ].filter(Boolean).join('/');
            return `${(c.uuid || '').slice(4, 8)}:${flags || '?'}`;
        }).join(', ');
        pushLog(`Service ${svcUuid.slice(4, 8)}: [${capSummary}]`);

        // Ưu tiên ee02 notify trước ee03 write
        const sortedChars = [...chars].sort((a, b) => {
            const ua = (a.uuid || '').toLowerCase(), ub = (b.uuid || '').toLowerCase();
            if (ua.includes('ee02') && !ub.includes('ee02')) return -1;
            if (!ua.includes('ee02') && ub.includes('ee02')) return 1;
            return 0;
        });

        for (const ch of sortedChars) {
            const chUuid = (ch.uuid || '').toLowerCase();
            if (svcUuid.includes('ee01') && (chUuid.includes('ee03') || (!activeWriteChar && (ch.properties?.write || ch.properties?.writeWithoutResponse)))) {
                activeWriteChar = ch;
            }
            if (!ch.properties?.notify && !ch.properties?.indicate) continue;

            // Thử startNotifications tối đa 2 lần phòng GATT bận trên Android
            let subscribed = false;
            for (let attempt = 0; attempt < 2 && !subscribed; attempt++) {
                try {
                    if (attempt > 0) await sleep(180);
                    await ch.startNotifications();
                    subscribed = true;
                } catch { /* retry once */ }
            }
            if (!subscribed) continue;

            const hint = inferBrand(device.name, `${svc.uuid} ${ch.uuid}`);
            const stream = createLaserStreamParser(hint);
            const onChanged = (ev) => {
                if (device !== activeDevice) return;
                const dv = ev.target?.value;
                if (!dv) return;
                hasReceivedDevicePacket = true;
                const rawHex = toHex(dv);
                const { readings, controls, buffering } = stream(dv);
                if (buffering && !readings.length && !controls.length) return;

                if (readings.length) {
                    const now = Date.now();
                    if (rawHex === lastBleEmit.hex && now - lastBleEmit.ts < 650) return;
                    for (const reading of readings) {
                        recordIncomingReading(reading.mm, reading.brand, rawHex);
                    }
                    lastBleEmit = { hex: rawHex, mm: readings[readings.length - 1].mm, ts: now };
                }
                for (const control of controls) {
                    const info = control.records.map(r => `${r.siid}.${r.piid}=${r.val}`).join(' ');
                    pushLog(`Trạng thái ${control.brand} [${info}]`);
                    emit();
                }
                if (!buffering && !readings.length && !controls.length) {
                    pushLog(`Packet lạ [${rawHex}] (${svc.uuid.slice(4, 8)}/${chUuid.slice(4, 8)})`);
                    emit();
                }
            };
            ch.addEventListener('characteristicvaluechanged', onChanged, signal ? { signal } : undefined);
            notifyCount++;
        }
    }

    state.status = 'connected';
    state.deviceName = device.name || 'Thước Laser BLE';
    state.canSync = !!activeWriteChar;
    state.brand = hasGranwin
        ? 'FNIRSI IR40'
        : services.some(s => s.uuid.includes('3ab10100'))
            ? 'Leica DISTO'
            : services.some(s => s.uuid.includes('5301'))
                ? 'Bosch GLM'
                : (device.name || 'Laser BLE');
    state.error = notifyCount === 0
        ? 'Kết nối được BLE nhưng chưa mở được kênh Notify — thử bấm Kết nối lại hoặc Đồng bộ.'
        : '';
    pushLog(`Đã kết nối ${state.deviceName} (${notifyCount} kênh đo${activeWriteChar ? ' · có EE03' : ''})`);
    emit();

    // Gửi lệnh đồng bộ FNIRSI sau khi mở Notify + thử lại 1 lần ở 1.8s nếu thước chưa phản hồi
    if (activeWriteChar) {
        setTimeout(() => {
            if (device === activeDevice && state.status === 'connected' && activeWriteChar) {
                syncBluetoothLaserHandshake();
            }
        }, 420);
        setTimeout(() => {
            if (device === activeDevice && state.status === 'connected' && activeWriteChar && !hasReceivedDevicePacket) {
                syncBluetoothLaserHandshake();
            }
        }, 1800);
    }
    return state;
}

function scheduleAutoReconnect(device, attempt = 0) {
    clearReconnectTimer();
    if (manualDisconnect || device !== activeDevice) return;
    const delays = [800, 1800, 3500, 6000];
    if (attempt >= delays.length) {
        state.status = 'disconnected';
        state.error = 'Thước laser đã ngắt kết nối (tắt nguồn hoặc ngoài vùng). Bấm Kết nối để nối lại.';
        pushLog(`Hết lượt tự kết nối lại tới ${device.name || 'thiết bị'}`);
        emit();
        return;
    }
    state.status = 'reconnecting';
    state.error = '';
    pushLog(`Tự kết nối lại ${device.name || 'thước laser'} (lần ${attempt + 1}/${delays.length})…`);
    emit();
    reconnectTimer = setTimeout(async () => {
        if (manualDisconnect || device !== activeDevice) return;
        try {
            await bindGattDevice(device);
        } catch {
            scheduleAutoReconnect(device, attempt + 1);
        }
    }, delays[attempt]);
}

if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && activeDevice && !manualDisconnect && !activeDevice.gatt?.connected) {
            scheduleAutoReconnect(activeDevice, 0);
        }
    });
}

export async function disconnectBluetoothLaser() {
    manualDisconnect = true;
    clearReconnectTimer();
    if (gattOpAbort) {
        try { gattOpAbort.abort(); } catch { /* ignore */ }
        gattOpAbort = null;
    }
    try {
        if (connectedGatt && connectedGatt.connected) connectedGatt.disconnect();
    } catch { /* ignore */ }
    activeDevice = null;
    connectedGatt = null;
    activeWriteChar = null;
    lastBleEmit = { hex: '', mm: 0, ts: 0 };
    state.status = 'disconnected';
    state.canSync = false;
    state.error = '';
    pushLog('Đã ngắt kết nối thước laser');
    emit();
}

export async function reconnectBluetoothLaser() {
    if (!activeDevice) return connectBluetoothLaser();
    manualDisconnect = false;
    clearReconnectTimer();
    state.status = 'connecting';
    state.error = '';
    emit();
    try {
        return await bindGattDevice(activeDevice);
    } catch {
        return connectBluetoothLaser();
    }
}

export async function connectBluetoothLaser() {
    if (!isWebBluetoothSupported()) {
        const ios = isIOSDevice();
        const msg = ios
            ? 'Trình duyệt Safari trên iPhone/iPad chưa hỗ trợ Web Bluetooth. Hãy mở trang này bằng app Bluefy (App Store) để kết nối trực tiếp.'
            : 'Trình duyệt/thiết bị hiện tại không hỗ trợ Web Bluetooth (hãy dùng Chrome/Edge trên Android hoặc Windows).';
        state.error = msg;
        pushLog(msg);
        emit();
        throw new Error(msg);
    }

    manualDisconnect = false;
    clearReconnectTimer();
    state.status = 'connecting';
    state.error = '';
    activeWriteChar = null;
    state.canSync = false;
    lastBleEmit = { hex: '', mm: 0, ts: 0 };
    pushLog('Đang tìm thiết bị thước laser Bluetooth…');
    emit();

    try {
        const device = await navigator.bluetooth.requestDevice({
            acceptAllDevices: true,
            optionalServices: LASER_OPTIONAL_SERVICES,
        });
        activeDevice = device;
        device.addEventListener('gattserverdisconnected', () => {
            if (device !== activeDevice) return;
            activeWriteChar = null;
            state.canSync = false;
            if (manualDisconnect) {
                state.status = 'disconnected';
                pushLog(`Đã ngắt kết nối ${device.name || 'thiết bị'}`);
                emit();
            } else {
                pushLog(`Mất kết nối tạm thời tới ${device.name || 'thiết bị'} — đang tự nối lại…`);
                scheduleAutoReconnect(device, 0);
            }
        });

        return await bindGattDevice(device);
    } catch (err) {
        state.status = 'disconnected';
        state.error = err?.message || 'Không kết nối được thiết bị';
        pushLog(`Lỗi kết nối: ${state.error}`);
        emit();
        throw err;
    }
}
