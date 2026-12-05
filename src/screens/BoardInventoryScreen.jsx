import React, { useMemo, useRef, useState } from 'react';
import {
    ArrowLeft, Camera, FileDown, Grid2X2, List, MapPin,
    PackageOpen, PenTool, Plus, QrCode, Search, Store, Trash2, UploadCloud,
} from 'lucide-react';
import { boardArea, boardBounds, makeBoardThumb } from '../lib/boardModel';
import { boardFileName, generateBoardDxf } from '../lib/boardDxf';
import { downloadText } from '../lib/export';
import { fileToPhoto } from '../lib/image';
import { toast } from '../ui/Toast';
import { canCutRect, fitWaste, parseSizeQuery, textMatchesBoard } from '../lib/boardSearch';
import {
    RACK_LETTERS,
    formatRackDisplay,
    normalizeRackSearchKey,
    parseRackSlot,
    summarizeRackStats,
} from '../lib/warehouseRack';
import BoardQrLabelModal from '../plan/BoardQrLabelModal';
import RackSlotPickerModal from '../ui/RackSlotPickerModal';
import BoardQuickAddModal from '../ui/BoardQuickAddModal';
import Confirm from '../ui/Confirm';

const VIEW_STORAGE_KEY = 'mkg_board_inventory_view';
const fmtArea = (v) => `${(Number(v || 0) / 1e6).toFixed(2)}m²`;
const fmtPrice = (v) => Number(v || 0).toLocaleString('vi-VN') + 'đ';

function boardOf(doc, projectName) {
    const board = doc.board || {};
    const market = board.market || {};
    const bounds = market.bounds || boardBounds(board);
    const rawLoc = String(board.location || 'Chưa gán').trim() || 'Chưa gán';
    const parsedLoc = parseRackSlot(rawLoc);
    return {
        doc,
        board,
        market,
        location: rawLoc,
        canonicalLocation: parsedLoc.isStandard ? parsedLoc.canonical : rawLoc,
        rack: parsedLoc.isStandard ? parsedLoc.rack : '',
        locationLabel: rawLoc === 'Chưa gán' ? rawLoc : formatRackDisplay(rawLoc),
        title: board.code || doc.name,
        hasRealPhoto: !!(market.photoThumb || board.photoThumb),
        thumb: market.photoThumb || board.photoThumb || market.thumb || doc.thumb || makeBoardThumb(board),
        thumbKind: market.photoThumb || board.photoThumb ? 'photo' : 'drawing',
        area: market.area || boardArea(board),
        bounds,
        projectName,
    };
}

export default function BoardInventoryScreen({
    docs,
    projects,
    onBack,
    onCreateBoard,
    onQuickAddBoard,
    onDeleteBoard,
    onOpenBoard,
    onOpenMarket,
    onOpenQrScanner,
    onUpdateBoardDoc,
    onPushToSketchUp,
}) {
    const [loc, setLoc] = useState('all');
    const [q, setQ] = useState('');
    const [viewMode, setViewMode] = useState(() => {
        try {
            const saved = localStorage.getItem(VIEW_STORAGE_KEY);
            return saved === 'thumb' ? 'thumb' : 'list';
        } catch {
            return 'list';
        }
    });
    const [qrDoc, setQrDoc] = useState(null);
    const [quickAddOpen, setQuickAddOpen] = useState(false);
    const [rackTargetItem, setRackTargetItem] = useState(null);
    const [confirmCfg, setConfirmCfg] = useState(null);
    const photoInputRef = useRef(null);
    const photoTargetDocRef = useRef(null);

    const setAndPersistViewMode = (mode) => {
        setViewMode(mode);
        try { localStorage.setItem(VIEW_STORAGE_KEY, mode); } catch { /* ignore */ }
    };

    const boards = useMemo(() => docs
        .filter(d => d.type === 'board')
        .map(d => boardOf(d, projects.find(p => p.id === d.projectId)?.name || 'Kho ván'))
        .sort((a, b) => a.canonicalLocation.localeCompare(b.canonicalLocation, 'vi', { numeric: true }) || (b.doc.updatedAt || 0) - (a.doc.updatedAt || 0)),
    [docs, projects]);

    const rackStats = useMemo(() => summarizeRackStats(docs), [docs]);

    const locations = useMemo(() => {
        const specific = new Set();
        for (const b of boards) {
            if (b.canonicalLocation && b.canonicalLocation !== 'Chưa gán') {
                specific.add(b.canonicalLocation);
            }
        }
        return [
            'all',
            ...RACK_LETTERS.map(r => `rack:${r}`),
            ...[...specific].sort((a, b) => a.localeCompare(b, 'vi', { numeric: true })),
        ];
    }, [boards]);

    const sizeQuery = parseSizeQuery(q);
    const textQuery = sizeQuery ? q.replace(/(\d{2,5})\s*[xX×*]\s*(\d{2,5})/, '').trim() : q;
    const normQuery = normalizeRackSearchKey(textQuery);

    const shown = boards
        .filter((item) => {
            if (loc !== 'all') {
                if (loc.startsWith('rack:')) {
                    if (item.rack !== loc.slice(5)) return false;
                } else if (item.canonicalLocation !== loc && item.location !== loc) {
                    return false;
                }
            }
            const locMatch = normQuery && normalizeRackSearchKey(item.canonicalLocation).includes(normQuery);
            return (locMatch || textMatchesBoard(item, textQuery, item.projectName))
                && canCutRect(item.bounds, sizeQuery);
        })
        .sort((a, b) => sizeQuery
            ? fitWaste(a.area, sizeQuery) - fitWaste(b.area, sizeQuery)
            : a.canonicalLocation.localeCompare(b.canonicalLocation, 'vi', { numeric: true }) || (b.doc.updatedAt || 0) - (a.doc.updatedAt || 0));

    const groups = useMemo(() => {
        const map = new Map();
        for (const item of shown) {
            const key = item.locationLabel || item.location;
            const arr = map.get(key) || [];
            arr.push(item);
            map.set(key, arr);
        }
        return [...map.entries()];
    }, [shown]);

    const exportDxf = (e, item) => {
        e.stopPropagation();
        downloadText(generateBoardDxf(item.doc), boardFileName(item.board), 'application/dxf');
        toast('Đã xuất DXF ván tồn', 'ok');
    };

    const triggerBoardPhoto = (e, doc) => {
        e.stopPropagation();
        photoTargetDocRef.current = doc;
        photoInputRef.current?.click();
    };

    const handleBoardPhotoPicked = async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        const targetDoc = photoTargetDocRef.current;
        photoTargetDocRef.current = null;
        if (!file || !targetDoc) return;
        try {
            const p = await fileToPhoto(file);
            onUpdateBoardDoc?.({
                ...targetDoc,
                board: {
                    ...targetDoc.board,
                    photoThumb: p.thumb,
                    ...(targetDoc.board?.market
                        ? { market: { ...targetDoc.board.market, photoThumb: p.thumb } }
                        : null),
                },
            });
            toast('Đã lưu ảnh thực tế cho tấm ván', 'ok');
        } catch (err) {
            console.warn('board card photo:', err);
            toast('Không đọc được ảnh chụp', 'err');
        }
    };

    const handleMoveSlot = (item, nextLocation) => {
        if (!item?.doc) return;
        onUpdateBoardDoc?.({
            ...item.doc,
            board: {
                ...item.doc.board,
                location: nextLocation,
            },
        });
        toast(`Đã chuyển "${item.title}" sang ô ${formatRackDisplay(nextLocation)}`, 'ok');
    };

    const askDeleteBoard = (e, item) => {
        e.stopPropagation();
        setConfirmCfg({
            title: 'Xóa tấm ván khỏi Kho?',
            message: `Xóa "${item.title}" (${item.locationLabel}) khỏi Kho, mã QR và file .SKP trên Cloud?`,
            actionLabel: 'Xóa ván',
            onOK: () => onDeleteBoard?.(item.doc.id),
        });
    };

    return (
        <div className="screen">
            <div className="hdr">
                <button className="icon-btn" onClick={onBack}><ArrowLeft size={22} /></button>
                <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="hdr-title">Quản lý kho ván</div>
                    <div className="hdr-sub">Kệ A · B · C (12 ô/kệ · a/b cho tấm ≤12mm)</div>
                </div>
                <button className="icon-btn" onClick={onOpenQrScanner} title="Quét QR vào hàng chờ SketchUp"><QrCode size={20} /></button>
                <button className="icon-btn" onClick={onOpenMarket} title="Sàn trao đổi ván dư"><Store size={20} /></button>
            </div>

            <div className="scroll-body">
                <div className="module-tabs compact">
                    <button className="module-tab on">Quản lý ván</button>
                    <button className="module-tab" onClick={onOpenMarket}>Sàn trao đổi ván dư</button>
                    <button className="module-tab" onClick={onOpenQrScanner}><QrCode size={14} /> Quét QR</button>
                </div>

                <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
                    <button
                        className="btn btn-primary"
                        style={{ flex: 1, height: 46 }}
                        onClick={() => (onQuickAddBoard ? setQuickAddOpen(true) : onCreateBoard?.())}
                    >
                        <Plus size={18} /> Thêm ván vào kho
                    </button>
                    <button
                        className="btn"
                        style={{ height: 46, padding: '0 14px', flexShrink: 0 }}
                        onClick={onCreateBoard}
                        title="Mở ngay trình vẽ biên ván CAD"
                    >
                        <PenTool size={16} /> Vẽ CAD
                    </button>
                </div>

                <div className="board-rack-summary">
                    {RACK_LETTERS.map((r) => {
                        const rs = rackStats.byRack[r];
                        return (
                            <button
                                key={r}
                                type="button"
                                className="board-rack-pill"
                                onClick={() => setLoc(prev => prev === `rack:${r}` ? 'all' : `rack:${r}`)}
                                style={loc === `rack:${r}` ? { borderColor: 'var(--blue)', background: '#eff6ff', color: '#1d4ed8' } : undefined}
                            >
                                Kệ {r}: <b>{rs?.empty || 0}</b> trống{rs?.half ? ` + ${rs.half} nửa ô` : ''} ({rs?.boards || 0} tấm)
                            </button>
                        );
                    })}
                </div>

                <div className="market-search">
                    <Search size={18} />
                    <input value={q} onChange={e => setQ(e.target.value)} placeholder="Tìm mã, màu, kệ A-4b hoặc 300x400..." />
                </div>

                <div className="board-view-row">
                    {sizeQuery ? (
                        <span>Đang tìm tấm đủ cắt {sizeQuery.text}, xếp theo phần dư ít nhất.</span>
                    ) : (
                        <span>{shown.length} / {boards.length} tấm ván · {fmtArea(shown.reduce((s, x) => s + x.area, 0))}</span>
                    )}
                    <div className="segmented-mini">
                        <button className={viewMode === 'thumb' ? 'on' : ''} onClick={() => setAndPersistViewMode('thumb')} title="Dạng lưới (Grid)">
                            <Grid2X2 size={15} />
                        </button>
                        <button className={viewMode === 'list' ? 'on' : ''} onClick={() => setAndPersistViewMode('list')} title="Dạng danh sách (List)">
                            <List size={15} />
                        </button>
                    </div>
                </div>

                <div className="chip-row" style={{ flexWrap: 'wrap' }}>
                    {locations.map((x) => {
                        const label = x === 'all'
                            ? 'Tất cả kho'
                            : x.startsWith('rack:')
                                ? `Kệ ${x.slice(5)} (1-12)`
                                : formatRackDisplay(x);
                        return (
                            <button key={x} className={`chip ${loc === x ? 'on' : ''}`} onClick={() => setLoc(x)}>
                                {label}
                            </button>
                        );
                    })}
                </div>

                {!groups.length && (
                    <div className="empty-card">
                        Chưa có tấm ván phù hợp. Nhấn <b>+ Thêm ván vào kho</b> để thêm nhanh tấm mới kèm vị trí kệ & ảnh thực tế.
                    </div>
                )}

                {groups.map(([locationLabel, items]) => (
                    <section key={locationLabel} className="board-stock-group">
                        <div className="board-stock-head">
                            <b>Kệ {locationLabel}</b>
                            <span>{items.length} tấm · {fmtArea(items.reduce((s, x) => s + x.area, 0))}</span>
                        </div>
                        <div className={`board-market-grid ${viewMode === 'thumb' ? 'thumb-mode' : 'list-mode'}`}>
                            {items.map((item) => (
                                <div key={item.doc.id} className="board-market-card" onClick={() => onOpenBoard(item.doc)}>
                                    <div className={`board-market-thumb ${item.thumbKind}`}>
                                        {item.thumb ? <img src={item.thumb} alt={item.title} /> : <PackageOpen size={30} />}
                                        {item.market?.listed && <span className="board-market-status available">Trên sàn</span>}
                                        {!item.market?.listed && item.hasRealPhoto && (
                                            <span className="board-market-status" style={{ background: '#0f172a' }}>Ảnh thật</span>
                                        )}
                                    </div>
                                    <div className="board-market-body">
                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                                            <div className="board-market-title" style={{ flex: 1 }}>{item.title}</div>
                                            <button
                                                type="button"
                                                className="board-loc-pill"
                                                title="Chạm để đổi ô kệ A·B·C"
                                                onClick={(e) => { e.stopPropagation(); setRackTargetItem(item); }}
                                            >
                                                <MapPin size={11} /> {item.locationLabel}
                                            </button>
                                        </div>
                                        <div className="board-market-meta">
                                            {item.board.material} {item.board.thickness}mm · {item.board.color || 'chưa màu'}
                                        </div>
                                        <div className="board-market-meta">
                                            {Math.round(item.bounds.width)}×{Math.round(item.bounds.height)} · {fmtArea(item.area)}
                                        </div>
                                        {item.board.description && (
                                            <div className="board-market-project" title={item.board.description}>
                                                {item.board.description}
                                            </div>
                                        )}
                                        <div className="board-market-footer">
                                            <b>{item.market?.listed ? fmtPrice(item.market.price) : (item.board.skpR2Key ? 'Có .SKP' : item.locationLabel)}</b>
                                            <div className="board-card-actions">
                                                <button
                                                    type="button"
                                                    className="section-action"
                                                    title={item.hasRealPhoto ? 'Đổi ảnh thực tế' : 'Thêm ảnh thực tế'}
                                                    onClick={(e) => triggerBoardPhoto(e, item.doc)}
                                                >
                                                    <Camera size={14} /> {viewMode === 'list' ? 'Ảnh' : ''}
                                                </button>
                                                {onPushToSketchUp && (
                                                    <button
                                                        type="button"
                                                        className="section-action"
                                                        title="Đẩy sang SketchUp"
                                                        onClick={(e) => { e.stopPropagation(); onPushToSketchUp(item.doc); }}
                                                    >
                                                        <UploadCloud size={14} /> SKP
                                                    </button>
                                                )}
                                                <button
                                                    type="button"
                                                    className="section-action"
                                                    title="Tạo & in tem QR"
                                                    onClick={(e) => { e.stopPropagation(); setQrDoc(item.doc); }}
                                                >
                                                    <QrCode size={14} /> QR
                                                </button>
                                                <button
                                                    type="button"
                                                    className="section-action"
                                                    title="Xuất DXF"
                                                    onClick={(e) => exportDxf(e, item)}
                                                >
                                                    <FileDown size={14} />
                                                </button>
                                                {onDeleteBoard && (
                                                    <button
                                                        type="button"
                                                        className="section-action"
                                                        style={{ color: '#dc2626', borderColor: '#fecaca', background: '#fef2f2' }}
                                                        title="Xóa tấm ván"
                                                        onClick={(e) => askDeleteBoard(e, item)}
                                                    >
                                                        <Trash2 size={14} />
                                                    </button>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </section>
                ))}
            </div>

            <input
                ref={photoInputRef}
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={handleBoardPhotoPicked}
            />

            <BoardQuickAddModal
                open={quickAddOpen}
                onClose={() => setQuickAddOpen(false)}
                boards={docs}
                onSaveBoard={onQuickAddBoard}
            />

            <RackSlotPickerModal
                open={!!rackTargetItem}
                onClose={() => setRackTargetItem(null)}
                value={rackTargetItem?.location || ''}
                thickness={rackTargetItem?.board?.thickness || 18}
                boards={docs}
                excludeId={rackTargetItem?.doc?.id}
                title={rackTargetItem ? `Chuyển vị trí: ${rackTargetItem.title}` : 'Chọn vị trí Kho Ván'}
                onSelect={(nextLoc) => handleMoveSlot(rackTargetItem, nextLoc)}
            />

            <BoardQrLabelModal
                open={!!qrDoc}
                onClose={() => setQrDoc(null)}
                doc={qrDoc}
                onQrSynced={(res) => {
                    if (qrDoc && res?.qr_id && qrDoc.board?.qrId !== res.qr_id) {
                        onUpdateBoardDoc?.({
                            ...qrDoc,
                            board: { ...qrDoc.board, qrId: res.qr_id },
                        });
                    }
                }}
            />

            <Confirm cfg={confirmCfg} onClose={() => setConfirmCfg(null)} />
        </div>
    );
}
