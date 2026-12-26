import React, { useState, useRef, useEffect, Suspense, lazy } from 'react';
import { Stage, Layer, Group } from 'react-konva';
import {
    ArrowLeft, Undo2, Redo2, Share2, BrickWall, Ruler, DoorOpen, AppWindow,
    MessageSquareText, Settings2, Trash2, X, Pencil, FlipHorizontal2, Image as ImageIcon, FileDown,
    ClipboardList, Check, Sofa, RotateCw, Maximize2, LayoutTemplate, Frame, Columns3,
    MapPin, Box, Move, Boxes, FileSpreadsheet, RefreshCw, Lock, Unlock,
    Bluetooth, CheckSquare, Calculator, Scissors, LayoutGrid, Compass, Layers, SlidersHorizontal,
} from 'lucide-react';
import PlanGrid from '../plan/PlanGrid';
import RoomFloorsLayer from '../plan/RoomFloorsLayer';
import WallsLayer from '../plan/WallsLayer';
import RoomLabels from '../plan/RoomLabels';
import DrawPreview from '../plan/DrawPreview';
import FurnitureLayer from '../plan/FurnitureLayer';
import FurnitureLibraryPanel from '../plan/FurnitureLibraryPanel';
import ColumnPreview from '../plan/ColumnPreview';
import ElevationView from '../plan/ElevationView';
import {
    catalogItem, defaultSize, subscribeCatalog,
    isFadiContextActive, isFadiLibraryEnabled, setFadiLibraryEnabled,
    listPickerGroups, applyCatalogSyncPayload, applyFadiCatalogSyncPayload,
    getCatalogUpdatedAt, getFadiCatalogUpdatedAt, FURNITURE,
} from '../lib/furnitureCatalog';
import * as pb from '../lib/pb';
import {
    snapFurnitureSmart, resizeFurnitureEdge, resizeFurnitureEdgeByValue,
} from '../lib/magnetSnap';
import NoteMarker from '../photo/NoteMarker';
import Sheet from '../ui/Sheet';
import NumPad from '../ui/NumPad';
import TextSheet from '../ui/TextSheet';
import ChecklistSheet from '../ui/ChecklistSheet';
import Confirm from '../ui/Confirm';
import { toast } from '../ui/Toast';
import {
    genId, dist, snapToGrid, snapOrtho, findNearbyNode,
    applyWallLength, scaleAllWalls, snapToWall, splitWallAtPoint, bboxOfPlan,
    wallSegments, applySegmentLength, applyOpeningWidth, roomFaces, ceilingHeight, openingV,
    applyOpeningVertical, applyCeilingHeight, wallFrame, projectItemOnWall,
    planElevationFaces, placeItemOnWallFrame, elevationMeasureSteps,
    columnTargetAt, columnSizeFromDrag, insertCornerColumn, insertWallColumn, resolveColumnTarget,
    columnParts, resizeColumn, removeColumn, COLUMN_DEFAULT,
    computeNodeLabels, snapNodeDrag, straightenWall, wallInnerSpan,
} from '../lib/geometry';
import { subscribeLaser, getBufferedLaserReading } from '../lib/bluetoothLaser';
import StairSectionModal from '../plan/StairSectionModal';
import {
    LaserMeterModal,
    LaserConnectQuickCard,
    SummaryModal,
    BoqModal,
    CornerAnglesModal,
    RoomFinishesModal,
    RoomArrangeModal,
} from '../plan/PlanToolsModals';
import {
    addWallSegment, deleteWall, moveNode, renameRoom, setRoomFloorMaterial, recomputeRooms,
    addOpening, removeOpening, updateOpening, insertTemplate, unlockWallSegments,
} from '../lib/planModel';
import { loadTemplates, saveTemplateFromRoom, deleteTemplate } from '../lib/roomTemplates';
import { generateDxf } from '../lib/dxf';
import { stageToDataURL, downloadDataURL, downloadText, shareDataURL, stamp } from '../lib/export';
import { formatLocation, getCurrentLocation, hasLocation, openLocationMap } from '../lib/location';

const Room3DView = lazy(() => import('../plan/Room3DView'));
const PlanLayoutModal = lazy(() => import('../plan/PlanLayoutModal'));

const MODES = [
    { id: 'draw', icon: BrickWall, label: 'Tường' },
    { id: 'editKT', icon: Ruler, label: 'Sửa KT' },
    { id: 'door', icon: DoorOpen, label: 'Cửa' },
    { id: 'window', icon: AppWindow, label: 'Cửa sổ' },
    { id: 'column', icon: Columns3, label: 'Cột' },
    { id: 'furniture', icon: Sofa, label: 'Nội thất' },
    { id: 'note', icon: MessageSquareText, label: 'Ghi chú' },
];

export default function PlanEditor({ doc, projectName = '', onChange, onBack, onOpenCatalogAdmin, onPushToSketchUp }) {
    const docRef = useRef(doc);
    useEffect(() => { docRef.current = doc; }, [doc]);
    const [, setCatTick] = useState(0);
    useEffect(() => subscribeCatalog(() => setCatTick(t => t + 1)), []);
    const [showLayoutModal, setShowLayoutModal] = useState(false);

    const [mode, setModeRaw] = useState(doc.plan.walls.length ? 'select' : 'draw');
    const [chain, setChain] = useState(null);
    const [preview, setPreview] = useState(null);
    const [sel, setSel] = useState(null); // {kind:'wall'|'opening'|'note'|'furniture'|'column', id, wallId?}
    const [furnEditId, setFurnEditId] = useState(null); // id món nội thất đang bật chế độ Scale 4 chiều
    const [snapGuides, setSnapGuides] = useState([]); // đường gióng magnet trực quan khi đang kéo
    const [nodeDragGuides, setNodeDragGuides] = useState([]); // đường gióng dóng thẳng khi kéo góc tường
    const [view, setView] = useState(doc.view || null);
    const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
    const [numpad, setNumpad] = useState(null);
    const [textSheet, setTextSheet] = useState(null);
    const [checklistSheet, setChecklistSheet] = useState(null);
    const [confirm, setConfirm] = useState(null);
    const [openingSheet, setOpeningSheet] = useState(null); // {wallId, openingId}
    const [colDrag, setColDrag] = useState(null); // {target, a, b}
    const [showExport, setShowExport] = useState(false);
    const [showSettings, setShowSettings] = useState(false);
    const [showNotes, setShowNotes] = useState(false);
    const [showFurnPicker, setShowFurnPickerRaw] = useState(() => {
        if (typeof window === 'undefined') return false;
        if (!doc.plan.walls.length) return false;
        if (window.innerWidth < 1024) return false;
        try {
            const saved = localStorage.getItem('mkg_lib_panel_open');
            return saved === null ? true : saved === '1';
        } catch {
            return true;
        }
    });
    const setShowFurnPicker = (nextVal) => {
        setShowFurnPickerRaw(prev => {
            const val = typeof nextVal === 'function' ? nextVal(prev) : !!nextVal;
            if (typeof window !== 'undefined' && window.innerWidth >= 1024) {
                try { localStorage.setItem('mkg_lib_panel_open', val ? '1' : '0'); } catch { /* ignore */ }
            }
            return val;
        });
    };
    const [furnSource, setFurnSource] = useState('online');
    const [furnGroup, setFurnGroup] = useState('bedroom');
    const [fadiSyncBusy, setFadiSyncBusy] = useState(false);
    const [showFurnSizes, setShowFurnSizes] = useState(false);
    const [furnRotLock, setFurnRotLock] = useState(() => {
        try { return localStorage.getItem('mkg_furn_rot_lock_v1') === '1'; } catch { return false; }
    });
    const [furnInsertRot, setFurnInsertRot] = useState(() => {
        try {
            const v = Number(localStorage.getItem('mkg_furn_insert_rot_v1'));
            return [0, 90, 180, 270].includes(v) ? v : 0;
        } catch { return 0; }
    });
    const [dimLevel, setDimLevel] = useState(2); // 0=Ẩn, 1=Tường, 2=Chia đoạn cửa, 3=Phủ bì ngoài
    const [seqState, setSeqState] = useState(null); // { wallIds, index } khi Đo lần lượt Mặt bằng
    const [elevSeqState, setElevSeqState] = useState(null); // { wallId, steps, index } khi Đo lần lượt Mặt đứng
    const [continuousMode, setContinuousMode] = useState(false);
    const [continuousKind, setContinuousKind] = useState(null);
    const [laserState, setLaserState] = useState({ status: 'disconnected', lastReading: null });
    const [showLaserModal, setShowLaserModal] = useState(false);
    const [showSummaryModal, setShowSummaryModal] = useState(false);
    const [showBoqModal, setShowBoqModal] = useState(false);
    const [showStairModal, setShowStairModal] = useState(false);
    const [showArrangeModal, setShowArrangeModal] = useState(false);
    const [showToolsSheet, setShowToolsSheet] = useState(false);
    const [angleRoom, setAngleRoom] = useState(null);
    const [finishRoom, setFinishRoom] = useState(null);

    const DIM_LABELS = [
        'DIM 0: Ẩn kích thước tường',
        'DIM 1: Kích thước tường',
        'DIM 2: Tường + chia đoạn cửa',
        'DIM 3: Tường + chia đoạn + phủ bì tổng',
    ];
    const cycleDimLevel = () => {
        setDimLevel(prev => {
            const next = (prev + 1) % 4;
            toast(DIM_LABELS[next], 'ok');
            return next;
        });
    };

    useEffect(() => subscribeLaser(setLaserState), []);

    const toggleDefaultFurnRotLock = () => {
        setFurnRotLock(prev => {
            const next = !prev;
            try { localStorage.setItem('mkg_furn_rot_lock_v1', next ? '1' : '0'); } catch { /* ignore */ }
            toast(next ? 'Đã bật Khoá xoay khi đưa đồ vào — magnet sẽ không tự xoay' : 'Đã tắt Khoá xoay mặc định — magnet tự xoay theo tường', 'ok');
            return next;
        });
    };
    const pickFurnInsertRot = (deg) => {
        setFurnInsertRot(deg);
        try { localStorage.setItem('mkg_furn_insert_rot_v1', String(deg)); } catch { /* ignore */ }
    };

    const pickerGroups = listPickerGroups();
    const activeFurnGroup = pickerGroups.some(g => g.key === furnGroup)
        ? furnGroup
        : (pickerGroups[0]?.key || 'bedroom');
    const inFadiMode = isFadiContextActive();
    const fadiEnabled = isFadiLibraryEnabled();

    const pullFadiFromCloud = async (quiet = false, src = furnSource) => {
        if (fadiSyncBusy) return false;
        if (!pb.isLoggedIn()) {
            if (!quiet) toast('Cần đăng nhập để tải Thư viện từ Cloud', 'err');
            return false;
        }
        setFadiSyncBusy(true);
        try {
            const key = src === 'online' ? 'fadi' : 'global';
            const remote = await pb.fetchCloudCatalog(key);
            if (remote) {
                if (key === 'fadi') applyFadiCatalogSyncPayload(remote, { force: true });
                else applyCatalogSyncPayload(remote, { force: true });
                if (!quiet) {
                    toast(
                        key === 'fadi'
                            ? `Đã cập nhật ${(FURNITURE.fadi || []).length} món Thư viện FADI`
                            : 'Đã cập nhật Thư viện Kho chung từ Cloud',
                        'ok'
                    );
                }
                return true;
            }
            if (!quiet) toast(`Cloud ${key === 'fadi' ? 'FADI' : 'Kho chung'} chưa có mẫu tuỳ biến nào`, 'err');
            return false;
        } catch (err) {
            if (!quiet) toast('Không tải được Cloud: ' + err.message, 'err');
            return false;
        } finally {
            setFadiSyncBusy(false);
        }
    };

    const handleChangeFurnSource = async (nextSrc) => {
        setFurnSource(nextSrc);
        if (nextSrc === 'online' && !isFadiLibraryEnabled()) {
            setFadiLibraryEnabled(true);
        }
        if (pb.isLoggedIn() && !pb.isCustomer()) {
            await pullFadiFromCloud(true, nextSrc);
        }
    };

    // Tự đồng bộ Thư viện Cloud (FADI + Kho chung) mỗi lần mở bảng Thư viện hoặc mở mặt bằng
    useEffect(() => {
        if (!pb.isLoggedIn() || pb.isCustomer()) return;
        if (showFurnPicker) {
            pb.fetchCloudCatalog('fadi', { knownUpdatedAt: getFadiCatalogUpdatedAt() })
                .then(p => p && applyFadiCatalogSyncPayload(p))
                .catch(() => {});
            pb.fetchCloudCatalog('global', { knownUpdatedAt: getCatalogUpdatedAt() })
                .then(p => p && applyCatalogSyncPayload(p))
                .catch(() => {});
        }
    }, [showFurnPicker]);
    const [templates, setTemplates] = useState(null);
    const [roomMenu, setRoomMenu] = useState(null);
    const [elev, setElev] = useState(null); // { roomId, faces:[{wallId,len,label}], wallId }
    const [room3dTarget, setRoom3dTarget] = useState(null); // null | 'all' | roomId
    const [, bumpHist] = useState(0);

    const stageRef = useRef(null);
    const wrapRef = useRef(null);
    const gestureRef = useRef(null);
    const historyRef = useRef({ stack: [{ plan: doc.plan, notes: doc.notes || [], furniture: doc.furniture || [] }], i: 0 });

    // Tự tắt chế độ sửa 4 chiều nếu bỏ chọn hoặc chọn sang đối tượng khác
    useEffect(() => {
        if (furnEditId && (sel?.kind !== 'furniture' || sel.id !== furnEditId)) {
            setFurnEditId(null);
        }
    }, [sel, furnEditId]);

    // ===== Stage sizing =====
    useEffect(() => {
        const el = wrapRef.current;
        if (!el) return;
        const measure = () => setStageSize({ width: el.offsetWidth, height: el.offsetHeight });
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        measure();
        return () => ro.disconnect();
    }, []);

    // ===== Initial view fit =====
    useEffect(() => {
        if (view || !stageSize.width || !stageSize.height) return;
        const bb = bboxOfPlan(doc.plan, doc.notes, doc.furniture);
        let v;
        if (bb && bb.width > 0) {
            const s = Math.min((stageSize.width - 60) / bb.width, (stageSize.height - 60) / bb.height);
            v = { scale: s, x: (stageSize.width - bb.width * s) / 2 - bb.x * s, y: (stageSize.height - bb.height * s) / 2 - bb.y * s };
        } else {
            const FIT = 12000;
            const s = Math.min((stageSize.width - 40) / FIT, (stageSize.height - 40) / FIT);
            v = { scale: s, x: (stageSize.width - FIT * s) / 2, y: (stageSize.height - FIT * s) / 2 };
        }
        setView(v);
    }, [stageSize, view, doc.plan, doc.notes]);

    // ===== Ephemeral state refresh after plan changes =====
    const syncEphemeral = (plan, notes, furniture) => {
        setChain(c => {
            if (!c) return c;
            if (c.anchor.nodeId) {
                const nd = plan.nodes.find(n => n.id === c.anchor.nodeId);
                if (!nd) return null;
                return { anchor: { nodeId: nd.id, x: nd.x, y: nd.y } };
            }
            return c;
        });
        setSel(s => {
            if (!s) return s;
            if (s.kind === 'wall' && !plan.walls.some(w => w.id === s.id)) return null;
            if (s.kind === 'opening') {
                const w = plan.walls.find(x => x.id === s.wallId);
                if (!w || !(w.openings || []).some(o => o.id === s.id)) return null;
            }
            if (s.kind === 'note' && !notes.some(n => n.id === s.id)) return null;
            if (s.kind === 'furniture' && !(furniture || []).some(f => f.id === s.id)) return null;
            return s;
        });
        setElev(e => {
            if (!e) return e;
            const room = (plan.rooms || []).find(r => r.id === e.roomId);
            if (!room) return null;
            const faces = roomFaces(plan, room);
            if (!faces.length) return null;
            const stillThere = faces.some(f => f.wallId === e.wallId);
            return { ...e, faces, wallId: stillThere ? e.wallId : faces[0].wallId };
        });
    };

    // ===== History / commit =====
    const commit = (plan, notes, furniture) => {
        const d = docRef.current;
        const p = plan !== undefined ? plan : d.plan;
        const n = notes !== undefined ? notes : (d.notes || []);
        const f = furniture !== undefined ? furniture : (d.furniture || []);
        const h = historyRef.current;
        h.stack = h.stack.slice(0, h.i + 1);
        h.stack.push({ plan: p, notes: n, furniture: f });
        if (h.stack.length > 50) h.stack.shift();
        h.i = h.stack.length - 1;
        bumpHist(v => v + 1);
        onChange({ ...d, plan: p, notes: n, furniture: f, updatedAt: Date.now() });
        syncEphemeral(p, n, f);
    };

    const applySnapshot = (s) => {
        const f = s.furniture || [];
        onChange({ ...docRef.current, plan: s.plan, notes: s.notes, furniture: f, updatedAt: Date.now() });
        syncEphemeral(s.plan, s.notes, f);
        setPreview(null);
        setOpeningSheet(null);
        setSnapGuides([]);
        bumpHist(v => v + 1);
    };

    const canUndo = historyRef.current.i > 0;
    const canRedo = historyRef.current.i < historyRef.current.stack.length - 1;
    const undo = () => { const h = historyRef.current; if (h.i > 0) { h.i--; applySnapshot(h.stack[h.i]); } };
    const redo = () => { const h = historyRef.current; if (h.i < h.stack.length - 1) { h.i++; applySnapshot(h.stack[h.i]); } };

    // ===== Mode switching =====
    const setMode = (m) => {
        setModeRaw(m);
        setSel(null);
        setFurnEditId(null);
        setContinuousKind(null);
        setSeqState(null);
        setSnapGuides([]);
        setPreview(null);
        setOpeningSheet(null);
        setColDrag(null);
        if (m === 'furniture') {
            setChain(null);
            setShowFurnPicker(v => !v || mode !== 'furniture');
            setModeRaw('select');
            return;
        }
        if (m === 'draw') {
            const plan = docRef.current.plan;
            if (plan.walls.length) {
                const lw = plan.walls[plan.walls.length - 1];
                const nd = plan.nodes.find(n => n.id === lw.b);
                setChain(nd ? { anchor: { nodeId: nd.id, x: nd.x, y: nd.y } } : null);
            } else {
                setChain(null);
            }
        } else {
            setChain(null);
        }
    };

    // ===== Geometry helpers =====
    const resolvePoint = (worldPt, anchorPt) => {
        const s = docRef.current.settings || {};
        const tol = 24 / (view?.scale || 1);
        const near = findNearbyNode(docRef.current.plan.nodes, worldPt, tol);
        if (near) return { nodeId: near.id, x: near.x, y: near.y };
        // Ưu tiên dóng thẳng theo các đỉnh hiện có trước khi bắt lưới thô
        const aligned = snapNodeDrag(docRef.current.plan, null, worldPt, {
            scale: view?.scale || 0.1,
            gridStep: s.gridMinor || 100,
            gridSnap: s.gridSnap !== false,
        });
        let pt = { x: aligned.x, y: aligned.y };
        if (anchorPt && s.ortho !== false) pt = snapOrtho(anchorPt, pt);
        return { nodeId: null, x: pt.x, y: pt.y };
    };

    const snapFn = (pt, nodeId = null) => {
        const s = docRef.current.settings || {};
        const res = snapNodeDrag(docRef.current.plan, nodeId, pt, {
            scale: view?.scale || 0.1,
            gridStep: s.gridMinor || 100,
            gridSnap: s.gridSnap !== false,
        });
        if (nodeId) setNodeDragGuides(res.guides || []);
        return { x: res.x, y: res.y };
    };

    // ===== NumPad for wall dimension (mặc định đo Lọt Lòng mặt trong tường) =====
    const openWallNumPad = (wallId, planArg, isAuto) => {
        const plan = planArg || docRef.current.plan;
        const wall = plan.walls.find(w => w.id === wallId);
        if (!wall) return;
        // Khi đã kết nối Laser, bấm vào bất kỳ tường/nhãn KT nào -> đo tuần tự gọn (bắn xong nhảy sang tường tiếp theo)
        if (!isAuto && (laserState.status === 'connected' || laserState.status === 'reconnecting')) {
            startSeqMeasure(wallId);
            return;
        }
        const a = plan.nodes.find(n => n.id === wall.a);
        const b = plan.nodes.find(n => n.id === wall.b);
        if (!a || !b) return;
        const span = wallInnerSpan(plan, wall);
        const curInner = Math.max(1, Math.round(span.innerLen));
        const trimOffset = span.trimA + span.trimB;
        const trimNote = Math.abs(trimOffset) >= 1
            ? ` (tâm tường ~${Math.round(curInner + trimOffset)} mm)`
            : '';
        setNumpad({
            title: isAuto ? 'Số đo laser — tường đầu tiên (lọt lòng)' : 'Chiều dài lọt lòng',
            initial: curInner,
            measured: !!wall.edited,
            compactOnLaser: true,
            autoSubmitOnLaser: true,
            onOpenLaserModal: () => setShowLaserModal(true),
            hint: !plan.calibrated
                ? `Lần nhập đầu tiên: nhập kích thước lọt lòng${trimNote} — toàn bộ hình sẽ scale theo tỉ lệ này`
                : `Đang nhập kích thước lọt lòng mặt trong tường${trimNote}`,
            onOK: (val) => {
                const p = docRef.current.plan;
                const liveWall = p.walls.find(w => w.id === wallId);
                const liveSpan = liveWall ? wallInnerSpan(p, liveWall) : span;
                const targetCenter = Math.max(80, Math.round(val + liveSpan.trimA + liveSpan.trimB));
                if (!p.calibrated) {
                    const { plan: scaled } = scaleAllWalls(p, wallId, targetCenter);
                    commit(recomputeRooms(scaled), undefined);
                    toast('Đã hiệu chỉnh tỉ lệ toàn mặt bằng (lọt lòng)', 'ok');
                } else {
                    const { plan: resized, warning } = applyWallLength(p, wallId, targetCenter);
                    commit(recomputeRooms(resized), undefined);
                    if (warning) toast(warning);
                }
            },
        });
    };

    const openSegmentNumPad = (wallId, segIdx, curLen, edgeTrim = 0) => {
        const plan = docRef.current.plan;
        const wall = plan.walls.find(w => w.id === wallId);
        if (!wall) return;
        const nodeById = new Map(plan.nodes.map(n => [n.id, n]));
        const a = nodeById.get(wall.a);
        const b = nodeById.get(wall.b);
        const wallLen = a && b ? dist(a, b) : 0;
        const chain = wallLen > 0 ? wallSegments(wall, wallLen) : [];
        const locks = wall.segLocks || {};
        const hasOtherUnlocked = chain.some(s => s.kind === 'seg' && s.idx !== segIdx && !locks[s.idx]);
        setNumpad({
            title: 'Cạnh tường (lọt lòng)',
            initial: curLen,
            compactOnLaser: true,
            autoSubmitOnLaser: true,
            onOpenLaserModal: () => setShowLaserModal(true),
            hint: hasOtherUnlocked
                ? 'Nhập 1 cạnh (tính từ góc trong): giữ nguyên rộng cửa, tự dồn sang cạnh còn lại'
                : 'Đã khoá cạnh kia: tự dồn lại kích thước cửa để khớp tổng tường',
            onOK: (val) => {
                const p = docRef.current.plan;
                const targetSegCenter = Math.max(10, Math.round(val + edgeTrim));
                const { plan: next, warning } = applySegmentLength(p, wallId, segIdx, targetSegCenter);
                if (next !== p) commit(recomputeRooms(next), undefined);
                if (warning) toast(warning, 'err');
            },
        });
    };

    const openOpeningWidthNumPad = (wallId, opId, curW) => {
        const plan = docRef.current.plan;
        const wall = plan.walls.find(w => w.id === wallId);
        const op = (wall?.openings || []).find(o => o.id === opId);
        const initialVal = Math.round(op?.width ?? curW ?? 900);
        setNumpad({
            title: `Chiều rộng ${op?.type === 'door' ? 'cửa đi' : 'cửa sổ'}`,
            initial: initialVal,
            measured: true,
            autoSubmitOnLaser: true,
            onOpenLaserModal: () => setShowLaserModal(true),
            hint: 'Tổng tường giữ nguyên — đoạn tường kề tự bù',
            onOK: (val) => {
                const p = docRef.current.plan;
                const { plan: next, warning } = applyOpeningWidth(p, wallId, opId, val);
                if (next !== p) commit(recomputeRooms(next), undefined);
                if (warning) toast(warning, 'err');
            },
        });
    };

    // ===== Nội thất: Magnet thông minh + Scale 4 chiều =====
    const furnList = () => docRef.current.furniture || [];

    const placeFurniture = (item, doCommit, node) => {
        const all = furnList();
        const res = snapFurnitureSmart(docRef.current.plan, all, item, {
            scale: view?.scale || 0.1,
            fallbackSnap: snapFn,
        });
        const next = { ...item, x: res.x, y: res.y, rot: res.rot };
        if (node) {
            node.x(next.x);
            node.y(next.y);
            node.rotation(next.rot || 0);
        }
        const list = all.map(f => f.id === next.id ? next : f);
        if (doCommit) {
            setSnapGuides([]);
            commit(undefined, undefined, list);
        } else {
            setSnapGuides(res.guides || []);
            onChange({ ...docRef.current, furniture: list });
        }
        return next;
    };

    const openSeqAtIndex = (wallIds, nextIdx, planArg) => {
        const plan = planArg || docRef.current.plan;
        if (!wallIds?.length) {
            setSeqState(null);
            setNumpad(null);
            toast('Chưa có tường nào để đo', 'err');
            return;
        }
        const safeIdx = nextIdx < 0 ? wallIds.length - 1 : nextIdx;
        if (safeIdx >= wallIds.length) {
            setSeqState(null);
            setNumpad(null);
            toast('Đã hoàn thành đo lần lượt các tường!', 'ok');
            return;
        }
        const wallId = wallIds[safeIdx];
        const wall = plan.walls.find(w => w.id === wallId);
        if (!wall) {
            openSeqAtIndex(wallIds, safeIdx + 1, plan);
            return;
        }
        const a = plan.nodes.find(n => n.id === wall.a);
        const b = plan.nodes.find(n => n.id === wall.b);
        if (!a || !b) {
            openSeqAtIndex(wallIds, safeIdx + 1, plan);
            return;
        }
        setSeqState({ wallIds, index: safeIdx });
        const labels = computeNodeLabels(plan);
        const wallName = `${labels.get(wall.a) || '?'}–${labels.get(wall.b) || '?'}`;
        const span = wallInnerSpan(plan, wall);
        const curInner = Math.max(1, Math.round(span.innerLen));
        const trimOffset = span.trimA + span.trimB;
        const trimNote = Math.abs(trimOffset) >= 1
            ? ` (tâm ~${Math.round(curInner + trimOffset)})`
            : '';
        setNumpad({
            title: `Đo lọt lòng ${wallName}`,
            initial: curInner,
            measured: !!wall.edited,
            compactOnLaser: true,
            onOpenLaserModal: () => setShowLaserModal(true),
            hint: !plan.calibrated
                ? `Lần nhập đầu tiên (lọt lòng${trimNote}): toàn bộ hình sẽ scale theo tỉ lệ này`
                : `Đo mặt trong góc tới góc${trimNote} · bắn Laser để tự nhảy sang tường kế tiếp`,
            autoSubmitOnLaser: true,
            keepOpenOnSeq: true,
            seqInfo: {
                index: safeIdx,
                total: wallIds.length,
                wallName,
                onPrev: () => openSeqAtIndex(wallIds, safeIdx - 1, docRef.current.plan),
                onSkip: () => openSeqAtIndex(wallIds, safeIdx + 1, docRef.current.plan),
            },
            onOK: (val, meta) => {
                const p = docRef.current.plan;
                const liveWall = p.walls.find(w => w.id === wallId);
                const liveSpan = liveWall ? wallInnerSpan(p, liveWall) : span;
                const targetCenter = Math.max(80, Math.round(val + liveSpan.trimA + liveSpan.trimB));
                let updatedPlan;
                if (!p.calibrated) {
                    const { plan: scaled } = scaleAllWalls(p, wallId, targetCenter);
                    updatedPlan = recomputeRooms(scaled);
                    commit(updatedPlan, undefined);
                    toast('Đã hiệu chỉnh tỉ lệ toàn mặt bằng (lọt lòng)', 'ok');
                } else {
                    const { plan: resized, warning } = applyWallLength(p, wallId, targetCenter);
                    updatedPlan = recomputeRooms(resized);
                    commit(updatedPlan, undefined);
                    if (warning) toast(warning);
                    else if (meta?.fromLaser) toast(`Tường ${wallName}: ${val} mm`, 'ok');
                }
                openSeqAtIndex(wallIds, safeIdx + 1, updatedPlan);
            },
        });
    };

    const startSeqMeasure = (startWallId = null) => {
        const plan = docRef.current.plan;
        const walls = (plan.walls || []).filter(w => !w.column);
        if (!walls.length) {
            toast('Chưa có tường nào để đo', 'err');
            return;
        }
        const unmeasured = walls.filter(w => !w.edited).map(w => w.id);
        const measured = walls.filter(w => w.edited).map(w => w.id);
        const ordered = startWallId
            ? [startWallId, ...walls.filter(w => w.id !== startWallId).map(w => w.id)]
            : [...unmeasured, ...measured];
        setModeRaw('select');
        setSel(null);
        openSeqAtIndex(ordered, 0, plan);
    };

    const addFurniture = (key, ptOverride = null) => {
        const cat = catalogItem(key);
        const isPointDrop = ptOverride && typeof ptOverride === 'object' && Number.isFinite(ptOverride.x);
        const isCenterImmediate = ptOverride === 'center';
        if (continuousMode && !isPointDrop && !isCenterImmediate) {
            setContinuousKind(key);
            setModeRaw('select');
            setSel(null);
            if (typeof window !== 'undefined' && window.innerWidth < 768) {
                setShowFurnPicker(false);
            }
            toast(`Đang bật Đặt liên tiếp "${cat?.name || key}" — chạm nhiều điểm trên mặt bằng`, 'ok');
            return;
        }
        const { w, d, h, z } = defaultSize(key, docRef.current.settings);
        const dockOffset = (showFurnPicker && stageSize.width >= 768) ? 176 : 0;
        const viewCenterX = stageSize.width / 2 + dockOffset;
        const cx = isPointDrop ? ptOverride.x : (view ? (viewCenterX - view.x) / view.scale : 0);
        const cy = isPointDrop ? ptOverride.y : (view ? (stageSize.height / 2 - view.y) / view.scale : 0);
        const raw = {
            id: genId('f'),
            kind: key,
            x: Math.round(cx),
            y: Math.round(cy),
            w,
            d,
            h,
            z,
            rot: furnRotLock ? furnInsertRot : 0,
            ...(furnRotLock ? { rotLock: true } : {}),
        };
        const res = snapFurnitureSmart(docRef.current.plan, furnList(), raw, {
            scale: view?.scale || 0.1,
            wallTol: Math.max(850, 110 / (view?.scale || 1)),
            fallbackSnap: snapFn,
        });
        const placed = { ...raw, x: res.x, y: res.y, rot: res.rot };
        commit(undefined, undefined, [...furnList(), placed]);
        if (typeof window !== 'undefined' && window.innerWidth < 768 && !ptOverride) {
            setShowFurnPicker(false);
        }
        setModeRaw('select');
        setSel({ kind: 'furniture', id: placed.id });
        if (!ptOverride) {
            toast(
                `${cat?.name || 'Nội thất'}${furnRotLock ? ` (Khoá xoay ${placed.rot || 0}°)` : ''} — kéo để magnet, bấm "Chỉnh sửa" để co giãn 4 chiều`,
                'ok'
            );
        }
    };

    const rotateFurniture = (item) => {
        const rot = ((item.rot || 0) + 90) % 360;
        commit(undefined, undefined, furnList().map(f => f.id === item.id ? { ...f, rot } : f));
    };

    const toggleFurnitureRotLock = (item) => {
        const nextLocked = !item.rotLock;
        commit(undefined, undefined, furnList().map(f => f.id === item.id ? { ...f, rotLock: nextLocked } : f));
        toast(nextLocked ? 'Đã khoá xoay — magnet giữ nguyên góc khi kéo' : 'Đã mở khoá xoay — magnet tự xoay theo tường', 'ok');
    };

    const removeFurniture = (id) => {
        commit(undefined, undefined, furnList().filter(f => f.id !== id));
        setSel(null);
        setFurnEditId(null);
        setSnapGuides([]);
    };

    // Kéo cạnh để scale 4 chiều (giữ cố định cạnh đối diện + magnet cạnh đang kéo)
    const handleScaleFurnitureEdge = (startItem, edge, worldPt, doCommit) => {
        const all = furnList();
        const { item: next, guides } = resizeFurnitureEdge(
            startItem, edge, worldPt, docRef.current.plan, all, { scale: view?.scale || 0.1 }
        );
        const list = all.map(f => f.id === next.id ? next : f);
        if (doCommit) {
            setSnapGuides([]);
            commit(undefined, undefined, list);
        } else {
            setSnapGuides(guides || []);
            onChange({ ...docRef.current, furniture: list });
        }
        return next;
    };

    // Chạm vào 1 trong 4 tay cầm để nhập số chính xác theo đúng hướng đó
    const handleTapFurnitureEdge = (item, edge) => {
        const META = {
            left: { title: 'Kéo về bên Trái — Chiều rộng mới', hint: 'Cạnh Phải giữ nguyên cố định', cur: item.w },
            right: { title: 'Kéo về bên Phải — Chiều rộng mới', hint: 'Cạnh Trái giữ nguyên cố định', cur: item.w },
            front: { title: 'Kéo mặt Trước — Chiều sâu mới', hint: 'Mặt Lưng (áp tường) giữ nguyên cố định', cur: item.d },
            back: { title: 'Kéo mặt Lưng — Chiều sâu mới', hint: 'Mặt Trước giữ nguyên cố định', cur: item.d },
        };
        const m = META[edge];
        if (!m) return;
        setNumpad({
            title: m.title,
            initial: Math.round(m.cur),
            hint: m.hint,
            onOK: (val) => {
                const next = resizeFurnitureEdgeByValue(item, edge, val);
                commit(undefined, undefined, furnList().map(f => f.id === next.id ? next : f));
            },
        });
    };

    const resizeFurniture = (item) => {
        const cat = catalogItem(item.kind);
        setNumpad({
            title: 'Chiều rộng (mm)',
            initial: Math.round(item.w),
            onOK: (wv) => setNumpad({
                title: 'Chiều sâu (mm)',
                initial: Math.round(item.d),
                onOK: (dv) => setNumpad({
                    title: 'Chiều cao (mm)',
                    initial: Math.round(item.h ?? cat?.h ?? 800),
                    onOK: (hv) => {
                        const upd = { ...item, w: wv, d: dv, h: hv };
                        commit(undefined, undefined, furnList().map(f => f.id === item.id ? upd : f));
                    },
                }),
            }),
        });
    };

    // ===== Cột =====
    const commitColumn = (target, a, b) => {
        const plan = docRef.current.plan;
        const r = target.kind === 'corner'
            ? insertCornerColumn(plan, target, a, b)
            : insertWallColumn(plan, target, a, b);
        if (r.error) { toast(r.error, 'err'); return; }
        commit(recomputeRooms(r.plan), undefined);
        setSel({ kind: 'column', id: r.columnId });
        if (r.droppedOpenings) toast(`Đã đặt cột — ${r.droppedOpenings} ô cửa nằm trong cột bị bỏ`, 'err');
        else toast(`Cột ${a}×${b} — chạm số để nhập kích thước đo được`, 'ok');
    };

    const resizeColumnPad = (colId) => {
        const cur = columnParts(docRef.current.plan, colId);
        if (!cur) return;
        setNumpad({
            title: 'Cạnh cột thứ nhất (mm)',
            initial: Math.round(cur.a),
            hint: 'Số đo thật của cột — tường kề tự bù, tổng không đổi',
            onOK: (av) => setNumpad({
                title: 'Cạnh cột thứ hai (mm)',
                initial: Math.round(cur.b),
                onOK: (bv) => {
                    const r = resizeColumn(docRef.current.plan, colId, av, bv);
                    if (r.error) { toast(r.error, 'err'); return; }
                    commit(recomputeRooms(r.plan), undefined);
                },
            }),
        });
    };

    const deleteColumn = (colId) => setConfirm({
        title: 'Bỏ cột này?',
        message: 'Tường sẽ được hàn lại như trước khi khoét.',
        actionLabel: 'Bỏ cột',
        onOK: () => {
            const r = removeColumn(docRef.current.plan, colId);
            if (r.error) { toast(r.error, 'err'); return; }
            commit(recomputeRooms(r.plan), undefined);
            setSel(null);
        },
    });

    // ===== Mặt đứng (khai triển tường & đo khảo sát mặt đứng) =====
    const elevRoom = () => (docRef.current.plan.rooms || []).find(r => r.id === elev?.roomId);
    const elevH = () => ceilingHeight(elevRoom(), docRef.current.settings);

    const applyElevationWallLen = (wallId, val) => {
        const p = docRef.current.plan;
        const liveWall = p.walls.find(w => w.id === wallId);
        const liveSpan = liveWall ? wallInnerSpan(p, liveWall) : { trimA: 0, trimB: 0 };
        const targetCenter = Math.max(80, Math.round(val + liveSpan.trimA + liveSpan.trimB));
        let nextPlan;
        if (!p.calibrated) {
            nextPlan = recomputeRooms(scaleAllWalls(p, wallId, targetCenter).plan);
            toast('Đã hiệu chỉnh tỉ lệ toàn mặt bằng (lọt lòng)', 'ok');
        } else {
            const r = applyWallLength(p, wallId, targetCenter);
            nextPlan = recomputeRooms(r.plan);
            if (r.warning) toast(r.warning);
        }
        commit(nextPlan, undefined);
        return nextPlan;
    };

    const openElevationWallLenNumPad = (wallId) => {
        const p = docRef.current.plan;
        const wall = p.walls.find(w => w.id === wallId);
        if (!wall) return;
        const span = wallInnerSpan(p, wall);
        const curInner = Math.max(1, Math.round(span.innerLen));
        setNumpad({
            title: 'Chiều dài mặt tường (lọt lòng)',
            initial: curInner,
            measured: !!wall.edited,
            autoSubmitOnLaser: true,
            onOpenLaserModal: () => setShowLaserModal(true),
            hint: !p.calibrated
                ? 'Lần nhập đầu tiên: toàn bộ mặt bằng sẽ scale theo tỉ lệ này'
                : 'Đo lọt lòng từ góc trái sang góc phải mặt tường',
            onOK: (val) => applyElevationWallLen(wallId, val),
        });
    };

    const applyCeilingValue = (roomId, val) => {
        const p = docRef.current.plan;
        if (roomId) {
            const { plan: next, warning } = applyCeilingHeight(p, roomId, val, docRef.current.settings);
            if (next !== p) commit(next, undefined);
            if (warning) { toast(warning, 'err'); return false; }
            return true;
        }
        // Tường mở chưa khép thành phòng -> cập nhật chiều cao trần chung của bản vẽ
        onChange({ ...docRef.current, settings: { ...docRef.current.settings, ceilingH: Math.round(val) }, updatedAt: Date.now() });
        return true;
    };

    const openCeilingNumPad = (roomId) => {
        const plan = docRef.current.plan;
        const room = roomId ? (plan.rooms || []).find(r => r.id === roomId) : null;
        const cur = ceilingHeight(room, docRef.current.settings);
        setNumpad({
            title: `Chiều cao thông thủy${room?.name ? ` — ${room.name}` : ''}`,
            initial: Math.round(cur),
            measured: room ? Number.isFinite(room.h) : Number.isFinite(docRef.current.settings?.ceilingH),
            autoSubmitOnLaser: true,
            onOpenLaserModal: () => setShowLaserModal(true),
            hint: room ? 'Đo một lần, áp cho cả 4 mặt của phòng & góc 3D' : 'Áp dụng chiều cao trần cho các mặt tường đang đo',
            onOK: (val) => applyCeilingValue(roomId, val),
        });
    };

    const openElevation = (room, focusWallId = null) => {
        const plan = docRef.current.plan;
        const faces = roomFaces(plan, room);
        if (!faces.length) { toast('Phòng chưa khép kín — chưa dựng được mặt đứng', 'err'); return; }
        setSel(null);
        setElevSeqState(null);
        setElev({ roomId: room.id, faces, wallId: focusWallId && faces.some(f => f.wallId === focusWallId) ? focusWallId : faces[0].wallId });
        const ids = new Set(faces.map(f => f.wallId));
        if (plan.walls.some(w => ids.has(w.id) && !w.elev)) {
            commit({ ...plan, walls: plan.walls.map(w => ids.has(w.id) ? { ...w, elev: true } : w) }, undefined);
        }
    };

    const openElevationForWall = (wallId = null) => {
        const plan = docRef.current.plan;
        const resolved = planElevationFaces(plan, wallId);
        if (!resolved || !resolved.faces.length) {
            toast('Chưa có bức tường nào để dựng mặt đứng', 'err');
            return;
        }
        setSel(null);
        setSeqState(null);
        setElevSeqState(null);
        setElev(resolved);
        const ids = new Set(resolved.faces.map(f => f.wallId));
        if (plan.walls.some(w => ids.has(w.id) && !w.elev)) {
            commit({ ...plan, walls: plan.walls.map(w => ids.has(w.id) ? { ...w, elev: true } : w) }, undefined);
        }
    };

    const openVerticalNumPad = (opId, part, value) => {
        const el = elev;
        if (!el) return;
        const wallId = el.wallId;
        const wall = docRef.current.plan.walls.find(w => w.id === wallId);
        const op = (wall?.openings || []).find(o => o.id === opId);
        if (!op) return;
        const v = openingV(op, docRef.current.settings);
        const TITLES = {
            sill: 'Cao độ bệ cửa (từ sàn)',
            op: 'Chiều cao ô cửa',
            head: 'Lanh tô (đỉnh cửa lên trần)',
            top: 'Cốt đỉnh cửa (▽ từ sàn)',
        };
        const CUR = { sill: v.sill, op: v.h, head: elevH() - v.top, top: v.top };
        setNumpad({
            title: TITLES[part] || 'Cao độ',
            initial: Math.round(value ?? CUR[part] ?? 0),
            measured: !v.assumed,
            allowZero: part === 'sill' || part === 'head',
            autoSubmitOnLaser: true,
            onOpenLaserModal: () => setShowLaserModal(true),
            hint: part === 'sill'
                ? 'Chiều cao trần giữ nguyên — phần trên cửa tự bù'
                : 'Chiều cao trần giữ nguyên',
            onOK: (val) => {
                const p = docRef.current.plan;
                const { plan: next, warning } = applyOpeningVertical(
                    p, wallId, opId, part, val, elevH(), docRef.current.settings);
                if (next !== p) commit(next, undefined);
                if (warning) toast(warning, 'err');
            },
        });
    };

    const applyElevItemDimValue = (wallId, furnId, dimKey, val) => {
        const d = docRef.current;
        const plan = d.plan;
        const room = elev?.roomId ? (plan.rooms || []).find(r => r.id === elev.roomId) : null;
        const frame = wallFrame(plan, wallId, room);
        const item = (d.furniture || []).find(f => f.id === furnId);
        if (!frame || !item) return;
        const cat = catalogItem(item.kind);
        const iw = item.w || cat?.w || 600;
        const idDepth = item.d || cat?.d || 600;
        const ih = item.h ?? cat?.h ?? 800;
        const iz = resolveZ(item, cat, ceilingHeight(room, d.settings));
        const pr = projectItemOnWall(frame, item, { w: iw, d: idDepth });
        const curLeft = pr ? Math.min(pr.u0, pr.u1) : Math.max(0, (frame.len - iw) / 2);
        const wallGap = pr ? Math.max(0, pr.gap) : 0;

        let nextW = iw;
        let nextH = ih;
        let nextZ = iz;
        let nextLeft = curLeft;
        if (dimKey === 'z') nextZ = Math.max(0, Math.round(val));
        else if (dimKey === 'h') nextH = Math.max(20, Math.round(val));
        else if (dimKey === 'w') nextW = Math.max(20, Math.round(val));
        else if (dimKey === 'left') nextLeft = Math.max(0, Math.round(val));
        else if (dimKey === 'right') nextLeft = Math.max(0, Math.round(frame.len - val - iw));

        const placed = placeItemOnWallFrame(frame, { w: nextW, d: idDepth }, nextLeft, nextZ, { wallGap });
        if (!placed) return;
        const upd = { ...item, ...placed, w: nextW, d: idDepth, h: nextH };
        commit(undefined, undefined, (d.furniture || []).map(f => f.id === furnId ? upd : f));
    };

    const openElevItemDimNumPad = (wallId, furnId, dimKey) => {
        const d = docRef.current;
        const plan = d.plan;
        const room = elev?.roomId ? (plan.rooms || []).find(r => r.id === elev.roomId) : null;
        const frame = wallFrame(plan, wallId, room);
        const item = (d.furniture || []).find(f => f.id === furnId);
        if (!frame || !item) return;
        const cat = catalogItem(item.kind);
        const iw = item.w || cat?.w || 600;
        const idDepth = item.d || cat?.d || 600;
        const ih = item.h ?? cat?.h ?? 800;
        const iz = resolveZ(item, cat, ceilingHeight(room, d.settings));
        const pr = projectItemOnWall(frame, item, { w: iw, d: idDepth });
        const curLeft = pr ? Math.round(Math.min(pr.u0, pr.u1)) : 0;
        const curRight = pr ? Math.round(Math.max(0, frame.len - Math.max(pr.u0, pr.u1))) : 0;
        const TITLES = {
            z: `${cat?.name || 'Thiết bị'} · Cao độ sàn (+Z)`,
            left: `${cat?.name || 'Thiết bị'} · Cách mép trái`,
            right: `${cat?.name || 'Thiết bị'} · Cách mép phải`,
            h: `${cat?.name || 'Thiết bị'} · Chiều cao (H)`,
            w: `${cat?.name || 'Thiết bị'} · Chiều rộng (W)`,
        };
        const CUR = { z: iz, left: curLeft, right: curRight, h: ih, w: iw };
        setNumpad({
            title: TITLES[dimKey] || 'Kích thước',
            initial: Math.round(CUR[dimKey] ?? 0),
            measured: true,
            allowZero: dimKey === 'z' || dimKey === 'left' || dimKey === 'right',
            autoSubmitOnLaser: true,
            onOpenLaserModal: () => setShowLaserModal(true),
            onOK: (val) => applyElevItemDimValue(wallId, furnId, dimKey, val),
        });
    };

    const placeElevItemOnWall = (frame, kind, uLeftView, zBottom) => {
        if (!frame) return null;
        const { w, d, h } = defaultSize(kind, docRef.current.settings);
        const placed = placeItemOnWallFrame(frame, { w, d }, uLeftView, zBottom, { wallGap: 0 });
        if (!placed) return null;
        const item = { id: genId('f'), kind, ...placed, w, d, h };
        commit(undefined, undefined, [...furnList(), item]);
        const cat = catalogItem(kind);
        toast(`Đã đặt ${cat?.name || kind} (+Z ${item.z}mm) · đồng bộ mặt bằng & 3D`, 'ok');
        return item.id;
    };

    const openElevSeqAtIndex = (wallId, steps, nextIdx) => {
        if (!steps?.length) {
            setElevSeqState(null);
            setNumpad(null);
            toast('Mặt tường này chưa có kích thước cần đo', 'err');
            return;
        }
        const safeIdx = nextIdx < 0 ? steps.length - 1 : nextIdx;
        if (safeIdx >= steps.length) {
            setElevSeqState(null);
            setNumpad(null);
            toast('Đã hoàn thành đo lần lượt mặt đứng!', 'ok');
            return;
        }
        const step = steps[safeIdx];
        setElevSeqState({ wallId, steps, index: safeIdx });
        const faceObj = elev?.faces?.find(f => f.wallId === wallId);
        const faceName = faceObj ? `Mặt ${faceObj.label}` : 'Mặt đứng';
        setNumpad({
            title: step.title,
            initial: step.cur,
            measured: !!step.measured,
            allowZero: !!step.allowZero,
            autoSubmitOnLaser: true,
            keepOpenOnSeq: true,
            onOpenLaserModal: () => setShowLaserModal(true),
            hint: `Đo mặt đứng ${faceName} · bắn Laser hoặc nhập số để nhảy bước kế tiếp`,
            seqInfo: {
                index: safeIdx,
                total: steps.length,
                wallName: `${faceName} · ${step.shortLabel}`,
                onPrev: () => openElevSeqAtIndex(wallId, steps, safeIdx - 1),
                onSkip: () => openElevSeqAtIndex(wallId, steps, safeIdx + 1),
            },
            onOK: (val, meta) => {
                if (step.kind === 'ceiling') {
                    applyCeilingValue(elev?.roomId || null, val);
                } else if (step.kind === 'wall_len') {
                    applyElevationWallLen(wallId, val);
                } else if (step.kind === 'elev_seg') {
                    const p = docRef.current.plan;
                    const { plan: next, warning } = applySegmentLength(p, wallId, step.segIdx, Math.max(10, Math.round(val)));
                    if (next !== p) commit(recomputeRooms(next), undefined);
                    if (warning) toast(warning, 'err');
                } else if (step.kind === 'op_v') {
                    const p = docRef.current.plan;
                    const { plan: next, warning } = applyOpeningVertical(p, wallId, step.opId, step.part, val, elevH(), docRef.current.settings);
                    if (next !== p) commit(next, undefined);
                    if (warning) toast(warning, 'err');
                } else if (step.kind === 'op_w') {
                    const p = docRef.current.plan;
                    const { plan: next, warning } = applyOpeningWidth(p, wallId, step.opId, val);
                    if (next !== p) commit(recomputeRooms(next), undefined);
                    if (warning) toast(warning, 'err');
                } else if (step.kind === 'furn_z') {
                    applyElevItemDimValue(wallId, step.furnId, 'z', val);
                } else if (step.kind === 'furn_left') {
                    applyElevItemDimValue(wallId, step.furnId, 'left', val);
                }
                if (meta?.fromLaser) toast(`${step.shortLabel}: ${val} mm`, 'ok');
                const dNow = docRef.current;
                const nextRoom = elev?.roomId ? (dNow.plan.rooms || []).find(r => r.id === elev.roomId) : null;
                const nextFrame = wallFrame(dNow.plan, wallId, nextRoom);
                const fresh = nextFrame
                    ? elevationMeasureSteps(nextFrame, nextRoom, dNow.furniture || [], dNow.settings || {}, catalogItem)
                    : [];
                const freshById = new Map(fresh.map(s => [s.id, s]));
                const refreshedSteps = steps.map(s => freshById.has(s.id)
                    ? { ...s, cur: freshById.get(s.id).cur, measured: freshById.get(s.id).measured }
                    : s);
                openElevSeqAtIndex(wallId, refreshedSteps, safeIdx + 1);
            },
        });
    };

    const startElevSeqMeasure = (wallId) => {
        const d = docRef.current;
        const room = elev?.roomId ? (d.plan.rooms || []).find(r => r.id === elev.roomId) : null;
        const frame = wallFrame(d.plan, wallId, room);
        if (!frame) return;
        const steps = elevationMeasureSteps(frame, room, d.furniture || [], d.settings || {}, catalogItem);
        openElevSeqAtIndex(wallId, steps, 0);
    };

    // ===== Template phòng =====
    const openTemplatePicker = async () => {
        setTemplates(await loadTemplates());
    };

    const insertTpl = (tpl) => {
        const cx = view ? (stageSize.width / 2 - view.x) / view.scale : 0;
        const cy = view ? (stageSize.height / 2 - view.y) / view.scale : 0;
        const at = snapFn({ x: cx - tpl.w / 2, y: cy - tpl.d / 2 });
        const { plan, added, shared } = insertTemplate(
            docRef.current.plan, tpl, at, settings.thickness || 110,
        );
        if (!added) { toast('Template trùng hoàn toàn với tường có sẵn', 'err'); return; }
        commit(recomputeRooms(plan), undefined);
        setTemplates(null);
        setModeRaw('select');
        setChain(null);
        toast(shared > 0
            ? `Đã chèn ${tpl.name} — dùng chung ${shared} tường có sẵn`
            : `Đã chèn ${tpl.name} (${tpl.w}×${tpl.d})`, 'ok');
    };

    const saveRoomAsTemplate = (room) => {
        setTextSheet({
            title: 'Lưu thành template',
            label: 'Tên template',
            initial: room.name || '',
            placeholder: 'VD: Ngủ con 3.2x3.8',
            onOK: async (name) => {
                try {
                    await saveTemplateFromRoom(name, docRef.current.plan, room);
                    toast(`Đã lưu template "${name}"`, 'ok');
                } catch (err) {
                    toast(err.message, 'err');
                }
            },
        });
    };

    const removeTpl = async (tpl) => {
        await deleteTemplate(tpl.id);
        setTemplates(await loadTemplates());
        toast('Đã xóa template', 'ok');
    };

    // ===== Tap dispatch =====
    const handleTapEmpty = (w) => {
        if (mode === 'draw') {
            if (!chain) {
                setChain({ anchor: resolvePoint(w, null) });
                setPreview(null);
                return;
            }
            const anchorPt = { x: chain.anchor.x, y: chain.anchor.y };
            let end = resolvePoint(w, anchorPt);
            if (dist(anchorPt, end) < 50) return;
            let plan = docRef.current.plan;
            if (!end.nodeId) {
                const hit = snapToWall(plan, end, 20 / view.scale);
                if (hit) {
                    const r = splitWallAtPoint(plan, hit.wallId, hit);
                    plan = r.plan;
                    end = { nodeId: r.newNodeId, x: hit.x, y: hit.y };
                }
            }
            const res = addWallSegment(plan, chain.anchor, end, docRef.current.settings?.thickness || 110);
            if (res.added) {
                commit(recomputeRooms(res.plan), undefined);
            }
            if (res.closed) {
                setChain(null);
                setPreview(null);
                if (res.added) toast('Đã khép kín — phòng được tạo tự động', 'ok');
            } else {
                setChain({ anchor: { nodeId: res.endNodeId, x: end.x, y: end.y } });
            }
            return;
        }
        if (mode === 'note') {
            const newNote = { id: genId('t'), x: w.x, y: w.y, items: [] };
            setChecklistSheet({
                note: newNote,
                onSave: (note) => {
                    if (!note.items?.length) return;
                    commit(undefined, [...(docRef.current.notes || []), note]);
                },
            });
            return;
        }
        if (mode === 'door' || mode === 'window') {
            toast(`Chạm vào một bức tường để đặt ${mode === 'door' ? 'cửa đi' : 'cửa sổ'}`);
            return;
        }
        if (mode === 'select' || mode === 'column') {
            if (mode === 'select' && continuousKind) {
                addFurniture(continuousKind, w);
                return;
            }
            setSel(null);
            setFurnEditId(null);
            setOpeningSheet(null);
        }
    };

    const onWallTap = (wallId, t) => {
        if (mode === 'editKT') { openWallNumPad(wallId); return; }
        if (mode === 'door' || mode === 'window') {
            const type = mode === 'door' ? 'door' : 'window';
            const s = docRef.current.settings || {};
            const width = type === 'door' ? (s.doorWidth || 900) : (s.windowWidth || 1200);
            const { plan, openingId } = addOpening(docRef.current.plan, wallId, t, type, width);
            commit(plan, undefined);
            setModeRaw('select');
            setChain(null);
            setSel({ kind: 'opening', id: openingId, wallId });
            setOpeningSheet({ wallId, openingId });
            return;
        }
        const w = docRef.current.plan.walls.find(x => x.id === wallId);
        setSel(w?.column ? { kind: 'column', id: w.column } : { kind: 'wall', id: wallId });
        setOpeningSheet(null);
    };

    const onOpeningTap = (wallId, openingId) => {
        setSel({ kind: 'opening', id: openingId, wallId });
        setOpeningSheet({ wallId, openingId });
    };

    const onRoomTap = (roomId) => {
        const r = (docRef.current.plan.rooms || []).find(x => x.id === roomId);
        if (!r) return;
        setRoomMenu(r);
    };

    const onNodeDrag = (nodeId, pos, commitFlag) => {
        const p = moveNode(docRef.current.plan, nodeId, pos);
        if (commitFlag) {
            setNodeDragGuides([]);
            commit(recomputeRooms(p), undefined);
        } else {
            onChange({ ...docRef.current, plan: p });
        }
    };

    const toggleNoteItem = (noteId, itemId) => {
        const notes = (docRef.current.notes || []).map(n => {
            if (n.id !== noteId) return n;
            return { ...n, items: (n.items || []).map(it => it.id === itemId ? { ...it, done: !it.done } : it) };
        });
        commit(undefined, notes);
    };

    // ===== Pointer / gesture handling =====
    const getPos = (e) => {
        const stage = stageRef.current;
        if (!stage) return null;
        if (e.evt?.touches?.length > 0) {
            const t = e.evt.touches[0];
            const r = stage.container().getBoundingClientRect();
            return { x: t.clientX - r.left, y: t.clientY - r.top };
        }
        if (e.evt?.changedTouches?.length > 0) {
            const t = e.evt.changedTouches[0];
            const r = stage.container().getBoundingClientRect();
            return { x: t.clientX - r.left, y: t.clientY - r.top };
        }
        return stage.getPointerPosition();
    };
    const toWorld = (p) => ({ x: (p.x - view.x) / view.scale, y: (p.y - view.y) / view.scale });
    const touchDist = (ts) => Math.hypot(ts[0].clientX - ts[1].clientX, ts[0].clientY - ts[1].clientY);
    const touchCenter = (ts, rect) => ({
        x: (ts[0].clientX + ts[1].clientX) / 2 - rect.left,
        y: (ts[0].clientY + ts[1].clientY) / 2 - rect.top,
    });

    const onDown = (e) => {
        if (e.evt?.touches?.length === 2) {
            if (e.evt.cancelable) e.evt.preventDefault();
            const rect = stageRef.current.container().getBoundingClientRect();
            gestureRef.current = { type: 'pinch', lastDist: touchDist(e.evt.touches), lastCenter: touchCenter(e.evt.touches, rect) };
            return;
        }
        if (e.target.name?.() === 'handle' || e.target.parent?.name?.() === 'handle') return;
        if (e.evt?.cancelable) e.evt.preventDefault();
        const p = getPos(e);
        if (!p) return;
        if (mode === 'column') {
            const target = columnTargetAt(docRef.current.plan, toWorld(p), 24 / view.scale);
            if (target) {
                gestureRef.current = { type: 'column', sx: p.x, sy: p.y, target };
                setColDrag({ target, a: 0, b: 0 });
                return;
            }
        }
        gestureRef.current = { type: 'tap', sx: p.x, sy: p.y, startView: { ...view } };
    };

    const onMove = (e) => {
        const g = gestureRef.current;
        if (e.evt?.touches?.length === 2 && g?.type === 'pinch') {
            if (e.evt.cancelable) e.evt.preventDefault();
            const rect = stageRef.current.container().getBoundingClientRect();
            const nd = touchDist(e.evt.touches);
            const nc = touchCenter(e.evt.touches, rect);
            const oldScale = view.scale;
            const scale = oldScale * (nd / g.lastDist);
            const pointTo = { x: (nc.x - view.x) / oldScale, y: (nc.y - view.y) / oldScale };
            const dx = nc.x - g.lastCenter.x;
            const dy = nc.y - g.lastCenter.y;
            setView({ scale, x: nc.x - pointTo.x * scale + dx, y: nc.y - pointTo.y * scale + dy });
            g.lastDist = nd;
            g.lastCenter = nc;
            return;
        }
        const p = getPos(e);
        if (!p) return;
        if (g?.type === 'column') {
            if (e.evt?.cancelable) e.evt.preventDefault();
            const s = columnSizeFromDrag(g.target, toWorld(p));
            const eff = resolveColumnTarget(docRef.current.plan, g.target, s.a, s.b);
            g.size = s;
            g.effective = eff;
            setColDrag({ target: eff.target, a: eff.a, b: eff.b });
            return;
        }
        if (g && g.type === 'tap') {
            if (Math.hypot(p.x - g.sx, p.y - g.sy) > 10) g.type = 'pan';
        }
        if (g && g.type === 'pan') {
            if (e.evt?.cancelable) e.evt.preventDefault();
            setView(v => ({ ...v, x: g.startView.x + (p.x - g.sx), y: g.startView.y + (p.y - g.sy) }));
        }
        if (mode === 'draw' && chain) {
            const w = toWorld(p);
            setPreview(resolvePoint(w, { x: chain.anchor.x, y: chain.anchor.y }));
        }
    };

    const onUp = (e) => {
        const g = gestureRef.current;
        gestureRef.current = null;
        if (g?.type === 'column') {
            setColDrag(null);
            const { a, b } = g.size || { a: COLUMN_DEFAULT, b: COLUMN_DEFAULT };
            const ea = a || COLUMN_DEFAULT, eb = b || COLUMN_DEFAULT;
            const eff = g.effective && g.effective.a === ea && g.effective.b === eb
                ? g.effective
                : resolveColumnTarget(docRef.current.plan, g.target, ea, eb);
            commitColumn(eff.target, eff.a, eff.b);
            return;
        }
        if (!g || g.type !== 'tap') return;
        if (e.evt?.touches?.length > 0) return;
        const t = e.target;
        const isEmpty = t === t.getStage?.() || t.name?.() === 'plan-grid';
        if (!isEmpty) return;
        const p = getPos(e) || { x: g.sx, y: g.sy };
        handleTapEmpty(toWorld(p));
    };

    const onWheel = (e) => {
        e.evt.preventDefault();
        const scaleBy = 1.1;
        const stage = stageRef.current;
        const pointer = stage.getPointerPosition();
        const oldScale = view.scale;
        const mousePointTo = { x: (pointer.x - view.x) / oldScale, y: (pointer.y - view.y) / oldScale };
        const newScale = e.evt.deltaY > 0 ? oldScale / scaleBy : oldScale * scaleBy;
        setView({ scale: newScale, x: pointer.x - mousePointTo.x * newScale, y: pointer.y - mousePointTo.y * newScale });
    };

    // ===== Export =====
    const doExport = async (kind) => {
        setShowExport(false);
        setSel(null);
        setFurnEditId(null);
        setSnapGuides([]);
        setChain(null);
        setPreview(null);
        setOpeningSheet(null);
        const d = docRef.current;
        if (kind === 'dxf') {
            downloadText(generateDxf(d), `KS_${d.name}_${stamp()}.dxf`, 'application/dxf');
            toast('Đã xuất DXF (mm) — mở bằng AutoCAD', 'ok');
            return;
        }
        const bb = bboxOfPlan(d.plan, d.notes, d.furniture);
        if (!bb) { toast('Chưa có gì để xuất', 'err'); return; }
        await new Promise(r => setTimeout(r, 120));
        const crop = { x: bb.x - 500, y: bb.y - 500, width: bb.width + 1000, height: bb.height + 1000 };
        const format = kind === 'share' ? 'jpg' : kind;
        const uri = stageToDataURL(stageRef.current, { crop, format });
        const fname = `KS_${d.name}_${stamp()}.${format === 'png' ? 'png' : 'jpg'}`;
        if (kind === 'share') {
            const r = await shareDataURL(uri, fname);
            toast(r === 'shared' ? 'Đã chia sẻ' : 'Đã tải xuống', 'ok');
        } else {
            downloadDataURL(uri, fname);
            toast('Đã lưu ảnh', 'ok');
        }
    };

    const handleBack = () => {
        if (view) onChange({ ...docRef.current, view });
        onBack();
    };

    const handleLocation = async () => {
        const d = docRef.current;
        if (hasLocation(d)) {
            openLocationMap(d.location);
            return;
        }
        const location = await getCurrentLocation();
        if (!location) {
            toast('Chưa lấy được vị trí. Kiểm tra quyền Location của trình duyệt.', 'err');
            return;
        }
        onChange({ ...d, location, updatedAt: Date.now() });
        toast('Đã lưu vị trí cho bản vẽ', 'ok');
    };

    // ===== Derived =====
    const settings = doc.settings || {};
    const planTheme = settings.planTheme === 'presentation' ? 'presentation' : 'cad';
    const setPlanTheme = (theme) => {
        onChange({ ...docRef.current, settings: { ...(docRef.current.settings || {}), planTheme: theme } });
    };
    const applyFloorMat = (roomId, floorMat) => {
        commit(setRoomFloorMaterial(docRef.current.plan, roomId, floorMat), undefined);
    };
    const listening = mode === 'select' || mode === 'editKT' || mode === 'door' || mode === 'window';
    const selOpening = openingSheet
        ? (doc.plan.walls.find(w => w.id === openingSheet.wallId)?.openings || []).find(o => o.id === openingSheet.openingId)
        : null;
    const selNote = sel?.kind === 'note' ? (doc.notes || []).find(n => n.id === sel.id) : null;
    const selCol = sel?.kind === 'column' && !elev ? columnParts(doc.plan, sel.id) : null;
    const selFurn = sel?.kind === 'furniture' ? (doc.furniture || []).find(f => f.id === sel.id) : null;
    const has3DContent = doc.plan.walls.length > 0 || (doc.furniture || []).length > 0;
    const isEditingFurn = !!(selFurn && furnEditId === selFurn.id);
    const activeSeqWallId = seqState ? seqState.wallIds[seqState.index] : null;
    const activeNodeId = chain?.anchor?.nodeId || (sel?.kind === 'wall' ? doc.plan.walls.find(w => w.id === sel.id)?.b : null);
    const laserBuffered = !!getBufferedLaserReading();

    const bannerText = () => {
        if (continuousKind) {
            const cat = catalogItem(continuousKind);
            return `Đặt liên tiếp "${cat?.name || continuousKind}" · Chạm các vị trí trên mặt bằng · bấm ✓ Xong để thoát`;
        }
        if (isEditingFurn) {
            return 'Kéo 4 nút xanh Trái · Phải · Trước · Sau để scale (cạnh đối diện cố định) · Chạm nút để nhập số';
        }
        if (mode === 'draw') return chain
            ? 'Chạm điểm tiếp theo · chạm vào điểm cũ để khép phòng'
            : 'Chạm để đặt điểm bắt đầu tường';
        if (mode === 'editKT') return 'Chạm tường để nhập số đo laser · hoặc bấm Đo lần lượt';
        if (mode === 'door') return `Chạm vào tường để đặt cửa đi (${settings.doorWidth || 900}mm)`;
        if (mode === 'window') return `Chạm vào tường để đặt cửa sổ (${settings.windowWidth || 1200}mm)`;
        if (mode === 'column') return colDrag
            ? 'Kéo để chỉnh hai cạnh · thả tay là xong'
            : 'Chạm vào góc phòng hoặc giữa tường rồi kéo ra';
        if (mode === 'furniture') return 'Chọn món trong thư viện để đặt vào phòng';
        if (mode === 'note') return 'Chạm vào vị trí cần ghi chú';
        return doc.plan.walls.length
            ? 'Chạm tường/nhãn để chọn · kéo nội thất tự magnet tường & đồ kề'
            : 'Bấm "Tường" bên dưới để bắt đầu vẽ mặt bằng';
    };

    return (
        <div className="screen">
            {/* Top bar */}
            <div className="hdr">
                <button className="icon-btn" onClick={handleBack}><ArrowLeft size={22} /></button>
                <button className="editor-title-location" onClick={handleLocation}>
                    <div className="hdr-title">{doc.name}</div>
                    <div className={`hdr-sub doc-location ${hasLocation(doc) ? 'on' : ''}`}>
                        <MapPin size={12} /> {hasLocation(doc) ? formatLocation(doc.location) : 'Lấy vị trí'}
                    </div>
                </button>
                <button
                    className="icon-btn"
                    title="Kết nối Thước Laser Bluetooth (FNIRSI IR40 / Leica / Bosch)"
                    style={laserState.status === 'connected' ? { color: '#059669', background: '#ecfdf5' } : laserState.status === 'reconnecting' ? { color: '#d97706', background: '#fffbeb' } : laserBuffered ? { color: '#0284c7', background: '#f0f9ff' } : {}}
                    onClick={() => setShowLaserModal(true)}
                >
                    <Bluetooth size={19} />
                    {(laserState.status === 'connected' || laserState.status === 'reconnecting' || laserBuffered) && (
                        <span style={{ position: 'absolute', top: 5, right: 5, width: 7, height: 7, borderRadius: '50%', background: laserState.status === 'connected' ? '#10b981' : laserState.status === 'reconnecting' ? '#f59e0b' : '#0284c7' }} />
                    )}
                </button>
                <button className="icon-btn" style={{ opacity: canUndo ? 1 : .3 }} onClick={undo} title="Hoàn tác"><Undo2 size={20} /></button>
                <button className="icon-btn" style={{ opacity: canRedo ? 1 : .3 }} onClick={redo} title="Làm lại"><Redo2 size={20} /></button>
                <button className="icon-btn" onClick={() => setShowSettings(true)} title="Thiết lập vẽ & Kết nối Laser"><Settings2 size={20} /></button>
                <button className={`icon-btn${showNotes ? ' icon-btn-on' : ''}`}
                    style={showNotes ? { color: 'var(--blue)', background: 'var(--blue-soft)' } : {}}
                    onClick={() => setShowNotes(v => !v)} title="Ghi chú">
                    <ClipboardList size={20} />
                    {(doc.notes || []).length > 0 && (
                        <span style={{ position: 'absolute', top: 5, right: 5, width: 8, height: 8, borderRadius: '50%', background: 'var(--blue)' }} />
                    )}
                </button>
                <button className="icon-btn" style={{ color: 'var(--red-dark)' }} onClick={() => setShowExport(true)} title="Xuất mặt bằng & Phối cảnh"><Share2 size={20} /></button>
            </div>

            {/* Layout Xuất Bản Vẽ KT */}
            {showLayoutModal && (
                <Suspense fallback={<div className="loading-screen"><div className="loading-spinner" /><div>Đang mở xuất Layout…</div></div>}>
                    <PlanLayoutModal doc={doc} projectName={projectName} onClose={() => setShowLayoutModal(false)} />
                </Suspense>
            )}

            {/* Mặt đứng — overlay trong chính màn hình này */}
            {elev && (
                <ElevationView
                    doc={doc} elev={elev}
                    activeStepId={elevSeqState ? elevSeqState.steps[elevSeqState.index]?.id : null}
                    hasNumpadOpen={!!numpad}
                    onClose={() => { setElev(null); setElevSeqState(null); setNumpad(null); }}
                    onPick={(wallId) => { setElevSeqState(null); setNumpad(null); setElev(e => ({ ...e, wallId })); }}
                    onSegmentTap={openSegmentNumPad}
                    onOpeningWidthTap={openOpeningWidthNumPad}
                    onWallLenTap={openElevationWallLenNumPad}
                    onVerticalTap={openVerticalNumPad}
                    onCeilingTap={() => openCeilingNumPad(elev.roomId)}
                    onItemDimTap={openElevItemDimNumPad}
                    onPlaceElevItem={placeElevItemOnWall}
                    onRemoveItem={removeFurniture}
                    onStartElevSeq={startElevSeqMeasure}
                />
            )}

            {/* Góc 3D sơ bộ của Phòng / Toàn mặt bằng (lazy-load Three.js) */}
            {room3dTarget && (
                <Suspense fallback={
                    <div className="elev-screen" style={{ alignItems: 'center', justifyContent: 'center' }}>
                        <div className="loading-spinner" />
                        <div style={{ marginTop: 10, fontSize: 13, color: 'var(--ink-2)', fontWeight: 600 }}>Đang dựng không gian 3D phòng…</div>
                    </div>
                }>
                    <Room3DView
                        doc={doc}
                        initialRoomId={room3dTarget}
                        onEditWall={(wallId) => openWallNumPad(wallId)}
                        onQuickAddItem={(kind) => addFurniture(kind, 'center')}
                        onClose={() => setRoom3dTarget(null)}
                    />
                </Suspense>
            )}

            {/* Mode banner */}
            <div className={`mode-banner ${isEditingFurn ? 'furn-edit' : mode}`}>
                <span className="mode-banner-text">{bannerText()}</span>
                <div className="mode-banner-actions">
                    {continuousKind && (
                        <button className="banner-btn solid" onClick={() => setContinuousKind(null)}>✓ Xong</button>
                    )}
                    {mode === 'editKT' && doc.plan.walls.length > 0 && (
                        <button className="banner-btn solid" onClick={() => startSeqMeasure()}>
                            <Ruler size={13} /> Đo lần lượt
                        </button>
                    )}
                    {mode === 'select' && !continuousKind && (
                        <>
                            {doc.plan.walls.length > 0 && (
                                <button className="banner-btn" onClick={() => openElevationForWall(sel?.kind === 'wall' ? sel.id : null)} title="Khảo sát & đo kích thước Mặt đứng (trần, cửa, điện nước)">
                                    <Frame size={13} /> Mặt đứng
                                </button>
                            )}
                            {has3DContent && (
                                <button className="banner-btn solid-emerald" onClick={() => setRoom3dTarget('all')}>
                                    <Box size={14} /> 3D Phòng
                                </button>
                            )}
                            {has3DContent && (
                                <button className="banner-btn" onClick={() => setShowLayoutModal(true)} title="Xuất Layout Mặt Bằng + Kích Thước">
                                    <FileSpreadsheet size={13} /> Layout
                                </button>
                            )}
                            <button
                                className="banner-btn"
                                onClick={() => setShowToolsSheet(true)}
                                title="Công cụ khảo sát: Đo lần lượt, Laser Bluetooth, Mặt cắt, Sắp xếp, Tổng kết, Dự toán"
                                style={(laserState.status === 'connected' || laserBuffered) ? { borderColor: '#059669', color: '#059669' } : undefined}
                            >
                                <SlidersHorizontal size={13} /> Công cụ
                                {(laserState.status === 'connected' || laserBuffered) && (
                                    <span className="banner-dot" style={{ background: laserState.status === 'connected' ? '#10b981' : '#0284c7' }} />
                                )}
                            </button>
                        </>
                    )}
                    {mode === 'draw' && (
                        <button className="banner-btn" onClick={openTemplatePicker}>▦ Template</button>
                    )}
                    {mode === 'draw' && chain && (
                        <>
                            <button className="banner-btn" onClick={() => { setChain(null); setPreview(null); }}>Điểm mới</button>
                            <button className="banner-btn solid" onClick={() => setMode('select')}>✓ Xong</button>
                        </>
                    )}
                    {mode !== 'select' && !(mode === 'draw' && chain) && (
                        <button className="banner-btn" onClick={() => setMode('select')}>✕ Thoát</button>
                    )}
                </div>
            </div>

            {/* Canvas */}
            <div className="editor-canvas" ref={wrapRef}>
                {view && stageSize.width > 0 && (
                    <Stage width={stageSize.width} height={stageSize.height} ref={stageRef}
                        scaleX={view.scale} scaleY={view.scale} x={view.x} y={view.y}
                        onMouseDown={onDown} onMouseMove={onMove} onMouseUp={onUp}
                        onTouchStart={onDown} onTouchMove={onMove} onTouchEnd={onUp}
                        onWheel={onWheel}>
                        <Layer>
                            <PlanGrid
                                stageScale={view.scale} stagePos={{ x: view.x, y: view.y }} stageSize={stageSize}
                                contentBounds={bboxOfPlan(doc.plan, doc.notes, doc.furniture)}
                                gridMinor={settings.gridMinor || 100} gridMajor={settings.gridMajor || 1000}
                                themeMode={planTheme}
                            />
                            <RoomFloorsLayer plan={doc.plan} themeMode={planTheme} />
                            <WallsLayer
                                plan={doc.plan} scale={view.scale} sel={sel}
                                listening={listening} showHandles={mode === 'select'}
                                themeMode={planTheme}
                                dimLevel={dimLevel}
                                activeSeqWallId={activeSeqWallId}
                                activeNodeId={activeNodeId}
                                dragGuides={nodeDragGuides}
                                onWallTap={onWallTap}
                                onLabelTap={(id) => openWallNumPad(id)}
                                onOpeningTap={onOpeningTap}
                                onSegmentTap={openSegmentNumPad}
                                onNodeDrag={onNodeDrag}
                                snapFn={snapFn}
                            />
                            <FurnitureLayer
                                items={doc.furniture} scale={view.scale} sel={sel}
                                editItemId={mode === 'select' ? furnEditId : null}
                                snapGuides={snapGuides}
                                listening={mode === 'select'}
                                showDims={planTheme === 'cad' ? settings.showFurnDims !== false : settings.showFurnDims === true}
                                themeMode={planTheme}
                                onSelect={(id) => {
                                    setSel({ kind: 'furniture', id });
                                    setOpeningSheet(null);
                                }}
                                onChange={(item, doCommit, node) => placeFurniture(item, doCommit, node)}
                                onRotate={rotateFurniture}
                                onScaleEdge={handleScaleFurnitureEdge}
                                onTapEdge={handleTapFurnitureEdge}
                            />
                            <RoomLabels plan={doc.plan} scale={view.scale} listening={mode === 'select'} themeMode={planTheme} onTap={onRoomTap} />
                            <Group listening={mode === 'select'}>
                                {(doc.notes || []).map(n => (
                                    <NoteMarker key={n.id} note={n} scale={view.scale}
                                        isSelected={sel?.kind === 'note' && sel.id === n.id}
                                        onSelect={(id) => { setSel({ kind: 'note', id }); setOpeningSheet(null); }}
                                        onEdit={(note) => setChecklistSheet({
                                            note,
                                            onSave: (updated) => commit(undefined, (docRef.current.notes || []).map(x => x.id === updated.id ? updated : x)),
                                        })}
                                        onChange={(nn, commitFlag) => {
                                            const notes = (docRef.current.notes || []).map(x => x.id === nn.id ? nn : x);
                                            if (commitFlag) commit(undefined, notes);
                                            else onChange({ ...docRef.current, notes });
                                        }}
                                    />
                                ))}
                            </Group>
                            {mode === 'draw' && (
                                <DrawPreview anchor={chain?.anchor} preview={preview}
                                    thickness={settings.thickness || 110} scale={view.scale} plan={doc.plan} />
                            )}
                            {mode === 'column' && colDrag && (
                                <ColumnPreview target={colDrag.target} a={colDrag.a} b={colDrag.b}
                                    scale={view.scale} />
                            )}
                        </Layer>
                    </Stage>
                )}

                {/* Selection action bar */}
                {sel?.kind === 'wall' && mode === 'select' && !numpad && (() => {
                    const selW = doc.plan.walls.find(w => w.id === sel.id);
                    const hasSegLocks = !!(selW?.segLocks && Object.keys(selW.segLocks).length > 0);
                    const na = selW ? doc.plan.nodes.find(n => n.id === selW.a) : null;
                    const nb = selW ? doc.plan.nodes.find(n => n.id === selW.b) : null;
                    const isCrooked = !!(na && nb && Math.abs(na.x - nb.x) > 1 && Math.abs(na.y - nb.y) > 1);
                    return (
                        <div className="float-bar">
                            <button className="fb-btn" style={{ color: 'var(--blue)' }} onClick={() => openWallNumPad(sel.id)}>
                                <Ruler size={16} /> Sửa KT
                            </button>
                            <div className="fb-sep" />
                            <button className="fb-btn" style={{ color: 'var(--violet)' }} onClick={() => openElevationForWall(sel.id)}>
                                <Frame size={16} /> Mặt đứng
                            </button>
                            {isCrooked && (
                                <>
                                    <div className="fb-sep" />
                                    <button className="fb-btn" style={{ color: '#059669' }} onClick={() => {
                                        commit(recomputeRooms(straightenWall(docRef.current.plan, sel.id)), undefined);
                                        toast('Đã nắn thẳng tường theo trục X/Y', 'ok');
                                    }}>
                                        Dóng thẳng
                                    </button>
                                </>
                            )}
                            {hasSegLocks && (
                                <>
                                    <div className="fb-sep" />
                                    <button className="fb-btn" style={{ color: '#059669' }} onClick={() => {
                                        commit(unlockWallSegments(docRef.current.plan, sel.id), undefined);
                                        toast('Đã mở khoá cạnh tường — lần nhập tiếp theo sẽ dồn vị trí cửa', 'ok');
                                    }}>
                                        Mở khoá cạnh
                                    </button>
                                </>
                            )}
                            <div className="fb-sep" />
                            <button className="fb-btn" style={{ color: '#dc2626' }} onClick={() => setConfirm({
                                title: 'Xóa tường này?', actionLabel: 'Xóa tường',
                                onOK: () => { commit(recomputeRooms(deleteWall(docRef.current.plan, sel.id)), undefined); setSel(null); },
                            })}>
                                <Trash2 size={16} /> Xóa
                            </button>
                            <div className="fb-sep" />
                            <button className="fb-btn" onClick={() => setSel(null)}><X size={16} /></button>
                        </div>
                    );
                })()}
                {selCol && (
                    <div className="float-bar">
                        <button className="fb-btn" style={{ color: 'var(--violet)' }}
                            onClick={() => resizeColumnPad(sel.id)}>
                            <Maximize2 size={16} /> {Math.round(selCol.a)}×{Math.round(selCol.b)}
                        </button>
                        <div className="fb-sep" />
                        <button className="fb-btn" style={{ color: '#dc2626' }} onClick={() => deleteColumn(sel.id)}>
                            <Trash2 size={16} /> Bỏ cột
                        </button>
                        <div className="fb-sep" />
                        <button className="fb-btn" onClick={() => setSel(null)}><X size={16} /></button>
                    </div>
                )}
                {selNote && mode === 'select' && (
                    <div className="float-bar">
                        <button className="fb-btn" style={{ color: 'var(--blue)' }} onClick={() => setChecklistSheet({
                            note: selNote,
                            onSave: (updated) => commit(undefined, (docRef.current.notes || []).map(x => x.id === updated.id ? updated : x)),
                        })}>
                            <Pencil size={16} /> Sửa
                        </button>
                        <div className="fb-sep" />
                        <button className="fb-btn" style={{ color: '#dc2626' }}
                            onClick={() => { commit(undefined, (docRef.current.notes || []).filter(x => x.id !== selNote.id)); setSel(null); }}>
                            <Trash2 size={16} /> Xóa
                        </button>
                        <div className="fb-sep" />
                        <button className="fb-btn" onClick={() => setSel(null)}><X size={16} /></button>
                    </div>
                )}

                {selFurn && mode === 'select' && (
                    <div className="float-bar">
                        <button
                            className={`fb-btn${isEditingFurn ? ' fb-btn-active' : ''}`}
                            style={isEditingFurn ? { background: '#059669', color: '#fff', borderRadius: 9, padding: '6px 11px' } : { color: '#059669' }}
                            onClick={() => setFurnEditId(id => id === selFurn.id ? null : selFurn.id)}
                        >
                            {isEditingFurn ? <Move size={15} /> : <Pencil size={15} />}
                            {isEditingFurn ? 'Xong 4 chiều' : 'Chỉnh sửa'}
                        </button>
                        <div className="fb-sep" />
                        <button className="fb-btn" style={{ color: 'var(--violet)' }} onClick={() => rotateFurniture(selFurn)}>
                            <RotateCw size={16} /> Quay 90°
                        </button>
                        <div className="fb-sep" />
                        <button
                            className={`fb-btn${selFurn.rotLock ? ' fb-btn-active' : ''}`}
                            style={selFurn.rotLock ? { background: '#d97706', color: '#fff', borderRadius: 9, padding: '6px 10px' } : { color: '#b45309' }}
                            onClick={() => toggleFurnitureRotLock(selFurn)}
                            title={selFurn.rotLock ? 'Đang khoá xoay (Magnet không tự xoay) — bấm để mở khoá' : 'Khoá xoay để magnet giữ nguyên góc'}
                        >
                            {selFurn.rotLock ? <Lock size={15} /> : <Unlock size={15} />}
                            {selFurn.rotLock ? 'Đã khoá xoay' : 'Khoá xoay'}
                        </button>
                        <div className="fb-sep" />
                        <button className="fb-btn" style={{ color: 'var(--blue)' }} onClick={() => resizeFurniture(selFurn)}>
                            <Maximize2 size={15} /> {Math.round(selFurn.w)}×{Math.round(selFurn.d)}
                        </button>
                        <div className="fb-sep" />
                        <button className="fb-btn" style={{ color: '#dc2626' }} onClick={() => removeFurniture(selFurn.id)}>
                            <Trash2 size={16} />
                        </button>
                        <div className="fb-sep" />
                        <button className="fb-btn" onClick={() => { setSel(null); setFurnEditId(null); }}><X size={16} /></button>
                    </div>
                )}

                {/* 5D+ Floating/Docked Library Launcher & Presentation Toggle HUD */}
                {!showFurnPicker && (
                    <button
                        type="button"
                        className="canvas-lib-launcher"
                        onClick={() => setShowFurnPicker(true)}
                        title="Mở bảng Thư viện 2D/3D & Vật liệu"
                    >
                        <Boxes size={15} />
                        <span>Thư viện 2D/3D</span>
                    </button>
                )}

                <div className="canvas-top-right-hud">
                    <button
                        type="button"
                        className={`canvas-dim-cycle${dimLevel === 0 ? ' is-off' : ''}`}
                        onClick={cycleDimLevel}
                        title={`${DIM_LABELS[dimLevel]} · Bấm để đổi mức DIM (0→3)`}
                    >
                        {dimLevel === 0 ? 'DIM Ẩn' : `DIM ${dimLevel}`}
                    </button>
                    <div className="canvas-theme-hud mkg-segmented" role="group" aria-label="Kiểu hiển thị bản vẽ">
                        <button
                            type="button"
                            className={`mkg-segmented-tab ${planTheme === 'cad' ? 'active' : ''}`}
                            onClick={() => setPlanTheme('cad')}
                        >
                            Kỹ thuật
                        </button>
                        <button
                            type="button"
                            className={`mkg-segmented-tab ${planTheme !== 'cad' ? 'active' : ''}`}
                            onClick={() => setPlanTheme('presentation')}
                        >
                            Trình bày
                        </button>
                    </div>
                </div>

                {/* Docked / Floating 5D+ Library Panel */}
                <FurnitureLibraryPanel
                    open={showFurnPicker}
                    onClose={() => { setShowFurnPicker(false); setModeRaw('select'); }}
                    doc={doc}
                    furnSource={furnSource}
                    onChangeSource={handleChangeFurnSource}
                    furnGroup={furnGroup}
                    onChangeGroup={setFurnGroup}
                    furnRotLock={furnRotLock}
                    onToggleRotLock={toggleDefaultFurnRotLock}
                    furnInsertRot={furnInsertRot}
                    onPickInsertRot={pickFurnInsertRot}
                    continuousMode={continuousMode}
                    onToggleContinuous={() => {
                        setContinuousMode(v => {
                            const next = !v;
                            if (!next) setContinuousKind(null);
                            toast(next ? 'Bật Đặt liên tiếp: chọn mẫu rồi chạm nhiều điểm trên mặt bằng' : 'Đã tắt Đặt liên tiếp', 'ok');
                            return next;
                        });
                    }}
                    showFurnDims={planTheme === 'cad' ? settings.showFurnDims !== false : settings.showFurnDims === true}
                    onToggleShowFurnDims={() => {
                        const cur = planTheme === 'cad' ? settings.showFurnDims !== false : settings.showFurnDims === true;
                        onChange({
                            ...docRef.current,
                            settings: { ...settings, showFurnDims: !cur },
                        });
                    }}
                    planTheme={planTheme}
                    onChangePlanTheme={setPlanTheme}
                    onApplyFloorMat={applyFloorMat}
                    onAddFurniture={addFurniture}
                    onPullFadi={pullFadiFromCloud}
                    fadiSyncBusy={fadiSyncBusy}
                    onOpenCatalogAdmin={onOpenCatalogAdmin ? () => {
                        setShowFurnPicker(false);
                        onOpenCatalogAdmin();
                    } : null}
                />

                {/* Notes side panel */}
                {showNotes && (
                    <div className="notes-panel">
                        <div className="notes-panel-hdr">
                            <ClipboardList size={15} />
                            <span style={{ flex: 1 }}>Ghi chú ({(doc.notes || []).length})</span>
                            <button className="icon-btn" style={{ width: 28, height: 28 }} onClick={() => setShowNotes(false)}>
                                <X size={15} />
                            </button>
                        </div>
                        <div className="notes-panel-body">
                            {(doc.notes || []).length === 0 ? (
                                <div className="notes-empty">Chưa có ghi chú</div>
                            ) : (doc.notes || []).map(note => {
                                const items = note.items || (note.text ? [{ id: '_', text: note.text, done: false }] : []);
                                const done = items.filter(it => it.done).length;
                                return (
                                    <div key={note.id} className="note-card">
                                        {items.length > 0 && (
                                            <div className="note-card-meta">{done}/{items.length} xong</div>
                                        )}
                                        {items.map(it => (
                                            <button key={it.id} className="note-item" onClick={() => toggleNoteItem(note.id, it.id)}>
                                                <span className={`note-cb${it.done ? ' done' : ''}`}>
                                                    {it.done && <Check size={10} strokeWidth={3} color="#fff" />}
                                                </span>
                                                <span className="note-text" style={{ textDecoration: it.done ? 'line-through' : 'none', color: it.done ? 'var(--muted)' : 'var(--ink)' }}>
                                                    {it.text}
                                                </span>
                                            </button>
                                        ))}
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                )}
            </div>

            {/* Footer bar / Mode toolbar */}
            <div className="tool-bar">
                {MODES.map(m => {
                    const Icon = m.icon;
                    const on = mode === m.id;
                    return (
                        <button key={m.id} className={`tool ${on ? `on t-${m.id}` : ''}`}
                            onClick={() => setMode(on ? 'select' : m.id)}>
                            <Icon size={21} />
                            {m.label}
                        </button>
                    );
                })}
            </div>

            {/* ===== Sheets ===== */}
            <NumPad cfg={numpad} onClose={() => { setNumpad(null); setSeqState(null); setElevSeqState(null); }} />
            <TextSheet cfg={textSheet} onClose={() => setTextSheet(null)} />
            <ChecklistSheet cfg={checklistSheet} onClose={() => setChecklistSheet(null)} />
            <Confirm cfg={confirm} onClose={() => setConfirm(null)} />

            <LaserMeterModal open={showLaserModal} onClose={() => setShowLaserModal(false)} />
            <SummaryModal
                open={showSummaryModal}
                doc={doc}
                onJumpToWall={(wallId) => startSeqMeasure(wallId)}
                onOpenBoq={() => setShowBoqModal(true)}
                onClose={() => setShowSummaryModal(false)}
            />
            <BoqModal
                open={showBoqModal}
                doc={doc}
                projectName={projectName}
                onUpdateDoc={(nextDoc) => onChange(nextDoc)}
                onClose={() => setShowBoqModal(false)}
            />
            <StairSectionModal
                open={showStairModal}
                doc={doc}
                onSaveSection={(sec) => {
                    const prevSecs = docRef.current.stairSections || [];
                    const nextSecs = [sec, ...prevSecs.filter(s => s.id !== sec.id)];
                    let nextFurn = docRef.current.furniture || [];
                    if (sec.stairFurnId) {
                        nextFurn = nextFurn.map(f => f.id === sec.stairFurnId ? { ...f, d: sec.runMm, h: sec.heightMm } : f);
                    }
                    onChange({ ...docRef.current, stairSections: nextSecs, furniture: nextFurn, updatedAt: Date.now() });
                    toast('Đã lưu mặt cắt gầm thang & đồng bộ mặt bằng', 'ok');
                }}
                onClose={() => setShowStairModal(false)}
            />
            <CornerAnglesModal
                open={!!angleRoom}
                plan={doc.plan}
                room={angleRoom}
                onApplyPlan={(nextPlan) => commit(nextPlan, undefined)}
                onClose={() => setAngleRoom(null)}
            />
            <RoomFinishesModal
                open={!!finishRoom}
                plan={doc.plan}
                settings={settings}
                room={finishRoom}
                onCommitFinish={(nextPlan) => commit(nextPlan, undefined)}
                onAddAutoLights={(items, rName) => {
                    commit(undefined, undefined, [...furnList(), ...items]);
                    toast(`Đã rải ${items.length} đèn trần vào ${rName}`, 'ok');
                }}
                onClose={() => setFinishRoom(null)}
            />
            <RoomArrangeModal
                open={showArrangeModal}
                plan={doc.plan}
                furniture={doc.furniture || []}
                onApply={(nextPlan, nextFurn) => commit(nextPlan, undefined, nextFurn)}
                onClose={() => setShowArrangeModal(false)}
            />

            {/* Công cụ khảo sát (gom gọn để menu trên thoáng, giữ nút 3D Phòng luôn nổi bật) */}
            <Sheet open={showToolsSheet} onClose={() => setShowToolsSheet(false)}
                title="Công cụ khảo sát"
                sub="Đo laser, kiểm tra sai số, mặt cắt, dự toán & phối cảnh">
                {has3DContent && (
                    <button className="sheet-row" onClick={() => { setShowToolsSheet(false); setRoom3dTarget('all'); }}>
                        <Box size={19} style={{ color: 'var(--ok)' }} />
                        <div style={{ flex: 1 }}>
                            Xem góc 3D phòng (360°)
                            <div className="sub">Phối cảnh 3D tường, cửa &amp; nội thất toàn mặt bằng</div>
                        </div>
                    </button>
                )}
                {doc.plan.walls.length > 0 && (
                    <button className="sheet-row" onClick={() => { setShowToolsSheet(false); startSeqMeasure(); }}>
                        <Ruler size={19} style={{ color: 'var(--blue)' }} />
                        <div style={{ flex: 1 }}>
                            Đo lần lượt từng tường
                            <div className="sub">
                                {(doc.plan.walls || []).filter(w => !w.column && w.edited).length}/{(doc.plan.walls || []).filter(w => !w.column).length} tường đã nhập số đo lọt lòng
                            </div>
                        </div>
                    </button>
                )}
                {doc.plan.walls.length > 0 && (
                    <button className="sheet-row" onClick={() => { setShowToolsSheet(false); openElevationForWall(sel?.kind === 'wall' ? sel.id : null); }}>
                        <Frame size={19} style={{ color: 'var(--violet)' }} />
                        <div style={{ flex: 1 }}>
                            Khảo sát &amp; Đo Mặt đứng
                            <div className="sub">Đo trần, cửa, đoạn tường &amp; chấm điểm ổ điện / ống nước trực tiếp</div>
                        </div>
                    </button>
                )}
                <button className="sheet-row" onClick={() => { setShowToolsSheet(false); setShowLaserModal(true); }}>
                    <Bluetooth size={19} style={{ color: laserState.status === 'connected' ? '#059669' : '#0284c7' }} />
                    <div style={{ flex: 1 }}>
                        Thước Laser Bluetooth (FNIRSI IR40 / Leica / Bosch)
                        <div className="sub">
                            {laserState.status === 'connected'
                                ? 'Đang kết nối — bắn laser để điền số đo tự động'
                                : laserBuffered
                                    ? 'Có số đo laser mới trong bộ đệm'
                                    : 'Kết nối máy đo khoảng cách BLE'}
                        </div>
                    </div>
                    <div className={`sync-chip ${laserState.status === 'connected' ? 'on' : 'off'}`}>
                        {laserState.status === 'connected' ? 'BẬT' : 'TẮT'}
                    </div>
                </button>
                <button className="sheet-row" onClick={() => { setShowToolsSheet(false); setShowSummaryModal(true); }}>
                    <CheckSquare size={19} style={{ color: '#059669' }} />
                    <div style={{ flex: 1 }}>
                        Tổng kết khảo sát &amp; Kiểm tra sai số
                        <div className="sub">Rà soát tường chưa đo, sai lệch khép phòng &amp; diện tích</div>
                    </div>
                </button>
                <button className="sheet-row" onClick={() => { setShowToolsSheet(false); setShowBoqModal(true); }}>
                    <Calculator size={19} style={{ color: '#d97706' }} />
                    <div style={{ flex: 1 }}>
                        Dự toán &amp; Bảng giá (BOQ)
                        <div className="sub">Thống kê khối lượng sàn, trần, sơn, nội thất &amp; báo giá nhanh</div>
                    </div>
                </button>
                <button className="sheet-row" onClick={() => { setShowToolsSheet(false); setShowStairModal(true); }}>
                    <Scissors size={19} style={{ color: 'var(--violet)' }} />
                    <div style={{ flex: 1 }}>
                        Mặt cắt gầm cầu thang
                        <div className="sub">Đo độ dốc, chiều cao bậc &amp; đồng bộ tủ gầm thang</div>
                    </div>
                </button>
                {doc.plan.walls.length > 0 && (
                    <button className="sheet-row" onClick={() => { setShowToolsSheet(false); setShowArrangeModal(true); }}>
                        <LayoutGrid size={19} style={{ color: '#0284c7' }} />
                        <div style={{ flex: 1 }}>
                            Sắp xếp &amp; ghép các cụm phòng
                            <div className="sub">Dịch chuyển hoặc căn thẳng nhiều cụm phòng trên cùng bản vẽ</div>
                        </div>
                    </button>
                )}
                {has3DContent && (
                    <button className="sheet-row" onClick={() => { setShowToolsSheet(false); setShowLayoutModal(true); }}>
                        <FileSpreadsheet size={19} style={{ color: 'var(--red)' }} />
                        <div style={{ flex: 1 }}>
                            Xuất Layout KT (A3/A4/PDF)
                            <div className="sub">Bản vẽ triển khai kèm kích thước, bảng thống kê &amp; góc 3D</div>
                        </div>
                    </button>
                )}
            </Sheet>

            {/* Room menu */}
            <Sheet open={!!roomMenu} onClose={() => setRoomMenu(null)}
                title={roomMenu?.name || 'Phòng'}
                sub={roomMenu ? `${(roomMenu.area / 1e6).toFixed(1)} m² · chu vi ${(roomMenu.perimeter / 1000).toFixed(1)} m (tim tường)` : ''}>
                <button className="sheet-row" onClick={() => {
                    const r = roomMenu;
                    setRoomMenu(null);
                    setRoom3dTarget(r.id);
                }}>
                    <Box size={19} style={{ color: 'var(--ok)' }} />
                    <div style={{ flex: 1 }}>
                        Xem góc 3D sơ bộ phòng này
                        <div className="sub">Xoay 360° tường, cửa &amp; đồ nội thất trong phòng</div>
                    </div>
                </button>
                <button className="sheet-row" onClick={() => {
                    const r = roomMenu;
                    setRoomMenu(null);
                    openElevation(r);
                }}>
                    <Frame size={19} style={{ color: 'var(--blue)' }} />
                    <div style={{ flex: 1 }}>
                        Dựng mặt đứng các mặt tường
                        <div className="sub">
                            {Number.isFinite(roomMenu?.h)
                                ? `Cao trần ${Math.round(roomMenu.h)}mm`
                                : 'Sẽ hỏi chiều cao trần một lần'}
                        </div>
                    </div>
                </button>
                <button className="sheet-row" onClick={() => {
                    const r = roomMenu;
                    setRoomMenu(null);
                    setFinishRoom(r);
                }}>
                    <Layers size={19} style={{ color: '#0284c7' }} />
                    <div style={{ flex: 1 }}>
                        Trần · Vật liệu sàn · Mã sơn &amp; Rải đèn
                        <div className="sub">Chỉnh cao trần, loại trần, len chân tường &amp; rải đèn tự động</div>
                    </div>
                </button>
                <button className="sheet-row" onClick={() => {
                    const r = roomMenu;
                    setRoomMenu(null);
                    setAngleRoom(r);
                }}>
                    <Compass size={19} style={{ color: '#d97706' }} />
                    <div style={{ flex: 1 }}>
                        Chỉnh góc tường xiên (A, B, C…)
                        <div className="sub">Nhập góc độ từng đỉnh cho phòng không vuông hoặc đưa về 90°</div>
                    </div>
                </button>
                <button className="sheet-row" onClick={() => {
                    const r = roomMenu;
                    setRoomMenu(null);
                    setTextSheet({
                        title: 'Tên phòng',
                        initial: r.name,
                        onOK: (name) => commit(renameRoom(docRef.current.plan, r.id, name), undefined),
                    });
                }}>
                    <Pencil size={19} style={{ color: 'var(--blue)' }} />
                    <div style={{ flex: 1 }}>Đổi tên phòng</div>
                </button>
                <button className="sheet-row" onClick={() => {
                    const r = roomMenu;
                    setRoomMenu(null);
                    saveRoomAsTemplate(r);
                }}>
                    <LayoutTemplate size={19} style={{ color: 'var(--violet)' }} />
                    <div style={{ flex: 1 }}>
                        Lưu thành template
                        <div className="sub">Dùng lại cho dự án khác</div>
                    </div>
                </button>
            </Sheet>

            {/* Template picker */}
            <Sheet open={!!templates} onClose={() => setTemplates(null)}
                title="Template phòng" sub="Chèn vào giữa vùng đang xem · tường trùng sẽ dùng chung">
                <div style={{ maxHeight: '54vh', overflowY: 'auto' }}>
                    {(templates || []).map(t => (
                        <div key={t.id} className="sheet-row" style={{ cursor: 'pointer' }} onClick={() => insertTpl(t)}>
                            <LayoutTemplate size={18} style={{ color: t.builtin ? 'var(--muted)' : 'var(--violet)' }} />
                            <div style={{ flex: 1 }}>
                                {t.name}
                                <div className="sub">
                                    {t.w} × {t.d} mm · {t.nodes.length} điểm
                                    {!t.builtin && ' · của tôi'}
                                </div>
                            </div>
                            {!t.builtin && (
                                <button className="icon-btn" style={{ color: '#dc2626' }}
                                    onClick={(e) => { e.stopPropagation(); removeTpl(t); }}>
                                    <Trash2 size={16} />
                                </button>
                            )}
                        </div>
                    ))}
                </div>
            </Sheet>

            {/* Furniture default sizes & Settings */}
            <Sheet open={showFurnSizes} onClose={() => setShowFurnSizes(false)}
                title="Kích thước mặc định" sub="Chạm để sửa — chỉ ảnh hưởng món thêm mới">
                <div className="chip-row" style={{ marginBottom: 6 }}>
                    {pickerGroups.map(g => (
                        <button key={g.key} className={`chip ${activeFurnGroup === g.key ? 'on' : ''}`}
                            onClick={() => setFurnGroup(g.key)}>
                            {g.name}
                        </button>
                    ))}
                </div>
                <div style={{ maxHeight: '52vh', overflowY: 'auto' }}>
                    {(FURNITURE[activeFurnGroup] || []).map(it => {
                        const sz = defaultSize(it.key, settings);
                        const custom = !!settings.furnitureDefaults?.[it.key];
                        const saveSize = (w, d) => onChange({
                            ...docRef.current,
                            settings: {
                                ...docRef.current.settings,
                                furnitureDefaults: { ...(docRef.current.settings?.furnitureDefaults || {}), [it.key]: { w, d } },
                            },
                        });
                        return (
                            <button key={it.key} className="sheet-row" onClick={() => setNumpad({
                                title: `${it.name} — chiều rộng`,
                                initial: sz.w,
                                onOK: (wv) => setNumpad({
                                    title: `${it.name} — chiều sâu`,
                                    initial: sz.d,
                                    onOK: (dv) => saveSize(wv, dv),
                                }),
                            })}>
                                <div style={{ flex: 1 }}>
                                    {it.name}
                                    <div className="sub" style={custom ? { color: 'var(--blue)', fontWeight: 600 } : {}}>
                                        {sz.w} × {sz.d} mm{custom ? ' · đã sửa' : ''}
                                    </div>
                                </div>
                                <Ruler size={16} style={{ color: 'var(--muted)' }} />
                            </button>
                        );
                    })}
                </div>
            </Sheet>

            {/* Opening detail */}
            <Sheet open={!!(openingSheet && selOpening)} onClose={() => setOpeningSheet(null)}
                title={selOpening?.type === 'door' ? 'Cửa đi' : 'Cửa sổ'}>
                {selOpening && (
                    <>
                        <button className="sheet-row" onClick={() => setNumpad({
                            title: `Chiều rộng ${selOpening.type === 'door' ? 'cửa đi' : 'cửa sổ'}`,
                            initial: selOpening.width,
                            hint: 'Tổng tường giữ nguyên — đoạn tường kề tự bù',
                            onOK: (val) => {
                                const p = docRef.current.plan;
                                const { plan: next, warning } = applyOpeningWidth(p, openingSheet.wallId, openingSheet.openingId, val);
                                if (next !== p) commit(recomputeRooms(next), undefined);
                                if (warning) toast(warning, 'err');
                            },
                        })}>
                            <Ruler size={19} style={{ color: 'var(--blue)' }} />
                            <div style={{ flex: 1 }}>Chiều rộng<div className="sub">{selOpening.width} mm</div></div>
                        </button>
                        {selOpening.type === 'door' && (
                            <button className="sheet-row" onClick={() => {
                                commit(updateOpening(docRef.current.plan, openingSheet.wallId, openingSheet.openingId, { flipped: !selOpening.flipped }), undefined);
                            }}>
                                <FlipHorizontal2 size={19} style={{ color: 'var(--violet)' }} />
                                <div style={{ flex: 1 }}>Đảo chiều mở cửa</div>
                            </button>
                        )}
                        <button className="sheet-row" style={{ color: '#dc2626' }} onClick={() => {
                            commit(removeOpening(docRef.current.plan, openingSheet.wallId, openingSheet.openingId), undefined);
                            setOpeningSheet(null);
                            setSel(null);
                        }}>
                            <Trash2 size={19} />
                            <div style={{ flex: 1 }}>Xóa {selOpening.type === 'door' ? 'cửa đi' : 'cửa sổ'}</div>
                        </button>
                    </>
                )}
            </Sheet>

            {/* Export */}
            <Sheet open={showExport} onClose={() => setShowExport(false)} title="Xuất mặt bằng & Phối cảnh">
                {onPushToSketchUp && (
                    <button className="sheet-row" onClick={() => { setShowExport(false); onPushToSketchUp(docRef.current); }}>
                        <Box size={19} style={{ color: 'var(--blue)' }} />
                        <div style={{ flex: 1 }}>
                            Đẩy thẳng mặt bằng sang SketchUp (3D)
                            <div className="sub">Gửi tường, cửa, cột, sàn &amp; đồ nội thất sang SketchUp để thiết kế</div>
                        </div>
                    </button>
                )}
                {has3DContent && (
                    <button className="sheet-row" onClick={() => { setShowExport(false); setShowLayoutModal(true); }}>
                        <FileSpreadsheet size={19} style={{ color: 'var(--red)' }} />
                        <div style={{ flex: 1 }}>
                            Xuất Layout Mặt Bằng + Kích Thước (A3/A4/PDF)
                            <div className="sub">Kèm kích thước phủ bì, tường, nội thất, bảng thống kê &amp; góc 3D</div>
                        </div>
                    </button>
                )}
                {has3DContent && (
                    <button className="sheet-row" onClick={() => { setShowExport(false); setRoom3dTarget('all'); }}>
                        <Box size={19} style={{ color: 'var(--ok)' }} />
                        <div style={{ flex: 1 }}>
                            Xem & Xuất ảnh góc 3D sơ bộ
                            <div className="sub">Phối cảnh 3D phòng + tường, cửa & nội thất</div>
                        </div>
                    </button>
                )}
                <button className="sheet-row" onClick={() => doExport('share')}>
                    <Share2 size={19} style={{ color: 'var(--blue)' }} />
                    <div style={{ flex: 1 }}>Chia sẻ ảnh 2D<div className="sub">Zalo, Messenger, Email...</div></div>
                </button>
                <button className="sheet-row" onClick={() => doExport('png')}>
                    <ImageIcon size={19} style={{ color: 'var(--ok)' }} />
                    <div style={{ flex: 1 }}>Tải PNG mặt bằng<div className="sub">Nét cao, nền trắng</div></div>
                </button>
                <button className="sheet-row" onClick={() => doExport('jpg')}>
                    <ImageIcon size={19} style={{ color: 'var(--warn)' }} />
                    <div style={{ flex: 1 }}>Tải JPG mặt bằng<div className="sub">Nhẹ, gửi nhanh</div></div>
                </button>
                <button className="sheet-row" onClick={() => doExport('dxf')}>
                    <FileDown size={19} style={{ color: 'var(--violet)' }} />
                    <div style={{ flex: 1 }}>Xuất AutoCAD DXF<div className="sub">Mặt bằng CAD chi tiết + Khai triển tường (mm)</div></div>
                </button>
            </Sheet>

            {/* Draw settings */}
            <Sheet open={showSettings} onClose={() => setShowSettings(false)} title="Thiết lập vẽ & Kết nối">
                <div style={{ padding: '0 0 4px', fontSize: 13, fontWeight: 700, color: 'var(--ink-2)' }}>Thước Laser Bluetooth (FNIRSI IR40 / Leica / Bosch)</div>
                <LaserConnectQuickCard onOpenDetail={() => { setShowSettings(false); setShowLaserModal(true); }} />

                <div style={{ padding: '6px 0 4px', fontSize: 13, fontWeight: 700, color: 'var(--ink-2)' }}>Mức hiển thị kích thước (DIM)</div>
                <div className="chip-row">
                    {[
                        [0, 'Ẩn'],
                        [1, 'DIM 1 · Tường'],
                        [2, 'DIM 2 · Chia cửa'],
                        [3, 'DIM 3 · Phủ bì'],
                    ].map(([lv, lbl]) => (
                        <button key={lv} className={`chip ${dimLevel === lv ? 'on' : ''}`}
                            onClick={() => setDimLevel(lv)}>
                            {lbl}
                        </button>
                    ))}
                </div>
                <div style={{ padding: '8px 0 4px', fontSize: 13, fontWeight: 700, color: 'var(--ink-2)' }}>Độ dày tường</div>
                <div className="chip-row">
                    {[110, 220].map(t => (
                        <button key={t} className={`chip ${settings.thickness === t ? 'on' : ''}`}
                            onClick={() => onChange({ ...docRef.current, settings: { ...settings, thickness: t } })}>
                            {t} mm
                        </button>
                    ))}
                    <button className={`chip ${![110, 220].includes(settings.thickness) ? 'on' : ''}`}
                        onClick={() => setNumpad({
                            title: 'Độ dày tường', initial: settings.thickness || 110,
                            onOK: (val) => onChange({ ...docRef.current, settings: { ...docRef.current.settings, thickness: val } }),
                        })}>
                        Khác...
                    </button>
                </div>
                <button className="sheet-row" onClick={() => onChange({ ...docRef.current, settings: { ...settings, ortho: settings.ortho === false } })}>
                    <div style={{ flex: 1 }}>Vẽ vuông góc<div className="sub">Tự động khóa ngang / dọc</div></div>
                    <div className={`sync-chip ${settings.ortho !== false ? 'on' : 'off'}`}>{settings.ortho !== false ? 'BẬT' : 'TẮT'}</div>
                </button>
                <button className="sheet-row" onClick={() => onChange({ ...docRef.current, settings: { ...settings, gridSnap: settings.gridSnap === false } })}>
                    <div style={{ flex: 1 }}>Bắt lưới 100mm<div className="sub">Điểm vẽ dính vào lưới</div></div>
                    <div className={`sync-chip ${settings.gridSnap !== false ? 'on' : 'off'}`}>{settings.gridSnap !== false ? 'BẬT' : 'TẮT'}</div>
                </button>
                <button className="sheet-row" onClick={() => onChange({ ...docRef.current, settings: { ...settings, showFurnDims: settings.showFurnDims === false } })}>
                    <div style={{ flex: 1 }}>Hiện kích thước nội thất (R×S)<div className="sub">Ghi kích thước trực tiếp trên món đồ 2D</div></div>
                    <div className={`sync-chip ${settings.showFurnDims !== false ? 'on' : 'off'}`}>{settings.showFurnDims !== false ? 'BẬT' : 'TẮT'}</div>
                </button>
                <button className="sheet-row" onClick={() => setPlanTheme(planTheme === 'cad' ? 'presentation' : 'cad')}>
                    <div style={{ flex: 1 }}>Chế độ Trình bày kiến trúc 2D<div className="sub">Nền xám kỹ thuật, tường poché xám &amp; vật liệu sàn gỗ/gạch</div></div>
                    <div className={`sync-chip ${planTheme !== 'cad' ? 'on' : 'off'}`}>{planTheme !== 'cad' ? 'TRÌNH BÀY' : 'CAD TRẮNG'}</div>
                </button>
                <button className="sheet-row" onClick={() => { setShowSettings(false); setShowFurnSizes(true); }}>
                    <div style={{ flex: 1 }}>Sửa kích thước đồ nội thất mặc định<div className="sub">Đổi R×S cho từng mẫu khi thả mới</div></div>
                </button>

                <div style={{ padding: '12px 0 4px', fontSize: 13, fontWeight: 700, color: 'var(--ink-2)' }}>Bề rộng cửa mặc định</div>
                <button className="sheet-row" onClick={() => setNumpad({
                    title: 'Bề rộng cửa đi', initial: settings.doorWidth || 900,
                    onOK: (val) => onChange({ ...docRef.current, settings: { ...docRef.current.settings, doorWidth: val } }),
                })}>
                    <DoorOpen size={19} style={{ color: 'var(--warn)' }} />
                    <div style={{ flex: 1 }}>Cửa đi<div className="sub">{settings.doorWidth || 900} mm</div></div>
                </button>
                <button className="sheet-row" onClick={() => setNumpad({
                    title: 'Bề rộng cửa sổ', initial: settings.windowWidth || 1200,
                    onOK: (val) => onChange({ ...docRef.current, settings: { ...docRef.current.settings, windowWidth: val } }),
                })}>
                    <AppWindow size={19} style={{ color: 'var(--ok)' }} />
                    <div style={{ flex: 1 }}>Cửa sổ<div className="sub">{settings.windowWidth || 1200} mm</div></div>
                </button>
            </Sheet>
        </div>
    );
}
