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
} from '../src/lib/geometry.js';
import { recomputeRooms, buildAutoCeilingLights, newPlanDoc } from '../src/lib/planModel.js';
import {
    parseLaserPacket,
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

console.log(`\n===== FIELD SURVEY PRO TEST: ${passed} pass, 0 fail =====`);
