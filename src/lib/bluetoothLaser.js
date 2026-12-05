// Kết nối Thước Laser Bluetooth (Web Bluetooth API): Leica DISTO, Bosch GLM C, Mileseey / BLE UART chung.
// Kèm bộ đệm 30 giây khi chưa mở ô nhập số và bộ giải mã packet thuần để kiểm thử.

const LEICA_SERVICE = '3ab10100-f831-4395-b29d-570977d5bf94';
const BOSCH_SERVICE = '00005301-0000-0041-5253-534f46540000';
const NORDIC_UART_SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const HM10_SERVICE = '0000ffe0-0000-1000-8000-00805f9b34fb';

export const LASER_BUFFER_TTL_MS = 30_000;

let activeDevice = null;
let connectedGatt = null;
let state = {
    status: 'disconnected', // 'disconnected' | 'connecting' | 'connected'
    deviceName: '',
    brand: '',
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

/**
 * Chuyển đổi gói byte từ thước laser BLE thành số đo (mm).
 * Hỗ trợ:
 *  - Bosch GLM C frame ([0xC0, 0x55, ...] — float32LE mét tại byte 7)
 *  - Leica DISTO / IEEE-754 float32LE 4 byte (mét: 0.05 .. 120 m)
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

    // 2. Leica DISTO / binary Float32LE (4 bytes = meters)
    if (bytes.length === 4 || (hintBrand === 'leica' && bytes.length >= 4)) {
        const meters = dv.getFloat32(0, true);
        if (Number.isFinite(meters) && meters >= 0.03 && meters <= 150) {
            return { mm: Math.round(meters * 1000), brand: hintBrand === 'leica' ? 'Leica DISTO' : 'BLE Float32' };
        }
    }

    // 3. ASCII text protocol (Mileseey / Nordic UART / BLE module)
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
    if (s.includes('disto') || s.includes('leica') || s.includes('3ab10100')) return 'leica';
    if (s.includes('glm') || s.includes('bosch') || s.includes('5301')) return 'bosch';
    return 'generic';
}

export async function disconnectBluetoothLaser() {
    try {
        if (connectedGatt && connectedGatt.connected) connectedGatt.disconnect();
    } catch { /* ignore */ }
    activeDevice = null;
    connectedGatt = null;
    state.status = 'disconnected';
    pushLog('Đã ngắt kết nối thước laser');
    emit();
}

export async function connectBluetoothLaser() {
    if (!isWebBluetoothSupported()) {
        const msg = 'Trình duyệt/thiết bị hiện tại không hỗ trợ Web Bluetooth (hãy dùng Chrome/Edge trên Android hoặc Windows).';
        state.error = msg;
        pushLog(msg);
        emit();
        throw new Error(msg);
    }

    state.status = 'connecting';
    state.error = '';
    pushLog('Đang tìm thiết bị thước laser Bluetooth…');
    emit();

    try {
        const device = await navigator.bluetooth.requestDevice({
            acceptAllDevices: true,
            optionalServices: [LEICA_SERVICE, BOSCH_SERVICE, NORDIC_UART_SERVICE, HM10_SERVICE],
        });
        activeDevice = device;
        device.addEventListener('gattserverdisconnected', () => {
            state.status = 'disconnected';
            pushLog(`Mất kết nối tới ${device.name || 'thiết bị'}`);
            emit();
        });

        const server = await device.gatt.connect();
        connectedGatt = server;
        const services = await server.getPrimaryServices();
        let notifyCount = 0;

        for (const svc of services) {
            const chars = await svc.getCharacteristics();
            for (const ch of chars) {
                if (!ch.properties.notify && !ch.properties.indicate) continue;
                try {
                    await ch.startNotifications();
                    const hint = inferBrand(device.name, svc.uuid);
                    ch.addEventListener('characteristicvaluechanged', (ev) => {
                        const dv = ev.target?.value;
                        if (!dv) return;
                        const parsed = parseLaserPacket(dv, hint);
                        if (parsed) {
                            recordIncomingReading(parsed.mm, parsed.brand, toHex(dv));
                        } else {
                            pushLog(`Packet lạ [${toHex(dv)}] (${svc.uuid.slice(0, 8)})`);
                            emit();
                        }
                    });
                    notifyCount++;
                } catch { /* skip non-subscribable char */ }
            }
        }

        state.status = 'connected';
        state.deviceName = device.name || 'Thước Laser BLE';
        state.brand = services.some(s => s.uuid.includes('3ab10100'))
            ? 'Leica DISTO'
            : services.some(s => s.uuid.includes('5301'))
                ? 'Bosch GLM'
                : (device.name || 'Laser BLE');
        pushLog(`Đã kết nối ${state.deviceName} (${notifyCount} kênh đo)`);
        emit();
        return state;
    } catch (err) {
        state.status = 'disconnected';
        state.error = err?.message || 'Không kết nối được thiết bị';
        pushLog(`Lỗi kết nối: ${state.error}`);
        emit();
        throw err;
    }
}
