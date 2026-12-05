import React, { useState, useEffect, useRef, useCallback, lazy, Suspense } from 'react';
import ProjectsScreen from './screens/ProjectsScreen';
import ProjectScreen from './screens/ProjectScreen';
import PlanEditor from './screens/PlanEditor';
import PhotoEditor from './screens/PhotoEditor';
import BoardEditor from './screens/BoardEditor';
import CutoutEditor from './screens/CutoutEditor';
import BoardInventoryScreen from './screens/BoardInventoryScreen';
import BoardMarketScreen from './screens/BoardMarketScreen';
import ExperienceScreen from './screens/ExperienceScreen';
import LoginScreen from './screens/LoginScreen';
import CustomerLoginScreen from './screens/CustomerLoginScreen';
import CustomerHomeScreen from './screens/CustomerHomeScreen';
import SyncStatusSheet from './ui/SyncStatusSheet';
import ShareSheet from './ui/ShareSheet';
import TeamAdminSheet from './ui/TeamAdminSheet';
import CustomerInboxSheet from './ui/CustomerInboxSheet';
import ShareViewer from './screens/ShareViewer';
import BoardQrViewer from './screens/BoardQrViewer';
import QrScannerModal from './ui/QrScannerModal';
import { ToastHost, toast } from './ui/Toast';
import * as db from './lib/db';
import * as pb from './lib/pb';
import { newProject, newPlanDoc, newPhotoDoc, newBoardDoc } from './lib/planModel';
import { newCutoutDoc, makeCutoutThumb, SURFACE_PRESETS } from './lib/cutoutModel';
import { fileToPhoto, makePlanThumb } from './lib/image';
import { genId } from './lib/geometry';
import { getCurrentLocation } from './lib/location';
import {
    initCatalogStore, applyCatalogSyncPayload, applyFadiCatalogSyncPayload,
    getCatalogUpdatedAt, getFadiCatalogUpdatedAt,
    isFadiLibraryEnabled, setCatalogContext,
} from './lib/furnitureCatalog';

const CatalogAdminScreen = lazy(() => import('./screens/CatalogAdminScreen'));

/** Đọc tham số share từ URL: ?s=<code> (mới) hoặc ?view=<base64> (link cũ đã gửi ra). */
function readShareParam() {
    const sp = new URLSearchParams(window.location.search);
    const code = sp.get('s');
    if (code) return { code };
    const v = sp.get('view');
    if (!v) return null;
    try {
        // URLSearchParams giải '+' thành khoảng trắng — link cũ build bằng btoa nên
        // phải trả '+' về trước khi atob, nếu không mọi link cũ đều vỡ.
        const b64 = v.replace(/ /g, '+').replace(/-/g, '+').replace(/_/g, '/');
        return { data: JSON.parse(decodeURIComponent(escape(atob(b64)))) };
    } catch {
        try { return { data: JSON.parse(atob(v.replace(/ /g, '+'))) }; } catch { return { error: true }; }
    }
}

const customerPortalRequested = () => new URLSearchParams(window.location.search).get('customer') === '1';
const readQrParam = () => {
    const q = new URLSearchParams(window.location.search).get('qr');
    return q ? q.trim() : '';
};
const backendRequested = () => {
    const sp = new URLSearchParams(window.location.search);
    if (sp.get('backend') === '1') return true;
    const h = (window.location.hash || '').toLowerCase();
    return h === '#backend' || h === '#/backend' || h === '#catalog-admin' || h === '#/catalog-admin';
};
const BOARD_INVENTORY_PROJECT_NAME = 'Kho ván tồn';
const isInventoryProject = (p) => p?.boardInventory === true || p?.name === BOARD_INVENTORY_PROJECT_NAME;

function buildProjectStats(allDocs) {
    const stats = {};
    const thumbScore = {};
    for (const doc of allDocs) {
        if (doc.type === 'board') continue;
        const projectId = String(doc.projectId || '');
        if (!projectId) continue;
        const item = stats[projectId] || { photos: 0, plans: 0, cutouts: 0, total: 0, thumb: null, thumbType: null };
        if (doc.type === 'photo') item.photos += 1;
        if (doc.type === 'plan') item.plans += 1;
        if (doc.type === 'cutout') item.cutouts += 1;
        item.total += 1;
        if (doc.thumb) {
            const t = Number(doc.updatedAt || doc.createdAt || 0);
            const score = doc.type === 'photo' ? t + 1_000_000_000_000 : t;
            if (score >= (thumbScore[projectId] || 0)) {
                item.thumb = doc.thumb;
                item.thumbType = doc.type;
                thumbScore[projectId] = score;
            }
        }
        stats[projectId] = item;
    }
    return stats;
}

export default function App() {
    const [projects, setProjects] = useState(null); // null = đang tải
    const [route, setRoute] = useState(() => (backendRequested() ? { screen: 'catalog-admin' } : { screen: 'projects' }));
    const [docs, setDocs] = useState([]);           // doc của dự án đang mở
    const [projectStats, setProjectStats] = useState({});
    const [syncBusy, setSyncBusy] = useState(false);
    const [syncMsg, setSyncMsg] = useState(null);
    const [syncError, setSyncError] = useState(null);
    const [lastSyncAt, setLastSyncAt] = useState(null);
    const [showSyncStatus, setShowSyncStatus] = useState(false);
    const [showTeamAdmin, setShowTeamAdmin] = useState(false);
    const [showCustomerInbox, setShowCustomerInbox] = useState(false);
    const [customerInboxCount, setCustomerInboxCount] = useState(0);
    const [boardMarketCount, setBoardMarketCount] = useState(0);
    const [boardMarketDocs, setBoardMarketDocs] = useState([]);
    const [submittingId, setSubmittingId] = useState(null);
    const [shareFor, setShareFor] = useState(null); // project object
    const [account, setAccount] = useState(() => pb.me());
    const share = useRef(readShareParam()).current;
    const [qrViewId, setQrViewId] = useState(() => readQrParam());
    const [qrScanOpen, setQrScanOpen] = useState(false);
    const customerPortal = useRef(customerPortalRequested()).current;

    const projectsRef = useRef([]);
    useEffect(() => { projectsRef.current = projects || []; }, [projects]);
    const routeRef = useRef(route);
    useEffect(() => { routeRef.current = route; }, [route]);
    const docsRef = useRef([]);
    useEffect(() => { docsRef.current = docs; }, [docs]);

    const saveTimers = useRef(new Map()); // docId -> timeout (doc đang có sửa chưa lưu)
    const syncTimer = useRef(null);       // trigger sync có debounce
    const syncBusyRef = useRef(false);    // chặn sync chạy trùng (tránh stale closure)
    const syncAgain = useRef(false);      // có thay đổi mới trong lúc đang sync
    const storeReady = useRef(false);
    const nextBackgroundSync = useRef(0);
    const syncFailures = useRef(0);

    const syncCloudCatalogs = useCallback(({ force = false } = {}) => {
        if (!pb.isLoggedIn() || pb.isCustomer()) return;
        const knownGlobal = force ? 0 : getCatalogUpdatedAt();
        const knownFadi = force ? 0 : getFadiCatalogUpdatedAt();
        pb.fetchCloudCatalog('global', { knownUpdatedAt: knownGlobal })
            .then(p => p && applyCatalogSyncPayload(p, { force }))
            .catch(() => {});
        pb.fetchCloudCatalog('fadi', { knownUpdatedAt: knownFadi })
            .then(p => p && applyFadiCatalogSyncPayload(p, { force }))
            .catch(() => {});
    }, []);

    const syncFadiContext = useCallback((projObj = null) => {
        const projTeam = projObj?.teamId
            ? pb.myTeams().find(t => t.id === projObj.teamId)
            : null;
        const inFadi = pb.isCurrentAccountFadi() || pb.isFadiTeam(projTeam);
        setCatalogContext({ inFadi });
        return inFadi;
    }, []);

    // Đồng bộ ngữ cảnh FADI theo tài khoản / dự án đang mở
    useEffect(() => {
        const activeProj = route.projectId && Array.isArray(projects)
            ? projects.find(p => p.id === route.projectId)
            : null;
        syncFadiContext(activeProj);
        if (pb.isLoggedIn() && !pb.isCustomer()) {
            pb.fetchCloudCatalog('fadi').then(p => p && applyFadiCatalogSyncPayload(p)).catch(() => {});
        }
    }, [account, route.projectId, projects, syncFadiContext]);

    const clearProtectedState = () => {
        setProjects([]);
        setDocs([]);
        setProjectStats({});
        setBoardMarketDocs([]);
        setBoardMarketCount(0);
        setCustomerInboxCount(0);
        storeReady.current = false;
    };

    const refreshCustomerInboxCount = async () => {
        if (!pb.isLoggedIn() || pb.isCustomer()) { setCustomerInboxCount(0); return; }
        try {
            const items = await pb.listCustomerSubmissions();
            setCustomerInboxCount(items.filter(x => x.status === 'submitted').length);
        } catch (err) { console.warn('customer inbox:', err.message); }
    };

    const refreshBoardMarketCount = async () => {
        try {
            const all = await db.listAllDocs();
            setBoardMarketCount(all.filter(d => d.type === 'board' && d.board?.market?.listed).length);
        } catch (err) { console.warn('board market count:', err.message); }
    };

    const refreshProjectStats = async () => {
        try {
            setProjectStats(buildProjectStats(await db.listAllDocs()));
        } catch (err) { console.warn('project stats:', err.message); }
    };

    // ===== Boot =====
    useEffect(() => {
        if (share || qrViewId) return; // chế độ xem link chia sẻ / tem QR: không chạm dữ liệu local
        initCatalogStore().catch(() => {});
        (async () => {
            try {
                if (!pb.isLoggedIn()) {
                    setAccount(null);
                    clearProtectedState();
                    return;
                }
                // Xác thực token thật với server trước khi tin là đang đăng nhập — xem
                // pb.ensureSession(): PocketBase trả 200 rỗng cho token hết hạn, nên nếu chỉ
                // tin localStorage thì app báo "đã sync" trong khi thực tế là khách.
                // Phân biệt "đủ 30 ngày" với "token bị thu hồi" — ensureSession đã xoá auth
                // nên phải đọc cờ TRƯỚC, không thì chỉ báo được thông điệp chung chung.
                const expired = pb.sessionExpired();
                if (!(await pb.ensureSession(true))) {
                    setAccount(null);
                    clearProtectedState();
                    toast(expired
                        ? `Phiên đã dùng đủ ${pb.SESSION_DAYS} ngày — đăng nhập lại bằng PIN`
                        : 'Phiên đăng nhập hết hạn — đăng nhập lại để đồng bộ', 'err');
                    return;
                }
                if (pb.isCustomer()) await pb.refreshCustomerProfile().catch(() => {});
                setAccount(pb.me());
                // Mở store đúng tài khoản TRƯỚC khi đọc bất cứ gì (xem db.js — lớp user).
                // setAccount tự cứu kho anon còn sót từ những lần login lỗi của bản cũ.
                const sw = await db.setAccount(pb.myId(), {
                    adoptAnon: !customerPortal && !pb.isCustomer(),
                });
                setProjects(await db.loadProjects());
                refreshBoardMarketCount();
                refreshProjectStats();
                storeReady.current = true;
                if (sw.adopted) toast(`Đã khôi phục ${sw.adopted} mục làm trước khi đăng nhập`, 'ok');
                if (!pb.isCustomer() && !customerPortal) {
                    syncAll(true);
                    refreshCustomerInboxCount(); syncFadiContext(); syncCloudCatalogs();
                }
            } catch (err) {
                // Fail closed: không đọc dữ liệu khi phiên không chắc chắn hợp lệ. Kho cũ
                // vẫn còn trong IndexedDB và sẽ được mở lại sau khi đăng nhập thành công.
                pb.logout();
                setAccount(null);
                clearProtectedState();
                toast('Chưa gắn được dữ liệu vào tài khoản — bản trên máy vẫn được giữ nguyên. Hãy đăng nhập lại.', 'err');
                console.warn('boot data recovery:', err);
            }
        })();
        history.replaceState(backendRequested() ? { screen: 'catalog-admin' } : { screen: 'projects' }, '');
        const onPop = (e) => setRoute(e.state || (backendRequested() ? { screen: 'catalog-admin' } : { screen: 'projects' }));
        const onHash = () => { if (backendRequested()) setRoute({ screen: 'catalog-admin' }); };
        window.addEventListener('popstate', onPop);
        window.addEventListener('hashchange', onHash);
        const onVisible = () => {
            if (document.visibilityState === 'visible' && pb.isLoggedIn() && !pb.isCustomer() && !customerPortal) {
                syncAll(true);
                refreshCustomerInboxCount();
                syncCloudCatalogs();
            }
        };
        const onOnline = () => {
            if (pb.isLoggedIn() && !pb.isCustomer() && !customerPortal) {
                syncAll(true);
                refreshCustomerInboxCount();
            }
        };
        document.addEventListener('visibilitychange', onVisible);
        window.addEventListener('online', onOnline);
        // Máy thứ hai có thể luôn mở app, không phát sinh online/visibilitychange.
        // Kiểm tra định kỳ; backend cũ/lỗi mạng được giãn nhịp để tránh tải dồn.
        const poll = setInterval(() => {
            if (storeReady.current && !syncBusyRef.current && !customerPortal
                && document.visibilityState === 'visible' && navigator.onLine !== false
                && pb.isLoggedIn() && !pb.isCustomer() && Date.now() >= nextBackgroundSync.current) {
                syncAll(true);
                syncCloudCatalogs();
            }
        }, 30_000);
        return () => {
            clearInterval(poll);
            window.removeEventListener('popstate', onPop);
            window.removeEventListener('hashchange', onHash);
            document.removeEventListener('visibilitychange', onVisible);
            window.removeEventListener('online', onOnline);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const navigate = (r) => {
        setRoute(r);
        history.pushState(r, '');
    };
    const goBack = () => history.back();

    // ===== Dirty flag + sync có debounce =====
    const markDirty = (kind, item) => {
        // Bản nháp của khách chỉ rời điện thoại khi họ chủ động bấm Gửi. Không đưa nó
        // vào outbox survey_items nội bộ và không auto-sync trong lúc đang đo.
        if (pb.isCustomer()) return;
        db.markPending(item.id, kind).catch(err => {
            console.warn('mark pending:', err);
            toast('Không ghi được hàng đợi đồng bộ trên máy — hãy thử lại trước khi đóng app.', 'err');
        });
        if (!pb.isLoggedIn()) return;
        if (syncTimer.current) clearTimeout(syncTimer.current);
        syncTimer.current = setTimeout(() => {
            syncTimer.current = null;
            syncAll(true);
        }, 5000);
    };

    // ===== Projects =====
    // Mọi lần ghi đều đọc-sửa-ghi qua db.mutateProjects: sync chạy 10-60s, nếu ghi từ
    // ảnh chụp cũ thì dự án tạo chen vào giữa sẽ bị xóa mất.
    const persistProjects = async (fn) => {
        const next = await db.mutateProjects(fn);
        setProjects(next);
        return next;
    };

    const createProject = async (name) => {
        // ownerId() chứ không phải myId(): với tài khoản superuser, myId() là id trong
        // bảng _superusers — không khớp với owner thật sự sẽ ghi lên cloud (xem pb.js).
        const p = {
            ...newProject(name), ownerId: pb.ownerId() || null,
            teamId: pb.isCustomer() ? pb.customerTeamId() : null,
            customerDraft: pb.isCustomer() || undefined,
            updatedAt: pb.now(), createdAt: pb.now(),
        };
        await persistProjects(list => [p, ...list]);
        markDirty('project', p);
        setDocs([]);
        navigate({ screen: 'project', projectId: p.id });
    };

    const renameProject = async (id, name) => {
        const list = await persistProjects(l => l.map(p => p.id === id ? { ...p, name, updatedAt: pb.now() } : p));
        const p = list.find(x => x.id === id);
        if (p) markDirty('project', p);
    };

    // team = { id, name } khi scope='team' (ProjectsScreen truyền team cụ thể khi có >1
    // lựa chọn; bỏ trống thì giữ team cũ của dự án, hoặc team chính nếu dự án chưa có).
    const setProjectScope = async (id, scope, team) => {
        const list = await persistProjects(l => l.map(p => p.id === id
            ? { ...p, scope, teamId: scope === 'team' ? (team?.id || p.teamId || null) : null, updatedAt: pb.now() }
            : p));
        const p = list.find(x => x.id === id);
        if (!p) return;
        // Đổi phạm vi phải đẩy lại CẢ doc của dự án (record doc mang scope riêng), nên
        // ghi ý định xuống đĩa — offline lúc này thì lần sync sau vẫn làm.
        const meta = await db.getMeta();
        const dirty = new Set([...(meta.scopeDirty || []), String(id)]);
        await db.setMeta({ scopeDirty: [...dirty] });
        markDirty('project', p);
        toast(scope === 'team' ? `Đã chia sẻ cho team ${team?.name || pb.myTeam()?.name || 'MKG'}` : 'Đã chuyển về riêng tư', 'ok');
        if (pb.isLoggedIn() && !pb.isCustomer()) syncAll(true);
    };

    /**
     * Gắn lại team cho TOÀN BỘ dự án rồi đẩy lại.
     *
     * Cần vì bản ghi đẩy lên lúc collection `teams` chưa tồn tại có `team` rỗng: chúng
     * nằm trên cloud, chủ sở hữu vẫn thấy (khớp nhánh `owner`), nhưng rule đọc theo team
     * không khớp nên đồng nghiệp không thấy gì — và không có lỗi nào hiện ra.
     */
    const repairTeamShare = async () => {
        const team = pb.myTeam();
        if (!team) { toast('Tài khoản này chưa thuộc team nào — vào Quản lý team để gắn vào team trước', 'err'); return; }
        const list = await db.mutateProjects(cur => cur.map(p =>
            (p.scope || pb.SCOPE_DEFAULT) === 'team'
                ? { ...p, scope: 'team', teamId: team.id }
                : p));
        setProjects(list);
        const ids = list.filter(p => p.scope === 'team').map(p => String(p.id));
        const meta = await db.getMeta();
        await db.setMeta({ scopeDirty: [...new Set([...(meta.scopeDirty || []), ...ids])] });
        toast(`Đang gắn ${ids.length} dự án vào team ${team.name} và đẩy lại...`, 'ok');
        await syncAll(false);
    };

    const deleteProject = async (id) => {
        const docIds = await db.deleteProjectDocs(id);
        await persistProjects(l => l.filter(p => p.id !== id));
        refreshProjectStats();
        // Tombstone ghi cho MỌI lần xóa, kể cả offline / chưa đăng nhập — nếu không thì
        // sync sau kéo bản trên cloud về và dự án "hồi sinh".
        const at = pb.now();
        await db.addTombstone(String(id), 'project', at);
        for (const docId of docIds) await db.addTombstone(String(docId), 'doc', at);
        toast('Đã xóa dự án', 'ok');
        if (pb.isLoggedIn() && !pb.isCustomer()) syncAll(true);
    };

    // ===== Mở dự án / doc =====
    const openProject = async (id) => {
        setDocs(await db.listDocs(id));
        navigate({ screen: 'project', projectId: id });
    };

    const openDoc = (doc) => {
        navigate({
            screen: doc.type === 'plan' ? 'plan' : doc.type === 'board' ? 'board' : doc.type === 'cutout' ? 'cutout' : 'photo',
            projectId: doc.projectId,
            docId: doc.id,
        });
    };

    const openBoardMarket = async () => {
        const all = await db.listAllDocs();
        const boardDocs = all.filter(d => d.type === 'board');
        setBoardMarketDocs(boardDocs);
        setBoardMarketCount(boardDocs.filter(d => d.board?.market?.listed).length);
        navigate({ screen: 'board-market' });
    };

    const openBoardInventory = async () => {
        const all = await db.listAllDocs();
        const boardDocs = all.filter(d => d.type === 'board');
        setBoardMarketDocs(boardDocs);
        setBoardMarketCount(boardDocs.filter(d => d.board?.market?.listed).length);
        navigate({ screen: 'board-inventory' });
    };

    const openMarketBoard = async (doc) => {
        setDocs(await db.listDocs(doc.projectId));
        navigate({ screen: 'board', projectId: doc.projectId, docId: doc.id });
    };

    const ensureInventoryProject = async (at = pb.now()) => {
        let project = projectsRef.current.find(isInventoryProject);
        if (!project) {
            project = {
                ...newProject(BOARD_INVENTORY_PROJECT_NAME),
                name: BOARD_INVENTORY_PROJECT_NAME,
                boardInventory: true,
                ownerId: pb.ownerId() || null,
                scope: pb.isLoggedIn() ? 'team' : 'private',
                teamId: pb.myTeam()?.id || null,
                createdAt: at,
                updatedAt: at,
            };
            await persistProjects(list => [project, ...list]);
            markDirty('project', project);
        }
        return project;
    };

    const createInventoryBoardDoc = async () => {
        const at = pb.now();
        const project = await ensureInventoryProject(at);
        const all = await db.listAllDocs();
        const count = all.filter(d => d.type === 'board').length + 1;
        const doc = { ...newBoardDoc(project.id, `Ván tồn ${count}`), createdAt: at, updatedAt: at };
        await db.putDoc(doc);
        refreshBoardMarketCount();
        setDocs(await db.listDocs(project.id));
        setBoardMarketDocs([...all.filter(d => d.type === 'board'), doc]);
        markDirty('doc', doc);
        navigate({ screen: 'board', projectId: project.id, docId: doc.id });
    };

    const quickCreateBoardDoc = async (payload = {}, { openEditor = false } = {}) => {
        const at = pb.now();
        const project = await ensureInventoryProject(at);
        const all = await db.listAllDocs();
        const count = all.filter(d => d.type === 'board').length + 1;
        const base = newBoardDoc(project.id, payload.code || `Ván tồn ${count}`);
        let doc = {
            ...base,
            name: payload.code || base.name,
            board: {
                ...base.board,
                ...(payload.code ? { code: payload.code } : null),
                ...(payload.material ? { material: payload.material } : null),
                ...(payload.thickness ? { thickness: Number(payload.thickness) } : null),
                ...(payload.color !== undefined ? { color: payload.color } : null),
                ...(payload.location ? { location: payload.location } : null),
                ...(Array.isArray(payload.outline) ? { outline: payload.outline } : null),
                ...(payload.description ? { description: payload.description } : null),
                ...(payload.photoThumb ? { photoThumb: payload.photoThumb } : null),
            },
            createdAt: at,
            updatedAt: at,
        };
        await db.putDoc(doc);
        refreshBoardMarketCount();
        setDocs(await db.listDocs(project.id));
        setBoardMarketDocs([doc, ...all.filter(d => d.type === 'board' && d.id !== doc.id)]);
        markDirty('doc', doc);
        if (pb.isLoggedIn() && !pb.isCustomer()) {
            pb.syncBoardQr(doc).then(async (res) => {
                if (res?.qr_id && doc.board?.qrId !== res.qr_id) {
                    const withQr = { ...doc, board: { ...doc.board, qrId: res.qr_id } };
                    await db.putDoc(withQr);
                    setBoardMarketDocs(prev => prev.map(x => x.id === withQr.id ? withQr : x));
                }
            }).catch(() => {});
        }
        if (openEditor) {
            navigate({ screen: 'board', projectId: project.id, docId: doc.id });
        } else {
            toast(`Đã thêm ${doc.board?.code || doc.name} vào kệ ${doc.board?.location || 'A1'}`, 'ok');
        }
        return doc;
    };

    // ===== Lưu doc =====
    const updateDoc = useCallback((doc) => {
        setDocs(prev => prev.map(d => d.id === doc.id ? doc : d));
        if (doc.type === 'board') {
            setBoardMarketDocs(prev => {
                const idx = prev.findIndex(x => x.id === doc.id);
                return idx >= 0 ? prev.map(x => x.id === doc.id ? doc : x) : [doc, ...prev];
            });
        }
        const timers = saveTimers.current;
        if (timers.has(doc.id)) clearTimeout(timers.get(doc.id));
        timers.set(doc.id, setTimeout(async () => {
            timers.delete(doc.id);
            // Stamp updatedAt tại ĐÚNG MỘT CHỖ. Trước đây các nhánh đổi settings/view gọi
            // onChange mà không bump updatedAt → thay đổi không bao giờ push, rồi bị pull
            // ghi đè bằng bản cloud cũ.
            const toSave = {
                ...doc,
                updatedAt: pb.now(),
                ...(doc.type === 'plan' ? { thumb: makePlanThumb(doc.plan) } : null),
                ...(doc.type === 'cutout' ? { thumb: makeCutoutThumb(doc.cutout) } : null),
            };
            try {
                // Phải chờ IndexedDB xác nhận trước khi đánh dấu pending/sync. Nếu bỏ
                // await, login có thể chuyển store trong lúc save còn treo và lỗi ghi bị
                // nuốt, khiến UI có dữ liệu nhưng lần mở sau không còn.
                await db.putDoc(toSave);
                if (toSave.type === 'board') {
                    refreshBoardMarketCount();
                    setBoardMarketDocs(prev => {
                        const idx = prev.findIndex(x => x.id === toSave.id);
                        return idx >= 0 ? prev.map(x => x.id === toSave.id ? toSave : x) : [toSave, ...prev];
                    });
                    if (pb.isLoggedIn() && !pb.isCustomer()) {
                        pb.syncBoardQr(toSave).catch(() => {});
                    }
                } else refreshProjectStats();
                setDocs(prev => prev.map(d => d.id === toSave.id ? toSave : d));
                markDirty('doc', toSave);
                if (syncBusyRef.current) syncAgain.current = true;
            } catch (err) {
                console.warn('save doc:', err);
                toast('Không lưu được thay đổi trên máy — dữ liệu vẫn đang mở, hãy thử lại trước khi thoát.', 'err');
            }
        }, 400));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const createPlanDoc = async () => {
        const projectId = routeRef.current.projectId;
        const count = docsRef.current.filter(d => d.type === 'plan').length + 1;
        const location = await getCurrentLocation();
        const doc = {
            ...newPlanDoc(projectId, `Mặt bằng ${count}`),
            ...(location ? { location } : null),
            createdAt: pb.now(),
            updatedAt: pb.now(),
        };
        await db.putDoc(doc);
        refreshProjectStats();
        setDocs(prev => [...prev, doc]);
        markDirty('doc', doc);
        navigate({ screen: 'plan', projectId, docId: doc.id });
    };

    const createBoardDoc = async () => {
        const projectId = routeRef.current.projectId;
        const count = docsRef.current.filter(d => d.type === 'board').length + 1;
        const doc = { ...newBoardDoc(projectId, `Ván tồn ${count}`), createdAt: pb.now(), updatedAt: pb.now() };
        await db.putDoc(doc);
        refreshBoardMarketCount();
        setDocs(prev => [...prev, doc]);
        markDirty('doc', doc);
        navigate({ screen: 'board', projectId, docId: doc.id });
    };

    const createCutoutDoc = async (presetKey = 'lavabo_top') => {
        const projectId = routeRef.current.projectId;
        const count = docsRef.current.filter(d => d.type === 'cutout').length + 1;
        const preset = SURFACE_PRESETS.find(s => s.key === presetKey);
        const raw = newCutoutDoc(projectId, `${preset?.name || 'Đo lỗ'} ${count}`, presetKey);
        const doc = {
            ...raw,
            thumb: makeCutoutThumb(raw.cutout),
            createdAt: pb.now(),
            updatedAt: pb.now(),
        };
        await db.putDoc(doc);
        refreshProjectStats();
        setDocs(prev => [...prev, doc]);
        markDirty('doc', doc);
        navigate({ screen: 'cutout', projectId, docId: doc.id });
    };

    const importPhotos = async (files) => {
        const projectId = routeRef.current.projectId;
        let count = docsRef.current.filter(d => d.type === 'photo').length;
        const created = [];
        const location = await getCurrentLocation();
        for (const f of files) {
            try {
                const photo = await fileToPhoto(f);
                count++;
                const doc = {
                    ...newPhotoDoc(projectId, `Ảnh ${count}`, photo),
                    ...(location ? { location } : null),
                    createdAt: pb.now(),
                    updatedAt: pb.now(),
                };
                await db.putDoc(doc);
                created.push(doc);
                markDirty('doc', doc);
            } catch (err) {
                console.warn('import photo:', err);
                toast(`Không đọc được ảnh ${f.name}`, 'err');
            }
        }
        if (!created.length) return;
        refreshProjectStats();
        setDocs(prev => [...prev, ...created]);
        if (created.length === 1) navigate({ screen: 'photo', projectId, docId: created[0].id });
        else toast(`Đã thêm ${created.length} ảnh`, 'ok');
    };

    const renameDoc = async (id, name) => {
        const doc = docsRef.current.find(d => d.id === id);
        if (!doc) return;
        const next = { ...doc, name, updatedAt: pb.now() };
        setDocs(prev => prev.map(d => d.id === id ? next : d));
        await db.putDoc(next);
        markDirty('doc', next);
    };

    const deleteDoc = async (id) => {
        const deletingBoard = boardMarketDocs.find(d => d.id === id)
            || docsRef.current.find(d => d.id === id && d.type === 'board');
        setDocs(prev => prev.filter(d => d.id !== id));
        setBoardMarketDocs(prev => prev.filter(d => d.id !== id));
        await db.deleteDoc(id);
        refreshBoardMarketCount();
        refreshProjectStats();
        await db.addTombstone(String(id), 'doc', pb.now());
        if (deletingBoard && pb.isLoggedIn() && !pb.isCustomer()) {
            pb.deleteBoardQr(deletingBoard.board?.qrId || id).catch(() => {});
        }
        toast('Đã xóa', 'ok');
        if (pb.isLoggedIn() && !pb.isCustomer()) syncAll(true);
    };

    // ===== Khách gửi → nhân viên duyệt =====
    const submitCustomerProject = async (project) => {
        if (!pb.isCustomer() || submittingId) return;
        setSubmittingId(project.id);
        try {
            // Editor lưu debounce 400 ms. Chờ lượt đó vào hàng đợi rồi đọc qua db queue
            // để snapshot gửi đi chắc chắn chứa nét đo cuối cùng.
            if (saveTimers.current.size) {
                await new Promise(resolve => setTimeout(resolve, 450));
                await db.loadProjects();
            }
            const projectDocs = await db.listDocs(project.id);
            const sent = await pb.submitCustomerSurvey({ project, docs: projectDocs });
            const next = await db.mutateProjects(list => list.map(p => p.id === project.id
                ? { ...p, customerSubmittedAt: sent.submittedAt || pb.now(), customerSubmissionId: sent.id,
                    customerSubmissionKey: sent.submissionKey }
                : p));
            setProjects(next);
            toast('Đã gửi dữ liệu cho nhân viên phụ trách', 'ok');
        } catch (err) {
            toast('Chưa gửi được: ' + err.message + '. Bản trên điện thoại vẫn được giữ nguyên.', 'err');
        } finally { setSubmittingId(null); }
    };

    const importCustomerSubmission = async (submission) => {
        if (!submission?.payload?.project || !Array.isArray(submission.payload.docs)) {
            throw new Error('Gói dữ liệu khách gửi không hợp lệ');
        }
        const existed = projectsRef.current.find(p => p.customerSubmissionId === submission.id);
        if (existed) {
            await pb.reviewCustomerSubmission(submission.id, 'imported');
            toast('Submission này đã có trong dự án', 'ok');
            return existed;
        }

        const at = pb.now();
        const source = submission.payload.project;
        const projectId = genId('p');
        const project = {
            ...source,
            id: projectId,
            name: source.name || submission.title,
            ownerId: pb.ownerId(), ownerName: pb.ownerName(),
            scope: 'team', teamId: submission.team,
            customerSubmissionId: submission.id,
            customerSourceProjectId: submission.sourceProjectId,
            customerName: submission.customerName,
            createdAt: at, updatedAt: at,
        };
        const importedDocs = submission.payload.docs.map(d => ({
            ...d, id: genId('d'), projectId, createdAt: at, updatedAt: at,
        }));

        // Ghi local + outbox trước, rồi mới đánh dấu submission đã nhập. Nếu mạng rớt
        // sau đó, dữ liệu vẫn nằm trên máy nhân viên và sync tiếp ở lần sau.
        const next = await db.mutateProjects(list => [project, ...list]);
        for (const doc of importedDocs) await db.putDoc(doc);
        await db.markPending(project.id, 'project');
        for (const doc of importedDocs) await db.markPending(doc.id, 'doc');
        setProjects(next);
        refreshProjectStats();
        await pb.reviewCustomerSubmission(submission.id, 'imported');
        setCustomerInboxCount(n => Math.max(0, n - 1));
        toast(`Đã nhập khảo sát của ${submission.customerName || 'khách hàng'}`, 'ok');
        syncAll(true);
        return project;
    };

    // ===== Sync =====
    const syncAll = async (silent, options = {}) => {
        if (!storeReady.current || !pb.isLoggedIn() || pb.isCustomer()) return;
        if (syncBusyRef.current) { syncAgain.current = true; return; }
        if (navigator.onLine === false) {
            if (!silent) toast('Không có mạng — sẽ tự đồng bộ khi có lại', 'err');
            return;
        }
        syncBusyRef.current = true;
        syncAgain.current = false;
        setSyncBusy(true);
        setSyncError(null);
        try {
            // Founder có thể thêm tài khoản vào team SAU khi người dùng đã đăng nhập —
            // dò lại để không phải đăng xuất/đăng nhập mới thấy dữ liệu chung.
            // Team chưa dựng không được chặn tải dữ liệu đã có trên cloud.
            if (!pb.myTeam()) await pb.refreshTeam().catch(() => {});
            const [localProjects, localDocs, tombstones, meta] = await Promise.all([
                db.loadProjects(), db.listAllDocs(), db.getTombstones(), db.getMeta(),
            ]);
            const res = await pb.fullSync(
                {
                    projects: localProjects,
                    docs: localDocs,
                    tombstones,
                    scopeDirty: meta.scopeDirty || [],
                    recoverRemote: !!options.recoverRemote,
                },
                setSyncMsg,
            );

            const delDocSet = new Set(res.deletedDocs.map(String));
            const delProjSet = new Set(res.deletedProjects.map(String));

            // Áp dữ liệu kéo về: đọc-sửa-ghi để không đè lên dự án tạo trong lúc đang sync.
            if (res.pulledProjects.length || delProjSet.size) {
                const recoveredProjectIds = new Set(res.pulledProjects
                    .filter(p => p.recoveredFromDocs || p.recoveredFromCloud)
                    .map(p => String(p.id)));
                const pulledProjects = res.pulledProjects.map(({ recoveredFromDocs, recoveredFromCloud, ...p }) => p);
                const next = await persistProjects(cur => {
                    const map = new Map(cur.map(p => [String(p.id), p]));
                    for (const p of pulledProjects) map.set(String(p.id), { ...map.get(String(p.id)), ...p });
                    for (const id of delProjSet) map.delete(id);
                    return [...map.values()].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
                });
                if (!res.readOnly) {
                    for (const id of recoveredProjectIds) await db.markPending(id, 'project');
                    if (recoveredProjectIds.size) syncAgain.current = true;
                }
                for (const id of delProjSet) await db.deleteProjectDocs(id);
                projectsRef.current = next;
            }

            // Doc đang có sửa chưa lưu (còn timer) thì KHÔNG ghi đè — bản local mới hơn,
            // lần sync sau sẽ đẩy lên.
            let skippedOpen = 0;
            for (const d of res.pulledDocs) {
                if (saveTimers.current.has(d.id)) { skippedOpen++; continue; }
                await db.putDoc(d);
            }
            for (const id of delDocSet) await db.deleteDoc(id);
            if (res.pulledDocs.some(d => d.type === 'board') || delDocSet.size) refreshBoardMarketCount();
            refreshProjectStats();

            if (res.clearedTombstones.length) await db.removeTombstones(res.clearedTombstones);
            if (res.scopeSynced.length) {
                const done = new Set(res.scopeSynced.map(String));
                // Đọc lại meta: người dùng có thể đổi phạm vi dự án khác trong lúc sync chạy,
                // lọc theo snapshot cũ sẽ xóa mất ý định đó.
                const fresh = await db.getMeta();
                await db.setMeta({ scopeDirty: (fresh.scopeDirty || []).filter(id => !done.has(String(id))) });
            }

            // Chỉ xóa pending cho item đã đẩy được (item lỗi giữ lại để thử tiếp).
            const pending = await db.getPending();
            if (!res.readOnly && pending.length) {
                const failSet = new Set(res.failedIds);
                const toClear = pending.filter(p => !failSet.has(p.item_id)).map(p => p.item_id);
                await db.clearPending(toClear);
            }

            const failCount = res.failedIds.length + res.pullFailed.length;
            syncFailures.current = failCount ? syncFailures.current + 1 : 0;
            nextBackgroundSync.current = Date.now() + (res.readOnly ? 120_000
                : failCount ? Math.min(300_000, 30_000 * 2 ** Math.min(syncFailures.current, 4)) : 30_000);
            setSyncError(res.readOnly ? {
                message: 'Đang ở chế độ chỉ tải về. Các bản sửa trên máy vẫn chờ gửi; máy chủ cần nâng cấp để đồng bộ hai chiều.',
                needsSetup: true, readOnly: true,
            } : failCount ? { message: `${failCount} mục chưa đồng bộ được — app sẽ tự thử lại.`, needsSetup: false } : null);
            if (!res.readOnly && !failCount) {
                const at = pb.now();
                setLastSyncAt(at);
                await db.setMeta({ lastSyncAt: at });
            }

            // Làm mới danh sách doc của dự án đang mở, giữ lại bản in-memory của doc đang sửa.
            const r = routeRef.current;
            if (r.projectId && !delProjSet.has(String(r.projectId))) {
                const fresh = await db.listDocs(r.projectId);
                setDocs(fresh.map(d => saveTimers.current.has(d.id)
                    ? (docsRef.current.find(x => x.id === d.id) || d)
                    : d));
            } else if (r.projectId) {
                setDocs([]);
            }

            const pulled = res.pulledProjects.length + res.pulledDocs.length;
            const remoteDels = delDocSet.size + delProjSet.size;
            const changed = pulled + res.pushed + res.deleted + remoteDels;
            if (failCount > 0) {
                if (!silent) toast(`Sync: ${res.pushed} đẩy lên, ${pulled} tải về — ${failCount} lỗi, sẽ thử lại`, 'err');
            } else if (changed > 0) {
                const bits = [];
                if (pulled) bits.push(`${pulled} tải về`);
                if (res.pushed) bits.push(`${res.pushed} đẩy lên`);
                if (res.deleted || remoteDels) bits.push(`${res.deleted + remoteDels} xóa`);
                if (!silent || pulled || remoteDels) toast(`${res.readOnly ? 'Đã tải từ cloud' : 'Đồng bộ xong'}: ${bits.join(', ')}`, 'ok');
            } else if (!silent) {
                toast(res.readOnly ? 'Đã kiểm tra cloud — các bản sửa vẫn chờ máy chủ nâng cấp để gửi lên' : 'Dữ liệu đã mới nhất', 'ok');
            }
            // Đẩy lên thành công mà đồng nghiệp vẫn không thấy là kiểu lỗi tệ nhất: không
            // có thông báo nào sai, chỉ có người ngồi chờ dữ liệu không bao giờ tới.
            if (res.orphanTeam?.length) {
                toast(`${res.orphanTeam.length} dự án đã lên cloud nhưng CHƯA gắn team — `
                    + 'đồng nghiệp chưa thấy được. Vào Quản lý team & người dùng để gắn tài khoản vào team.', 'err');
            }
            if (skippedOpen && !silent) toast(`${skippedOpen} file đang sửa — giữ bản trên máy`, 'ok');
        } catch (err) {
            syncFailures.current++;
            nextBackgroundSync.current = Date.now() + Math.min(300_000, 30_000 * 2 ** Math.min(syncFailures.current, 4));
            setSyncError({
                message: err.message,
                status: err.status || 0,
                needsSetup: err.status === 503 || /schema|Dựng ngay|customer_submissions|chưa nâng/i.test(err.message || ''),
            });
            if (err.status === 401) {
                setAccount(null); // pb đã xóa phiên — cho chip cloud phản ánh đúng
                toast(err.message, 'err');
            // Lỗi schema phải luôn hiện, kể cả sync nền sau login. Nếu im lặng, người
            // dùng sẽ tưởng đã đẩy xong trong khi dữ liệu vẫn đang chờ an toàn trên máy.
            } else if (!silent || err.status === 503) toast('Lỗi đồng bộ: ' + err.message, 'err');
            console.warn('sync:', err);
        } finally {
            syncBusyRef.current = false;
            setSyncBusy(false);
            setSyncMsg(null);
            // Có thay đổi chen vào lúc đang sync → chạy thêm một lượt để không bỏ sót.
            if (syncAgain.current) {
                syncAgain.current = false;
                setTimeout(() => syncAll(true), 800);
            }
        }
    };

    const login = async (identity, secret, opts = {}) => {
        let authenticated = false;
        let storeSwitched = false;
        try {
            // loginSmart: PIN 4–8 số thì nở thành mật khẩu thật, còn lại coi là mật khẩu
            // thô — nhờ vậy Founder vẫn vào được bằng mật khẩu superuser cũ.
            const user = await pb.loginSmart(identity, secret);
            authenticated = true;
            setSyncError(null);
            if (opts.customerOnly && !pb.isCustomer()) {
                throw new pb.PbError('Đây là tài khoản nhân viên, không phải tài khoản khách hàng', 403);
            }
            const sw = await db.setAccount(user.id, { adoptAnon: !pb.isCustomer() });
            storeSwitched = true;
            storeReady.current = true;
            setAccount(user);
            setProjects(await db.loadProjects());
            refreshBoardMarketCount();
            refreshProjectStats();
            const r = routeRef.current;
            setDocs(r.projectId ? await db.listDocs(r.projectId) : []);
            if (sw.adopted) toast(`Đã khôi phục và gắn ${sw.adopted} mục trên máy vào tài khoản`, 'ok');
            else toast('Đăng nhập thành công', 'ok');
            syncFadiContext();
            if (!pb.isCustomer()) {
                syncAll(true);
                refreshCustomerInboxCount();
                syncCloudCatalogs({ force: true });
            } else if (isFadiLibraryEnabled()) {
                pb.fetchCloudCatalog('fadi').then(p => p && applyFadiCatalogSyncPayload(p, { force: true })).catch(() => {});
            }
            return user;
        } catch (err) {
            // Nếu xác thực đã xong nhưng bước chuyển dữ liệu lỗi, trả về trạng thái chưa
            // đăng nhập. Kho anon vẫn là kho đang mở và chưa bị dọn, nên không tạo ảo giác
            // "login xong mất dữ liệu" cũng không sync nhầm một kho chuyển dở.
            if (authenticated) pb.logout();
            toast(storeSwitched
                ? 'Không thể gắn dữ liệu vào tài khoản. Dữ liệu trên máy vẫn an toàn — hãy thử đăng nhập lại.'
                : err.message, 'err');
            throw err;
        }
    };

    const logout = () => {
        pb.logout();
        setAccount(null);
        setSyncError(null);
        setLastSyncAt(null);
        setSyncMsg(null);
        clearProtectedState();
        setRoute({ screen: 'projects' });
        history.replaceState(backendRequested() ? { screen: 'catalog-admin' } : { screen: 'projects' }, '');
        toast('Đã đăng xuất');
    };

    const pushTargetToSketchUp = async (targetType, targetDoc) => {
        if (!targetDoc?.id) return;
        if (!pb.isLoggedIn() || pb.isCustomer()) {
            toast('Cần đăng nhập tài khoản nhân viên MKG để đẩy sang SketchUp', 'err');
            return;
        }
        try {
            if (saveTimers.current.has(targetDoc.id)) {
                clearTimeout(saveTimers.current.get(targetDoc.id));
                saveTimers.current.delete(targetDoc.id);
            }
            const stamped = { ...targetDoc, updatedAt: pb.now() };
            await db.putDoc(stamped);
            await db.markPending(stamped.id, 'doc');
            await syncAll(true);
            await pb.enqueueSketchUp(targetType, stamped.id, stamped.projectId || '', stamped.name || stamped.board?.code || '');
            toast(
                targetType === 'plan'
                    ? 'Đã đẩy mặt bằng lên hàng chờ — sang SketchUp bấm Nhận từ Cloud để dựng 3D!'
                    : 'Đã đẩy tấm ván lên hàng chờ SketchUp!',
                'ok'
            );
        } catch (err) {
            toast('Chưa đẩy được sang SketchUp: ' + (err.message || 'Lỗi mạng'), 'err');
        }
    };

    // ===== Render =====
    if (qrViewId) {
        return (
            <div className="app">
                <BoardQrViewer
                    qrId={qrViewId}
                    onBackToApp={() => {
                        const cleanSearch = window.location.search.replace(/([?&])qr=[^&]*(&?)/, (_, p1, p2) => (p2 ? p1 : '')).replace(/[?&]$/, '');
                        history.replaceState({ screen: 'projects' }, '', window.location.pathname + cleanSearch);
                        setQrViewId('');
                    }}
                />
                <ToastHost />
            </div>
        );
    }

    if (share) {
        return (
            <div className="app">
                <ShareViewer code={share.code} data={share.data} decodeError={share.error} />
                <ToastHost />
            </div>
        );
    }

    if (customerPortal && !pb.isCustomer()) {
        return (
            <div className="app">
                <CustomerLoginScreen
                    wrongAccount={pb.isLoggedIn()}
                    onLogout={logout}
                onTeamChange={() => { syncFadiContext(); syncCloudCatalogs(); }}
                    onLogin={(identity, pin) => login(identity, pin, { customerOnly: true })}
                />
                <ToastHost />
            </div>
        );
    }

    if (!pb.isLoggedIn()) {
        return (
            <div className="app">
                <LoginScreen onLogin={(identity, secret) => login(identity, secret)} />
                <ToastHost />
            </div>
        );
    }

    if (projects === null) {
        return (
            <div className="loading-screen">
                <div className="loading-spinner" />
                <div>Đang tải...</div>
            </div>
        );
    }

    const currentProject = route.projectId ? projects.find(p => p.id === route.projectId) : null;
    const currentDoc = route.docId ? docs.find(d => d.id === route.docId) : null;
    const surveyProjects = projects.filter(p => !isInventoryProject(p));
    const surveyDocs = docs.filter(d => d.type !== 'board');
    const projectPhotos = surveyDocs.filter(
        d => d.type === 'photo' && String(d.projectId) === String(currentDoc?.projectId || route.projectId || '')
    );
    const switchPhotoDoc = (nextDoc) => {
        if (!nextDoc || nextDoc.id === currentDoc?.id) return;
        const nextRoute = { screen: 'photo', projectId: nextDoc.projectId, docId: nextDoc.id };
        history.replaceState(nextRoute, '');
        setRoute(nextRoute);
    };

    let screen;
    if ((route.screen === 'plan' || route.screen === 'photo' || route.screen === 'board' || route.screen === 'cutout') && currentDoc) {
        screen = route.screen === 'plan'
            ? <PlanEditor key={currentDoc.id} doc={currentDoc} projectName={currentProject?.name || ''} onChange={updateDoc} onBack={goBack} onOpenCatalogAdmin={() => navigate({ screen: 'catalog-admin' })} onPushToSketchUp={(d) => pushTargetToSketchUp('plan', d)} />
            : route.screen === 'board'
                ? <BoardEditor key={currentDoc.id} doc={currentDoc} allBoards={boardMarketDocs} onChange={updateDoc} onBack={goBack} onPushToSketchUp={(d) => pushTargetToSketchUp('board', d)} />
                : route.screen === 'cutout'
                    ? <CutoutEditor key={currentDoc.id} doc={currentDoc} projectName={currentProject?.name || ''} onChange={updateDoc} onBack={goBack} />
                    : <PhotoEditor key={currentDoc.projectId || 'photo-album'} doc={currentDoc} photos={projectPhotos} onSwitchPhoto={switchPhotoDoc} onChange={updateDoc} onBack={goBack} />;
    } else if (route.screen === 'catalog-admin') {
        screen = (
            <Suspense fallback={<div className="loading-screen"><div className="loading-spinner" /><div>Đang mở Backend thư viện…</div></div>}>
                <CatalogAdminScreen
                    onBack={() => {
                        if (backendRequested()) {
                            const cleanSearch = window.location.search.replace(/([?&])backend=1(&?)/, (_, p1, p2) => (p2 ? p1 : '')).replace(/[?&]$/, '');
                            history.replaceState({ screen: 'projects' }, '', window.location.pathname + cleanSearch);
                            setRoute({ screen: 'projects' });
                        } else {
                            goBack();
                        }
                    }}
                />
            </Suspense>
        );
    } else if (route.screen === 'experience') {
        screen = <ExperienceScreen onBack={goBack} />;
    } else if (route.screen === 'board-inventory') {
        screen = (
            <BoardInventoryScreen
                docs={boardMarketDocs}
                projects={projects}
                onBack={goBack}
                onCreateBoard={createInventoryBoardDoc}
                onQuickAddBoard={quickCreateBoardDoc}
                onDeleteBoard={deleteDoc}
                onOpenBoard={openMarketBoard}
                onOpenMarket={openBoardMarket}
                onOpenQrScanner={() => setQrScanOpen(true)}
                onUpdateBoardDoc={updateDoc}
                onPushToSketchUp={(d) => pushTargetToSketchUp('board', d)}
            />
        );
    } else if (route.screen === 'board-market') {
        screen = (
            <BoardMarketScreen
                docs={boardMarketDocs}
                projects={projects}
                onBack={goBack}
                onOpenBoard={openMarketBoard}
                onOpenInventory={openBoardInventory}
            />
        );
    } else if (route.screen !== 'projects' && currentProject) {
        screen = (
            <ProjectScreen
                project={currentProject}
                docs={surveyDocs}
                onBack={goBack}
                onOpenDoc={openDoc}
                onCreatePlan={createPlanDoc}
                onCreateCutout={createCutoutDoc}
                onImportPhotos={importPhotos}
                onRenameProject={renameProject}
                onRenameDoc={renameDoc}
                onDeleteDoc={deleteDoc}
                onOpenExperience={() => navigate({ screen: 'experience' })}
                onOpenCatalogAdmin={() => navigate({ screen: 'catalog-admin' })}
            />
        );
    } else if (pb.isCustomer()) {
        screen = (
            <CustomerHomeScreen
                projects={surveyProjects}
                account={account}
                onOpen={openProject}
                onCreate={createProject}
                onSubmit={submitCustomerProject}
                onLogout={logout}
                onTeamChange={() => { syncFadiContext(); syncCloudCatalogs(); }}
                submittingId={submittingId}
            />
        );
    } else {
        screen = (
            <ProjectsScreen
                projects={surveyProjects}
                projectStats={projectStats}
                account={account}
                syncBusy={syncBusy}
                syncMsg={syncMsg}
                syncError={syncError}
                lastSyncAt={lastSyncAt}
                onOpen={openProject}
                onCreate={createProject}
                onRename={renameProject}
                onDelete={deleteProject}
                onSetScope={setProjectScope}
                onShare={setShareFor}
                onSync={() => syncAll(false)}
                onOpenSyncStatus={() => setShowSyncStatus(true)}
                onOpenTeamAdmin={() => setShowTeamAdmin(true)}
                onOpenCustomerInbox={() => setShowCustomerInbox(true)}
                onOpenExperience={() => navigate({ screen: 'experience' })}
                onOpenCatalogAdmin={() => navigate({ screen: 'catalog-admin' })}
                onOpenBoardInventory={openBoardInventory}
                onOpenBoardMarket={openBoardMarket}
                onOpenQrScanner={() => setQrScanOpen(true)}
                boardMarketCount={boardMarketCount}
                customerInboxCount={customerInboxCount}
                onLogin={login}
                onLogout={logout}
                onTeamChange={() => { syncFadiContext(); syncCloudCatalogs(); }}
            />
        );
    }

    return (
        <div className="app">
            {screen}
            <SyncStatusSheet
                open={showSyncStatus}
                onClose={() => setShowSyncStatus(false)}
                onSync={(opts) => { setShowSyncStatus(false); syncAll(false, opts); }}
                onRepairTeam={async () => { setShowSyncStatus(false); await repairTeamShare(); }}
            />
            <ShareSheet project={shareFor} onClose={() => setShareFor(null)} />
            <TeamAdminSheet
                open={showTeamAdmin}
                onClose={() => setShowTeamAdmin(false)}
                needsSetupHint={!!syncError?.needsSetup}
            />
            <CustomerInboxSheet
                open={showCustomerInbox}
                onClose={() => setShowCustomerInbox(false)}
                onImport={importCustomerSubmission}
            />
            <QrScannerModal
                open={qrScanOpen}
                onClose={() => setQrScanOpen(false)}
                onOpenBoardUrl={(qid) => {
                    setQrScanOpen(false);
                    if (qid) setQrViewId(qid);
                }}
            />
            <ToastHost />
        </div>
    );
}
