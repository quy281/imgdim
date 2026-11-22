# encoding: UTF-8
# MKG Khảo Sát — Cầu nối 2 chiều Mặt bằng Web (do.mkg.vn) <-> SketchUp 3D
require 'rexml/document'
require 'base64'
require 'json'

module MKG
  module KhaoSatExporter
    module PlanBridge
      extend self

      ATTR_DICT = 'MKG_KhaoSat'.freeze unless defined?(ATTR_DICT)

      def ensure_tag(model, name)
        tags = model.layers
        tags[name] || tags.add(name)
      end

      def ensure_mat(model, name, hex_rgb)
        mats = model.materials
        m = mats[name]
        return m if m
        m = mats.add(name)
        m.color = Sketchup::Color.new(hex_rgb)
        m
      rescue StandardError
        nil
      end

      # Web 2D (X phải, Y xuống, mm) -> SketchUp 3D (X phải, Y lên, inch) centered quanh (cx, cy)
      def to_skp_pt(wx, wy, cx, cy, z_mm = 0.0)
        Geom::Point3d.new((wx.to_f - cx).mm, (-(wy.to_f - cy)).mm, z_mm.to_f.mm)
      end

      def wall_segments(wall, wall_len, ops_sorted)
        cur = 0.0
        segs = []
        ops_sorted.each do |op|
          w = [op['width'].to_f, 100.0].max
          s0 = [[op['t'].to_f * wall_len - w / 2.0, cur].max, wall_len].min
          s1 = [[s0 + w, s0].max, wall_len].min
          segs << { kind: 'seg', s0: cur, s1: s0 } if s0 - cur > 1.0
          segs << { kind: 'op', s0: s0, s1: s1, op: op } if s1 - s0 > 1.0
          cur = s1
        end
        segs << { kind: 'seg', s0: cur, s1: wall_len } if wall_len - cur > 1.0
        segs
      end

      def wall_outward_normal(wall, a, b, rooms, node_map, all_nodes)
        dx = b['x'].to_f - a['x'].to_f
        dy = b['y'].to_f - a['y'].to_f
        len = Math.hypot(dx, dy)
        return [0.0, -1.0, 1.0, 0.0, 0.0] if len < 1.0
        ux = dx / len
        uy = dy / len
        nx = -uy
        ny = ux
        mx = (a['x'].to_f + b['x'].to_f) / 2.0
        my = (a['y'].to_f + b['y'].to_f) / 2.0

        containing = (rooms || []).select do |r|
          ids = r['nodeIds'] || []
          ids.each_with_index.any? do |uid, idx|
            vid = ids[(idx + 1) % ids.length]
            (uid == wall['a'] && vid == wall['b']) || (uid == wall['b'] && vid == wall['a'])
          end
        end
        if containing.length == 1 && containing[0]['cx'] && containing[0]['cy']
          r = containing[0]
          if (mx - r['cx'].to_f) * nx + (my - r['cy'].to_f) * ny < 0
            nx = -nx
            ny = -ny
          end
        elsif containing.empty? && all_nodes.length >= 3
          avg_x = all_nodes.sum { |n| n['x'].to_f } / all_nodes.length
          avg_y = all_nodes.sum { |n| n['y'].to_f } / all_nodes.length
          if (mx - avg_x) * nx + (my - avg_y) * ny < 0
            nx = -nx
            ny = -ny
          end
        end
        [nx, ny, ux, uy, len]
      end

      def add_prism(ents, pts_2d_web, cx, cy, z0_mm, z1_mm, mat = nil, tag = nil)
        return nil if z1_mm - z0_mm < 1.0 || pts_2d_web.length < 3
        pts = pts_2d_web.map { |wx, wy| to_skp_pt(wx, wy, cx, cy, z0_mm) }
        face = ents.add_face(pts)
        return nil unless face
        face.material = mat if mat
        face.back_material = mat if mat
        face.reverse! if face.normal.z < 0
        face.pushpull((z1_mm - z0_mm).mm)
        face.layer = tag if tag
        face
      rescue StandardError
        nil
      end

      def parse_dae_into_group(group, dae_data_url, target_w_mm, target_d_mm, target_h_mm)
        raw = dae_data_url.to_s
        b64 = raw.split(',', 2)[1].to_s
        return false if b64.empty?
        xml_str = Base64.decode64(b64).force_encoding('UTF-8')
        doc = REXML::Document.new(xml_str)
        geoms = doc.elements.to_a('//geometry/mesh')
        return false if geoms.empty?

        mesh = Geom::PolygonMesh.new
        min_x = Float::INFINITY; max_x = -Float::INFINITY
        min_y = Float::INFINITY; max_y = -Float::INFINITY
        min_z = Float::INFINITY; max_z = -Float::INFINITY
        tri_count = 0

        geoms.each do |gm|
          arrays = {}
          gm.elements.each('source') do |src|
            fa = src.elements['float_array']
            next unless fa
            vals = fa.text.to_s.strip.split(/\s+/).map(&:to_f)
            arrays["##{src.attributes['id']}"] = vals
          end
          verts = gm.elements['vertices']
          vert_id = verts ? "##{verts.attributes['id']}" : ''
          pos_src = verts&.elements["input[@semantic='POSITION']"]&.attributes&.[]('source')
          pos_vals = arrays[pos_src.to_s]
          next unless pos_vals && pos_vals.length >= 3

          gm.elements.each('triangles') do |tris|
            pos_input = tris.elements["input[@semantic='VERTEX']"] || tris.elements["input[@semantic='POSITION']"]
            next unless pos_input
            stride = tris.elements.to_a('input').map { |inp| inp.attributes['offset'].to_i }.max.to_i + 1
            off = pos_input.attributes['offset'].to_i
            p_arr = tris.elements['p']&.text.to_s.strip.split(/\s+/).map(&:to_i)
            cnt = tris.attributes['count'].to_i
            cnt.times do |ti|
              pts = []
              3.times do |vi|
                p_idx = p_arr[(ti * 3 + vi) * stride + off]
                next unless p_idx
                x = pos_vals[p_idx * 3] * 1000.0
                y = pos_vals[p_idx * 3 + 1] * 1000.0
                z = pos_vals[p_idx * 3 + 2] * 1000.0
                min_x = x if x < min_x; max_x = x if x > max_x
                min_y = y if y < min_y; max_y = y if y > max_y
                min_z = z if z < min_z; max_z = z if z > max_z
                pts << Geom::Point3d.new(x.mm, y.mm, z.mm)
              end
              if pts.length == 3
                mesh.add_polygon(pts[0], pts[1], pts[2])
                tri_count += 1
              end
            end
          end
        end

        return false if tri_count == 0
        group.entities.fill_from_mesh(mesh, true, Geom::PolygonMesh::NO_SMOOTH_OR_HIDE)

        # Căn tâm XY đáy về (0,0,0) đúng hệ kích thước target WxDxH
        cur_w = [max_x - min_x, 1.0].max
        cur_d = [max_y - min_y, 1.0].max
        cur_h = [max_z - min_z, 1.0].max
        sx = target_w_mm.to_f / cur_w
        sy = target_d_mm.to_f / cur_d
        sz = target_h_mm.to_f / cur_h
        mid_x = (min_x + max_x) / 2.0
        mid_y = (min_y + max_y) / 2.0

        tr_shift = Geom::Transformation.translation(Geom::Vector3d.new(-mid_x.mm, -mid_y.mm, -min_z.mm))
        tr_scale = Geom::Transformation.scaling(sx, sy, sz)
        group.entities.transform_entities(tr_scale * tr_shift, group.entities.to_a)
        true
      rescue StandardError
        false
      end

      def build_plan_from_cloud(model, payload)
        doc = payload['doc'] || {}
        plan = doc['plan'] || {}
        nodes = plan['nodes'] || []
        walls = plan['walls'] || []
        rooms = plan['rooms'] || []
        columns = plan['columns'] || []
        furniture = doc['furniture'] || []
        settings = doc['settings'] || {}
        catalog_map = payload['catalogMap'] || {}

        raise 'Mặt bằng chưa có tường hoặc nút toạ độ nào.' if nodes.empty? && walls.empty?

        xs = nodes.map { |n| n['x'].to_f }
        ys = nodes.map { |n| n['y'].to_f }
        cx = xs.empty? ? 0.0 : (xs.min + xs.max) / 2.0
        cy = ys.empty? ? 0.0 : (ys.min + ys.max) / 2.0

        node_map = {}
        nodes.each { |n| node_map[n['id']] = n }

        model.start_operation('MKG: Dựng Mặt Bằng 3D từ Web', true)
        begin
          tag_floor = ensure_tag(model, 'MKG_San')
          tag_wall  = ensure_tag(model, 'MKG_Tuong')
          tag_door  = ensure_tag(model, 'MKG_Cua')
          tag_col   = ensure_tag(model, 'MKG_Cot')
          tag_furn  = ensure_tag(model, 'MKG_NoiThat')
          tag_lbl   = ensure_tag(model, 'MKG_NhanPhong')

          mat_floor = ensure_mat(model, 'MKG_San_Be', '#EDE4D8')
          mat_wall  = ensure_mat(model, 'MKG_Tuong_Trang', '#F1F5F9')
          mat_col   = ensure_mat(model, 'MKG_Cot_Betong', '#CBD5E1')
          mat_door  = ensure_mat(model, 'MKG_Cua_Go', '#B98556')
          mat_win   = ensure_mat(model, 'MKG_Cua_Kinh', '#93C5FD')
          mat_furn  = ensure_mat(model, 'MKG_NoiThat_Go', '#C99A6B')

          plan_name = (payload['name'] || doc['name'] || 'MatBang').to_s.strip
          root_grp = model.active_entities.add_group
          root_grp.name = "MKG_MatBang_#{plan_name}"
          root_grp.set_attribute(ATTR_DICT, 'kind', 'plan')
          root_grp.set_attribute(ATTR_DICT, 'plan_item_id', payload['item_id'].to_s)
          root_grp.set_attribute(ATTR_DICT, 'project_id', payload['project_id'].to_s)
          root_grp.set_attribute(ATTR_DICT, 'plan_name', plan_name)
          root_grp.set_attribute(ATTR_DICT, 'offset_x', cx)
          root_grp.set_attribute(ATTR_DICT, 'offset_y', cy)
          root_grp.set_attribute(ATTR_DICT, 'walls_meta', JSON.generate(walls))

          # 1. Sàn & nhãn phòng
          grp_floors = root_grp.entities.add_group
          grp_floors.name = 'MKG_San'
          grp_floors.layer = tag_floor
          grp_labels = root_grp.entities.add_group
          grp_labels.name = 'MKG_NhanPhong'
          grp_labels.layer = tag_lbl

          rooms.each do |r|
            ids = r['nodeIds'] || []
            pts_2d = ids.map { |id| node_map[id] }.compact.map { |n| [n['x'].to_f, n['y'].to_f] }
            next if pts_2d.length < 3
            add_prism(grp_floors.entities, pts_2d, cx, cy, -20.0, 0.0, mat_floor, tag_floor)
            next unless r['cx'] && r['cy']
            area_m2 = (r['area'].to_f / 1_000_000.0).round(1)
            lbl = grp_labels.entities.add_group
            lbl.layer = tag_lbl
            txt = "#{r['name'] || 'Phòng'} (#{area_m2}m²)"
            lbl.entities.add_3d_text(txt, TextAlignCenter, 'Arial', false, false, 160.mm, 0.0, 5.mm, true, 1.mm)
            bb = lbl.bounds
            lx = r['cx'].to_f - cx
            ly = -(r['cy'].to_f - cy)
            lbl.transform!(Geom::Transformation.translation(Geom::Vector3d.new(lx.mm - bb.center.x, ly.mm - bb.center.y, 4.mm)))
          end

          default_h = (settings['ceilingH'] || 3200).to_f
          def_door_h = (settings['doorH'] || 2200).to_f
          def_win_h = (settings['windowH'] || 1400).to_f
          def_win_sill = (settings['windowSill'] || 900).to_f
          def_thick = (settings['thickness'] || 110).to_f

          # 2. Tường + đục sẵn lỗ Cửa đi / Cửa sổ
          grp_walls = root_grp.entities.add_group
          grp_walls.name = 'MKG_Tuong'
          grp_walls.layer = tag_wall
          grp_doors = root_grp.entities.add_group
          grp_doors.name = 'MKG_Cua'
          grp_doors.layer = tag_door

          walls.each do |w|
            a = node_map[w['a']]
            b = node_map[w['b']]
            next unless a && b
            nx, ny, ux, uy, len = wall_outward_normal(w, a, b, rooms, node_map, nodes)
            next if len < 20.0
            th = [w['thickness'].to_f, 40.0].max
            th = def_thick if w['thickness'].nil?

            # Tìm chiều cao trần lớn nhất trong các phòng chứa tường này
            wall_h = default_h
            rooms.each do |r|
              ids = r['nodeIds'] || []
              has_edge = ids.each_with_index.any? do |uid, i|
                vid = ids[(i + 1) % ids.length]
                (uid == w['a'] && vid == w['b']) || (uid == w['b'] && vid == w['a'])
              end
              wall_h = r['h'].to_f if has_edge && r['h'].to_f > 500.0
            end

            ops = (w['openings'] || []).sort_by { |o| o['t'].to_f }
            segs = wall_segments(w, len, ops)
            segs.each do |seg|
              p0x = a['x'].to_f + ux * seg[:s0]
              p0y = a['y'].to_f + uy * seg[:s0]
              p1x = a['x'].to_f + ux * seg[:s1]
              p1y = a['y'].to_f + uy * seg[:s1]
              half_t = th / 2.0
              # Dựng tường cân theo tim giống PlanEditor/geometry.js (hoặc hướng ngoài nếu cần)
              quad = [
                [p0x - nx * half_t, p0y - ny * half_t],
                [p1x - nx * half_t, p1y - ny * half_t],
                [p1x + nx * half_t, p1y + ny * half_t],
                [p0x + nx * half_t, p0y + ny * half_t],
              ]
              if seg[:kind] == 'seg'
                wg = grp_walls.entities.add_group
                wg.layer = tag_wall
                wg.set_attribute(ATTR_DICT, 'wall_id', w['id'].to_s)
                wg.set_attribute(ATTR_DICT, 'wall_thick', th)
                add_prism(wg.entities, quad, cx, cy, 0.0, wall_h, mat_wall, tag_wall)
              else
                op = seg[:op]
                is_door = op['type'] == 'door'
                sill = op['sill'].nil? ? (is_door ? 0.0 : def_win_sill) : op['sill'].to_f
                oh = op['height'].nil? ? (is_door ? def_door_h : def_win_h) : op['height'].to_f
                top_z = [wall_h, sill + oh].min
                if sill > 10.0
                  wg_bot = grp_walls.entities.add_group
                  wg_bot.layer = tag_wall
                  wg_bot.set_attribute(ATTR_DICT, 'wall_id', w['id'].to_s)
                  wg_bot.set_attribute(ATTR_DICT, 'wall_thick', th)
                  add_prism(wg_bot.entities, quad, cx, cy, 0.0, sill, mat_wall, tag_wall)
                end
                if wall_h - top_z > 10.0
                  wg_top = grp_walls.entities.add_group
                  wg_top.layer = tag_wall
                  wg_top.set_attribute(ATTR_DICT, 'wall_id', w['id'].to_s)
                  wg_top.set_attribute(ATTR_DICT, 'wall_thick', th)
                  add_prism(wg_top.entities, quad, cx, cy, top_z, wall_h, mat_wall, tag_wall)
                end
                # Đặt khung cửa 3D bên trong ô mở
                dg = grp_doors.entities.add_group
                dg.layer = tag_door
                dg.name = is_door ? 'Cua_Di' : 'Cua_So'
                leaf_t = is_door ? 42.0 : 25.0
                op_quad = [
                  [p0x - nx * (leaf_t / 2.0), p0y - ny * (leaf_t / 2.0)],
                  [p1x - nx * (leaf_t / 2.0), p1y - ny * (leaf_t / 2.0)],
                  [p1x + nx * (leaf_t / 2.0), p1y + ny * (leaf_t / 2.0)],
                  [p0x + nx * (leaf_t / 2.0), p0y + ny * (leaf_t / 2.0)],
                ]
                add_prism(dg.entities, op_quad, cx, cy, sill, top_z, is_door ? mat_door : mat_win, tag_door)
              end
            end
          end

          # 3. Cột kết cấu
          grp_cols = root_grp.entities.add_group
          grp_cols.name = 'MKG_Cot'
          grp_cols.layer = tag_col
          columns.each do |col|
            next unless col['wallId'] || col['nodeId']
            a_mm = col['a'].to_f
            b_mm = col['b'].to_f
            next if a_mm < 20.0 || b_mm < 20.0
            pts = nil
            if col['kind'] == 'corner' && col['nodeId']
              n0 = node_map[col['nodeId']]
              w1 = walls.find { |w| w['id'] == col['w1Id'] }
              w2 = walls.find { |w| w['id'] == col['w2Id'] }
              if n0 && w1 && w2
                o1 = node_map[w1['a'] == n0['id'] ? w1['b'] : w1['a']]
                o2 = node_map[w2['a'] == n0['id'] ? w2['b'] : w2['a']]
                if o1 && o2
                  l1 = Math.hypot(o1['x'] - n0['x'], o1['y'] - n0['y'])
                  l2 = Math.hypot(o2['x'] - n0['x'], o2['y'] - n0['y'])
                  u1x = (o1['x'] - n0['x']) / [l1, 1.0].max
                  u1y = (o1['y'] - n0['y']) / [l1, 1.0].max
                  u2x = (o2['x'] - n0['x']) / [l2, 1.0].max
                  u2y = (o2['y'] - n0['y']) / [l2, 1.0].max
                  px = n0['x'].to_f; py = n0['y'].to_f
                  pts = [
                    [px, py],
                    [px + u1x * a_mm, py + u1y * a_mm],
                    [px + u1x * a_mm + u2x * b_mm, py + u1y * a_mm + u2y * b_mm],
                    [px + u2x * b_mm, py + u2y * b_mm],
                  ]
                end
              end
            elsif col['wallId']
              w = walls.find { |ww| ww['id'] == col['wallId'] }
              if w
                na = node_map[w['a']]; nb = node_map[w['b']]
                if na && nb
                  nx, ny, ux, uy, len = wall_outward_normal(w, na, nb, rooms, node_map, nodes)
                  # Cột mặc định ăn về phía trong phòng (-outward)
                  nx = -nx; ny = -ny
                  s = col['t'].to_f * len
                  px = na['x'].to_f + ux * s; py = na['y'].to_f + uy * s
                  half_a = a_mm / 2.0
                  q1x = px - ux * half_a; q1y = py - uy * half_a
                  q2x = px + ux * half_a; q2y = py + uy * half_a
                  pts = [
                    [q1x, q1y], [q2x, q2y],
                    [q2x + nx * b_mm, q2y + ny * b_mm],
                    [q1x + nx * b_mm, q1y + ny * b_mm],
                  ]
                end
              end
            end
            if pts
              cg = grp_cols.entities.add_group
              cg.layer = tag_col
              add_prism(cg.entities, pts, cx, cy, 0.0, default_h, mat_col, tag_col)
            end
          end

          # 4. Đồ nội thất đã xếp trên mặt bằng
          grp_furn = root_grp.entities.add_group
          grp_furn.name = 'MKG_NoiThat'
          grp_furn.layer = tag_furn
          furniture.each do |it|
            cat = catalog_map[it['kind'].to_s] || {}
            w = [it['w'].to_f > 0 ? it['w'].to_f : cat['w'].to_f, 50.0].max
            d = [it['d'].to_f > 0 ? it['d'].to_f : cat['d'].to_f, 50.0].max
            h = [it['h'].to_f > 0 ? it['h'].to_f : cat['h'].to_f, 20.0].max
            z = (it['z'].nil? ? cat['z'].to_f : it['z'].to_f)
            rot_deg = it['rot'].to_f

            fg = grp_furn.entities.add_group
            fg.layer = tag_furn
            fg.name = (cat['name'] || it['name'] || it['kind'] || 'NoiThat').to_s
            fg.set_attribute(ATTR_DICT, 'furn_id', it['id'].to_s)
            fg.set_attribute(ATTR_DICT, 'furn_kind', it['kind'].to_s)
            fg.set_attribute(ATTR_DICT, 'w', w)
            fg.set_attribute(ATTR_DICT, 'd', d)
            fg.set_attribute(ATTR_DICT, 'h', h)
            fg.set_attribute(ATTR_DICT, 'z', z)

            loaded_dae = false
            if cat['glbData'].to_s.include?('collada') || cat['glbData'].to_s.include?('xml')
              loaded_dae = parse_dae_into_group(fg, cat['glbData'], w, d, h)
            end
            unless loaded_dae
              hw = w / 2.0; hd = d / 2.0
              box_pts = [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]]
              f_pts = box_pts.map { |bx, by| Geom::Point3d.new(bx.mm, by.mm, 0) }
              fc = fg.entities.add_face(f_pts)
              if fc
                fc.material = mat_furn
                fc.back_material = mat_furn
                fc.reverse! if fc.normal.z < 0
                fc.pushpull(h.mm)
              end
            end
            pos = to_skp_pt(it['x'].to_f, it['y'].to_f, cx, cy, z)
            tr_rot = Geom::Transformation.rotation(ORIGIN, Z_AXIS, -rot_deg.degrees)
            tr_move = Geom::Transformation.translation(pos - ORIGIN)
            fg.transform!(tr_move * tr_rot)
          end

          model.commit_operation
          model.active_view.zoom(root_grp) if model.active_view
          { name: plan_name, walls: walls.length, rooms: rooms.length, furniture: furniture.length }
        rescue StandardError
          model.abort_operation
          raise
        end
      end

      def find_target_plan_group(model)
        sel = model.selection.find do |e|
          e.valid? && e.is_a?(Sketchup::Group) && e.get_attribute(ATTR_DICT, 'kind') == 'plan'
        end
        return sel if sel
        model.entities.find do |e|
          e.valid? && e.is_a?(Sketchup::Group) && e.get_attribute(ATTR_DICT, 'kind') == 'plan'
        end
      end

      def extract_plan_to_cloud(model, override_name: nil)
        plan_grp = find_target_plan_group(model)
        raise 'Không tìm thấy Group Mặt bằng (MKG_MatBang_*) hoặc chưa chọn đối tượng tường nào.' unless plan_grp || !model.selection.empty?

        cx = plan_grp ? plan_grp.get_attribute(ATTR_DICT, 'offset_x').to_f : 0.0
        cy = plan_grp ? plan_grp.get_attribute(ATTR_DICT, 'offset_y').to_f : 0.0
        old_item_id = plan_grp ? plan_grp.get_attribute(ATTR_DICT, 'plan_item_id').to_s : ''
        old_project_id = plan_grp ? plan_grp.get_attribute(ATTR_DICT, 'project_id').to_s : ''
        old_name = plan_grp ? plan_grp.get_attribute(ATTR_DICT, 'plan_name').to_s : ''

        # Đọc tâm & đỉnh tường từ các Face đáy Z≈0 trong MKG_Tuong (hoặc selection)
        nodes = []
        walls = []
        node_idx = 0
        find_or_add_node = lambda do |wx, wy|
          hit = nodes.find { |n| Math.hypot(n['x'] - wx, n['y'] - wy) <= 35.0 }
          return hit['id'] if hit
          node_idx += 1
          n = { 'id' => "nskp_#{node_idx}", 'x' => wx.round, 'y' => wy.round }
          nodes << n
          n['id']
        end

        root_tr = plan_grp ? plan_grp.transformation : IDENTITY
        scan_ents = if plan_grp
                      walls_grp = plan_grp.entities.find { |e| e.is_a?(Sketchup::Group) && e.name == 'MKG_Tuong' }
                      walls_grp ? walls_grp.entities.grep(Sketchup::Group) : []
                    else
                      model.selection.select { |e| e.valid? && (e.is_a?(Sketchup::Group) || e.is_a?(Sketchup::ComponentInstance) || e.is_a?(Sketchup::Face)) }
                    end

        old_walls_by_id = {}
        old_walls_meta.each { |ow| old_walls_by_id[ow['id'].to_s] = ow if ow['id'] }

        # Nhóm các segment có cùng wall_id (nếu tường bị tách bởi cửa đi/cửa sổ)
        grouped_segs = {}
        untagged_idx = 0
        scan_ents.each do |ent|
          faces = if ent.is_a?(Sketchup::Face)
                    [ent]
                  elsif ent.respond_to?(:definition)
                    ent.definition.entities.grep(Sketchup::Face)
                  elsif ent.respond_to?(:entities)
                    ent.entities.grep(Sketchup::Face)
                  else
                    []
                  end
          bot = faces.select { |f| f.valid? && f.normal.z.abs > 0.8 }.min_by { |f| f.bounds.min.z }
          next unless bot
          tr = plan_grp ? (root_tr * (walls_grp ? walls_grp.transformation : IDENTITY) * ent.transformation) : ent.transformation
          pts = bot.outer_loop.vertices.map do |v|
            p = v.position.transform(tr)
            [p.x.to_mm + cx, -p.y.to_mm + cy]
          end
          next unless pts.length >= 4
          edges = pts.each_with_index.map do |p1, i|
            p2 = pts[(i + 1) % pts.length]
            len = Math.hypot(p2[0] - p1[0], p2[1] - p1[1])
            { p1: p1, p2: p2, len: len }
          end.sort_by { |e| -e[:len] }
          e0 = edges[0]
          e1 = edges[1]
          next unless e0 && e0[:len] >= 80.0
          p_start = [(e0[:p1][0] + e1[:p2][0]) / 2.0, (e0[:p1][1] + e1[:p2][1]) / 2.0]
          p_end   = [(e0[:p2][0] + e1[:p1][0]) / 2.0, (e0[:p2][1] + e1[:p1][1]) / 2.0]
          thick = ent.respond_to?(:get_attribute) ? ent.get_attribute(ATTR_DICT, 'wall_thick').to_f.round : 0
          thick = e1 ? Math.hypot(e0[:p1][0] - e1[:p2][0], e0[:p1][1] - e1[:p2][1]).round : 110 if thick < 40
          thick = 110 if thick < 40 || thick > 600
          wid = ent.respond_to?(:get_attribute) ? ent.get_attribute(ATTR_DICT, 'wall_id').to_s : ''
          if wid.empty?
            untagged_idx += 1
            wid = "wskp_#{untagged_idx}"
          end
          (grouped_segs[wid] ||= []) << { p_start: p_start, p_end: p_end, thick: thick }
        end

        grouped_segs.each do |wid, list|
          all_pts = list.flat_map { |s| [s[:p_start], s[:p_end]] }
          # Chọn cặp 2 đầu mút xa nhau nhất làm tim đầy đủ của bức tường
          best_a = all_pts[0]; best_b = all_pts[-1]; best_d = -1.0
          all_pts.each_with_index do |pa, i|
            ((i + 1)...all_pts.length).each do |j|
              pb = all_pts[j]
              dd = Math.hypot(pb[0] - pa[0], pb[1] - pa[1])
              if dd > best_d
                best_d = dd; best_a = pa; best_b = pb
              end
            end
          end
          next if best_d < 120.0
          aid = find_or_add_node.call(best_a[0], best_a[1])
          bid = find_or_add_node.call(best_b[0], best_b[1])
          next if aid == bid
          old_w = old_walls_by_id[wid]
          walls << {
            'id' => wid,
            'a' => aid,
            'b' => bid,
            'thickness' => list[0][:thick],
            'openings' => old_w ? (old_w['openings'] || []) : []
          }
        end

        raise 'Không tách được đoạn tường hợp lệ từ model.' if walls.empty?

        # Đọc vị trí đồ nội thất nếu trong MKG_NoiThat
        furn_out = nil
        if plan_grp
          fg = plan_grp.entities.find { |e| e.is_a?(Sketchup::Group) && e.name == 'MKG_NoiThat' }
          if fg
            ftr = root_tr * fg.transformation
            furn_out = []
            fg.entities.grep(Sketchup::Group).each do |it|
              kind = it.get_attribute(ATTR_DICT, 'furn_kind').to_s
              next if kind.empty?
              pos = it.transformation.origin.transform(ftr)
              vx = Geom::Vector3d.new(1, 0, 0).transform(ftr * it.transformation)
              rot = (-Math.atan2(vx.y, vx.x) * 180.0 / Math::PI).round(1)
              furn_out << {
                'id' => it.get_attribute(ATTR_DICT, 'furn_id').to_s.empty? ? "fskp_#{furn_out.length + 1}" : it.get_attribute(ATTR_DICT, 'furn_id').to_s,
                'kind' => kind,
                'x' => (pos.x.to_mm + cx).round,
                'y' => (-pos.y.to_mm + cy).round,
                'w' => it.get_attribute(ATTR_DICT, 'w').to_f.round,
                'd' => it.get_attribute(ATTR_DICT, 'd').to_f.round,
                'h' => it.get_attribute(ATTR_DICT, 'h').to_f.round,
                'z' => it.get_attribute(ATTR_DICT, 'z').to_f.round,
                'rot' => rot,
              }
            end
          end
        end

        name_final = override_name.to_s.strip
        name_final = old_name.empty? ? File.basename(model.path.to_s, '.*') : old_name if name_final.empty?
        name_final = 'Mặt bằng SketchUp' if name_final.empty?

        body = {
          'name' => name_final,
          'plan' => { 'nodes' => nodes, 'walls' => walls, 'rooms' => [] },
        }
        body['item_id'] = old_item_id unless old_item_id.empty?
        body['project_id'] = old_project_id unless old_project_id.empty?
        body['furniture'] = furn_out unless furn_out.nil?
        body
      end
    end
  end
end
