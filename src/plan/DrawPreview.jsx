import React from 'react';
import { Group, Line, Circle, Label, Tag, Text } from 'react-konva';
import { wallQuad, dist, computeProximityGuides } from '../lib/geometry';

const FONT = "'Plus Jakarta Sans', -apple-system, 'Segoe UI', Roboto, Arial, sans-serif";

/**
 * Live preview khi vẽ tường: hiển thị khung tường dự kiến, khoảng cách trực tiếp,
 * chấm cam tại đỉnh neo và đường gióng khoảng cách xanh dương (↔ dx, ↕ dy) tới tường lân cận.
 */
const DrawPreview = ({ anchor, preview, thickness, scale, plan }) => {
    if (!anchor) return null;
    const inv = 1 / scale;
    const target = preview || anchor;
    const len = preview ? Math.round(dist(anchor, preview)) : 0;

    const excludeNodeIds = new Set();
    if (anchor.nodeId) excludeNodeIds.add(anchor.nodeId);
    if (preview?.nodeId) excludeNodeIds.add(preview.nodeId);
    const guides = plan ? computeProximityGuides(plan, target, { excludeNodeIds }) : [];

    return (
        <Group listening={false}>
            {/* Đường gióng khoảng cách xanh dương trực tiếp tới tường/đỉnh lân cận */}
            {guides.map(g => {
                const mx = (g.x1 + g.x2) / 2;
                const my = (g.y1 + g.y2) / 2;
                const isVert = g.axis === 'y';
                const labelTxt = `${isVert ? '↕' : '↔'} ${g.val}`;
                const arr = 5 * inv;
                return (
                    <Group key={g.key}>
                        <Line
                            points={[g.x1, g.y1, g.x2, g.y2]}
                            stroke="#0284c7"
                            strokeWidth={1.3 * inv}
                            dash={[5 * inv, 3 * inv]}
                        />
                        {isVert ? (
                            <>
                                <Line points={[g.x1 - arr, g.y1 + Math.sign(g.y2 - g.y1) * arr, g.x1, g.y1, g.x1 + arr, g.y1 + Math.sign(g.y2 - g.y1) * arr]} stroke="#0284c7" strokeWidth={1.2 * inv} />
                                <Line points={[g.x2 - arr, g.y2 - Math.sign(g.y2 - g.y1) * arr, g.x2, g.y2, g.x2 + arr, g.y2 - Math.sign(g.y2 - g.y1) * arr]} stroke="#0284c7" strokeWidth={1.2 * inv} />
                            </>
                        ) : (
                            <>
                                <Line points={[g.x1 + Math.sign(g.x2 - g.x1) * arr, g.y1 - arr, g.x1, g.y1, g.x1 + Math.sign(g.x2 - g.x1) * arr, g.y1 + arr]} stroke="#0284c7" strokeWidth={1.2 * inv} />
                                <Line points={[g.x2 - Math.sign(g.x2 - g.x1) * arr, g.y2 - arr, g.x2, g.y2, g.x2 - Math.sign(g.x2 - g.x1) * arr, g.y2 + arr]} stroke="#0284c7" strokeWidth={1.2 * inv} />
                            </>
                        )}
                        <Label x={mx + (isVert ? 8 * inv : 0)} y={my + (isVert ? 0 : -16 * inv)}
                            offsetX={isVert ? 0 : ((labelTxt.length * 6 + 10) / 2) * inv}
                            offsetY={isVert ? 9 * inv : 0}>
                            <Tag fill="rgba(255,255,255,0.92)" stroke="#bae6fd" strokeWidth={0.8 * inv} cornerRadius={4 * inv} />
                            <Text text={labelTxt} fill="#0284c7" fontSize={10.5 * inv} padding={3 * inv} fontFamily={FONT} fontStyle="700" />
                        </Label>
                    </Group>
                );
            })}

            {preview && len > 0 && (
                <>
                    <Line points={wallQuad(anchor, preview, thickness).flatMap(p => [p.x, p.y])}
                        closed fill="rgba(148,163,184,0.22)" stroke="#64748b" strokeWidth={1.2 * inv} />
                    <Line points={[anchor.x, anchor.y, preview.x, preview.y]}
                        stroke="#f97316" strokeWidth={1.8 * inv}
                        dash={[7 * inv, 5 * inv]} />
                    <Label x={(anchor.x + preview.x) / 2} y={(anchor.y + preview.y) / 2}
                        offsetX={((String(len).length * 6.5 + 16) / 2) * inv}
                        offsetY={24 * inv}>
                        <Tag fill="#0f172a" cornerRadius={8 * inv} />
                        <Text text={`${len}`} fill="#ffffff" fontSize={11 * inv} padding={5 * inv} fontFamily={FONT} fontStyle="700" />
                    </Label>
                    {preview.nodeId && (
                        <Circle x={preview.x} y={preview.y} radius={12 * inv}
                            stroke="#f97316" strokeWidth={2.5 * inv} />
                    )}
                </>
            )}
            <Circle x={anchor.x} y={anchor.y} radius={6.5 * inv} fill="#f97316" stroke="#ffffff" strokeWidth={2 * inv} />
        </Group>
    );
};

export default DrawPreview;
