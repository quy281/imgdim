// PocketBase sync client — https://db.mkg.vn
//
// Collection `survey_items`: một record cho mỗi item, kind 'project' | 'doc'.
//   data        (json)  toàn bộ object đã serialize, TRỪ ảnh
//   photo       (file)  ảnh khảo sát, tách khỏi data để sync không kéo lại base64
//   photo_hash  (text)  để biết ảnh có đổi hay không
//   updated_ms  (num)   = data.updatedAt, cho phép so sánh mà KHÔNG tải data
//   scope       'private' | 'team'   ·  team (relation)  ·  deleted (bool)  ·  rev (num)
//
// SYNC HAI PHA — đây là điểm khác cốt tử so với bản v2:
//   Pha 1 chỉ tải metadata (~250 byte/record) để tính chênh lệch.
//   Pha 2 chỉ tải/đẩy đúng record thật sự lệch.
// Bản v2 tải toàn bộ `data` mỗi lần sync, gồm ảnh base64 → 20MB/lượt với 40 ảnh.
//
// Xung đột: last-write-wins trên updated_ms, nhưng mốc thời gian lấy theo ĐỒNG HỒ SERVER
// (bù lệch qua header Date) nên máy sai giờ không ăn mất dữ liệu của máy khác.

import { hashString } from './hash.js';

function resolveBackendBase() {
    if (typeof globalThis.__MKG_PB_URL__ === 'string') {
        return globalThis.__MKG_PB_URL__.replace(/\/+$/, '');
    }
    try {
        const search = globalThis.location?.search || '';
        const qMode = search ? new URLSearchParams(search).get('backend') : null;
        if (qMode === 'cf' || qMode === 'pb') {
            localStorage.setItem('ks_backend_mode', qMode);
        }
        const saved = localStorage.getItem('ks_backend_mode');
        if (saved === 'cf') return '';
        if (saved === 'pb') return 'https://db.mkg.vn';
    } catch { /* ignore */ }
    let envUrl;
    try { envUrl = import.meta.env.VITE_BACKEND_URL; } catch { /* ignore outside Vite */ }
    if (typeof envUrl === 'string') return envUrl.replace(/\/+$/, '');
    // Mặc định dùng same-origin Cloudflare Pages Functions (/api — D1 + R2) cho mọi máy.
    return '';
}

const BASE = resolveBackendBase();
export function backendBase() { return BASE; }
export function isCloudflareBackend() { return BASE === '' || !/db\.mkg\.vn/i.test(BASE); }
export function backendLabel() { return isCloudflareBackend() ? 'Cloudflare D1 + R2' : 'db.mkg.vn'; }
const COL = 'survey_items';
const TEAMS = 'teams';
const SHARES = 'shares';
const CUSTOMER_PROFILES = 'customer_profiles';
const CUSTOMER_SUBMISSIONS = 'customer_submissions';
const SIGNUP_REQUESTS = 'signup_requests';
const EXPERIENCE_POSTS = 'experience_posts';
const FURNITURE_CATALOG = 'furniture_catalog';
// Bảng dấu xoá. Bản ghi khảo sát bị XOÁ THẬT khỏi survey_items (kèm ảnh); ở đây chỉ còn
// item_id + thời điểm. Không có dấu này thì máy đang offline lúc xoá sẽ đẩy bản cũ lên
// lại ở lần sync sau — xoá rồi tự sống lại.
const DELETIONS = 'deletions';
const TEAM_SLUG = 'mkg';

const AUTH_KEY = 'ks_auth';
const CLOCK_KEY = 'ks_clock_off';

export const SCHEMA_V = 3;
// Phạm vi mặc định khi dự án chưa có trường scope (dữ liệu tạo trước khi có lớp user).
// 'team' → dữ liệu cũ tự vào team MKG, không phải chuyển tay từng dự án.
export const SCOPE_DEFAULT = 'team';
const META_FIELDS = 'id,item_id,kind,project_id,name,owner,owner_name,scope,team,updated_ms,deleted,rev,schema_v,photo,photo_hash';

// ===== Auth =====
export function getAuth() {
    try { return JSON.parse(localStorage.getItem(AUTH_KEY)); } catch { return null; }
}

export function isLoggedIn() { return !!getAuth()?.token; }
export function me() { return getAuth()?.model || null; }
export function myId() { return getAuth()?.model?.id || null; }
export function isSuperuser() { return !!getAuth()?.superuser; }
export function isCustomer() { return !isSuperuser() && getAuth()?.role === 'customer'; }
export function customerProfile() { return getAuth()?.customerProfile || null; }
export function customerTeamId() { return customerProfile()?.team || null; }
export function myName() {
    const m = me();
    return m?.name || m?.username || m?.email || '';
}

// ===== Danh tính ghi dữ liệu (khác với danh tính đăng nhập, cho tài khoản superuser) =====
// `owner` trên survey_items là relation → collection `users`. Superuser xác thực qua bảng
// riêng `_superusers` — id của nó KHÔNG tồn tại trong `users`, nên nếu dùng thẳng myId()
// làm owner, PocketBase từ chối record vì "giá trị quan hệ không tồn tại" và sync coi như
// chết. resolveIdentity() tự tìm-hoặc-tạo một record `users` cùng email để làm danh tính
// ghi dữ liệu; ownerId()/ownerName() LUÔN dùng khi ghi lên cloud, còn myId()/myName() chỉ
// để hiển thị "ai đang đăng nhập trên máy này".
export function ownerId() { return getAuth()?.identityId || myId(); }
export function ownerName() { return getAuth()?.identityName || myName(); }
/** Tất cả team mà danh tính hiện tại thuộc về (superuser: toàn bộ team, vì bỏ qua rule). */
export function myTeams() { return getAuth()?.teams || (getAuth()?.team ? [getAuth().team] : []); }
/** Team "chính" — dùng làm mặc định khi dự án đổi sang phạm vi team mà chưa chọn team cụ thể. */
const DEFAULT_TEAM_KEY = 'ks_default_team';

/** Đội mặc định do người dùng CHỌN — rỗng nghĩa là để app suy. */
export function defaultTeamId() { return localStorage.getItem(DEFAULT_TEAM_KEY) || ''; }
export function setDefaultTeamId(id) {
    if (id) localStorage.setItem(DEFAULT_TEAM_KEY, id);
    else localStorage.removeItem(DEFAULT_TEAM_KEY);
}

export function myTeam() {
    const teams = myTeams();
    if (!teams.length) return null;
    // Lựa chọn của người dùng thắng mọi suy đoán. Founder và quản trị nay ở TẤT CẢ đội,
    // nên không có cách nào đoán đúng dự án mới thuộc đội nào — đoán sai là dự án rơi vào
    // đội khác và người cần xem thì không thấy.
    const picked = teams.find(t => t.id === defaultTeamId());
    if (picked) return picked;
    // Chưa chọn: ưu tiên đội mình thật sự là thành viên, rồi tới đội gốc. Superuser thấy
    // MỌI đội kể cả đội họ không ở trong, lấy bừa đội đầu danh sách là gán nhầm.
    const mine = teams.filter(t => t.mine);
    const pool = mine.length ? mine : teams;
    return pool.find(t => t.slug === TEAM_SLUG) || pool[0];
}

function saveAuth(patch) {
    const cur = getAuth() || {};
    localStorage.setItem(AUTH_KEY, JSON.stringify({ ...cur, ...patch }));
}

export function logout() { localStorage.removeItem(AUTH_KEY); }

// ===== Đồng hồ =====
// Header `Date` của server có độ phân giải giây — đủ tốt cho last-write-wins, và loại
// hẳn trường hợp máy lệch giờ vài phút/vài ngày làm bản cũ thắng bản mới.
let clockOffset = (typeof localStorage?.getItem === 'function' ? Number(localStorage.getItem(CLOCK_KEY)) : 0) || 0;

function syncClock(res) {
    const d = res.headers.get('date');
    if (!d) return;
    const serverMs = Date.parse(d);
    if (!Number.isFinite(serverMs)) return;
    const off = serverMs - Date.now();
    // Bỏ qua lệch dưới 2s (nhiễu do độ phân giải giây + latency).
    if (Math.abs(off - clockOffset) > 2000) {
        clockOffset = off;
        localStorage.setItem(CLOCK_KEY, String(off));
    }
}

/** Mốc thời gian đã bù lệch — LUÔN dùng hàm này khi stamp updatedAt. */
export function now() { return Date.now() + clockOffset; }
export function clockSkew() { return clockOffset; }

// ===== Tầng HTTP =====
export class PbError extends Error {
    constructor(msg, status) { super(msg); this.status = status; }
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const isTransient = (err) => !err.status || err.status === 429 || err.status >= 500;

async function api(path, opts = {}, tries = 3) {
    let lastErr;
    for (let attempt = 0; attempt < tries; attempt++) {
        if (attempt > 0) await sleep(400 * 2 ** (attempt - 1));
        try {
            return await once(path, opts);
        } catch (err) {
            lastErr = err;
            if (!isTransient(err)) throw err;
        }
    }
    throw lastErr;
}

async function once(path, opts) {
    const auth = getAuth();
    const headers = { ...(opts.headers || {}) };
    const isForm = opts.body instanceof FormData;
    if (!isForm && opts.body) headers['Content-Type'] = 'application/json';
    if (auth?.token) headers.Authorization = auth.token;

    let res;
    try {
        res = await fetch(`${BASE}/api/${path}`, { ...opts, headers });
    } catch (err) {
        throw new PbError(navigator.onLine === false ? 'Không có mạng' : `Không kết nối được server (${err.message})`, 0);
    }
    syncClock(res);

    // CHỈ 401 mới là hết phiên. 403 là "không đủ quyền cho record này" — đăng xuất vì
    // 403 sẽ đá người dùng ra khỏi app chỉ vì một record lỗi.
    if (res.status === 401) {
        logout();
        throw new PbError('Phiên đăng nhập hết hạn — vui lòng đăng nhập lại', 401);
    }
    if (!res.ok) {
        let msg = res.statusText;
        try {
            const j = await res.json();
            msg = j.message || msg;
            // PocketBase trả lỗi validate theo từng field trong j.data (vd: "owner: giá trị
            // quan hệ không tồn tại", "password: độ dài phải từ 8 ký tự"). Không lộ ra thì
            // toast chỉ hiện "Failed to create record." — không ai đoán được vì sao.
            if (j.data && typeof j.data === 'object') {
                const details = Object.entries(j.data)
                    .map(([field, e]) => e?.message ? `${field}: ${e.message}` : null)
                    .filter(Boolean);
                if (details.length) msg = `${msg} (${details.join('; ')})`;
            }
        } catch { /* giữ statusText */ }
        throw new PbError(msg, res.status);
    }
    if (res.status === 204) return null;
    return res.json();
}

/** Escape giá trị nhét vào filter của PocketBase. */
const esc = (v) => String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const q = (filter) => `filter=${encodeURIComponent(filter)}`;

// Mật khẩu ngẫu nhiên cho record `users` tự tạo (superuser đăng nhập qua _superusers,
// không ai cần biết mật khẩu này) và cho addTeamMember() khi admin không tự đặt mật khẩu.
function randomPassword(len = 16) {
    const bytes = new Uint8Array(len);
    if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
    else for (let i = 0; i < len; i++) bytes[i] = Math.floor(Math.random() * 256);
    return [...bytes].map(b => b.toString(36).padStart(2, '0')).join('').slice(0, len);
}
/** PocketBase mặc định từ chối mật khẩu ngắn hơn — không tự ý hạ ràng buộc này. */
export const PASSWORD_MIN = 8;

// ===== PIN =====
// Người đi khảo sát bấm 4 số, không gõ mật khẩu. Nhưng PocketBase từ chối mật khẩu
// dưới 8 ký tự, nên PIN được NỞ ra thành mật khẩu thật một cách xác định.
//
// Nói thẳng: đây KHÔNG phải một lớp bảo mật. PIN 4 số vẫn là 10^4 tổ hợp và công
// thức nở nằm trong JS tải về máy khách. Nó chỉ để thoả ràng buộc độ dài, và để sau
// này đổi độ dài PIN không phải đổi cơ chế. Chỗ bảo vệ thật là: mỗi người tự đổi PIN
// sau khi nhận tài khoản, và phiên hết hạn sau 30 ngày.
export const PIN_MIN = 4;
export const PIN_MAX = 8;
const PIN_RE = /^\d{4,8}$/;

export const isPin = (s) => PIN_RE.test(String(s || '').trim());

export function pinToPassword(pin) {
    const s = String(pin ?? '').trim();
    if (!PIN_RE.test(s)) throw new PbError(`PIN phải là ${PIN_MIN}–${PIN_MAX} chữ số`, 400);
    return `mkgks-${s}-v1`;
}

// ===== Thời hạn phiên =====
// 30 ngày kể từ lần ĐĂNG NHẬP, không phải từ lần gia hạn token — gia hạn mà dịch mốc
// thì phiên sống vĩnh viễn và con số 30 ngày thành vô nghĩa.
export const SESSION_DAYS = 30;
const SESSION_MS = SESSION_DAYS * 86400_000;

/** Quản trị không hết hạn (họ cần vào bất cứ lúc nào để cấp tài khoản). */
const sessionExempt = (a) => !!a?.superuser || a?.role === 'admin';

/** Mốc hết hạn, hoặc null nếu phiên này không hết hạn. */
export function sessionExpiresAt() {
    const a = getAuth();
    if (!a?.token || !a.loginAt || sessionExempt(a)) return null;
    return a.loginAt + SESSION_MS;
}

export function sessionExpired() {
    const at = sessionExpiresAt();
    return at != null && Date.now() > at;
}

/** Số ngày còn lại, null nếu không hết hạn. Để UI nhắc trước khi người dùng ra công trường. */
export function sessionDaysLeft() {
    const at = sessionExpiresAt();
    return at == null ? null : Math.max(0, Math.ceil((at - Date.now()) / 86400_000));
}

export function myRole() { return getAuth()?.role || ''; }
/** Quản trị ứng dụng: cấp tài khoản, gán team. KHÔNG phải superuser (không sửa được schema). */
export function isAdmin() { return isSuperuser() || myRole() === 'admin'; }

/**
 * Tìm-hoặc-tạo record `users` cùng email — danh tính để GHI dữ liệu (owner, team.members)
 * khi phiên đăng nhập thực tế là superuser (bảng `_superusers`, không thuộc `users`).
 */
async function resolveIdentity(email) {
    const found = await api(`collections/users/records?perPage=1&${q(`email='${esc(email)}'`)}`);
    if (found.items?.length) return found.items[0];
    const password = randomPassword();
    const local = (email.split('@')[0] || 'user').replace(/[^a-zA-Z0-9_]/g, '') || 'user';
    return api('collections/users/records', {
        method: 'POST',
        body: JSON.stringify({
            email, password, passwordConfirm: password,
            username: `${local}${Math.random().toString(36).slice(2, 6)}`,
            emailVisibility: true, verified: true,
        }),
    });
}

async function ensureTeamMembership(teamId, identityId) {
    if (!teamId || !identityId) return;
    try {
        const rec = await api(`collections/${TEAMS}/records/${teamId}`);
        if (!(rec.members || []).includes(identityId)) {
            await api(`collections/${TEAMS}/records/${teamId}`, {
                method: 'PATCH',
                body: JSON.stringify({ members: [...(rec.members || []), identityId] }),
            });
        }
    } catch (err) { console.warn('ensureTeamMembership:', err.message); }
}

/**
 * Nạp danh tính-ghi-dữ-liệu (nếu superuser) + toàn bộ team. Không throw — mọi lỗi ở đây
 * chỉ làm app chạy chế độ hạn chế hơn (riêng tư / chưa sync được), không chặn đăng nhập.
 */
async function resolveIdentityAndTeams(email, superuser) {
    if (superuser && !getAuth()?.identityId) {
        try {
            const identity = await resolveIdentity(email);
            saveAuth({ identityId: identity.id, identityName: identity.name || identity.username || identity.email });
        } catch (err) { console.warn('resolveIdentity:', err.message); }
    }
    let teams = myTeams();
    try {
        const res = await api(`collections/${TEAMS}/records?perPage=200&sort=name`);
        // `mine` là thứ myTeam() dựa vào để không gán dự án vào team mình không ở trong.
        const uid = getAuth()?.identityId || getAuth()?.model?.id || null;
        teams = (res.items || []).map(t => ({
            id: t.id, name: t.name, slug: t.slug,
            mine: !!uid && (t.members || []).includes(uid),
        }));
        saveAuth({ teams });
        saveAuth({ team: myTeam() });   // sau khi teams đã lưu, myTeam() mới chọn đúng
    } catch { /* chưa dựng collection teams, hoặc lỗi mạng — giữ cache cũ */ }
    const identityId = getAuth()?.identityId;
    if (superuser && identityId) {
        const primary = teams.find(t => t.slug === TEAM_SLUG) || teams[0];
        if (primary) await ensureTeamMembership(primary.id, identityId);
    }
    return teams;
}

/** Nạp tuyến nhận dữ liệu của khách. Khách KHÔNG là thành viên team và không thể đọc
 * dữ liệu nội bộ; profile chỉ cho biết submission của họ phải gửi tới team nào. */
export async function refreshCustomerProfile() {
    if (!isLoggedIn() || !isCustomer()) return null;
    const res = await api(`collections/${CUSTOMER_PROFILES}/records?perPage=1&${q(`user='${esc(myId())}'`)}`);
    const profile = res.items?.[0] || null;
    saveAuth({ customerProfile: profile });
    return profile;
}

async function authUsers(identity, password) {
    return api('collections/users/auth-with-password', {
        method: 'POST',
        body: JSON.stringify({ identity, password }),
    }, 1);
}

async function authSuperuser(identity, password) {
    return api('collections/_superusers/auth-with-password', {
        method: 'POST',
        body: JSON.stringify({ identity, password }),
    }, 1);
}

async function finishLogin(data, superuser) {
    saveAuth({
        token: data.token, model: data.record, superuser,
        role: superuser ? '' : (data.record.role || ''),
        loginAt: Date.now(),
        team: null, teams: [], identityId: null, identityName: null,
    });
    if (!superuser && data.record.role === 'customer') {
        try { await refreshCustomerProfile(); }
        catch (err) { console.warn('customer profile:', err.message); }
    } else {
        await resolveIdentityAndTeams(data.record.email, superuser);
    }
    return data.record;
}

export async function login(identity, password, opts = {}) {
    // Bảng `users` cho đăng nhập bằng email HOẶC username (identityFields của server).
    let data, superuser = false;
    if (opts.preferSuperuser) {
        try {
            data = await authSuperuser(identity, password);
            superuser = true;
            return finishLogin(data, superuser);
        } catch (err) {
            if (err.status !== 400) throw err;
        }
    }
    try {
        data = await authUsers(identity, password);
    } catch (err) {
        if (err.status !== 400) throw err;
        // Rơi về `_superusers` để Founder vẫn vào được khi chưa có record trong `users`.
        try {
            data = await authSuperuser(identity, password);
            superuser = true;
        } catch {
            throw new PbError('Sai tài khoản hoặc mật khẩu', 400);
        }
    }
    return finishLogin(data, superuser);
}

/**
 * Đăng nhập bằng tên ngắn (username) hoặc email, với PIN hoặc mật khẩu thật.
 * Toàn số 4–8 ký tự thì thử PIN trước rồi mới rơi về mật khẩu thô — nhờ vậy Founder
 * vẫn vào được bằng mật khẩu superuser cũ mà không cần hai ô nhập khác nhau.
 */
export async function loginSmart(identity, secret) {
    const s = String(secret ?? '');
    if (isPin(s)) {
        try {
            return await login(identity, pinToPassword(s));
        } catch (err) {
            if (err.status !== 400) throw err;   // lỗi mạng/server thì đừng thử lại vô ích
        }
    }
    try {
        return await login(identity, s, {
            // Khi Founder có cả record trong `users` cùng email, users-auth có thể thắng
            // trước và app tưởng đó là nhân viên thường, làm mất nút Dựng backend. Với
            // email + mật khẩu dài, ưu tiên thử bảng `_superusers`; PIN vẫn đi users trước.
            preferSuperuser: String(identity || '').includes('@'),
        });
    } catch (err) {
        if (err.status !== 400) throw err;
        const hint = await emptyBackendHint();
        throw hint ? new PbError(hint, 400) : err;
    }
}

/**
 * PocketBase cố tình trả cùng một lỗi "Failed to authenticate" cho cả sai mật khẩu lẫn
 * tài khoản không tồn tại (chống dò tên tài khoản). Hệ quả: khi backend chưa cấp tài
 * khoản nào, người dùng thấy "Sai tài khoản hoặc mật khẩu" và cứ thử lại PIN hàng chục
 * lần — trong khi việc cần làm hoàn toàn khác. Chỉ chạy SAU khi đã thất bại nên luồng
 * đăng nhập bình thường không tốn thêm request nào.
 */
async function emptyBackendHint() {
    try {
        const res = await api('collections/users/records?perPage=1&fields=id', {}, 1);
        if (Array.isArray(res?.items) && (res.totalItems || 0) === 0) {
            return 'Hệ thống chưa có tài khoản nào. Đăng nhập bằng tài khoản superuser của '
                + 'PocketBase, rồi vào Cài đặt → Quản lý team & người dùng → Dựng ngay → '
                + 'Cấp sẵn tổ khảo sát.';
        }
    } catch {
        // Đọc bị chặn = backend đã dựng xong và rule đang chạy → không kết luận gì thêm.
    }
    return null;
}

/**
 * Tự đổi PIN. PocketBase thu hồi mọi token khi mật khẩu đổi, nên phải đăng nhập lại
 * ngay trong cùng một lượt — không thì phiên chết giữa lúc đang đo ngoài công trường.
 */
export async function changePin(oldPin, newPin) {
    if (!isLoggedIn()) throw new PbError('Chưa đăng nhập', 401);
    if (isSuperuser()) {
        throw new PbError('Tài khoản superuser đổi mật khẩu trong PocketBase Admin, không đổi ở đây', 400);
    }
    if (String(oldPin) === String(newPin)) throw new PbError('PIN mới phải khác PIN cũ', 400);
    const newPass = pinToPassword(newPin);
    const id = myId();
    if (!id) throw new PbError('Không xác định được tài khoản đang đăng nhập', 400);
    await api(`collections/users/records/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
            oldPassword: pinToPassword(oldPin),
            password: newPass,
            passwordConfirm: newPass,
        }),
    }, 1);
    const ident = me()?.username || me()?.email;
    await login(ident, newPass);
}

/**
 * Kiểm tra token còn sống thật hay không, và gia hạn.
 *
 * BẮT BUỘC phải có: PocketBase KHÔNG trả 401 khi token sai ở endpoint đọc — nó coi như
 * khách và trả 200 với danh sách rỗng. Nếu chỉ tin localStorage thì token hết hạn sẽ làm
 * app báo "đồng bộ xong, 0 thay đổi" trong khi thực tế đang là khách: máy mới thấy trống
 * trơn, máy cũ push nào cũng lỗi. Chỉ `auth-refresh` mới trả 401 rõ ràng.
 * Trả về true nếu phiên còn dùng được, false nếu đã bị đăng xuất.
 */
let sessionCheckedAt = 0;
let verifiedToken = null;
export async function ensureSession(force) {
    if (!isLoggedIn()) return false;
    // Kiểm hạn TRƯỚC cả throttle: hết 30 ngày thì phải đá ra ngay, không đợi lượt kiểm sau.
    if (sessionExpired()) {
        logout();
        return false;
    }
    const token = getAuth().token;
    // Throttle theo CẢ thời gian và token: token đổi (đăng nhập lại, hoặc bản lưu bị
    // thay từ tab khác) thì phải xác thực lại ngay, không ăn theo lần kiểm trước.
    if (!force && verifiedToken === token && Date.now() - sessionCheckedAt < 10 * 60_000) return true;
    // Phiên superuser phải refresh ở đúng bảng của nó, không thì bị 401 và đá ra ngay khi boot.
    const col = isSuperuser() ? '_superusers' : 'users';
    try {
        const res = await api(`collections/${col}/auth-refresh`, { method: 'POST' }, 2);
        if (!res?.token || !res?.record) {
            // Phản hồi 200 nhưng sai hình dạng mong đợi — KHÔNG được ghi đè token tốt đang
            // có bằng `undefined`: saveAuth merge xong, JSON.stringify âm thầm xóa mất key
            // đó khỏi bản lưu, và người dùng bị đăng xuất ngầm mà không có lỗi nào cả.
            console.warn('ensureSession: phản hồi auth-refresh bất thường', res);
            return true; // coi như lỗi mạng — giữ phiên cũ, thử lại lần sau
        }
        // Cập nhật cả `role` — Founder cấp quyền quản trị cho ai đó thì máy họ nhận được
        // ở lượt gia hạn kế tiếp, không phải đăng xuất/đăng nhập lại. `loginAt` giữ nguyên:
        // gia hạn token KHÔNG được dịch mốc 30 ngày (xem sessionExpiresAt).
        saveAuth({
            token: res.token, model: res.record, superuser: isSuperuser(),
            role: isSuperuser() ? '' : (res.record.role || ''),
        });
        sessionCheckedAt = Date.now();
        verifiedToken = res.token;
        return true;
    } catch (err) {
        if (err.status === 401) return false; // api() đã logout
        return true; // lỗi mạng — đừng đá người dùng ra, thử lại lần sau
    }
}

/** Nạp lại danh sách team (dùng khi Founder mới thêm mình vào team, hoặc mới tạo team mới). */
export async function refreshTeam() {
    if (!isLoggedIn()) return null;
    const teams = await resolveIdentityAndTeams(me()?.email, isSuperuser());
    return teams[0] || null;
}

// ===== Ảnh: tách khỏi data JSON =====
export function photoHashOf(doc) {
    if (doc?.type !== 'photo') return '';
    return doc.photoHash || (doc.img ? hashString(doc.img) : '');
}

function dataUrlToBlob(dataUrl) {
    const [head, b64] = dataUrl.split(',');
    const mime = head.match(/data:([^;]+)/)?.[1] || 'image/jpeg';
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
}

const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = reject;
    fr.readAsDataURL(blob);
});

// File field đặt protected:true → phải có token mới đọc được. Token sống ~2 phút.
let fileToken = { value: null, at: 0 };
async function getFileToken() {
    if (fileToken.value && Date.now() - fileToken.at < 90_000) return fileToken.value;
    const res = await api('files/token', { method: 'POST' });
    fileToken = { value: res.token, at: Date.now() };
    return res.token;
}

async function downloadPhoto(recordId, filename) {
    const token = await getFileToken().catch(() => null);
    const url = `${BASE}/api/files/${COL}/${recordId}/${encodeURIComponent(filename)}${token ? `?token=${token}` : ''}`;
    const res = await fetch(url);
    if (!res.ok) throw new PbError(`Không tải được ảnh (${res.status})`, res.status);
    return blobToDataUrl(await res.blob());
}

// ===== Pha 1: chỉ metadata =====
async function fetchMeta() {
    const items = [];
    let legacy = false;
    for (let page = 1; ; page++) {
        const res = await api(`collections/${COL}/records?page=${page}&perPage=500&sort=-updated&fields=${META_FIELDS}`);
        const batch = res.items || [];
        // Backend cũ vẫn cho đọc dữ liệu; chỉ chặn ghi khi thiếu schema.
        if (page === 1 && batch.length && !('updated_ms' in batch[0])) { legacy = true; break; }
        items.push(...batch);
        if (page >= (res.totalPages || 1)) break;
    }
    if (!legacy) return { items, legacy: false };

    const full = [];
    for (let page = 1; ; page++) {
        const res = await api(`collections/${COL}/records?page=${page}&perPage=200&sort=-updated`);
        full.push(...(res.items || []));
        if (page >= (res.totalPages || 1)) break;
    }
    return {
        legacy: true,
        items: full.map(r => ({
            ...r,
            updated_ms: Number(r.updated_ms) || Number(r.data?.updatedAt) || 0,
            deleted: !!r.deleted || !!r.data?._deleted,
            schema_v: r.schema_v || 2,
            _data: r.data,
        })),
    };
}

const keyOf = (owner, itemId) => `${owner || ''}/${itemId}`;

function projectFromMeta(rec) {
    const id = String(rec.item_id || rec.project_id || '');
    const at = Number(rec.updated_ms || 0) || now();
    return {
        id,
        name: rec.name || (id ? `Dự án khôi phục ${id}` : 'Dự án khôi phục'),
        scope: rec.scope || SCOPE_DEFAULT,
        teamId: rec.team || null,
        ownerId: rec.owner || null,
        ownerName: rec.owner_name || '',
        createdAt: at,
        updatedAt: at,
        // Báo App đánh dấu pending để lượt sync sau ghi lại payload `data` đầy đủ.
        recoveredFromCloud: true,
    };
}

// ===== Dấu xoá =====
// Bảng riêng, mỗi dòng ~60 byte. Tách khỏi survey_items để bản ghi khảo sát được xoá THẬT
// (kèm ảnh) mà lệnh xoá vẫn lan tới máy đang offline. Backend chưa có bảng này thì mọi hàm
// dưới đây im lặng bỏ qua — sync vẫn chạy, chỉ là chưa lan được lệnh xoá.
async function fetchDeletions() {
    const out = new Map();
    try {
        for (let page = 1; ; page++) {
            const res = await api(`collections/${DELETIONS}/records?page=${page}&perPage=500&fields=id,item_id,kind,at`);
            for (const r of res.items || []) out.set(r.item_id, { id: r.id, item_id: r.item_id, kind: r.kind, at: Number(r.at) || 0 });
            if (page >= (res.totalPages || 1)) break;
        }
    } catch (err) {
        if (err.status !== 404) console.warn('fetchDeletions:', err.message);
    }
    return out;
}

async function putDeletion(itemId, kind, at, by) {
    const body = { item_id: String(itemId), kind: kind || 'doc', at: Number(at) || 0, by: by || '' };
    try {
        await api(`collections/${DELETIONS}/records`, { method: 'POST', body: JSON.stringify(body) });
    } catch (err) {
        // Unique index trên item_id → 400 nghĩa là máy khác vừa ghi dấu. Đó là kết quả
        // mong muốn, không phải lỗi.
        if (err.status !== 400) throw err;
    }
}

async function recordsForItemIds(itemIds) {
    const ids = [...new Set((itemIds || []).map(String).filter(Boolean))];
    if (!ids.length) return [];
    const out = [];
    for (let i = 0; i < ids.length; i += 20) {
        const filters = ids.slice(i, i + 20).map(id => `item_id='${esc(id)}'`).join(' || ');
        for (let page = 1; ; page++) {
            const res = await api(`collections/${COL}/records?page=${page}&perPage=500&${q(filters)}&fields=id,item_id,kind,project_id,owner,updated_ms`);
            out.push(...(res.items || []));
            if (page >= (res.totalPages || 1)) break;
        }
    }
    return out;
}

async function recordsForProjects(projectIds) {
    const ids = [...new Set((projectIds || []).map(String).filter(Boolean))];
    if (!ids.length) return [];
    const out = [];
    for (let i = 0; i < ids.length; i += 20) {
        const filters = ids.slice(i, i + 20).map(id => `project_id='${esc(id)}'`).join(' || ');
        for (let page = 1; ; page++) {
            const res = await api(`collections/${COL}/records?page=${page}&perPage=500&${q(filters)}&fields=id,item_id,kind,project_id,owner,updated_ms`);
            out.push(...(res.items || []));
            if (page >= (res.totalPages || 1)) break;
        }
    }
    return out;
}

export async function purgeRemoteItems(items, onProgress) {
    if (!isLoggedIn()) throw new PbError('Chưa đăng nhập', 401);
    if (navigator.onLine === false) throw new PbError('Không có mạng', 0);
    if (!(await ensureSession())) throw new PbError('Phiên đăng nhập hết hạn — vui lòng đăng nhập lại', 401);
    if (isCustomer()) throw new PbError('Tài khoản khách không có quyền xoá dữ liệu nội bộ', 403);

    const requested = (items || []).map(x => ({
        itemId: String(x.itemId || x.item_id || x.id || '').trim(),
        kind: x.kind || 'project',
    })).filter(x => x.itemId);
    if (!requested.length) return { deleted: 0 };

    const projectIds = requested.filter(x => x.kind === 'project').map(x => x.itemId);
    const directIds = requested.map(x => x.itemId);
    const [direct, children] = await Promise.all([
        recordsForItemIds(directIds),
        recordsForProjects(projectIds),
    ]);
    const byRecord = new Map();
    for (const r of [...direct, ...children]) byRecord.set(r.id, r);
    const records = [...byRecord.values()];
    const nowMs = now();
    let deleted = 0;
    let done = 0;
    await mapLimit(records, SYNC_LIMIT, async (rec) => {
        onProgress?.(`Đang xoá cloud ${++done}/${records.length}...`);
        await putDeletion(rec.item_id, rec.kind || 'doc', Math.max(nowMs, Number(rec.updated_ms) || 0), ownerName());
        await api(`collections/${COL}/records/${rec.id}`, { method: 'DELETE' });
        deleted++;
    });
    return { deleted };
}

/**
 * Chạy song song có giới hạn.
 *
 * Sync trước đây gọi từng request MỘT, nối đuôi nhau: 100 doc × ~0.4s = gần một phút
 * chỉ để chờ mạng, trong khi băng thông nằm không. Nó còn làm mọi màn hình khác (xem
 * team, kiểm tra đồng bộ) phải xếp hàng phía sau nên cảm giác là "app treo".
 *
 * Giới hạn 6 vì trình duyệt cũng chỉ mở khoảng 6 kết nối cho mỗi host — đặt cao hơn
 * không nhanh thêm, chỉ dồn thêm việc vào hàng đợi. `fn` phải TỰ bắt lỗi của nó; ném
 * ra ngoài sẽ làm các worker còn lại chạy mồ côi.
 */
const SYNC_LIMIT = 6;

export async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    const worker = async () => {
        for (;;) {
            const i = next++;
            if (i >= items.length) return;
            out[i] = await fn(items[i], i);
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return out;
}

/** Trả về danh sách metadata để UI so sánh local ↔ cloud (rẻ, không tải data). */
export async function fetchRemoteStatus() {
    if (!isLoggedIn()) return { items: [], account: null, team: null };
    const { items, legacy } = await fetchMeta();
    return {
        account: me()?.email || me()?.username || '(unknown)',
        team: myTeam(),
        legacy,
        totalRemote: items.length,
        myTeamId: myTeam()?.id || null,
        items: items.map(r => ({
            item_id: r.item_id,
            kind: r.kind,
            project_id: r.project_id,
            name: r.name,
            owner: r.owner,
            ownerName: r.owner_name || '',
            scope: r.scope || SCOPE_DEFAULT,
            // Giá trị THÔ, chưa áp mặc định. `scope` ở trên đã bị mặc định hoá thành
            // 'team' nên nhìn vào nó thì record hỏng vẫn có vẻ đúng — đúng cái bẫy làm
            // dự án hiện "Team MKG" trên máy chủ sở hữu mà đồng nghiệp không đọc được.
            rawScope: r.scope || '',
            team: r.team || '',
            deleted: !!r.deleted,
            updatedAt: r.updated_ms || 0,
        })),
    };
}

// ===== Push =====
function buildPayload({ kind, item, scope, teamId, legacy }) {
    const isPhoto = kind === 'doc' && item.type === 'photo';
    const base = {
        owner: ownerId(),
        item_id: String(item.id),
        kind,
        project_id: String(item.projectId || item.id),
        name: item.name || '',
    };

    // Guard cũ cho payload v2. fullSync hiện fail-closed trước khi ghi legacy, nhưng giữ
    // nhánh này để các công cụ đọc/so sánh schema cũ không vô tình bóc mất ảnh.
    if (legacy) {
        return { fields: { ...base, data: item }, photoDataUrl: null, legacy: true };
    }

    const data = isPhoto ? { ...item } : item;
    if (isPhoto) delete data.img;
    return {
        fields: {
            ...base,
            owner_name: ownerName(),
            scope: scope || SCOPE_DEFAULT,
            team: scope === 'team' ? (teamId || '') : '',
            updated_ms: Number(item.updatedAt) || 0,
            deleted: false,
            schema_v: SCHEMA_V,
            photo_hash: isPhoto ? photoHashOf(item) : '',
            data,
        },
        photoDataUrl: isPhoto ? item.img : null,
    };
}

async function writeRecord(recId, fields, photoDataUrl, rev, legacy) {
    // Chế độ tương thích: không gửi `rev` vì cột đó chưa có trên backend.
    const body = legacy ? { ...fields } : { ...fields, rev: (rev || 0) + 1 };
    const path = recId ? `collections/${COL}/records/${recId}` : `collections/${COL}/records`;
    const method = recId ? 'PATCH' : 'POST';

    if (!photoDataUrl) {
        return api(path, { method, body: JSON.stringify(body) });
    }
    const form = new FormData();
    for (const [k, v] of Object.entries(body)) {
        form.append(k, typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v ?? ''));
    }
    form.append('photo', dataUrlToBlob(photoDataUrl), `${fields.item_id}.jpg`);
    return api(path, { method, body: form });
}

/**
 * Sync hai chiều đầy đủ.
 *
 * local = {
 *   projects: [],            // mảng project meta (có .scope, .ownerId)
 *   docs: [],                // toàn bộ doc
 *   tombstones: [],          // [{ item_id, kind, deletedAt }]
 *   scopeDirty: [projectId], // dự án vừa đổi phạm vi → buộc đẩy lại cả doc
 *   recoverRemote: true,     // thao tác thủ công: ưu tiên kéo bản cloud đang nhìn thấy
 * }
 */
export async function fullSync(local, onProgress) {
    if (!isLoggedIn()) throw new PbError('Chưa đăng nhập', 401);
    if (navigator.onLine === false) throw new PbError('Không có mạng', 0);
    if (!(await ensureSession())) throw new PbError('Phiên đăng nhập hết hạn — vui lòng đăng nhập lại', 401);
    const p = (m) => onProgress?.(m);
    p('Đang so sánh với cloud...');
    const { items: remote, legacy } = await fetchMeta();
    // Máy chủ cũ: cho tải bản cloud mà API cho phép đọc, nhưng không ghi/xoá gì.
    // Nâng schema không còn là điều kiện để xem dữ liệu trên thiết bị mới.
    const readOnly = legacy;

    // Superuser cần một danh tính trong bảng `users` để ghi được owner (xem resolveIdentity).
    // login()/refreshTeam() đã thử việc này; nếu lần đó lỗi mạng thì thử lại một lần ở đây
    // thay vì chặn cứng — chỉ báo lỗi khi vẫn không có sau khi thử lại.
    if (!readOnly && isSuperuser() && !getAuth()?.identityId) {
        await resolveIdentityAndTeams(me()?.email, true).catch(() => {});
        if (!getAuth()?.identityId) {
            throw new PbError('Không tạo được tài khoản đồng bộ cho quản trị viên trong bảng `users`. '
                + 'Kiểm tra kết nối mạng rồi thử đồng bộ lại.', 500);
        }
    }

    const uid = ownerId();
    const remoteByKey = new Map();
    const remoteByItem = new Map();
    for (const r of remote) {
        remoteByKey.set(keyOf(r.owner, r.item_id), r);
        if (!remoteByItem.has(r.item_id)) remoteByItem.set(r.item_id, []);
        remoteByItem.get(r.item_id).push(r);
    }

    // Chưa biết team thì nạp lại NGAY, trước khi tính payload. Đây là cái bẫy đã làm
    // đồng nghiệp không thấy dữ liệu: máy đăng nhập lúc collection `teams` chưa tồn tại
    // sẽ đẩy mọi dự án lên với team rỗng, rule đọc theo team không khớp, và không có
    // lỗi nào hiện ra vì bản thân việc đẩy vẫn thành công.
    if (!readOnly && !myTeam()) await refreshTeam().catch(() => {});
    const defaultTeamId = myTeam()?.id || null;
    // Vẫn không có team sau khi nạp lại → những dự án này lên cloud nhưng KHÔNG ai
    // ngoài chủ sở hữu đọc được. Phải báo, không được im lặng.
    const orphanTeam = readOnly || defaultTeamId ? [] : local.projects
        .filter(pr => (pr.scope || SCOPE_DEFAULT) === 'team' && !pr.teamId)
        .map(pr => pr.name || String(pr.id));
    const scopeOfProject = new Map(local.projects.map(pr => [String(pr.id), pr.scope || SCOPE_DEFAULT]));
    // Team CỤ THỂ của từng dự án — dự án cũ chưa từng chọn team thì dùng team chính làm
    // mặc định, giữ nguyên hành vi một-team hiện tại.
    const teamIdOfProject = new Map(local.projects.map(pr => [String(pr.id), pr.teamId || defaultTeamId]));
    const localMap = new Map([
        ...local.projects.map(pr => [String(pr.id), {
            kind: 'project', item: pr, scope: pr.scope || SCOPE_DEFAULT, teamId: pr.teamId || defaultTeamId,
        }]),
        ...local.docs.map(d => [String(d.id), {
            kind: 'doc', item: d, scope: scopeOfProject.get(String(d.projectId)) || SCOPE_DEFAULT,
            teamId: teamIdOfProject.get(String(d.projectId)) || defaultTeamId,
        }]),
    ]);
    const tombstoneMap = new Map(local.tombstones.map(t => [t.item_id, t]));
    const scopeDirty = new Set((local.scopeDirty || []).map(String));
    const recoverRemote = !!local.recoverRemote;
    const forceRecovered = new Set();

    // Tra record trên cloud cho một item local. Item tạo lúc chưa đăng nhập chưa có
    // ownerId → nếu trên cloud chỉ có duy nhất một record cùng item_id thì nhận record đó.
    const findRemote = (id, item) => {
        const own = remoteByKey.get(keyOf(item.ownerId || uid, id));
        if (own) return own;
        const any = remoteByItem.get(id);
        return any?.length === 1 ? any[0] : null;
    };

    // ===== 1. Dấu xoá trên cloud =====
    // Đọc trước để cả bước pull và push đều biết cái gì đã bị xoá.
    const remoteDel = readOnly ? new Map() : await fetchDeletions();

    // ===== 1b. Đẩy các lệnh xoá — XOÁ THẬT rồi ghi dấu =====
    //
    // Trước đây chỉ đánh dấu `deleted:true`: bản ghi cùng ảnh nằm nguyên trên cloud mãi,
    // và quản trị (bỏ qua rule) vẫn thấy hết. Nay DELETE thật, dấu xoá sang bảng riêng chỉ
    // giữ item_id — đủ để máy đang offline lúc xoá biết mà xoá theo thay vì đẩy bản cũ lên
    // lại. Thứ tự bắt buộc: GHI DẤU TRƯỚC, xoá sau. Xoá trước mà mất mạng giữa đường là
    // không còn gì cho máy khác biết, và bản ghi hồi sinh từ máy đó.
    const clearedTombstones = [];
    let deleted = 0;
    let delDone = 0;
    await mapLimit(local.tombstones, SYNC_LIMIT, async (t) => {
        const rec = remoteByItem.get(t.item_id)?.find(r => r.owner === uid) || remoteByItem.get(t.item_id)?.[0];
        const already = remoteDel.get(t.item_id);
        // Người dùng đang đứng ở màn kiểm tra đồng bộ và bấm "Đồng bộ lại ngay" khi thấy
        // bản cloud còn tồn tại. Trong tình huống máy local có tombstone cũ nhưng không
        // còn item local, đừng dùng tombstone đó để xoá mất bản cloud; hãy bỏ dấu xoá và
        // cho bước pull tải lại. Sync nền KHÔNG bật nhánh này để tránh tự hồi sinh dữ liệu.
        if (recoverRemote && rec && !localMap.has(t.item_id) && !already) {
            clearedTombstones.push(t.item_id);
            forceRecovered.add(t.item_id);
            return;
        }
        if (readOnly) return; // Giữ lệnh xoá chờ, không gửi lên backend cũ.
        if (!rec && already) { clearedTombstones.push(t.item_id); return; }  // xong từ trước
        p(`Đang xoá trên cloud ${++delDone}/${local.tombstones.length}...`);
        try {
            if (!already) {
                await putDeletion(t.item_id, t.kind, t.deletedAt, ownerName());
                remoteDel.set(t.item_id, { item_id: t.item_id, at: t.deletedAt });
            }
            if (rec) {
                await api(`collections/${COL}/records/${rec.id}`, { method: 'DELETE' });
                remoteByItem.delete(t.item_id);
                remoteByKey.delete(keyOf(rec.owner, t.item_id));
                deleted++;
            }
            clearedTombstones.push(t.item_id);
        } catch (err) {
            console.warn('hard-delete failed:', t.item_id, err.status, err.message);
            // Giữ tombstone để thử lại lần sync sau.
        }
    });

    // ===== 2. Quyết định pull / push =====
    const toPull = [];
    const deletedProjects = [];
    const deletedDocs = [];
    // Máy khác đã xoá → xoá theo trên máy này. Đây là lý do bảng dấu xoá tồn tại: bản ghi
    // gốc đã biến mất khỏi cloud nên không còn gì trong `remote` để suy ra lệnh xoá.
    for (const [itemId, d] of remoteDel) {
        const loc = localMap.get(itemId);
        if (!loc) continue;
        // Người dùng sửa lại SAU khi máy kia xoá → bản sửa thắng, giữ lại và đẩy lên.
        if ((loc.item.updatedAt || 0) > d.at) continue;
        (loc.kind === 'project' ? deletedProjects : deletedDocs).push(itemId);
    }

    for (const rec of remote) {
        if (remoteDel.has(rec.item_id)) continue;               // đã xoá, xử lý ở trên
        const t = tombstoneMap.get(rec.item_id);
        if (forceRecovered.has(rec.item_id)) { toPull.push(rec); continue; }
        if (t && (rec.updated_ms || 0) <= t.deletedAt) continue; // ta vừa xóa, đừng kéo về
        const loc = localMap.get(rec.item_id);
        // `deleted` là dấu của schema cũ, còn sót trên bản ghi chưa dọn.
        if (rec.deleted) {
            if (!readOnly && loc && (rec.updated_ms || 0) >= (loc.item.updatedAt || 0)) {
                (rec.kind === 'project' ? deletedProjects : deletedDocs).push(rec.item_id);
            }
            continue;
        }
        if (!loc || (rec.updated_ms || 0) > (loc.item.updatedAt || 0)) toPull.push(rec);
    }

    const deletedSet = new Set([...deletedProjects, ...deletedDocs]);
    const toPush = [];
    for (const [id, loc] of localMap) {
        if (readOnly) continue;
        // Vừa quyết định xoá theo lệnh của máy khác → tuyệt đối không đẩy lại, nếu không
        // nó hồi sinh ngay trong cùng một lượt sync.
        if (deletedSet.has(id)) continue;
        const d = remoteDel.get(id);
        if (d && (loc.item.updatedAt || 0) <= d.at) continue;
        const rec = findRemote(id, loc.item);
        // Cloud đã xóa và mốc xóa không cũ hơn local → tôn trọng lệnh xóa, không đẩy lại.
        if (rec?.deleted && (rec.updated_ms || 0) >= (loc.item.updatedAt || 0)) continue;
        const stale = !rec || (loc.item.updatedAt || 0) > (rec.updated_ms || 0);
        // Backend chưa có cột scope/schema_v → đổi phạm vi và migrate đều vô nghĩa, mà
        // điều kiện lại luôn đúng nên sẽ đẩy lại toàn bộ dự án ở MỌI lượt sync.
        const scopeChanged = !legacy && rec && (
            scopeDirty.has(String(loc.kind === 'doc' ? loc.item.projectId : loc.item.id)) ||
            // So với giá trị THÔ, không dùng mặc định: record chưa có scope (dữ liệu cũ
            // hoặc script backfill bỏ sót) phải được đẩy một lần để ghi scope vào, nếu
            // không thì rule đọc theo team `scope = "team"` sẽ không khớp và đồng nghiệp
            // vẫn không thấy dự án.
            (rec.scope || '') !== loc.scope ||
            // Chuyển dự án sang team KHÁC (nhiều team) — id team lệch dù scope vẫn 'team'.
            (loc.scope === 'team' && (rec.team || '') !== (loc.teamId || ''))
        );
        // Record còn ở schema cũ (ảnh nằm trong JSON) → đẩy lại để tách ảnh ra file field.
        const needsMigrate = !legacy && rec && (rec.schema_v || 2) < SCHEMA_V
            && loc.kind === 'doc' && loc.item.type === 'photo';
        if (stale || scopeChanged || needsMigrate) toPush.push({ ...loc, rec, reason: stale ? 'edit' : scopeChanged ? 'scope' : 'migrate' });
    }

    // ===== 3. Pha 2 — chỉ tải record thực sự lệch =====
    const pulledProjects = [];
    const pulledDocs = [];
    const pullFailed = [];
    let pullDone = 0;
    await mapLimit(toPull, SYNC_LIMIT, async (rec) => {
        try {
            const full = legacy && rec._data ? { data: rec._data, ...rec } : await api(`collections/${COL}/records/${rec.id}`);
            const data = full.data;
            if (!data || typeof data !== 'object') {
                if (rec.kind === 'project') {
                    pulledProjects.push(projectFromMeta(rec));
                } else {
                    pullFailed.push(rec.item_id);
                }
                return;
            }
            const item = { ...data, ownerId: rec.owner, ownerName: rec.owner_name || '' };
            if (item.id == null) item.id = rec.item_id;
            if (rec.kind === 'project') {
                item.scope = rec.scope || SCOPE_DEFAULT;
                item.teamId = rec.team || null;
                pulledProjects.push(item);
            } else {
                if (item.projectId == null) item.projectId = rec.project_id;
                // Ảnh nằm ở file field từ schema_v 3 → tải riêng, và chỉ khi hash đổi.
                if (item.type === 'photo') {
                    const localDoc = localMap.get(rec.item_id)?.item;
                    const wantHash = rec.photo_hash || '';
                    if (!item.img && rec.photo) {
                        if (localDoc?.img && wantHash && photoHashOf(localDoc) === wantHash) {
                            item.img = localDoc.img;          // ảnh không đổi — dùng lại bản trên máy
                            item.photoHash = wantHash;
                        } else {
                            item.img = await downloadPhoto(rec.id, rec.photo);
                            item.photoHash = hashString(item.img);
                        }
                    } else if (item.img) {
                        item.photoHash = hashString(item.img); // record schema cũ
                    }
                }
                pulledDocs.push(item);
            }
        } catch (err) {
            pullFailed.push(rec.item_id);
            console.warn('pull failed:', rec.name, err.message);
        } finally {
            // Đếm theo việc ĐÃ XONG, không theo chỉ số vòng lặp: chạy song song thì thứ
            // tự hoàn thành không còn khớp thứ tự trong danh sách.
            p(`Đang tải về ${++pullDone}/${toPull.length}...`);
        }
    });

    // Cloud đôi khi còn doc nhưng thiếu record project (ví dụ lần sync cũ đẩy file thành
    // công nhưng project lỗi/quyền đọc project bị lệch). Máy mới vẫn tải doc về được, nhưng
    // nếu không có project meta thì toàn bộ dữ liệu bị "mồ côi" và không hiện trên màn danh
    // sách. Cứu bằng cách dựng một project tối thiểu từ chính các doc nhìn thấy được.
    const knownProjectIds = new Set([
        ...local.projects.map(pj => String(pj.id)),
        ...pulledProjects.map(pj => String(pj.id)),
    ]);
    const docsByProject = new Map();
    for (const d of pulledDocs) {
        const pid = String(d.projectId || '');
        if (!pid || knownProjectIds.has(pid)) continue;
        const list = docsByProject.get(pid) || [];
        list.push(d);
        docsByProject.set(pid, list);
    }
    for (const [projectId, docs] of docsByProject) {
        const metas = remote.filter(r => r.kind === 'doc' && String(r.project_id) === projectId);
        const first = metas[0] || {};
        const updatedAt = Math.max(...docs.map(d => Number(d.updatedAt || 0)), ...metas.map(r => Number(r.updated_ms || 0)), 0);
        const createdAt = Math.min(...docs.map(d => Number(d.createdAt || updatedAt)).filter(Boolean), updatedAt) || updatedAt;
        pulledProjects.push({
            ...projectFromMeta({
                item_id: projectId,
                project_id: projectId,
                name: `Dự án khôi phục ${projectId}`,
                scope: first.scope || SCOPE_DEFAULT,
                team: first.team || null,
                owner: first.owner || docs[0]?.ownerId || null,
                owner_name: first.owner_name || docs[0]?.ownerName || '',
                updated_ms: updatedAt,
            }),
            createdAt,
            updatedAt,
            recoveredFromDocs: true,
        });
        knownProjectIds.add(projectId);
    }

    // ===== 4. Push =====
    let pushed = 0;
    let migrated = 0;
    const failedIds = [];
    const scopeSynced = new Set();
    let pushDone = 0;
    await mapLimit(toPush, SYNC_LIMIT, async ({ kind, item, scope, teamId, rec, reason }) => {
        const { fields, photoDataUrl } = buildPayload({ kind, item, scope, teamId, legacy });
        // Migrate/đổi scope không phải người dùng sửa nội dung → giữ nguyên mốc thời gian
        // để máy khác không phải tải lại doc.
        if (reason !== 'edit' && rec && !legacy) fields.updated_ms = rec.updated_ms || fields.updated_ms;
        // Sửa dự án team của ĐỒNG NGHIỆP: không được gửi owner, vì rule chống chiếm record
        // (@request.body.owner = owner) sẽ trả 403 và mất luôn bản sửa.
        if (rec && rec.owner && rec.owner !== uid) {
            delete fields.owner;
            delete fields.owner_name;
        }
        // Ảnh đã đúng hash trên cloud thì không upload lại.
        const skipPhoto = rec && photoDataUrl && rec.photo && rec.photo_hash === fields.photo_hash;
        try {
            await writeRecord(rec?.id, fields, skipPhoto ? null : photoDataUrl, rec?.rev, legacy);
            pushed++;
            if (reason === 'migrate') migrated++;
            if (reason === 'scope') scopeSynced.add(String(kind === 'doc' ? item.projectId : item.id));
        } catch (err) {
            failedIds.push(String(item.id));
            console.warn('push failed:', item.name, err.status, err.message);
        } finally {
            p(`Đang đẩy lên ${++pushDone}/${toPush.length}...`);
        }
    });
    // Chỉ báo đã xong việc đổi scope khi TOÀN BỘ item của dự án đó đẩy được.
    for (const pid of scopeDirty) {
        if (readOnly) continue;
        const anyFailed = toPush.some(t =>
            String(t.kind === 'doc' ? t.item.projectId : t.item.id) === pid &&
            failedIds.includes(String(t.item.id)));
        if (anyFailed) scopeSynced.delete(pid);
        else scopeSynced.add(pid);
    }

    return {
        pulledProjects, pulledDocs, deletedProjects, deletedDocs,
        pushed, migrated, deleted, failedIds, pullFailed, clearedTombstones,
        scopeSynced: [...scopeSynced],
        orphanTeam,
        legacy,
        readOnly,
    };
}

// ===== Link chia sẻ =====
// Payload nằm trên server, không nhúng vào URL → link chỉ ~35 ký tự, gửi Zalo/Messenger
// được, và thu hồi được bất cứ lúc nào.
export async function createShare({ projectId, title, payload, days }) {
    if (!isLoggedIn()) throw new PbError('Cần đăng nhập để tạo link chia sẻ', 401);
    const body = {
        owner: ownerId(),
        project_id: String(projectId),
        title: title || '',
        payload,
        revoked: false,
        expires: days ? new Date(now() + days * 86400_000).toISOString().replace('T', ' ').slice(0, 19) + 'Z' : '',
    };
    const rec = await api(`collections/${SHARES}/records`, { method: 'POST', body: JSON.stringify(body) });
    return { code: rec.id, url: shareUrl(rec.id), expires: rec.expires, created: rec.created };
}

export function shareUrl(code) {
    return `${window.location.origin}/?s=${code}`;
}

export async function listShares(projectId) {
    if (!isLoggedIn()) return [];
    const filter = projectId ? `project_id='${esc(projectId)}'` : `owner='${esc(ownerId())}'`;
    const res = await api(`collections/${SHARES}/records?perPage=200&sort=-created&${q(filter)}`);
    return (res.items || []).map(r => ({
        code: r.id, url: shareUrl(r.id), title: r.title, projectId: r.project_id,
        revoked: !!r.revoked, expires: r.expires, created: r.created,
    }));
}

export async function revokeShare(code) {
    await api(`collections/${SHARES}/records/${code}`, { method: 'PATCH', body: JSON.stringify({ revoked: true }) });
}

/** Đọc share công khai theo code — không cần đăng nhập. */
export async function fetchShare(code) {
    if (!/^[A-Za-z0-9]{6,20}$/.test(code)) throw new PbError('Link không hợp lệ', 400);
    let rec;
    try {
        rec = await api(`collections/${SHARES}/records/${encodeURIComponent(code)}`, {}, 2);
    } catch (err) {
        if (err.status === 404) throw new PbError('Link đã bị thu hồi hoặc hết hạn', 404);
        throw err;
    }
    return { code: rec.id, title: rec.title, payload: rec.payload, created: rec.created };
}

// ===== Cổng khách hàng =====
// Khách chỉ gửi một snapshot vào hộp thư chờ duyệt. Họ không bao giờ ghi trực tiếp vào
// survey_items, nên dữ liệu chưa kiểm tra không thể đè lên dự án nội bộ của nhân viên.
const submissionOf = (r) => ({
    id: r.id,
    owner: r.owner,
    customerName: r.customer_name || '',
    team: r.team,
    sourceProjectId: r.source_project_id,
    submissionKey: r.submission_key,
    title: r.title,
    payload: r.payload,
    status: r.status || 'submitted',
    submittedAt: Number(r.submitted_ms || 0),
    reviewedBy: r.reviewed_by || '',
    reviewedAt: Number(r.reviewed_ms || 0),
    created: r.created,
});

/** Gửi bản đo của khách, idempotent theo project + phiên bản nội dung. */
export async function submitCustomerSurvey({ project, docs }) {
    if (!isLoggedIn() || !isCustomer()) throw new PbError('Cần đăng nhập tài khoản khách hàng', 401);
    let profile = customerProfile();
    if (!profile?.team) profile = await refreshCustomerProfile();
    if (!profile?.team || profile.active === false) {
        throw new PbError('Tài khoản chưa được gắn đội tiếp nhận hoặc đã bị khóa', 403);
    }
    const items = Array.isArray(docs) ? docs : [];
    if (!project?.id || !items.length) throw new PbError('Cần có ít nhất một mặt bằng hoặc ảnh trước khi gửi', 400);
    const version = Math.max(Number(project.updatedAt || 0), ...items.map(d => Number(d.updatedAt || 0)));
    const submissionKey = `${project.id}:${version}`;
    const encoded = JSON.stringify({ project, docs: items });
    // Chặn sớm trước khi PocketBase trả một lỗi khó hiểu hoặc trình duyệt hết bộ nhớ.
    if (encoded.length > 18_000_000) {
        throw new PbError('Gói dữ liệu lớn hơn 18 MB — giảm số ảnh hoặc gửi thành nhiều dự án', 413);
    }

    try {
        const found = await api(`collections/${CUSTOMER_SUBMISSIONS}/records?perPage=1&${q(
            `owner='${esc(myId())}' && submission_key='${esc(submissionKey)}'`
        )}`);
        if (found.items?.length) return submissionOf(found.items[0]);
    } catch (err) {
        if (err.status === 404) throw new PbError('Cổng khách hàng chưa được khởi tạo trên máy chủ', 503);
        throw err;
    }

    const rec = await api(`collections/${CUSTOMER_SUBMISSIONS}/records`, {
        method: 'POST',
        body: JSON.stringify({
            owner: myId(),
            customer_name: profile.name || myName(),
            team: profile.team,
            source_project_id: String(project.id),
            submission_key: submissionKey,
            title: project.name || 'Khảo sát khách hàng',
            payload: JSON.parse(encoded),
            status: 'submitted',
            submitted_ms: now(),
        }),
    });
    return submissionOf(rec);
}

/** Hộp thư của nhân viên. API rule tự giới hạn về các team họ là thành viên. */
export async function listCustomerSubmissions() {
    if (!isLoggedIn() || isCustomer()) return [];
    try {
        const res = await api(`collections/${CUSTOMER_SUBMISSIONS}/records?perPage=200&sort=-submitted_ms`);
        return (res.items || []).map(submissionOf);
    } catch (err) {
        if (err.status === 404) return [];
        throw err;
    }
}

/** Nhân viên xác nhận đã nhập hoặc từ chối một submission; payload không được sửa. */
export async function reviewCustomerSubmission(id, status) {
    if (!['imported', 'rejected'].includes(status)) throw new PbError('Trạng thái không hợp lệ', 400);
    if (!isLoggedIn() || isCustomer()) throw new PbError('Tài khoản không có quyền duyệt', 403);
    const rec = await api(`collections/${CUSTOMER_SUBMISSIONS}/records/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status, reviewed_by: ownerId(), reviewed_ms: now() }),
    });
    return submissionOf(rec);
}

/** Danh sách khách thuộc một tuyến tiếp nhận (chỉ quản trị). */
export async function listCustomers(teamId) {
    requireAdmin();
    const res = await api(`collections/${CUSTOMER_PROFILES}/records?perPage=200&sort=name&expand=user&${q(`team='${esc(teamId)}'`)}`);
    return (res.items || []).map(r => ({
        id: r.id, userId: r.user, teamId: r.team, name: r.name || '', phone: r.phone || '',
        active: r.active !== false,
        login: r.expand?.user?.username || r.expand?.user?.email || r.user,
    }));
}

function memberOf(u) {
    return { id: u.id, email: u.email || '', name: u.name || u.username || u.email || u.id, role: u.role || '' };
}

function customerOf(r) {
    return {
        id: r.id, userId: r.user, teamId: r.team, name: r.name || '', phone: r.phone || '',
        active: r.active !== false,
        login: r.expand?.user?.username || r.expand?.user?.email || r.user,
    };
}

/** Dashboard quản trị: gom đội + nhân viên + tuyến khách trong một ảnh chụp. */
export async function getTeamDashboard() {
    requireAdmin();
    const teamsRes = await api(`collections/${TEAMS}/records?perPage=200&sort=name&expand=members`);
    let customerRows = [];
    try {
        const customersRes = await api(`collections/${CUSTOMER_PROFILES}/records?perPage=500&sort=name&expand=user`);
        customerRows = customersRes.items || [];
    } catch (err) {
        if (err.status !== 404) throw err;
    }
    const customersByTeam = new Map();
    for (const row of customerRows.map(customerOf)) {
        const arr = customersByTeam.get(row.teamId) || [];
        arr.push(row);
        customersByTeam.set(row.teamId, arr);
    }
    return {
        teams: (teamsRes.items || []).map(t => {
            const expanded = Array.isArray(t.expand?.members) ? t.expand.members : [];
            const members = expanded.length
                ? expanded.map(memberOf)
                : (t.members || []).map(id => ({ id, email: '', name: '(ẩn — cần quyền quản trị để xem)', role: '' }));
            return {
                id: t.id, name: t.name, slug: t.slug,
                memberCount: (t.members || []).length,
                members,
                customers: customersByTeam.get(t.id) || [],
            };
        }),
    };
}

/** Tạo tài khoản khách + tuyến nhận. Khách không được thêm vào members của team. */
export async function createCustomer(teamId, { login: rawLogin, name, pin }) {
    requireAdmin();
    const login = String(rawLogin || '').trim().toLowerCase().replace(/\s+/g, '');
    if (!/^[a-z0-9_.@+-]{4,80}$/.test(login)) {
        throw new PbError('Tên đăng nhập cần ít nhất 4 ký tự, chỉ gồm chữ, số, dấu chấm hoặc số điện thoại', 400);
    }
    if (!isPin(pin)) throw new PbError(`PIN phải là ${PIN_MIN}–${PIN_MAX} chữ số`, 400);
    const username = (login.includes('@') ? login.split('@')[0] : login)
        .replace(/[^a-z0-9_]/g, '').slice(0, 50);
    if (username.length < 3) throw new PbError('Tên đăng nhập quá ngắn', 400);
    const email = login.includes('@') ? login : `${username}@khach.mkg.vn`;
    const filter = `username='${esc(username)}' || email='${esc(email)}'`;
    const found = await api(`collections/users/records?perPage=1&${q(filter)}`);
    let user = found.items?.[0];
    let created = false;
    if (!user) {
        const password = pinToPassword(pin);
        user = await api('collections/users/records', {
            method: 'POST',
            body: JSON.stringify({
                email, username, name: String(name || '').trim(), role: 'customer',
                password, passwordConfirm: password, emailVisibility: false, verified: true,
            }),
        });
        created = true;
    } else if (user.role !== 'customer') {
        throw new PbError('Tên đăng nhập đã thuộc tài khoản nhân viên', 409);
    }

    const profiles = await api(`collections/${CUSTOMER_PROFILES}/records?perPage=1&${q(`user='${esc(user.id)}'`)}`);
    let profile = profiles.items?.[0];
    if (profile) {
        profile = await api(`collections/${CUSTOMER_PROFILES}/records/${profile.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ team: teamId, name: String(name || '').trim(), phone: login, active: true }),
        });
    } else {
        profile = await api(`collections/${CUSTOMER_PROFILES}/records`, {
            method: 'POST',
            body: JSON.stringify({ user: user.id, team: teamId, name: String(name || '').trim(), phone: login, active: true }),
        });
    }
    return { id: profile.id, userId: user.id, login: username, pin: created ? String(pin) : null, created };
}

function signupOf(r) {
    return {
        id: r.id,
        name: r.name || '',
        email: r.email || '',
        phone: r.phone || '',
        note: r.note || '',
        status: r.status || 'pending',
        requestedMs: Number(r.requested_ms) || 0,
        reviewedMs: Number(r.reviewed_ms) || 0,
        teamId: r.team || '',
        userId: r.user || '',
    };
}

/** Người dùng ngoài hệ thống gửi yêu cầu đăng ký. Admin sẽ duyệt và cấp tài khoản sau. */
export async function submitSignupRequest({ name, email, phone, note }) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanName = String(name || '').trim();
    const cleanPhone = String(phone || '').trim();
    const cleanNote = String(note || '').trim();
    if (!cleanName) throw new PbError('Vui lòng nhập họ tên', 400);
    if (!cleanEmail.includes('@')) throw new PbError('Email không hợp lệ', 400);
    const body = {
        name: cleanName,
        email: cleanEmail,
        phone: cleanPhone,
        note: cleanNote,
        status: 'pending',
        requested_ms: now(),
    };
    try {
        return signupOf(await api(`collections/${SIGNUP_REQUESTS}/records`, {
            method: 'POST',
            body: JSON.stringify(body),
        }));
    } catch (err) {
        if (err.status === 404) {
            throw new PbError('Chức năng đăng ký chưa được bật. Vui lòng báo admin bấm Dựng backend.', 503);
        }
        throw err;
    }
}

export async function listSignupRequests() {
    requireAdmin();
    try {
        const res = await api(`collections/${SIGNUP_REQUESTS}/records?perPage=200&sort=-requested_ms`);
        return (res.items || []).map(signupOf);
    } catch (err) {
        if (err.status === 404) return [];
        throw err;
    }
}

const randomPin = () => String(Math.floor(1000 + Math.random() * 9000));

export async function approveSignupRequest(requestId, teamId) {
    requireAdmin();
    if (!requestId || !teamId) throw new PbError('Thiếu yêu cầu hoặc team duyệt', 400);
    const req = signupOf(await api(`collections/${SIGNUP_REQUESTS}/records/${encodeURIComponent(requestId)}`));
    if (req.status !== 'pending') throw new PbError('Yêu cầu này đã được xử lý', 409);
    const pin = randomPin();
    const made = await addTeamMember(teamId, req.email, { name: req.name, password: pin });
    const rec = await api(`collections/${SIGNUP_REQUESTS}/records/${encodeURIComponent(requestId)}`, {
        method: 'PATCH',
        body: JSON.stringify({
            status: 'approved',
            team: teamId,
            user: made.userId,
            reviewed_by: ownerId(),
            reviewed_ms: now(),
        }),
    });
    return { request: signupOf(rec), user: made, pin: made.created ? pin : null };
}

export async function rejectSignupRequest(requestId) {
    requireAdmin();
    if (!requestId) throw new PbError('Thiếu yêu cầu', 400);
    const rec = await api(`collections/${SIGNUP_REQUESTS}/records/${encodeURIComponent(requestId)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'rejected', reviewed_by: ownerId(), reviewed_ms: now() }),
    });
    return signupOf(rec);
}

function experiencePostOf(r) {
    return {
        id: r.id,
        source: 'cloud',
        ownerId: r.owner || '',
        ownerName: r.owner_name || '',
        category: r.category || '',
        type: r.type || 'video',
        title: r.title || '',
        desc: r.desc || '',
        detailUrl: r.detail_url || '',
        embedUrl: r.embed_url || '',
        status: r.status || 'pending',
        submittedMs: Number(r.submitted_ms) || 0,
        updatedAt: Number(r.submitted_ms) || 0,
    };
}

/** Video/bài kinh nghiệm: public cho mọi user, pending chỉ chủ bài và admin thấy. */
export async function listExperiencePosts() {
    if (!isLoggedIn() || isCustomer()) return [];
    try {
        const res = await api(`collections/${EXPERIENCE_POSTS}/records?perPage=200&sort=-submitted_ms`);
        return (res.items || []).map(experiencePostOf);
    } catch (err) {
        if (err.status === 404 || err.status === 403) return [];
        throw err;
    }
}

export async function createExperiencePost(input) {
    if (!isLoggedIn() || isCustomer()) throw new PbError('Cần đăng nhập tài khoản nhân viên để thêm video', 403);
    const title = String(input.title || '').trim();
    const detailUrl = String(input.detailUrl || '').trim();
    const category = String(input.category || '').trim();
    if (!title) throw new PbError('Vui lòng nhập tiêu đề video', 400);
    if (!category) throw new PbError('Vui lòng chọn catalogue', 400);
    if (!/^https?:\/\//i.test(detailUrl)) throw new PbError('Link video cần bắt đầu bằng http:// hoặc https://', 400);
    const rec = await api(`collections/${EXPERIENCE_POSTS}/records`, {
        method: 'POST',
        body: JSON.stringify({
            owner: ownerId(),
            owner_name: ownerName(),
            category,
            type: String(input.type || 'video').trim() || 'video',
            title,
            desc: String(input.desc || '').trim(),
            detail_url: detailUrl,
            embed_url: String(input.embedUrl || '').trim(),
            status: 'pending',
            submitted_ms: now(),
        }),
    });
    return experiencePostOf(rec);
}

export async function reviewExperiencePost(id, status) {
    requireAdmin();
    if (!['public', 'rejected', 'pending'].includes(status)) throw new PbError('Trạng thái video không hợp lệ', 400);
    const rec = await api(`collections/${EXPERIENCE_POSTS}/records/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status, reviewed_by: ownerId(), reviewed_ms: now() }),
    });
    return experiencePostOf(rec);
}

// ===== Dựng schema backend (chỉ superuser PocketBase) =====
function requireSuperuser() {
    if (!isSuperuser()) throw new PbError('Thao tác này cần tài khoản superuser của PocketBase', 403);
}

/**
 * Quản người (tạo tài khoản, gán team) mở cho cả `role=admin`, không đòi superuser.
 * Đây là chỗ tách hai tầng quyền: quản trị ứng dụng cấp được tài khoản, nhưng KHÔNG
 * sửa được cấu trúc dữ liệu và không đọc được thẳng cơ sở dữ liệu.
 */
function requireAdmin() {
    if (!isAdmin()) throw new PbError('Chỉ tài khoản quản trị mới thực hiện được thao tác này', 403);
}

/** Toàn bộ team (thành viên thường chỉ thấy team của mình; superuser thấy tất cả). */
export async function listTeams() {
    if (!isLoggedIn()) return [];
    const res = await api(`collections/${TEAMS}/records?perPage=200&sort=name`);
    return (res.items || []).map(t => ({ id: t.id, name: t.name, slug: t.slug, memberCount: (t.members || []).length }));
}

export async function createTeam(name) {
    requireAdmin();
    const clean = (name || '').trim();
    if (!clean) throw new PbError('Tên team không được để trống', 400);
    const base = clean.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'team';
    // Đội mới KHÔNG được để rỗng thành viên. Hai lý do: (1) rule `members.id ?= auth.id`
    // coi quan hệ rỗng là khớp, nên đội 0 thành viên hiện ra với cả người chưa đăng nhập;
    // (2) người vừa tạo đội mà không ở trong đó thì không quản được nó.
    const rec = await api(`collections/${TEAMS}/records`, {
        method: 'POST',
        // Hậu tố ngẫu nhiên: slug có unique index, tránh phải kiểm trùng trước khi tạo.
        body: JSON.stringify({
            name: clean,
            slug: `${base}-${Math.random().toString(36).slice(2, 6)}`,
            members: await adminMemberIds(),
        }),
    });
    await refreshTeam().catch(() => {});
    return { id: rec.id, name: rec.name, slug: rec.slug };
}

/** Danh tính Founder + mọi tài khoản role=admin — cấp quản lý phải ở trong MỌI đội. */
async function adminMemberIds() {
    const ids = new Set();
    const me = ownerId();
    if (me) ids.add(me);
    try {
        const res = await api(`collections/users/records?perPage=200&fields=id&${q('role="admin"')}`);
        for (const u of res.items || []) ids.add(u.id);
    } catch (err) {
        console.warn('adminMemberIds:', err.message);
    }
    return [...ids];
}

/**
 * Nạp Founder + toàn bộ quản trị vào MỌI đội. Chạy lại được nhiều lần.
 * Cần vì đội tạo trước bản này còn rỗng, và vì cấp quản lý phải xem được mọi đội.
 */
export async function addAdminsToAllTeams(onProgress) {
    requireAdmin();
    const admins = await adminMemberIds();
    if (!admins.length) throw new PbError('Chưa xác định được tài khoản quản trị', 400);
    const res = await api(`collections/${TEAMS}/records?perPage=200`);
    const teams = res.items || [];
    let touched = 0;
    for (const t of teams) {
        const missing = admins.filter(id => !(t.members || []).includes(id));
        if (!missing.length) continue;
        onProgress?.(`Đang thêm quản trị vào đội ${t.name}...`);
        try {
            await api(`collections/${TEAMS}/records/${t.id}`, {
                method: 'PATCH',
                body: JSON.stringify({ members: [...new Set([...(t.members || []), ...admins])] }),
            });
            touched++;
        } catch (err) {
            console.warn('addAdminsToAllTeams', t.name, err.message);
        }
    }
    await refreshTeam().catch(() => {});
    return { teams: teams.length, touched, admins: admins.length };
}

/**
 * Danh sách thành viên kèm email/tên. `expand` bị chặn bởi viewRule của `users` khi người
 * gọi không phải superuser (thành viên thường không đọc được record của nhau) — khi đó vẫn
 * trả về id để UI không trống trơn, chỉ thiếu tên hiển thị.
 */
export async function getTeamMembers(teamId) {
    const rec = await api(`collections/${TEAMS}/records/${teamId}?expand=members`);
    const expanded = rec.expand?.members;
    if (Array.isArray(expanded) && expanded.length === (rec.members || []).length) {
        return expanded.map(u => ({ id: u.id, email: u.email || '', name: u.name || u.username || u.email || u.id }));
    }
    return (rec.members || []).map(id => ({ id, email: '', name: '(ẩn — cần quyền quản trị để xem)' }));
}

/**
 * Thêm người vào team — tự tạo tài khoản `users` nếu email chưa có, hoặc gắn tài khoản có
 * sẵn vào team. password bỏ trống → tự sinh ngẫu nhiên, TRẢ VỀ MỘT LẦN để admin copy gửi;
 * PocketBase không cho đọc lại mật khẩu sau khi tạo.
 */
export async function addTeamMember(teamId, email, opts = {}) {
    requireAdmin();
    const clean = (email || '').trim().toLowerCase();
    if (!clean.includes('@')) throw new PbError('Email không hợp lệ', 400);
    // Admin gõ 4 số thì phải hiểu là PIN, y như màn đăng nhập — nếu không, tài khoản tạo
    // ra có mật khẩu thô "1111" mà PocketBase từ chối, hoặc "11111111" lệch cơ chế PIN.
    const raw = (opts.password || '').trim();
    const password = raw ? (isPin(raw) ? pinToPassword(raw) : raw) : randomPassword(12);
    if (password.length < PASSWORD_MIN) {
        throw new PbError(`PIN phải từ ${PIN_MIN} chữ số, hoặc mật khẩu từ ${PASSWORD_MIN} ký tự`, 400);
    }
    const found = await api(`collections/users/records?perPage=1&${q(`email='${esc(clean)}'`)}`);
    let user, created = false;
    if (found.items?.length) {
        user = found.items[0];
    } else {
        const local = (clean.split('@')[0] || 'user').replace(/[^a-zA-Z0-9_]/g, '') || 'user';
        user = await api('collections/users/records', {
            method: 'POST',
            body: JSON.stringify({
                email: clean, password, passwordConfirm: password,
                name: (opts.name || '').trim(),
                username: `${local}${Math.random().toString(36).slice(2, 6)}`,
                emailVisibility: true, verified: true,
            }),
        });
        created = true;
    }
    const team = await api(`collections/${TEAMS}/records/${teamId}`);
    let added = false;
    if (!(team.members || []).includes(user.id)) {
        await api(`collections/${TEAMS}/records/${teamId}`, {
            method: 'PATCH',
            body: JSON.stringify({ members: [...(team.members || []), user.id] }),
        });
        added = true;
    }
    // Trả về thứ admin sẽ ĐỌC CHO người dùng nghe: PIN gốc, không phải chuỗi đã nở.
    return { userId: user.id, email: user.email, created, added, password: created ? (raw || password) : null };
}

export async function removeTeamMember(teamId, userId) {
    requireAdmin();
    const team = await api(`collections/${TEAMS}/records/${teamId}`);
    await api(`collections/${TEAMS}/records/${teamId}`, {
        method: 'PATCH',
        body: JSON.stringify({ members: (team.members || []).filter(id => id !== userId) }),
    });
}

/** Chuyển một nhân viên sang đội khác. Thêm vào đội mới trước để tránh rơi mất quyền nếu mạng lỗi giữa chừng. */
export async function moveTeamMember(userId, fromTeamId, toTeamId) {
    requireAdmin();
    if (!userId || !toTeamId || fromTeamId === toTeamId) return { moved: false };
    const [fromTeam, toTeam] = await Promise.all([
        fromTeamId ? api(`collections/${TEAMS}/records/${fromTeamId}`) : Promise.resolve(null),
        api(`collections/${TEAMS}/records/${toTeamId}`),
    ]);
    if (!(toTeam.members || []).includes(userId)) {
        await api(`collections/${TEAMS}/records/${toTeamId}`, {
            method: 'PATCH',
            body: JSON.stringify({ members: [...(toTeam.members || []), userId] }),
        });
    }
    if (fromTeam && (fromTeam.members || []).includes(userId)) {
        await api(`collections/${TEAMS}/records/${fromTeamId}`, {
            method: 'PATCH',
            body: JSON.stringify({ members: (fromTeam.members || []).filter(id => id !== userId) }),
        });
    }
    await refreshTeam().catch(() => {});
    return { moved: true };
}

/** Chuyển tuyến nhận khách hàng sang đội khác; không thêm khách vào members của team. */
export async function moveCustomer(customerProfileId, toTeamId) {
    requireAdmin();
    if (!customerProfileId || !toTeamId) throw new PbError('Thiếu khách hàng hoặc team đích', 400);
    const rec = await api(`collections/${CUSTOMER_PROFILES}/records/${customerProfileId}`, {
        method: 'PATCH',
        body: JSON.stringify({ team: toTeamId }),
    });
    return customerOf(rec);
}

// ===== Dựng schema backend ngay trong app (chỉ superuser) =====
// Idempotent: bấm lại nhiều lần vẫn an toàn, mỗi bước kiểm "đã có thì bỏ qua".
// Dùng REST API qua cùng lớp auth/retry với phần sync. Trước đây dùng SDK, nhưng backend
// live từng lệch phiên bản SDK/server nên báo lỗi schema rất mơ hồ và khó tự phục hồi.

const F = {
    id: (pattern = '[a-z0-9]{15}', len = 15, charset = 'a-z0-9') => ({
        name: 'id', type: 'text', system: true, primaryKey: true, required: true,
        autogeneratePattern: pattern, pattern: `^[${charset}]+$`, min: len, max: len,
    }),
    date: (name, onUpdate) => ({ name, type: 'autodate', onCreate: true, onUpdate }),
    text: (name, max = 255, required = false) => ({ name, type: 'text', max, required }),
    num: (name) => ({ name, type: 'number', onlyInt: true }),
    bool: (name) => ({ name, type: 'bool' }),
    rel: (name, collectionId, maxSelect, cascadeDelete = false, required = false) =>
        ({ name, type: 'relation', collectionId, maxSelect, minSelect: 0, cascadeDelete, required }),
};

// `team != ""` KHÔNG phải thừa — nó là chỗ bịt lỗ nghiêm trọng nhất.
//
// PocketBase dịch `team.members.id ?= X` thành LEFT JOIN. Bản ghi có `team` RỖNG thì
// không có hàng nào để so, phép so ra NULL, và điều kiện lọt — nghĩa là MỌI tài khoản
// đăng nhập đều đọc được nó. Đã chứng thực trên chính db.mkg.vn: team `Đội 1` lúc còn
// 0 thành viên hiện ra với cả người CHƯA đăng nhập, và hết hiện ngay khi có thành viên.
// Hệ quả trước khi sửa: dự án đẩy lên ở chế độ tương thích (team rỗng) là cả công ty
// đọc được, thay vì "đội nào xem đội đó".
// Tài khoản khách chỉ được ghi snapshot vào customer_submissions. Chặn ở API rule,
// không chỉ dựa vào giao diện, để khách không thể tự gọi endpoint dữ liệu nội bộ.
const IS_STAFF = '@request.auth.id != "" && @request.auth.role != "customer"';
const READ_RULE = `(${IS_STAFF}) && (owner = @request.auth.id || (scope = "team" && team != "" && team.members.id ?= @request.auth.id))`;
const OWNER_GUARD = '(@request.body.owner:isset = false || @request.body.owner = owner)';
const WRITE_RULE = `(${READ_RULE}) && ${OWNER_GUARD}`;
const SURVEY_CREATE_RULE = `${IS_STAFF} && @request.body.owner = @request.auth.id`;

const WANT_INDEXES = [
    'CREATE UNIQUE INDEX `idx_si_owner_item` ON `survey_items` (`owner`, `item_id`)',
    'CREATE INDEX `idx_si_updated_ms` ON `survey_items` (`updated_ms`)',
    'CREATE INDEX `idx_si_scope_team` ON `survey_items` (`scope`, `team`)',
];
const idxName = (sql) => sql.match(/INDEX\s+`?(\w+)`?/i)?.[1];

// ===== Hai tầng quyền =====
// `role = "admin"` cấp được tài khoản và gán team, nhưng KHÔNG sửa được schema và
// không đọc thẳng cơ sở dữ liệu — việc đó vẫn phải là superuser. Nhờ vậy tài khoản
// quản trị dùng PIN 4 số không kéo theo toàn quyền cơ sở dữ liệu.
const IS_ADMIN = '@request.auth.role = "admin"';
const SURVEY_DELETE_RULE = `(${IS_STAFF} && owner = @request.auth.id) || ${IS_ADMIN}`;
// Người dùng tự sửa record của mình, nhưng KHÔNG tự nâng mình lên admin.
const USERS_SELF = `(id = @request.auth.id && (@request.body.role:isset = false || @request.body.role = role))`;
const USERS_RULES = {
    listRule: `id = @request.auth.id || ${IS_ADMIN}`,
    viewRule: `id = @request.auth.id || ${IS_ADMIN}`,
    createRule: IS_ADMIN,
    updateRule: `${USERS_SELF} || ${IS_ADMIN}`,
    deleteRule: IS_ADMIN,
};
// `members:length > 0` cùng lý do như READ_RULE: team chưa có ai thì phép so ra NULL và
// lọt, nên team vừa tạo hiện ra với cả người chưa đăng nhập.
const TEAM_MEMBER = 'members:length > 0 && members.id ?= @request.auth.id';
const TEAMS_RULES = {
    listRule: `${TEAM_MEMBER} || ${IS_ADMIN}`,
    viewRule: `${TEAM_MEMBER} || ${IS_ADMIN}`,
    createRule: IS_ADMIN,
    updateRule: IS_ADMIN,
    deleteRule: IS_ADMIN,
};

const STAFF_TEAM_MEMBER = `(${IS_STAFF}) && team != "" && team.members.id ?= @request.auth.id`;
const CUSTOMER_ACCESS_RULE = `user = @request.auth.id || ${IS_ADMIN} || (${STAFF_TEAM_MEMBER})`;
const CUSTOMER_PROFILE_RULES = {
    listRule: CUSTOMER_ACCESS_RULE,
    viewRule: CUSTOMER_ACCESS_RULE,
    createRule: IS_ADMIN,
    updateRule: IS_ADMIN,
    deleteRule: IS_ADMIN,
};
const CUSTOMER_SUBMISSION_READ = `owner = @request.auth.id || ${IS_ADMIN} || (${STAFF_TEAM_MEMBER})`;
const CUSTOMER_SUBMISSION_RULES = {
    listRule: CUSTOMER_SUBMISSION_READ,
    viewRule: CUSTOMER_SUBMISSION_READ,
    createRule: '@request.auth.role = "customer" && @request.body.owner = @request.auth.id '
        + '&& @request.body.team != "" && @request.body.status = "submitted"',
    // Nhân viên chỉ được đổi trạng thái duyệt. Khóa payload, chủ sở hữu, team và khóa
    // idempotency để kết quả khách gửi trở thành một snapshot bất biến.
    updateRule: `(${IS_ADMIN} || (${STAFF_TEAM_MEMBER})) `
        + '&& @request.body.owner:isset = false && @request.body.team:isset = false '
        + '&& @request.body.payload:isset = false && @request.body.submission_key:isset = false '
        + '&& @request.body.source_project_id:isset = false',
    deleteRule: IS_ADMIN,
};
const SIGNUP_REQUEST_RULES = {
    listRule: IS_ADMIN,
    viewRule: IS_ADMIN,
    createRule: '',
    updateRule: IS_ADMIN,
    deleteRule: IS_ADMIN,
};
const EXPERIENCE_READ_RULE = `${IS_STAFF} && (status = "public" || owner = @request.auth.id || ${IS_ADMIN})`;
const EXPERIENCE_POST_RULES = {
    listRule: EXPERIENCE_READ_RULE,
    viewRule: EXPERIENCE_READ_RULE,
    createRule: `${IS_STAFF} && @request.body.owner = @request.auth.id && @request.body.status = "pending"`,
    updateRule: IS_ADMIN,
    deleteRule: IS_ADMIN,
};
const DELETION_RULES = {
    listRule: IS_STAFF,
    viewRule: IS_STAFF,
    createRule: IS_STAFF,
    updateRule: IS_STAFF,
    deleteRule: IS_ADMIN,
};
const SHARE_RULES = {
    listRule: `owner = @request.auth.id && @request.auth.role != "customer"`,
    viewRule: 'revoked = false && (expires = "" || expires > @now)',
    createRule: `${IS_STAFF} && @request.body.owner = @request.auth.id`,
    updateRule: `owner = @request.auth.id && @request.auth.role != "customer"`,
    deleteRule: `owner = @request.auth.id && @request.auth.role != "customer"`,
};

const rulesEqual = (collection, wanted) => !!collection
    && Object.entries(wanted).every(([key, value]) => collection[key] === value);

function inspectSummary(state) {
    if (!state) return 'không đọc được trạng thái backend';
    const miss = [];
    if (!state.surveyExists) miss.push('bảng survey_items');
    if (!state.teams) miss.push('bảng teams');
    if (!state.shares) miss.push('bảng shares');
    if (!state.deletions) miss.push('bảng deletions');
    if (!state.customerProfilesReady) miss.push('customer_profiles');
    if (!state.customerSubmissionsReady) miss.push('customer_submissions');
    if (!state.signupRequestsReady) miss.push('signup_requests');
    if (!state.experiencePostsReady) miss.push('experience_posts');
    if (!state.customerRole) miss.push('role customer');
    if (state.missingFields?.length) miss.push(`cột ${state.missingFields.join(', ')}`);
    // Index chỉ phục vụ tốc độ truy vấn. Nếu schema/rule đã đủ thì thiếu index không được
    // giữ app ở trạng thái "backend chưa sẵn sàng", vì đồng bộ hai chiều vẫn chạy được.
    if (!state.rulesOk) miss.push('quyền survey_items');
    if (!state.auxiliaryRulesOk) miss.push('quyền shares/deletions');
    return miss.length ? miss.join('; ') : 'đã đủ';
}

/**
 * Bóc lý do THẬT ra khỏi lỗi schema.
 *
 * PocketBase đôi khi đặt `message` là câu chung chung kiểu "Failed to update collection."
 * — lý do nằm trong `response.data`, lồng theo từng field:
 * {fields:{"3":{name:{message:"..."}}}}.
 * Không bóc ra thì người dùng chỉ thấy "thất bại" và không ai đoán nổi cột nào sai.
 */
function sdkMsg(err) {
    const body = err?.response || err?.data || {};
    const base = body.message || err?.message || 'Lỗi không rõ';
    const parts = [];
    const walk = (obj, prefix) => {
        if (!obj || typeof obj !== 'object') return;
        for (const [k, v] of Object.entries(obj)) {
            const path = prefix ? `${prefix}.${k}` : k;
            if (typeof v?.message === 'string') parts.push(`${path}: ${v.message}`);
            else if (v && typeof v === 'object') walk(v, path);
        }
    };
    walk(body.data, '');
    return parts.length ? `${base} — ${parts.join('; ')}` : base;
}

async function listCollections() {
    const out = [];
    for (let page = 1; ; page++) {
        const res = await api(`collections?page=${page}&perPage=200`);
        out.push(...(res.items || []));
        if (page >= (res.totalPages || 1)) break;
    }
    return out;
}

async function getCollection(idOrName) {
    return api(`collections/${idOrName}`);
}

async function createCollection(body) {
    return api('collections', { method: 'POST', body: JSON.stringify(body) });
}

async function updateCollection(idOrName, body) {
    return api(`collections/${idOrName}`, { method: 'PATCH', body: JSON.stringify(body) });
}

async function listAllRecords(col, fields) {
    const out = [];
    for (let page = 1; ; page++) {
        const res = await api(`collections/${col}/records?page=${page}&perPage=500${fields ? `&fields=${fields}` : ''}`);
        out.push(...(res.items || []));
        if (page >= (res.totalPages || 1)) break;
    }
    return out;
}

/** Xem backend còn thiếu gì. Không sửa gì cả. */
export async function inspectBackend() {
    requireSuperuser();
    const all = await listCollections();
    const byName = new Map(all.map(c => [c.name, c]));
    const users = byName.get('users');
    const survey = byName.get(COL);
    if (!users) {
        throw new PbError(
            `Không tìm thấy collection users trên ${BASE}. `
            + 'Tài khoản này đang thấy một project PocketBase khác.', 404);
    }
    const have = new Set((survey?.fields || []).map(f => f.name));
    const haveIdx = new Set((survey?.indexes || []).map(idxName));
    const roleField = users.fields?.find(f => f.name === 'role');
    const profileCol = byName.get(CUSTOMER_PROFILES);
    const submissionCol = byName.get(CUSTOMER_SUBMISSIONS);
    const signupCol = byName.get(SIGNUP_REQUESTS);
    const experienceCol = byName.get(EXPERIENCE_POSTS);
    const profileFields = new Set((profileCol?.fields || []).map(f => f.name));
    const submissionFields = new Set((submissionCol?.fields || []).map(f => f.name));
    const signupFields = new Set((signupCol?.fields || []).map(f => f.name));
    const experienceFields = new Set((experienceCol?.fields || []).map(f => f.name));
    const profileIndexes = new Set((profileCol?.indexes || []).map(idxName));
    const submissionIndexes = new Set((submissionCol?.indexes || []).map(idxName));
    const profileReady = !!profileCol && ['user', 'team', 'name', 'active'].every(f => profileFields.has(f))
        && profileIndexes.has('idx_customer_profile_user')
        && rulesEqual(profileCol, CUSTOMER_PROFILE_RULES);
    const submissionReady = !!submissionCol
        && ['owner', 'team', 'source_project_id', 'submission_key', 'payload', 'status', 'submitted_ms']
            .every(f => submissionFields.has(f))
        && submissionIndexes.has('idx_customer_submission_key')
        && rulesEqual(submissionCol, CUSTOMER_SUBMISSION_RULES);
    const signupReady = !!signupCol
        && ['name', 'email', 'phone', 'status', 'requested_ms'].every(f => signupFields.has(f))
        && rulesEqual(signupCol, SIGNUP_REQUEST_RULES);
    const experienceReady = !!experienceCol
        && ['owner', 'owner_name', 'category', 'type', 'title', 'desc', 'detail_url', 'embed_url', 'status', 'submitted_ms']
            .every(f => experienceFields.has(f))
        && rulesEqual(experienceCol, EXPERIENCE_POST_RULES);
    const shares = byName.get(SHARES);
    const deletions = byName.get(DELETIONS);
    const result = {
        surveyExists: !!survey,
        teams: !!byName.get(TEAMS),
        shares: !!shares,
        deletions: !!deletions,
        customerProfiles: !!byName.get(CUSTOMER_PROFILES),
        customerSubmissions: !!byName.get(CUSTOMER_SUBMISSIONS),
        signupRequests: !!signupCol,
        experiencePosts: !!experienceCol,
        customerProfilesReady: profileReady,
        customerSubmissionsReady: submissionReady,
        signupRequestsReady: signupReady,
        experiencePostsReady: experienceReady,
        customerRole: !!roleField && (roleField.values || []).includes('customer'),
        missingFields: survey
            ? ['scope', 'team', 'updated_ms', 'deleted', 'rev', 'schema_v', 'photo', 'photo_hash', 'owner_name']
                .filter(n => !have.has(n))
            : [],
        missingIndexes: WANT_INDEXES.map(idxName).filter(n => !haveIdx.has(n)),
        rulesOk: !!survey
            && survey.listRule === READ_RULE && survey.viewRule === READ_RULE
            && survey.createRule === SURVEY_CREATE_RULE && survey.updateRule === WRITE_RULE
            && survey.deleteRule === SURVEY_DELETE_RULE,
        auxiliaryRulesOk: rulesEqual(shares, SHARE_RULES) && rulesEqual(deletions, DELETION_RULES),
        userCount: null,
    };
    result.ready = result.surveyExists && result.teams && result.shares && result.deletions
        && result.customerProfilesReady && result.customerSubmissionsReady && result.signupRequestsReady
        && result.experiencePostsReady && result.customerRole
        && !result.missingFields.length
        && result.rulesOk && result.auxiliaryRulesOk;
    return result;
}

/**
 * Dựng đầy đủ schema v3 qua PocketBase REST API. onProgress(text) để UI hiện tiến độ.
 * Trả về mảng dòng log để hiện lại cho người dùng.
 * Hoạt động cả khi survey_items chưa tồn tại (fresh install) lẫn khi đã có nhưng thiếu cột.
 */
export async function provisionBackend(onProgress, onBackup) {
    requireSuperuser();
    const log = [];
    const warnings = [];
    const say = (s) => { log.push(s); onProgress?.(s); };
    // Bước phụ hỏng thì GHI LẠI rồi đi tiếp. Bỏ dở cả lượt vì một cột không thêm được
    // là mất luôn phần teams/shares — đúng thứ đang chặn việc tạo tài khoản.
    const warn = (step, err) => {
        const m = `⚠ ${step}: ${sdkMsg(err)}`;
        warnings.push(m);
        log.push(m);
        onProgress?.(m);
    };

    // Tải toàn bộ schema hiện tại
    let allCols;
    try {
        allCols = await listCollections();
    } catch (err) {
        throw new PbError(`Không đọc được cấu trúc PocketBase: ${sdkMsg(err)}`, err.status || 0);
    }

    // Tải bản sao TRƯỚC khi sửa — thao tác trên dữ liệu thật, file này để khôi phục.
    if (onBackup) {
        try {
            onBackup(JSON.stringify(allCols, null, 2));
            say('Đã tải bản sao cấu trúc cũ về máy');
        } catch (err) { console.warn('backup schema:', err.message); }
    }

    const byName = new Map(allCols.map(c => [c.name, c]));
    let usersCol = byName.get('users');
    if (!usersCol) {
        throw new PbError('Không tìm thấy collection users — sai project PocketBase', 404);
    }

    // ===== 0. users: chỉ bổ sung field/enum tối thiểu, KHÔNG ghi đè quyền app khác =====
    // PocketBase này đang dùng chung nhiều ứng dụng. Collection `users` có thể đã có role,
    // rule và identityFields riêng của app khác; vì vậy bước dựng khảo sát chỉ thêm thứ
    // còn thiếu để khách hàng hoạt động, không thay toàn bộ rules của users.
    {
        const have = new Set(usersCol.fields.map(f => f.name));
        const addU = [];
        if (!have.has('role')) {
            addU.push({ name: 'role', type: 'select', values: ['admin', 'customer'], maxSelect: 1 });
        }
        if (!have.has('username')) addU.push(F.text('username', 60));

        // Thêm TỪNG cột một: gộp cả hai mà một cột sai thì PocketBase từ chối cả lượt và
        // ta không biết cột nào có lỗi.
        let addedU = 0;
        for (const f of addU) {
            try {
                usersCol = await updateCollection(usersCol.id, {
                    fields: [...usersCol.fields, f],
                });
                addedU++;
                say(`users: thêm cột ${f.name}`);
            } catch (err) {
                warn(`users — thêm cột ${f.name}`, err);
            }
        }
        // Nâng enum role riêng một lượt. Giữ nguyên mọi giá trị role đang có của app khác
        // (vd ADMIN/PROJECT_MANAGER), chỉ thêm admin/customer chữ thường cho app khảo sát.
        const roleField = usersCol.fields.find(f => f.name === 'role');
        let roleChanged = false;
        if (roleField && !['admin', 'customer'].every(v => (roleField.values || []).includes(v))) {
            try {
                usersCol = await updateCollection(usersCol.id, {
                    fields: usersCol.fields.map(f => f.name === 'role'
                        ? { ...f, values: [...new Set([...(f.values || []), 'admin', 'customer'])] }
                        : f),
                });
                roleChanged = true;
                say('users: thêm vai trò admin/customer cho app khảo sát');
            } catch (err) {
                warn('users — thêm vai trò admin/customer', err);
            }
        }
        if (!addedU && !roleChanged) {
            say('users: giữ nguyên quyền hiện có, đã đủ role/username cho khảo sát');
        }
    }

    // ===== 1. teams =====
    let teamsCol = byName.get(TEAMS);
    if (teamsCol) {
        if (teamsCol.listRule !== TEAMS_RULES.listRule) {
            try {
                teamsCol = await updateCollection(teamsCol.id, TEAMS_RULES);
                say('Collection teams: cập nhật quyền cho tài khoản quản trị');
            } catch (err) {
                warn('teams — cập nhật quyền', err);
            }
        } else {
            say('Collection teams: đã có');
        }
    } else {
        teamsCol = await createCollection({
            name: TEAMS, type: 'base',
            fields: [
                F.id(), F.text('name', 120, true), F.text('slug', 60, true),
                F.rel('members', usersCol.id, 500),
                F.date('created', false), F.date('updated', true),
            ],
            indexes: ['CREATE UNIQUE INDEX `idx_teams_slug` ON `teams` (`slug`)'],
            ...TEAMS_RULES,
        });
        say('Collection teams: đã tạo');
    }

    // ===== 1b. customer_profiles — tuyến nhận của khách, KHÔNG thêm khách vào team =====
    let customerProfilesCol = byName.get(CUSTOMER_PROFILES);
    if (!customerProfilesCol) {
        try {
            customerProfilesCol = await createCollection({
                name: CUSTOMER_PROFILES, type: 'base',
                fields: [
                    F.id(), F.rel('user', usersCol.id, 1, true, true),
                    F.rel('team', teamsCol.id, 1, false, true),
                    F.text('name', 160), F.text('phone', 100), F.bool('active'),
                    F.date('created', false), F.date('updated', true),
                ],
                indexes: [
                    `CREATE UNIQUE INDEX \`idx_customer_profile_user\` ON \`${CUSTOMER_PROFILES}\` (\`user\`)`,
                    `CREATE INDEX \`idx_customer_profile_team\` ON \`${CUSTOMER_PROFILES}\` (\`team\`)`,
                ],
                ...CUSTOMER_PROFILE_RULES,
            });
            say('Collection customer_profiles: đã tạo');
        } catch (err) {
            warn('customer_profiles — tạo collection', err);
        }
    } else {
        try {
            const have = new Set(customerProfilesCol.fields.map(f => f.name));
            const missing = [
                F.rel('user', usersCol.id, 1, true, true),
                F.rel('team', teamsCol.id, 1, false, true),
                F.text('name', 160), F.text('phone', 100), F.bool('active'),
            ].filter(f => !have.has(f.name));
            if (missing.length) {
                customerProfilesCol = await updateCollection(customerProfilesCol.id, {
                    fields: [...customerProfilesCol.fields, ...missing],
                });
                say(`customer_profiles: thêm ${missing.length} cột`);
            }
            const profileIndexes = [
                `CREATE UNIQUE INDEX \`idx_customer_profile_user\` ON \`${CUSTOMER_PROFILES}\` (\`user\`)`,
                `CREATE INDEX \`idx_customer_profile_team\` ON \`${CUSTOMER_PROFILES}\` (\`team\`)`,
            ];
            const haveIdx = new Set((customerProfilesCol.indexes || []).map(idxName));
            customerProfilesCol = await updateCollection(customerProfilesCol.id, {
                indexes: [...(customerProfilesCol.indexes || []), ...profileIndexes.filter(x => !haveIdx.has(idxName(x)))],
                ...CUSTOMER_PROFILE_RULES,
            });
            say('Collection customer_profiles: đã có');
        } catch (err) { warn('customer_profiles — cập nhật quyền', err); }
    }

    // ===== 1c. customer_submissions — hộp thư snapshot bất biến chờ nhân viên duyệt =====
    let customerSubmissionsCol = byName.get(CUSTOMER_SUBMISSIONS);
    if (!customerSubmissionsCol) {
        try {
            customerSubmissionsCol = await createCollection({
                name: CUSTOMER_SUBMISSIONS, type: 'base',
                fields: [
                    F.id(), F.rel('owner', usersCol.id, 1, true, true),
                    F.text('customer_name', 160), F.rel('team', teamsCol.id, 1, false, true),
                    F.text('source_project_id', 80, true), F.text('submission_key', 180, true),
                    F.text('title', 255, true), { name: 'payload', type: 'json', maxSize: 20_000_000 },
                    { name: 'status', type: 'select', values: ['submitted', 'imported', 'rejected'], maxSelect: 1, required: true },
                    F.num('submitted_ms'), F.rel('reviewed_by', usersCol.id, 1), F.num('reviewed_ms'),
                    F.date('created', false), F.date('updated', true),
                ],
                indexes: [
                    `CREATE UNIQUE INDEX \`idx_customer_submission_key\` ON \`${CUSTOMER_SUBMISSIONS}\` (\`owner\`, \`submission_key\`)`,
                    `CREATE INDEX \`idx_customer_submission_team_status\` ON \`${CUSTOMER_SUBMISSIONS}\` (\`team\`, \`status\`)`,
                ],
                ...CUSTOMER_SUBMISSION_RULES,
            });
            say('Collection customer_submissions: đã tạo');
        } catch (err) {
            warn('customer_submissions — tạo collection', err);
        }
    } else {
        try {
            const have = new Set(customerSubmissionsCol.fields.map(f => f.name));
            const missing = [
                F.rel('owner', usersCol.id, 1, true, true), F.text('customer_name', 160),
                F.rel('team', teamsCol.id, 1, false, true), F.text('source_project_id', 80, true),
                F.text('submission_key', 180, true), F.text('title', 255, true),
                { name: 'payload', type: 'json', maxSize: 20_000_000 },
                { name: 'status', type: 'select', values: ['submitted', 'imported', 'rejected'], maxSelect: 1, required: true },
                F.num('submitted_ms'), F.rel('reviewed_by', usersCol.id, 1), F.num('reviewed_ms'),
            ].filter(f => !have.has(f.name));
            if (missing.length) {
                customerSubmissionsCol = await updateCollection(customerSubmissionsCol.id, {
                    fields: [...customerSubmissionsCol.fields, ...missing],
                });
                say(`customer_submissions: thêm ${missing.length} cột`);
            }
            const submissionIndexes = [
                `CREATE UNIQUE INDEX \`idx_customer_submission_key\` ON \`${CUSTOMER_SUBMISSIONS}\` (\`owner\`, \`submission_key\`)`,
                `CREATE INDEX \`idx_customer_submission_team_status\` ON \`${CUSTOMER_SUBMISSIONS}\` (\`team\`, \`status\`)`,
            ];
            const haveIdx = new Set((customerSubmissionsCol.indexes || []).map(idxName));
            customerSubmissionsCol = await updateCollection(customerSubmissionsCol.id, {
                indexes: [...(customerSubmissionsCol.indexes || []), ...submissionIndexes.filter(x => !haveIdx.has(idxName(x)))],
                ...CUSTOMER_SUBMISSION_RULES,
            });
            say('Collection customer_submissions: đã có');
        } catch (err) { warn('customer_submissions — cập nhật quyền', err); }
    }

    // ===== 1d. signup_requests — người dùng tự đăng ký, admin duyệt/kích hoạt =====
    let signupRequestsCol = byName.get(SIGNUP_REQUESTS);
    if (!signupRequestsCol) {
        try {
            signupRequestsCol = await createCollection({
                name: SIGNUP_REQUESTS, type: 'base',
                fields: [
                    F.id(), F.text('name', 160, true), F.text('email', 180, true),
                    F.text('phone', 80), F.text('note', 500),
                    { name: 'status', type: 'select', values: ['pending', 'approved', 'rejected'], maxSelect: 1, required: true },
                    F.num('requested_ms'), F.rel('team', teamsCol.id, 1),
                    F.rel('user', usersCol.id, 1), F.rel('reviewed_by', usersCol.id, 1), F.num('reviewed_ms'),
                    F.date('created', false), F.date('updated', true),
                ],
                indexes: [
                    `CREATE INDEX \`idx_signup_status\` ON \`${SIGNUP_REQUESTS}\` (\`status\`, \`requested_ms\`)`,
                    `CREATE INDEX \`idx_signup_email\` ON \`${SIGNUP_REQUESTS}\` (\`email\`)`,
                ],
                ...SIGNUP_REQUEST_RULES,
            });
            say('Collection signup_requests: đã tạo (đăng ký chờ admin duyệt)');
        } catch (err) {
            warn('signup_requests — tạo collection', err);
        }
    } else {
        try {
            const have = new Set(signupRequestsCol.fields.map(f => f.name));
            const missing = [
                F.text('name', 160, true), F.text('email', 180, true), F.text('phone', 80), F.text('note', 500),
                { name: 'status', type: 'select', values: ['pending', 'approved', 'rejected'], maxSelect: 1, required: true },
                F.num('requested_ms'), F.rel('team', teamsCol.id, 1),
                F.rel('user', usersCol.id, 1), F.rel('reviewed_by', usersCol.id, 1), F.num('reviewed_ms'),
            ].filter(f => !have.has(f.name));
            if (missing.length) {
                signupRequestsCol = await updateCollection(signupRequestsCol.id, {
                    fields: [...signupRequestsCol.fields, ...missing],
                });
                say(`signup_requests: thêm ${missing.length} cột`);
            }
            const signupIndexes = [
                `CREATE INDEX \`idx_signup_status\` ON \`${SIGNUP_REQUESTS}\` (\`status\`, \`requested_ms\`)`,
                `CREATE INDEX \`idx_signup_email\` ON \`${SIGNUP_REQUESTS}\` (\`email\`)`,
            ];
            const haveIdx = new Set((signupRequestsCol.indexes || []).map(idxName));
            signupRequestsCol = await updateCollection(signupRequestsCol.id, {
                indexes: [...(signupRequestsCol.indexes || []), ...signupIndexes.filter(x => !haveIdx.has(idxName(x)))],
                ...SIGNUP_REQUEST_RULES,
            });
            say('Collection signup_requests: đã có');
        } catch (err) { warn('signup_requests — cập nhật quyền', err); }
    }

    // ===== 1e. experience_posts — video/bài kinh nghiệm user gửi, admin duyệt public =====
    let experiencePostsCol = byName.get(EXPERIENCE_POSTS);
    const experienceFieldsWanted = [
        F.id(), F.rel('owner', usersCol.id, 1, true, true), F.text('owner_name', 160),
        F.text('category', 120, true), F.text('type', 40), F.text('title', 220, true),
        F.text('desc', 600), F.text('detail_url', 1000, true), F.text('embed_url', 1000),
        { name: 'status', type: 'select', values: ['pending', 'public', 'rejected'], maxSelect: 1, required: true },
        F.num('submitted_ms'), F.rel('reviewed_by', usersCol.id, 1), F.num('reviewed_ms'),
        F.date('created', false), F.date('updated', true),
    ];
    const experienceIndexes = [
        `CREATE INDEX \`idx_experience_status_time\` ON \`${EXPERIENCE_POSTS}\` (\`status\`, \`submitted_ms\`)`,
        `CREATE INDEX \`idx_experience_owner_status\` ON \`${EXPERIENCE_POSTS}\` (\`owner\`, \`status\`)`,
    ];
    if (!experiencePostsCol) {
        try {
            experiencePostsCol = await createCollection({
                name: EXPERIENCE_POSTS, type: 'base',
                fields: experienceFieldsWanted,
                indexes: experienceIndexes,
                ...EXPERIENCE_POST_RULES,
            });
            say('Collection experience_posts: đã tạo (video user gửi chờ admin duyệt)');
        } catch (err) {
            warn('experience_posts — tạo collection', err);
        }
    } else {
        try {
            const have = new Set(experiencePostsCol.fields.map(f => f.name));
            const missing = experienceFieldsWanted.filter(f => !have.has(f.name));
            if (missing.length) {
                experiencePostsCol = await updateCollection(experiencePostsCol.id, {
                    fields: [...experiencePostsCol.fields, ...missing],
                });
                say(`experience_posts: thêm ${missing.length} cột`);
            }
            const haveIdx = new Set((experiencePostsCol.indexes || []).map(idxName));
            experiencePostsCol = await updateCollection(experiencePostsCol.id, {
                indexes: [...(experiencePostsCol.indexes || []), ...experienceIndexes.filter(x => !haveIdx.has(idxName(x)))],
                ...EXPERIENCE_POST_RULES,
            });
            say('Collection experience_posts: đã có');
        } catch (err) { warn('experience_posts — cập nhật quyền', err); }
    }

    // ===== 2b. deletions — dấu xoá, để xoá THẬT mà máy offline vẫn xoá theo =====
    const deletionsCol = byName.get(DELETIONS);
    if (deletionsCol) {
        try {
            await updateCollection(deletionsCol.id, DELETION_RULES);
            say('Collection deletions: đã có, đã khóa khỏi tài khoản khách');
        } catch (err) { warn('deletions — cập nhật quyền', err); }
    } else {
        try {
            await createCollection({
                name: DELETIONS, type: 'base',
                fields: [
                    F.id(), F.text('item_id', 60, true), F.text('kind', 20),
                    F.num('at'), F.text('by', 120),
                    F.date('created', false), F.date('updated', true),
                ],
                indexes: [`CREATE UNIQUE INDEX \`idx_del_item\` ON \`${DELETIONS}\` (\`item_id\`)`],
                // Mọi NHÂN VIÊN phải đọc được dấu xoá để máy họ xoá theo. Khách hàng
                // không tham gia sync nội bộ nên không có lý do đọc/ghi bảng này.
                ...DELETION_RULES,
            });
            say('Collection deletions: đã tạo (xoá thật + dấu xoá)');
        } catch (err) {
            warn('deletions — tạo collection', err);
        }
    }

    // ===== 2. shares =====
    const sharesCol = byName.get(SHARES);
    if (sharesCol) {
        try {
            await updateCollection(sharesCol.id, SHARE_RULES);
            say('Collection shares: đã có, đã khóa thao tác của tài khoản khách');
        } catch (err) { warn('shares — cập nhật quyền', err); }
    } else {
        const sharesBody = {
            name: SHARES, type: 'base',
            fields: [
                F.id('[a-zA-Z0-9]{10}', 10, 'a-zA-Z0-9'),
                F.rel('owner', usersCol.id, 1, true, true),
                F.text('project_id', 60), F.text('title', 200),
                { name: 'payload', type: 'json', maxSize: 5_000_000 },
                { name: 'expires', type: 'date' }, F.bool('revoked'),
                F.date('created', false), F.date('updated', true),
            ],
            indexes: ['CREATE INDEX `idx_shares_owner` ON `shares` (`owner`)'],
            ...SHARE_RULES,
        };
        try {
            await createCollection(sharesBody);
            say('Collection shares: đã tạo (mã 10 ký tự)');
        } catch {
            sharesBody.fields[0] = F.id();
            await createCollection(sharesBody);
            say('Collection shares: đã tạo (mã 15 ký tự — bản PB cũ)');
        }
    }

    // ===== 3. survey_items: TẠO MỚI nếu chưa có, hoặc PATCH thêm cột còn thiếu =====
    let surveyCol = byName.get(COL);

    const V3_FIELDS = [
        { name: 'scope', type: 'select', values: ['private', 'team'], maxSelect: 1 },
        F.rel('team', teamsCol.id, 1),
        F.num('updated_ms'),
        F.bool('deleted'),
        F.num('rev'),
        F.num('schema_v'),
        {
            name: 'photo', type: 'file', maxSelect: 1, maxSize: 6_000_000, protected: true,
            mimeTypes: ['image/jpeg', 'image/png', 'image/webp'], thumbs: [],
        },
        F.text('photo_hash', 64),
        F.text('owner_name', 120),
    ];

    const SURVEY_RULES = {
        listRule: READ_RULE, viewRule: READ_RULE,
        createRule: SURVEY_CREATE_RULE,
        updateRule: WRITE_RULE,
        // Quản trị xoá được cả bản ghi của người khác. Nếu chỉ chủ sở hữu xoá được thì
        // dữ liệu của người đã nghỉ việc thành rác vĩnh viễn, không ai dọn nổi.
        deleteRule: SURVEY_DELETE_RULE,
    };

    if (!surveyCol) {
        // Fresh install: tạo luôn với đầy đủ schema v3
        surveyCol = await createCollection({
            name: COL, type: 'base',
            fields: [
                F.rel('owner', usersCol.id, 1, true, true),
                F.text('item_id', 60, true),
                F.text('kind', 20),
                F.text('project_id', 60),
                F.text('name', 255),
                { name: 'data', type: 'json', maxSize: 20_000_000 },
                ...V3_FIELDS,
                F.date('created', false), F.date('updated', true),
            ],
            indexes: WANT_INDEXES,
            ...SURVEY_RULES,
        });
        say(`Collection ${COL}: đã tạo mới với đầy đủ schema v3`);
    } else {
        // Patch: chỉ thêm những cột còn thiếu
        const existing = new Set(surveyCol.fields.map(f => f.name));
        const toAdd = V3_FIELDS.filter(f => !existing.has(f.name));

        const haveIdx = new Set((surveyCol.indexes || []).map(idxName));
        let newIndexes = WANT_INDEXES.filter(sql => !haveIdx.has(idxName(sql)));

        // Unique index (owner,item_id): kiểm trùng trước để không hỏng lượt PATCH
        if (newIndexes.some(sql => idxName(sql) === 'idx_si_owner_item')) {
            const recs = await listAllRecords(COL, 'id,owner,item_id');
            const seen = new Map();
            let dup = 0;
            for (const r of recs) {
                const k = `${r.owner}/${r.item_id}`;
                if (seen.has(k)) dup++; else seen.set(k, r.id);
            }
            if (dup > 0) {
                newIndexes = newIndexes.filter(sql => idxName(sql) !== 'idx_si_owner_item');
                say(`Bỏ qua unique index: có ${dup} bản ghi trùng (owner, item_id) — dọn trong PB Admin trước`);
            }
        }

        // BƯỚC 1 — CHỈ thêm cột, tuyệt đối không kèm rule.
        //
        // Đây là chỗ đã làm hỏng cả việc chia sẻ theo team: SURVEY_RULES tham chiếu
        // `scope` và `team.members.id`, mà PocketBase soi rule theo trạng thái HIỆN TẠI
        // của collection. Gửi cột mới và rule dùng chính cột đó trong một lượt thì nó
        // thấy `team` chưa tồn tại và từ chối TOÀN BỘ lượt — survey_items ở nguyên
        // schema cũ, app rơi về chế độ tương thích, và chế độ đó đẩy lên KHÔNG kèm
        // scope/team nên đồng nghiệp không bao giờ đọc được.
        if (toAdd.length) {
            try {
                surveyCol = await updateCollection(surveyCol.id, {
                    fields: [...surveyCol.fields, ...toAdd],
                });
                say(`survey_items: thêm ${toAdd.length} cột (${toAdd.map(f => f.name).join(', ')})`);
            } catch (err) {
                warn('survey_items — thêm nhiều cột một lượt', err);
                // PocketBase từ chối cả request nếu chỉ MỘT field không hợp lệ. Nếu dừng
                // ở đây thì `updated_ms` cũng không được thêm, app tiếp tục báo "chưa nâng
                // schema". Thêm từng cột giúp các cột cốt lõi vẫn vào được và log chỉ rõ
                // cột nào còn kẹt.
                for (const f of toAdd) {
                    const latest = await getCollection(surveyCol.id);
                    if (latest.fields.some(x => x.name === f.name)) {
                        surveyCol = latest;
                        continue;
                    }
                    try {
                        surveyCol = await updateCollection(surveyCol.id, {
                            fields: [...latest.fields, f],
                        });
                        say(`survey_items: thêm cột ${f.name}`);
                    } catch (err2) {
                        surveyCol = latest;
                        warn(`survey_items — thêm cột ${f.name}`, err2);
                    }
                }
            }
        }

        // Luôn đọc lại sau bước thêm từng cột. Nếu không, một cột đã thêm thành công ở
        // lượt fallback vẫn không được dùng để đặt rule/index ngay trong lần bấm này.
        try {
            surveyCol = await getCollection(surveyCol.id);
        } catch { /* giữ bản đang có */ }

        // BƯỚC 2 — giờ cột đã có thật, mới đặt rule và index.
        const nowHas = new Set(surveyCol.fields.map(f => f.name));
        const canTeamRule = nowHas.has('scope') && nowHas.has('team');
        if (!canTeamRule) {
            warn('survey_items — quyền theo team', new Error(
                'thiếu cột scope/team nên chưa đặt được quyền đọc chung team'));
        } else if (newIndexes.length || surveyCol.listRule !== READ_RULE) {
            try {
                await updateCollection(surveyCol.id, {
                    indexes: [...(surveyCol.indexes || []), ...newIndexes],
                    ...SURVEY_RULES,
                });
                say(`survey_items: đặt quyền đọc chung team, ${newIndexes.length} index`);
            } catch (err) {
                // Bỏ index ra thử lại: index chỉ để chạy nhanh, còn rule mới là thứ quyết
                // định đồng nghiệp có đọc được dữ liệu hay không.
                try {
                    await updateCollection(surveyCol.id, SURVEY_RULES);
                    say('survey_items: đặt quyền đọc chung team (bỏ qua index)');
                } catch (err2) {
                    warn('survey_items — đặt quyền', err2);
                }
            }
        } else {
            say('survey_items: đã đủ cột và quyền');
        }
    }

    // ===== 4. Team MKG + nạp toàn bộ user =====
    const users = await listAllRecords('users', 'id,email');
    const memberIds = users.map(u => u.id);
    const found = await api(`collections/${TEAMS}/records?perPage=1&${q(`slug='${TEAM_SLUG}'`)}`);
    let team;
    if (found.items?.length) {
        team = found.items[0];
        // KHÔNG nạp lại toàn bộ user vào MKG ở những lần chạy sau. Nạp tất cả chỉ đúng
        // cho lần đầu di trú dữ liệu cũ; chạy lại khi công ty đã chia Đội 1/Đội 2 thì nó
        // ném mọi người trở lại một team chung, và "đội nào xem đội đó" tan luôn. Sau lần
        // đầu, việc gán người vào team là do quản trị quyết trong màn Quản lý team.
        say(`Team MKG: đã có, ${(team.members || []).length} thành viên (giữ nguyên phân đội)`);
    } else {
        team = await api(`collections/${TEAMS}/records`, {
            method: 'POST',
            body: JSON.stringify({ name: 'MKG', slug: TEAM_SLUG, members: memberIds }),
        });
        say(`Team MKG: đã tạo với ${memberIds.length} thành viên`);
    }

    // ===== 5. Backfill record cũ (chỉ khi survey_items đã tồn tại trước) =====
    // `kind` cần cho bước dọn bên dưới: dấu xoá phải ghi đúng project/doc, nếu không máy
    // khác xoá sai chỗ (xoá doc trong khi thứ bị xoá là cả dự án).
    const recs = await listAllRecords(COL, 'id,item_id,kind,updated_ms,scope,team,rev,schema_v,data,deleted');
    let done = 0;
    for (const r of recs) {
        const ms = Number(r.data?.updatedAt) || 0;
        const isDel = !!r.data?._deleted;
        const patch = {};
        if (!r.updated_ms && ms) patch.updated_ms = ms;
        if (!r.scope) patch.scope = SCOPE_DEFAULT;
        // KHÔNG gán bừa mọi bản ghi cũ vào MKG. Làm vậy là ném cả kho dự án của công ty
        // vào một team chung — ngược hẳn với "đội nào xem đội đó". Để trống thì bản ghi
        // tạm thời chỉ chủ sở hữu đọc được, và lượt sync kế tiếp trên máy CỦA HỌ tự gắn
        // đúng team của họ (xem điều kiện scopeChanged trong fullSync).
        if (!r.rev) patch.rev = 1;
        if (!r.schema_v) patch.schema_v = 2;
        if (isDel && !r.deleted) patch.deleted = true;
        if (!Object.keys(patch).length) continue;
        try {
            await api(`collections/${COL}/records/${r.id}`, { method: 'PATCH', body: JSON.stringify(patch) });
            done++;
            if (done % 25 === 0) onProgress?.(`Đang cập nhật dữ liệu cũ: ${done}/${recs.length}`);
        } catch (err) {
            console.warn('backfill', r.id, err.message);
        }
    }
    if (recs.length) say(`Dữ liệu cũ: cập nhật ${done}/${recs.length} bản ghi`);

    // ===== 6. Dọn hẳn bản ghi đã xoá mềm =====
    // Đây là thứ quản trị vẫn thấy sau khi người dùng đã xoá: bản ghi cùng ảnh nằm nguyên
    // trên cloud, chỉ mang cờ `deleted`. Xoá thật, giữ lại dấu ở bảng deletions để máy nào
    // còn bản cũ trong máy vẫn xoá theo chứ không đẩy lên lại.
    const soft = recs.filter(r => r.deleted || r.data?._deleted);
    if (soft.length) {
        let purged = 0;
        await mapLimit(soft, SYNC_LIMIT, async (r) => {
            try {
                await putDeletion(r.item_id, r.kind || 'doc', Number(r.updated_ms) || Number(r.data?.updatedAt) || 0, 'dọn hệ thống');
                await api(`collections/${COL}/records/${r.id}`, { method: 'DELETE' });
                purged++;
            } catch (err) {
                console.warn('purge', r.id, err.message);
            }
        });
        say(`Dọn hẳn ${purged}/${soft.length} bản ghi đã xoá (kèm ảnh)`);
    }

    // Nạp lại team vào phiên hiện tại để app dùng được ngay, không cần đăng nhập lại.
    await refreshTeam().catch(() => {});
    let finalState = null;
    try {
        finalState = await inspectBackend();
        if (!finalState.ready) {
            const msg = `Backend chưa sẵn sàng: ${inspectSummary(finalState)}`;
            warnings.push(msg);
            log.push(`⚠ ${msg}`);
        }
    } catch (err) {
        const msg = `Không kiểm tra lại được backend: ${err.message}`;
        warnings.push(msg);
        log.push(`⚠ ${msg}`);
    }
    say(finalState?.ready
        ? 'Xong — backend đã đủ schema mới'
        : 'Chưa xong — còn thiếu schema, xem chi tiết bên dưới');
    return { log, warnings, ready: !!finalState?.ready, inspect: finalState };
}

/**
 * Gom toàn bộ survey_items về một chủ sở hữu và một đội.
 *
 * Cần vì lớp "nhận dữ liệu chưa đăng nhập" (db.setAccount) đưa cả kho dự án của công ty
 * sang tài khoản NÀO đăng nhập đầu tiên trên máy đó. Hệ quả: một KTS bỗng là chủ sở hữu
 * 32 dự án, và vì deleteRule bám theo owner nên chỉ họ xoá được.
 *
 * Chạy được nhờ superuser bỏ qua API rule. Trả về { moved, skipped, conflicts }.
 */
export async function reassignAllToOwner(identityId, teamId, onProgress) {
    requireSuperuser();
    if (!identityId) throw new PbError('Chưa xác định được danh tính Founder trong bảng `users`', 400);
    const p = (m) => onProgress?.(m);

    p('Đang đọc toàn bộ bản ghi...');
    const recs = await listAllRecords(COL, 'id,item_id,owner,scope,team');
    const name = ownerName();

    // Unique index (owner, item_id): nếu Founder ĐÃ có bản ghi cùng item_id thì đổi owner
    // của bản kia sang Founder sẽ đụng index và cả lượt PATCH đổ. Phát hiện trước, bỏ qua
    // và báo ra chứ không âm thầm làm hỏng.
    const ownedByTarget = new Set(recs.filter(r => r.owner === identityId).map(r => r.item_id));
    const conflicts = [];
    let moved = 0, skipped = 0;

    const todo = recs.filter(r => r.owner !== identityId || r.team !== teamId || r.scope !== 'team');
    let done = 0;
    await mapLimit(todo, SYNC_LIMIT, async (r) => {
        const patch = {};
        if (r.owner !== identityId) {
            if (ownedByTarget.has(r.item_id)) {
                conflicts.push(r.item_id);
                skipped++;
                return;
            }
            patch.owner = identityId;
            patch.owner_name = name;
        }
        if (r.scope !== 'team') patch.scope = 'team';
        if (teamId && r.team !== teamId) patch.team = teamId;
        if (!Object.keys(patch).length) return;
        try {
            await api(`collections/${COL}/records/${r.id}`, { method: 'PATCH', body: JSON.stringify(patch) });
            moved++;
        } catch (err) {
            skipped++;
            console.warn('reassign', r.id, err.message);
        } finally {
            p(`Đang chuyển ${++done}/${todo.length}...`);
        }
    });
    return { total: recs.length, moved, skipped, conflicts };
}

// ===== Cấp sẵn tài khoản cho tổ khảo sát =====
// PIN giao ban đầu dùng chung để phát cho nhanh; mỗi người TỰ ĐỔI sau khi nhận máy
// (changePin). Chừng nào chưa ai đổi thì cột `owner` trên bản ghi chưa đáng tin, vì
// ai cũng đăng nhập được vào tên người khác — nên UI phải nhắc việc đổi PIN.
export const SEED_PIN_KTS = '1111';
export const SEED_PIN_ADMIN = '2222';
export const SEED_DOMAIN = 'mkg.vn';

export const SEED_USERS = [
    { username: 'kts1', name: 'KTS 1', pin: SEED_PIN_KTS },
    { username: 'kts2', name: 'KTS 2', pin: SEED_PIN_KTS },
    { username: 'kts3', name: 'KTS 3', pin: SEED_PIN_KTS },
    { username: 'kts4', name: 'KTS 4', pin: SEED_PIN_KTS },
    { username: 'admin', name: 'Quản trị', pin: SEED_PIN_ADMIN, role: 'admin' },
];

/**
 * Tạo sẵn 4 tài khoản KTS + 1 quản trị, nạp cả vào team MKG.
 *
 * Idempotent nhưng KHÔNG reset PIN của tài khoản đã tồn tại — ai đã đổi PIN riêng thì
 * bấm lại nút này không đá họ ra khỏi máy của chính họ. Trả về danh sách kèm PIN của
 * những tài khoản VỪA tạo, để admin copy đi giao một lần.
 */
export async function provisionUsers(onProgress) {
    requireAdmin();
    const p = (m) => onProgress?.(m);
    const out = [];

    // Team MKG phải có trước, vì tài khoản tạo ra là để vào đó.
    p('Đang kiểm team MKG...');
    let team;
    const foundTeam = await api(`collections/${TEAMS}/records?perPage=1&${q(`slug='${TEAM_SLUG}'`)}`);
    if (foundTeam.items?.length) {
        team = foundTeam.items[0];
    } else {
        team = await api(`collections/${TEAMS}/records`, {
            method: 'POST',
            body: JSON.stringify({ name: 'MKG', slug: TEAM_SLUG, members: [] }),
        });
    }

    for (const u of SEED_USERS) {
        const email = `${u.username}@${SEED_DOMAIN}`;
        p(`Đang tạo ${u.username}...`);
        // Tra theo CẢ username và email: tài khoản có thể đã tạo tay bằng một trong hai.
        let rec = null;
        try {
            const f = await api(`collections/users/records?perPage=1&${q(`username='${esc(u.username)}' || email='${esc(email)}'`)}`);
            rec = f.items?.[0] || null;
        } catch (err) {
            // `username` chưa có trên collection → lọc theo mỗi email.
            const f = await api(`collections/users/records?perPage=1&${q(`email='${esc(email)}'`)}`);
            rec = f.items?.[0] || null;
            console.warn('provisionUsers filter:', err.message);
        }

        if (rec) {
            // Chỉ vá phần THIẾU (tên, quyền admin), tuyệt đối không đụng tới mật khẩu.
            const patch = {};
            if (u.role && rec.role !== u.role) patch.role = u.role;
            if (!rec.name) patch.name = u.name;
            if (!rec.username) patch.username = u.username;
            if (Object.keys(patch).length) {
                rec = await api(`collections/users/records/${rec.id}`, { method: 'PATCH', body: JSON.stringify(patch) });
            }
            out.push({ username: u.username, email, name: rec.name || u.name, role: rec.role || '', created: false, pin: null });
        } else {
            const password = pinToPassword(u.pin);
            const created = await api('collections/users/records', {
                method: 'POST',
                body: JSON.stringify({
                    email, password, passwordConfirm: password,
                    username: u.username, name: u.name,
                    ...(u.role ? { role: u.role } : {}),
                    emailVisibility: true, verified: true,
                }),
            });
            rec = created;
            out.push({ username: u.username, email, name: u.name, role: u.role || '', created: true, pin: u.pin });
        }

        if (rec && !(team.members || []).includes(rec.id)) {
            team = await api(`collections/${TEAMS}/records/${team.id}`, {
                method: 'PATCH',
                body: JSON.stringify({ members: [...(team.members || []), rec.id] }),
            });
        }
    }

    await refreshTeam().catch(() => {});
    return { team: { id: team.id, name: team.name }, users: out };
}

// ===== Thư viện 2D & 3D dùng chung (Backend Catalog Admin) =====

export function isFadiTeam(t) {
    if (!t) return false;
    const slug = String(t.slug || '').trim().toLowerCase();
    const name = String(t.name || '').trim();
    return slug === 'fadi' || slug.startsWith('fadi-') || /\bfadi\b/i.test(name);
}

export function isCurrentAccountFadi() {
    if (!isLoggedIn()) return false;
    if (isCustomer()) {
        const cid = customerTeamId();
        const t = myTeams().find(x => x.id === cid);
        return isFadiTeam(t);
    }
    if (isFadiTeam(myTeam())) return true;
    const email = String(me()?.email || '').toLowerCase();
    const uname = String(me()?.username || '').toLowerCase();
    if (/fadi/.test(uname) || /^fadi[@._-]|@fadi\./.test(email)) return true;
    return false;
}

/**
 * Tải cấu hình thư viện 2D & 3D tùy biến từ PocketBase (nếu collection tồn tại).
 * catalogKey: `'global'` (chung) hoặc `'fadi'` (Thư viện FADI).
 * Trả về `null` nếu offline, chưa đăng nhập hoặc chưa tạo collection trên server.
 */
export async function fetchCloudCatalog(catalogKey = 'global', { knownUpdatedAt = 0 } = {}) {
    if (!isLoggedIn()) return null;
    const key = String(catalogKey || 'global').trim() || 'global';
    try {
        if (knownUpdatedAt > 0) {
            const meta = await api(
                `collections/${FURNITURE_CATALOG}/records?perPage=1&fields=id,catalog_key,updated_ms&${q(`catalog_key='${esc(key)}'`)}`
            );
            const recMeta = meta?.items?.[0];
            if (!recMeta) return null;
            if (Number(recMeta.updated_ms || 0) > 0 && Number(recMeta.updated_ms) <= knownUpdatedAt) {
                return null;
            }
        }
        const res = await api(
            `collections/${FURNITURE_CATALOG}/records?perPage=1&${q(`catalog_key='${esc(key)}'`)}`
        );
        const rec = res?.items?.[0];
        if (!rec) return null;
        return typeof rec.payload === 'string' ? JSON.parse(rec.payload) : (rec.payload || null);
    } catch {
        return null;
    }
}

/**
 * Đẩy snapshot thư viện 2D & 3D lên PocketBase theo `catalogKey` (`'global'` hoặc `'fadi'`).
 * Nếu đang đăng nhập quyền superuser và collection chưa tồn tại, tự tạo collection.
 */
export async function pushCloudCatalog(payload, catalogKey = 'global') {
    if (!isLoggedIn()) return { ok: false, reason: 'Chưa đăng nhập PocketBase' };
    const key = String(catalogKey || 'global').trim() || 'global';
    try {
        let existing = null;
        try {
            const res = await api(
                `collections/${FURNITURE_CATALOG}/records?perPage=1&${q(`catalog_key='${esc(key)}'`)}`
            );
            existing = res?.items?.[0] || null;
        } catch (err) {
            if (err?.status === 404 && isSuperuser()) {
                await createCollection({
                    name: FURNITURE_CATALOG,
                    type: 'base',
                    fields: [
                        F.id(),
                        F.text('catalog_key', 64, true),
                        { name: 'payload', type: 'json', maxSize: 20_000_000 },
                        F.num('updated_ms'),
                        F.text('updated_by', 160),
                    ],
                    indexes: [
                        `CREATE UNIQUE INDEX \`idx_furniture_catalog_key\` ON \`${FURNITURE_CATALOG}\` (\`catalog_key\`)`,
                    ],
                    listRule: '@request.auth.id != ""',
                    viewRule: '@request.auth.id != ""',
                    createRule: IS_ADMIN,
                    updateRule: IS_ADMIN,
                    deleteRule: IS_ADMIN,
                });
            } else {
                throw err;
            }
        }
        const body = {
            catalog_key: key,
            payload,
            updated_ms: payload?.updatedAt || now(),
            updated_by: ownerName() || ownerId() || '',
        };
        if (existing?.id) {
            await api(`collections/${FURNITURE_CATALOG}/records/${existing.id}`, {
                method: 'PATCH',
                body: JSON.stringify(body),
            });
        } else {
            await api(`collections/${FURNITURE_CATALOG}/records`, {
                method: 'POST',
                body: JSON.stringify(body),
            });
        }
        return { ok: true };
    } catch (err) {
        return { ok: false, reason: sdkMsg(err) };
    }
}

// ===== Backup Cloudflare -> Google Drive & tai snapshot =====

export async function fetchBackupStatus() {
    requireAdmin();
    return api('backup/status', { method: 'GET' }, 1);
}

export async function runCloudBackupNow(opts = {}) {
    requireAdmin();
    return api('backup/run', {
        method: 'POST',
        body: JSON.stringify(opts || {}),
    }, 1);
}

export async function downloadBackupSnapshot() {
    requireAdmin();
    const auth = getAuth();
    const res = await fetch(`${BASE}/api/backup/download`, {
        headers: auth?.token ? { Authorization: auth.token } : {},
    });
    if (!res.ok) throw new PbError(`Khong tai duoc backup (${res.status})`, res.status);
    const blob = await res.blob();
    const disp = res.headers.get('content-disposition') || '';
    const m = disp.match(/filename="?([^"]+)"?/i);
    const filename = m?.[1] || `mkg-khaosat-backup-${new Date().toISOString().slice(0, 10)}.json.gz`;
    return { blob, filename };
}

// ===== Cầu nối Web <-> SketchUp (Mặt bằng + Kho Ván + QR) =====

export async function enqueueSketchUp(targetType, itemId, projectId = '', title = '') {
    if (!isLoggedIn()) throw new PbError('Cần đăng nhập để đẩy sang SketchUp', 401);
    return api('sketchup/queue', {
        method: 'POST',
        body: JSON.stringify({
            target_type: targetType,
            item_id: itemId,
            project_id: projectId,
            title,
        }),
    }, 1);
}

export async function fetchSketchupBridge() {
    if (!isLoggedIn()) throw new PbError('Cần đăng nhập để xem Kho ván Cloud', 401);
    return api('sketchup/bridge', { method: 'GET' }, 1);
}

export async function syncBoardQr(doc) {
    if (!isLoggedIn()) throw new PbError('Cần đăng nhập để tạo mã QR trên Cloud', 401);
    return api('board-qr/sync', {
        method: 'POST',
        body: JSON.stringify({
            item_id: doc?.id,
            project_id: doc?.projectId || '',
            doc,
        }),
    }, 1);
}

export async function fetchPublicBoardQr(qrId) {
    const res = await fetch(`${BASE}/api/board-qr/public/${encodeURIComponent(qrId)}`);
    if (!res.ok) {
        let msg = `Không tìm thấy tấm ván (${res.status})`;
        try {
            const j = await res.json();
            if (j?.message) msg = j.message;
        } catch { /* ignore */ }
        throw new PbError(msg, res.status);
    }
    return res.json();
}

export async function updateBoardQrStatus(qrId, { market_status, location, photo_data_url, description } = {}) {
    if (!isLoggedIn()) throw new PbError('Cần đăng nhập để cập nhật kho ván', 401);
    const payload = { market_status, location };
    if (photo_data_url !== undefined) payload.photo_data_url = photo_data_url;
    if (description !== undefined) payload.description = description;
    return api(`board-qr/${encodeURIComponent(qrId)}/status`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
    }, 1);
}

export async function deleteBoardQr(idOrDocId) {
    if (!isLoggedIn()) throw new PbError('Cần đăng nhập để xóa tấm ván khỏi Kho Cloud', 401);
    return api(`board-qr/${encodeURIComponent(String(idOrDocId || '').trim())}`, {
        method: 'DELETE',
    }, 1);
}

export function boardQrFileUrl(qrId, fmt = 'skp') {
    return `${BASE}/api/board-qr/public/${encodeURIComponent(qrId)}/file?fmt=${encodeURIComponent(fmt)}`;
}
