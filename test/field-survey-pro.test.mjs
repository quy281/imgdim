#!/usr/bin/env node
/**
 * Unit + Integration Tests cho bộ tính năng Khảo sát hiện trường nâng cao:
 *  - Nhãn đỉnh A/B/C & Đường gióng khoảng cách xanh dương (computeProximityGuides)
 *  - Phòng tường xiên (computeRoomCornerAngles / applyRoomCornerAngle / squareRoomAngles)
 *  - Tổng kết sai số khép (computePlanSummary)
 *  - Sắp xếp & ghép cụm phòng (listPlanComponents / transformPlanComponent / snapComponentSharedWall)
 *  - Rải đèn trần trong đa giác phòng (buildAutoCeilingLights)
 *  - Thước Laser Bluetooth parser + bộ đệm 30s (Leica / Bosch GLM / ASCII)
 *  - Dự toán khối lượng BOQ + Xuất CSV / HTML A4
 */

import assert from 'node:assert/strict';
import {
    computeNodeLabels,
    computeProximityGuides,
    computeRoomCornerAngles,
    applyRoomCornerAngle,
    squareRoomAngles,
    computePlanSummary,
    listPlanComponents,
    transformPlanComponent,
    snapComponentSharedWall,
    wallInnerSpan,
    wallInnerSegments,
    wallMiterPolygon,
    applyWallLength,
    snapNodeDrag,
    straightenWall,
    wallOutwardNormal,
    wallFrame,
    projectItemOnWall,
    planElevationFaces,
    placeItemOnWallFrame,
    elevationMeasureSteps,
    dist,
} from '../src/lib/geometry.js';
import { recomputeRooms, buildAutoCeilingLights, newPlanDoc } from '../src/lib/planModel.js';
import {
    parseLaserPacket,
    parseGranwinPacket,
    createLaserStreamParser,
    parseLaserClipboardText,
    LASER_OPTIONAL_SERVICES,
    emitSimulatedLaserReading,
    getBufferedLaserReading,
    consumeBufferedLaserReading,
} from '../src/lib/bluetoothLaser.js';
import {
    computeBoqEstimate,
    buildBoqCsv,
    buildBoqPrintHtml,
    DEFAULT_PRICE_BOOK,
} from '../src/lib/boqEstimate.js';
import { catalogItem, CORE_GROUPS } from '../src/lib/furnitureCatalog.js';

let passed = 0;
function test(name, fn) {
    fn();
    passed++;
    console.log(`PASS  ${name}`);
}

function makeRectPlan() {
    const plan = {
        nodes: [
            { id: 'n1', x: 0, y: 0 },
            { id: 'n2', x: 4000, y: 0 },
            { id: 'n3', x: 4000, y: 3000 },
            { id: 'n4', x: 0, y: 3000 },
        ],
        walls: [
            { id: 'w1', a: 'n1', b: 'n2', thickness: 110, edited: true, openings: [] },
            { id: 'w2', a: 'n2', b: 'n3', thickness: 110, edited: false, openings: [] },
            { id: 'w3', a: 'n3', b: 'n4', thickness: 110, edited: true, openings: [] },
            { id: 'w4', a: 'n4', b: 'n1', thickness: 110, edited: false, openings: [] },
        ],
        rooms: [],
        calibrated: true,
    };
    return recomputeRooms(plan);
}

test('computeNodeLabels gan A-B-C-D cho phong va khoi tao A-B cho nhanh roi', () => {
    const base = makeRectPlan();
    const withLoose = {
        ...base,
        nodes: [
            ...base.nodes,
            { id: 'd1', x: 1000, y: 3321 },
            { id: 'd2', x: 2500, y: 3321 },
        ],
        walls: [
            ...base.walls,
            { id: 'wd', a: 'd1', b: 'd2', thickness: 110, openings: [] },
        ],
    };
    const labels = computeNodeLabels(withLoose);
    assert.equal(labels.get('n1'), 'A');
    assert.equal(labels.get('n2'), 'B');
    assert.equal(labels.get('d1'), 'A');
    assert.equal(labels.get('d2'), 'B');
});

test('computeProximityGuides tinh chuan khoang cach doc/ngang giua tuong roi va tuong chinh', () => {
    const base = makeRectPlan();
    const guides = computeProximityGuides(base, { x: 2000, y: 3321 }, { maxGapMm: 1000 });
    const vGuide = guides.find(g => g.axis === 'y');
    assert.ok(vGuide, 'Phai tim thay duong giong doc');
    assert.equal(vGuide.val, 321);
});

test('Phong tuong xien: sua goc dinh va dua ve vuong 90 do', () => {
    const base = makeRectPlan();
    const roomId = base.rooms[0].id;
    const angles0 = computeRoomCornerAngles(base, roomId);
    assert.equal(angles0.length, 4);
    assert.ok(angles0.every(c => Math.abs(c.angle - 90) < 0.2));

    const targetNodeId = angles0[1].nodeId;
    const tilted = recomputeRooms(applyRoomCornerAngle(base, roomId, 1, 75));
    const angles1 = computeRoomCornerAngles(tilted, tilted.rooms[0].id);
    const updatedCorner = angles1.find(c => c.nodeId === targetNodeId);
    assert.ok(updatedCorner && Math.abs(updatedCorner.angle - 75) < 0.3, `Goc moi phai la ~75, nhan ${updatedCorner?.angle}`);

    const squared = recomputeRooms(squareRoomAngles(tilted, tilted.rooms[0].id));
    const angles2 = computeRoomCornerAngles(squared, squared.rooms[0].id);
    assert.ok(angles2.every(c => Math.abs(c.angle - 90) < 0.5));
});

test('computePlanSummary dem tuong da do, tuong uoc luong va dau ho', () => {
    const base = makeRectPlan();
    base.nodes.push({ id: 'o1', x: 4000, y: 3250 }, { id: 'o2', x: 4500, y: 3250 });
    base.walls.push({ id: 'wo', a: 'o1', b: 'o2', thickness: 110, edited: false, openings: [] });
    const doc = { ...newPlanDoc('p1', 'Test'), plan: base };
    const s = computePlanSummary(doc);
    assert.equal(s.totalWalls, 5);
    assert.equal(s.measuredCount, 2);
    assert.equal(s.unmeasuredCount, 3);
    assert.equal(s.openEndpoints.length, 2);
    assert.equal(s.openEndpoints[0].closureGap.dx, 500);
});

test('Sap xep phong: xoay 90 do & tu hit chung vach giua 2 phong roi', () => {
    const p = {
        nodes: [
            { id: 'a1', x: 0, y: 0 }, { id: 'a2', x: 3000, y: 0 }, { id: 'a3', x: 3000, y: 3000 }, { id: 'a4', x: 0, y: 3000 },
            { id: 'b1', x: 3200, y: 0 }, { id: 'b2', x: 6200, y: 0 }, { id: 'b3', x: 6200, y: 4000 }, { id: 'b4', x: 3200, y: 4000 },
        ],
        walls: [
            { id: 'wa1', a: 'a1', b: 'a2', thickness: 110 }, { id: 'wa2', a: 'a2', b: 'a3', thickness: 110 },
            { id: 'wa3', a: 'a3', b: 'a4', thickness: 110 }, { id: 'wa4', a: 'a4', b: 'a1', thickness: 110 },
            { id: 'wb1', a: 'b1', b: 'b2', thickness: 110 }, { id: 'wb2', a: 'b2', b: 'b3', thickness: 110 },
            { id: 'wb3', a: 'b3', b: 'b4', thickness: 110 }, { id: 'wb4', a: 'b4', b: 'b1', thickness: 110 },
        ],
        rooms: [],
    };
    const comps = listPlanComponents(p, []);
    assert.equal(comps.length, 2);
    const snap = snapComponentSharedWall(p, comps[1].nodeIds, 300);
    assert.equal(snap.snapped, true);
    assert.equal(snap.dx, -200);

    const rotated = transformPlanComponent(p, [], comps[1].nodeIds, { rotateDeg: 90 });
    const b1 = rotated.plan.nodes.find(n => n.id === 'b1');
    const b2 = rotated.plan.nodes.find(n => n.id === 'b2');
    assert.ok(Math.abs(b1.x - b2.x) < 1, 'Sau khi xoay 90 do canh ngang thanh dung');
});

test('buildAutoCeilingLights rai den trong da giac hinh chu L khong lot ra phan khuyet', () => {
    const lPlan = recomputeRooms({
        nodes: [
            { id: 'n1', x: 0, y: 0 },
            { id: 'n2', x: 4000, y: 0 },
            { id: 'n3', x: 4000, y: 2000 },
            { id: 'n4', x: 2000, y: 2000 },
            { id: 'n5', x: 2000, y: 4000 },
            { id: 'n6', x: 0, y: 4000 },
        ],
        walls: [
            { id: 'w1', a: 'n1', b: 'n2', thickness: 110 },
            { id: 'w2', a: 'n2', b: 'n3', thickness: 110 },
            { id: 'w3', a: 'n3', b: 'n4', thickness: 110 },
            { id: 'w4', a: 'n4', b: 'n5', thickness: 110 },
            { id: 'w5', a: 'n5', b: 'n6', thickness: 110 },
            { id: 'w6', a: 'n6', b: 'n1', thickness: 110 },
        ],
        rooms: [],
    });
    const lights = buildAutoCeilingLights(lPlan, lPlan.rooms[0], { cols: 2, rows: 2 });
    assert.equal(lights.length, 3, 'Hinh chu L 2x2 phai bo goc khuyet phai-duoi, con 3 den');
});

test('Bluetooth Laser parser giai ma chuan Leica Float32, Bosch GLM binary va ASCII + bo dem 30s', () => {
    // Leica 4-byte Float32LE = 3.456m -> 3456mm
    const buf4 = new ArrayBuffer(4);
    new DataView(buf4).setFloat32(0, 3.456, true);
    assert.equal(parseLaserPacket(new Uint8Array(buf4), 'leica').mm, 3456);

    // Bosch GLM 0xC0 0x55 frame voi float32 tai offset 7 = 2.815m -> 2815mm
    const bosch = new Uint8Array(16);
    bosch[0] = 0xc0; bosch[1] = 0x55;
    new DataView(bosch.buffer).setFloat32(7, 2.815, true);
    const bRes = parseLaserPacket(bosch, 'bosch');
    assert.equal(bRes.mm, 2815);
    assert.equal(bRes.brand, 'Bosch GLM');

    // ASCII text
    const asc = new TextEncoder().encode('DIST: 4.120 m');
    assert.equal(parseLaserPacket(asc).mm, 4120);

    // 30s buffer test
    emitSimulatedLaserReading(2950);
    assert.equal(getBufferedLaserReading().mm, 2950);
    assert.equal(consumeBufferedLaserReading().mm, 2950);
    assert.equal(getBufferedLaserReading(), null);
});

test('Danh muc M&E va BOQ uoc tinh khoi luong + xuat CSV & HTML A4', () => {
    assert.equal(CORE_GROUPS.length, 6);
    assert.ok(catalogItem('elec_panel'));
    assert.ok(catalogItem('spotlight'));
    assert.ok(catalogItem('water_heater'));
    assert.ok(catalogItem('floor_drain'));
    assert.ok(catalogItem('stairs_l'));

    const plan = makeRectPlan();
    plan.rooms[0].floorMat = 'wood_oak';
    plan.rooms[0].ceilingType = 'flat';
    plan.rooms[0].baseboard = true;
    const doc = {
        ...newPlanDoc('p1', 'Can ho A'),
        plan,
        furniture: [
            { id: 'f1', kind: 'bed16', x: 1000, y: 1000, w: 1600, d: 2000 },
            { id: 'f2', kind: 'spotlight', x: 500, y: 500, w: 120, d: 120 },
            { id: 'f3', kind: 'spotlight', x: 1500, y: 500, w: 120, d: 120 },
        ],
    };
    const est = computeBoqEstimate(doc, DEFAULT_PRICE_BOOK);
    assert.ok(est.rows.length >= 5);
    assert.ok(est.totalAmount > 0);
    const csv = buildBoqCsv(doc, est);
    assert.ok(csv.includes('BẢNG DỰ TOÁN SƠ BỘ'));
    const html = buildBoqPrintHtml(doc, est, 'Du an Test');
    assert.ok(html.includes('Du an Test'));
});

test('wallInnerSpan & wallInnerSegments tinh chuan kich thuoc lot long o goc lom 90 va goc loi 270', () => {
    // Hình chữ nhật 2731 x 4206 lọt lòng, tường dày 110 -> tim tường 2841 x 4316
    const rect = recomputeRooms({
        nodes: [
            { id: 'r1', x: 0, y: 0 },
            { id: 'r2', x: 2841, y: 0 },
            { id: 'r3', x: 2841, y: 4316 },
            { id: 'r4', x: 0, y: 4316 },
        ],
        walls: [
            { id: 'top', a: 'r1', b: 'r2', thickness: 110, edited: true, openings: [{ id: 'op1', t: 0.5, width: 900, type: 'door' }] },
            { id: 'right', a: 'r2', b: 'r3', thickness: 110, edited: true, openings: [] },
            { id: 'bot', a: 'r3', b: 'r4', thickness: 110, edited: false, openings: [] },
            { id: 'left', a: 'r4', b: 'r1', thickness: 110, edited: false, openings: [] },
        ],
        rooms: [],
    });
    const topW = rect.walls.find(w => w.id === 'top');
    const topSpan = wallInnerSpan(rect, topW);
    assert.equal(Math.round(topSpan.len), 2841);
    assert.equal(Math.round(topSpan.trimA), 55);
    assert.equal(Math.round(topSpan.trimB), 55);
    assert.equal(Math.round(topSpan.innerLen), 2731);

    const segs = wallInnerSegments(topW, topSpan);
    assert.equal(segs.length, 3);
    assert.equal(Math.round(segs[0].len + segs[1].len + segs[2].len), 2731);
    assert.equal(Math.round(segs[0].edgeTrim), 55);

    // Hình chữ L có 1 góc lồi 270 độ tại (2000, 2000): hai tường tiếp giáp tại góc lồi có trim = -55
    const lPlan = recomputeRooms({
        nodes: [
            { id: 'l1', x: 0, y: 0 },
            { id: 'l2', x: 4000, y: 0 },
            { id: 'l3', x: 4000, y: 2000 },
            { id: 'l4', x: 2000, y: 2000 },
            { id: 'l5', x: 2000, y: 4000 },
            { id: 'l6', x: 0, y: 4000 },
        ],
        walls: [
            { id: 'lw1', a: 'l1', b: 'l2', thickness: 110, edited: false, openings: [] },
            { id: 'lw2', a: 'l2', b: 'l3', thickness: 110, edited: false, openings: [] },
            { id: 'lw3', a: 'l3', b: 'l4', thickness: 110, edited: false, openings: [] },
            { id: 'lw4', a: 'l4', b: 'l5', thickness: 110, edited: false, openings: [] },
            { id: 'lw5', a: 'l5', b: 'l6', thickness: 110, edited: false, openings: [] },
            { id: 'lw6', a: 'l6', b: 'l1', thickness: 110, edited: false, openings: [] },
        ],
        rooms: [],
    });
    const lw3 = lPlan.walls.find(w => w.id === 'lw3');
    const lw3Span = wallInnerSpan(lPlan, lw3);
    assert.equal(Math.round(lw3Span.trimA), 55);   // tại l3 (góc lõm 90°)
    assert.equal(Math.round(lw3Span.trimB), -55);  // tại l4 (góc lồi 270°)
    assert.equal(Math.round(lw3Span.innerLen), 2000);
});

test('applyWallLength bao toan tuong da do (edited) va giu goc vuong khi keo dan tuong chua do', () => {
    // Phòng chữ nhật khuyết góc dưới-trái kiểu phòng ngủ E-F-G-H:
    // n1(0,0)->n2(2841,0)->n3(2841,4316)[edited=4316]->n4(0,4316)->n5(0,3000)[edited]->n6(200,3000)[E-F unedited]->n7(200,2300)->n8(0,2300)[H-G unedited]
    const base = recomputeRooms({
        nodes: [
            { id: 'n1', x: 0, y: 0 },
            { id: 'n2', x: 2841, y: 0 },
            { id: 'n3', x: 2841, y: 4316 },
            { id: 'n4', x: 0, y: 4316 },
            { id: 'n5', x: 0, y: 3000 },
            { id: 'n6', x: 200, y: 3000 },
            { id: 'n7', x: 200, y: 2300 },
            { id: 'n8', x: 0, y: 2300 },
        ],
        walls: [
            { id: 'wTop', a: 'n1', b: 'n2', thickness: 110, edited: true, openings: [] },
            { id: 'wRight', a: 'n2', b: 'n3', thickness: 110, edited: true, openings: [] },
            { id: 'wBot', a: 'n3', b: 'n4', thickness: 110, edited: false, openings: [] },
            { id: 'wLBot', a: 'n4', b: 'n5', thickness: 110, edited: false, openings: [] },
            { id: 'wEF', a: 'n5', b: 'n6', thickness: 110, edited: false, openings: [] },
            { id: 'wFG', a: 'n6', b: 'n7', thickness: 110, edited: false, openings: [] },
            { id: 'wGH', a: 'n7', b: 'n8', thickness: 110, edited: false, openings: [] },
            { id: 'wLTop', a: 'n8', b: 'n1', thickness: 110, edited: false, openings: [] },
        ],
        rooms: [],
    });

    // Chỉnh cạnh wEF từ 200 -> 300: cạnh vuông góc wFG phải giữ thẳng đứng (x_n6 === x_n7) và các cạnh edited không bị xô lệch
    const { plan: next } = applyWallLength(base, 'wEF', 300);
    const n2 = next.nodes.find(n => n.id === 'n2');
    const n3 = next.nodes.find(n => n.id === 'n3');
    const n5 = next.nodes.find(n => n.id === 'n5');
    const n6 = next.nodes.find(n => n.id === 'n6');
    const n7 = next.nodes.find(n => n.id === 'n7');
    assert.equal(Math.round(dist(n5, n6)), 300);
    assert.equal(Math.round(dist(n2, n3)), 4316, 'Tuong ben phai da do phai giu nguyen 4316');
    assert.ok(Math.abs(n6.x - n7.x) < 1, `Canh wFG phai giu thang dung, lech ${Math.abs(n6.x - n7.x)}`);
});

test('snapNodeDrag uu tien dong thang truc X/Y dinh lan can va straightenWall keo thang tuong bi xien', () => {
    const plan = {
        nodes: [
            { id: 'a', x: 0, y: 0 },
            { id: 'b', x: 2841, y: 0 },
            { id: 'c', x: 2868, y: 4206 }, // tường b-c bị xiên 27mm theo X
            { id: 'd', x: 0, y: 4206 },
        ],
        walls: [
            { id: 'w1', a: 'a', b: 'b', thickness: 110, edited: true, openings: [] },
            { id: 'w2', a: 'b', b: 'c', thickness: 110, edited: false, openings: [] },
            { id: 'w3', a: 'c', b: 'd', thickness: 110, edited: false, openings: [] },
            { id: 'w4', a: 'd', b: 'a', thickness: 110, edited: true, openings: [] },
        ],
        rooms: [],
    };

    // Kéo node c (đang lệch tại 2868, 4206) gần b.x=2841 & d.y=4206 -> phải hít về (2841, 4206) thay vì bước lưới 100mm (2800, 4200)
    const snapped = snapNodeDrag(plan, 'c', { x: 2848, y: 4215 }, { scale: 0.1, gridStep: 100, gridSnap: true });
    assert.equal(snapped.x, 2841);
    assert.equal(snapped.y, 4206);
    assert.ok(snapped.guides.length >= 2, 'Phai tao 2 duong giong dong thang truc X va Y');

    // Dóng thẳng tường b-c đang xiên: b thuộc w1(edited) nên kéo c về x = 2841
    const aligned = straightenWall(plan, 'w2');
    const bAfter = aligned.nodes.find(n => n.id === 'b');
    const cAfter = aligned.nodes.find(n => n.id === 'c');
    assert.equal(bAfter.x, 2841);
    assert.equal(cAfter.x, 2841);
});

test('wallMiterPolygon tao da giac vat goc 6 dinh sac net khong tron o goc tuong', () => {
    const rect = makeRectPlan();
    for (const w of rect.walls) {
        const poly = wallMiterPolygon(rect, w);
        assert.equal(poly.length, 6, `Tuong ${w.id} phai co 6 dinh miter [a, aL, bL, b, bR, aR]`);
    }
});

test('wallOutwardNormal huong ra ngoai khuyet U o phong lom khong bi dao nguoc vao trong phong', () => {
    const uPlan = recomputeRooms({
        nodes: [
            { id: 'u1', x: 0, y: 0 }, { id: 'u2', x: 4000, y: 0 },
            { id: 'u3', x: 4000, y: 3000 }, { id: 'u4', x: 2700, y: 3000 },
            { id: 'u5', x: 2700, y: 2000 }, { id: 'u6', x: 1300, y: 2000 },
            { id: 'u7', x: 1300, y: 3000 }, { id: 'u8', x: 0, y: 3000 },
        ],
        walls: [
            { id: 'wu1', a: 'u1', b: 'u2', thickness: 110 },
            { id: 'wu2', a: 'u2', b: 'u3', thickness: 110 },
            { id: 'wu3', a: 'u3', b: 'u4', thickness: 110 },
            { id: 'wu4', a: 'u4', b: 'u5', thickness: 110 },
            { id: 'wu5', a: 'u5', b: 'u6', thickness: 110 },
            { id: 'wu6', a: 'u6', b: 'u7', thickness: 110 },
            { id: 'wu7', a: 'u7', b: 'u8', thickness: 110 },
            { id: 'wu8', a: 'u8', b: 'u1', thickness: 110 },
        ],
        rooms: [],
    });
    // wu4 (phải hốc U) phải hướng sang TRÁI (nx = -1, vào hốc U, tránh nội thất phòng bên phải)
    const nRightNotch = wallOutwardNormal(uPlan, uPlan.walls.find(w => w.id === 'wu4'));
    assert.equal(Math.round(nRightNotch.nx), -1);
    // wu6 (trái hốc U) phải hướng sang PHẢI (nx = +1, vào hốc U)
    const nLeftNotch = wallOutwardNormal(uPlan, uPlan.walls.find(w => w.id === 'wu6'));
    assert.equal(Math.round(nLeftNotch.nx), 1);
    // wu5 (đỉnh hốc U) phải hướng XUỐNG (ny = +1, vào hốc U)
    const nTopNotch = wallOutwardNormal(uPlan, uPlan.walls.find(w => w.id === 'wu5'));
    assert.equal(Math.round(nTopNotch.ny), 1);
});

test('FNIRSI IR40 / RangeFinder Granwin BLE: giai ma goi TLV don, ghep chunk >20B MTU va loc goi dieu khien', () => {
    assert.ok(
        LASER_OPTIONAL_SERVICES.includes('0000ee01-0000-1000-8000-00805f9b34fb'),
        'Phai khai bao UUID dich vu Granwin 0000ee01 trong optionalServices cho Web Bluetooth',
    );

    // 1. Khung chuan Distance = 3456 mm (3.456 m): payloadLen=14, [2.1 type=0x14 val=0], [2.5 type=0x14 val=3456]
    const hexToBytes = (h) => Uint8Array.from(h.match(/.{2}/g).map(x => parseInt(x, 16)));
    const distPkt = hexToBytes('000e0201140000000002051400000d80');
    const rDist = parseLaserPacket(distPkt, 'fnirsi');
    assert.equal(rDist?.mm, 3456);
    assert.equal(rDist?.brand, 'FNIRSI IR40');

    // 2. Khung da ban ghi >20 byte MTU (Pythagorean mode=5, leg1=1500, leg2=2000, result=2850 mm) -> 2 + 4*7 = 30 bytes
    const longHex = '001c'
        + '02011400000005' // measureType = 5 (Pythagorean)
        + '020214000005dc' // 1500
        + '020314000007d0' // 2000
        + '02051400000b22'; // 2850 mm
    const fullLong = hexToBytes(longHex);
    assert.equal(fullLong.length, 30);
    const stream = createLaserStreamParser('fnirsi');
    const part1 = stream(fullLong.slice(0, 20), 1000);
    assert.equal(part1.buffering, true);
    assert.equal(part1.reading, null);
    const part2 = stream(fullLong.slice(20), 1050);
    assert.equal(part2.reading?.mm, 2850);
    assert.equal(part2.reading?.brand, 'FNIRSI IR40');

    // 3. Goi dien tich (measureType=3) hoac goi config (2.6 unit) khong duoc roi vao ASCII fallback doan bay
    const areaPkt = hexToBytes('000e0201140000000302051400003435'); // co byte ASCII '4''5' ben trong nhung mode=3 (m2)
    assert.equal(parseLaserPacket(areaPkt), null);
    const gwArea = parseGranwinPacket(areaPkt);
    assert.equal(gwArea?.control, true);

    const cfgPkt = hexToBytes('000402060100'); // siid=2, piid=6 (unit=m)
    assert.equal(parseLaserPacket(cfgPkt), null);
    assert.equal(parseGranwinPacket(cfgPkt)?.control, true);

    // 4. Coalesced frames (nhiều gói dính liền trong 1 notification MTU lớn: config 2.6 + đo 2450mm + đo 3120mm)
    const coalesced = hexToBytes(
        '000402060100'
        + '000e0201140000000002051400000992' // 2450 mm
        + '000e0201140000000002051400000c30', // 3120 mm
    );
    const coalRes = createLaserStreamParser('fnirsi')(coalesced, 2000);
    assert.equal(coalRes.controls.length, 1);
    assert.deepEqual(coalRes.readings.map(r => r.mm), [2450, 3120]);

    // 5. Clipboard helper cho iOS/Desktop
    assert.equal(parseLaserClipboardText('3.452m'), 3452);
    assert.equal(parseLaserClipboardText('2,73 m'), 2730);
    assert.equal(parseLaserClipboardText('4206 mm'), 4206);
});

test('planElevationFaces ho tro ca phong khep kin lan tuong chu L chua khep', () => {
    const rect = makeRectPlan();
    const resClosed = planElevationFaces(rect, 'w2');
    assert.equal(resClosed.roomId, rect.rooms[0].id);
    assert.equal(resClosed.wallId, 'w2');
    assert.equal(resClosed.faces.length, 4);

    // Tuong chu L chua khep phong
    const openL = {
        nodes: [
            { id: 'a', x: 0, y: 0 },
            { id: 'b', x: 3200, y: 0 },
            { id: 'c', x: 3200, y: 2400 },
        ],
        walls: [
            { id: 'wa', a: 'a', b: 'b', thickness: 110, openings: [] },
            { id: 'wb', a: 'b', b: 'c', thickness: 110, openings: [] },
        ],
        rooms: [],
    };
    const resOpen = planElevationFaces(openL, 'wb');
    assert.equal(resOpen.roomId, null);
    assert.equal(resOpen.wallId, 'wb');
    assert.equal(resOpen.faces.length, 2);
});

test('placeItemOnWallFrame quy doi chinh xac 2 chieu Mat dung <-> Mat bang o ca hai phia side (+1/-1)', () => {
    const base = makeRectPlan();
    const room = base.rooms[0];
    // w1 (top, side=+1) & w3 (bottom, side=-1)
    for (const wid of ['w1', 'w2', 'w3', 'w4']) {
        const frame = wallFrame(base, wid, room);
        assert.ok(frame);
        const itemSize = { w: 120, d: 40, h: 120 };
        const desiredLeft = 750;
        const desiredZ = 1150;
        const placed = placeItemOnWallFrame(frame, itemSize, desiredLeft, desiredZ);
        assert.ok(placed);
        const proj = projectItemOnWall(frame, { ...itemSize, ...placed }, itemSize);
        assert.ok(proj, `expected projection on ${wid}`);
        assert.equal(proj.touching, true, `expected flush touch on ${wid}`);
        const gotLeft = Math.min(proj.u0, proj.u1);
        assert.ok(Math.abs(gotLeft - desiredLeft) <= 2, `${wid} left got ${gotLeft}, want ${desiredLeft}`);
        assert.equal(placed.z, desiredZ);
    }
});

test('elevationMeasureSteps tao du chuoi do tran, cua va thiet bi theo thu tu trai -> phai', () => {
    const base = makeRectPlan();
    base.walls[0].openings = [{ id: 'op_win', type: 'window', t: 0.5, width: 1200, sill: 900, h: 1400 }];
    const room = base.rooms[0];
    const frame = wallFrame(base, 'w1', room);
    const sockPlaced = placeItemOnWallFrame(frame, { w: 86, d: 30 }, 300, 400);
    const furn = [{ id: 'fs1', kind: 'socket', ...sockPlaced, w: 86, d: 30, h: 86 }];
    const steps = elevationMeasureSteps(frame, room, furn, { ceilingH: 3000 }, catalogItem);
    const kinds = steps.map(s => s.kind);
    assert.equal(steps[0].kind, 'ceiling');
    assert.ok(kinds.includes('elev_seg'));
    assert.ok(kinds.includes('op_v'));
    assert.ok(kinds.includes('op_w'));
    assert.ok(kinds.includes('furn_z'));
    assert.ok(kinds.includes('furn_left'));
});

console.log(`\n===== FIELD SURVEY PRO TEST: ${passed} pass, 0 fail =====`);
