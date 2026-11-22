# encoding: UTF-8
# MKG Khảo Sát — Cầu nối Kho Ván & .SKP & Tem QR (2 chiều SketchUp <-> do.mkg.vn)
require 'base64'
require 'tmpdir'
require 'securerandom'

module MKG
  module KhaoSatExporter
    module BoardBridge
      extend self

      ATTR_DICT = 'MKG_KhaoSat'.freeze unless defined?(ATTR_DICT)
      AUTO_NAME_RE = /\A(?:Group|Component|Nh[oó]m|Instance|Definition)(?:\s*#\d+|#\d+)?\z/i unless defined?(AUTO_NAME_RE)
      DEFAULT_MAT_RE = /\A(?:<Default>|Default|Material\d*)\z/i unless defined?(DEFAULT_MAT_RE)

      def read_attr(ent, key)
        val = ent.respond_to?(:get_attribute) ? ent.get_attribute(ATTR_DICT, key) : nil
        if (val.nil? || val.to_s.empty?) && ent.respond_to?(:definition) && ent.definition
          val = ent.definition.get_attribute(ATTR_DICT, key)
        end
        val.to_s.strip
      end

      def valid_material_name(mat)
        return nil unless mat
        name = ''
        name = mat.display_name.to_s.strip if mat.respond_to?(:display_name)
        name = mat.name.to_s.strip if name.empty? && mat.respond_to?(:name)
        name = name.encode('UTF-8', invalid: :replace, undef: :replace, replace: '')
        return nil if name.empty? || DEFAULT_MAT_RE.match?(name)
        name
      end

      def detect_board_material(ent, best_face, faces_tr)
        if ent.respond_to?(:material)
          m = valid_material_name(ent.material)
          return m if m
        end
        if best_face && best_face.valid?
          m = valid_material_name(best_face.material) || valid_material_name(best_face.back_material)
          return m if m
        end
        weights = Hash.new(0.0)
        faces_tr.each do |f, _tr|
          next unless f.valid?
          area = [f.area.to_f, 0.01].max
          m1 = valid_material_name(f.material)
          m2 = valid_material_name(f.back_material)
          weights[m1] += area if m1
          weights[m2] += area * 0.5 if m2 && m2 != m1
        end
        return '' if weights.empty?
        weights.max_by { |_k, v| v }[0].to_s
      end

      def selection_signature(model)
        return '' unless model
        ids = model.selection.select do |e|
          e.valid? && (e.is_a?(Sketchup::Group) || e.is_a?(Sketchup::ComponentInstance) || e.is_a?(Sketchup::Face))
        end.map { |e| "#{e.entityID}:#{read_attr(e, 'board_qr_id')}:#{read_attr(e, 'board_location')}" }
        ids.join('|')
      end

      def stamp_board_attrs(ent, doc_id:, qr_id:, code:, location:)
        targets = [ent]
        targets << ent.definition if ent.respond_to?(:definition) && ent.definition
        targets.each do |t|
          next unless t.respond_to?(:set_attribute)
          t.set_attribute(ATTR_DICT, 'board_doc_id', doc_id.to_s)
          t.set_attribute(ATTR_DICT, 'board_qr_id', qr_id.to_s)
          t.set_attribute(ATTR_DICT, 'board_code', code.to_s)
          t.set_attribute(ATTR_DICT, 'board_location', location.to_s)
        end
      end

      def collect_faces_with_tr(ent, parent_tr = IDENTITY, out = [])
        return out unless ent && ent.valid?
        if ent.is_a?(Sketchup::Face)
          out << [ent, parent_tr]
        elsif ent.respond_to?(:definition) && ent.definition
          tr = parent_tr * ent.transformation
          ent.definition.entities.each { |child| collect_faces_with_tr(child, tr, out) }
        elsif ent.respond_to?(:entities)
          tr = ent.respond_to?(:transformation) ? parent_tr * ent.transformation : parent_tr
          ent.entities.each { |child| collect_faces_with_tr(child, tr, out) }
        end
        out
      end

      def guess_material(text)
        s = text.to_s.upcase
        return 'HDF' if s.include?('HDF')
        return 'Plywood' if s.include?('PLY') || s.include?('VAN EP')
        return 'Acrylic' if s.include?('ACRYLIC')
        return 'Compact' if s.include?('COMPACT')
        'MDF'
      end

      def extract_board_outline(ent)
        faces_tr = collect_faces_with_tr(ent)
        bb = ent.bounds
        w_mm = [bb.width.to_mm.round, 1].max
        h_mm = [bb.height.to_mm.round, 1].max
        d_mm = [bb.depth.to_mm.round, 1].max

        # Chọn trục mỏng nhất làm phương độ dày tấm ván (hỗ trợ cả tấm nằm ngang Z lẫn đứng X/Y)
        dims = [['x', w_mm], ['y', h_mm], ['z', d_mm]].sort_by { |x| x[1] }
        thin_axis, thick_mm = dims[0]
        thick_mm = 18 if thick_mm < 2 || faces_tr.length == 1

        best_face = nil
        best_tr = IDENTITY
        best_area = -1.0
        faces_tr.each do |f, tr|
          next unless f.valid?
          n = f.normal.transform(tr).normalize
          align = case thin_axis
                  when 'z' then n.z.abs
                  when 'y' then n.y.abs
                  else n.x.abs
                  end
          next if align < 0.7
          a = f.area
          if a > best_area
            best_area = a
            best_face = f
            best_tr = tr
          end
        end

        pts_2d = []
        if best_face
          n_world = best_face.normal.transform(best_tr).normalize
          ref = n_world.parallel?(Z_AXIS) ? Y_AXIS : Z_AXIS
          u_axis = (ref * n_world).normalize
          v_axis = (n_world * u_axis).normalize
          # Nếu gần phẳng XY thì giữ đúng chuẩn X phải, Y lên -> lật sang hệ 2D WxH
          if thin_axis == 'z'
            u_axis = Geom::Vector3d.new(1, 0, 0)
            v_axis = Geom::Vector3d.new(0, 1, 0)
          elsif thin_axis == 'y'
            u_axis = Geom::Vector3d.new(1, 0, 0)
            v_axis = Geom::Vector3d.new(0, 0, 1)
          else
            u_axis = Geom::Vector3d.new(0, 1, 0)
            v_axis = Geom::Vector3d.new(0, 0, 1)
          end
          pts_2d = best_face.outer_loop.vertices.map do |v|
            p = v.position.transform(best_tr) - ORIGIN
            [(p % u_axis).to_mm, (p % v_axis).to_mm]
          end
        end

        if pts_2d.length < 3
          # Fallback hình chữ nhật từ 2 cạnh lớn hơn
          a_mm, b_mm = dims[1][1], dims[2][1]
          pts_2d = [[0, 0], [b_mm, 0], [b_mm, a_mm], [0, a_mm]]
        end

        min_u = pts_2d.map { |p| p[0] }.min
        max_u = pts_2d.map { |p| p[0] }.max
        min_v = pts_2d.map { |p| p[1] }.min
        max_v = pts_2d.map { |p| p[1] }.max

        # Chuẩn hoá góc trái-trên về (0, 0), xoay đứng/ngang hợp lý với W x H
        outline = pts_2d.map do |u, v|
          { 'x' => (u - min_u).round, 'y' => (max_v - v).round }
        end
        width_mm = (max_u - min_u).round
        height_mm = (max_v - min_v).round
        mat_name = detect_board_material(ent, best_face, faces_tr)
        [outline, width_mm, height_mm, thick_mm, mat_name]
      end

      def inspect_selected_boards(model)
        sel = model.selection.select do |e|
          e.valid? && (e.is_a?(Sketchup::Group) || e.is_a?(Sketchup::ComponentInstance) || e.is_a?(Sketchup::Face))
        end
        sel.each_with_index.map do |ent, idx|
          outline, w_mm, h_mm, thick_mm, mat_name = extract_board_outline(ent)
          raw_name = ent.respond_to?(:name) ? ent.name.to_s.strip : ''
          def_name = (ent.respond_to?(:definition) && ent.definition) ? ent.definition.name.to_s.strip : ''
          custom_inst = AUTO_NAME_RE.match?(raw_name) ? '' : raw_name
          custom_def  = AUTO_NAME_RE.match?(def_name) ? '' : def_name
          doc_id = read_attr(ent, 'board_doc_id')
          qr_id  = read_attr(ent, 'board_qr_id')
          saved_code = read_attr(ent, 'board_code')
          saved_loc  = read_attr(ent, 'board_location')
          preferred = [custom_inst, mat_name, custom_def].reject(&:empty?).first
          label = preferred || [raw_name, def_name].reject(&:empty?).first || "Tấm ván #{idx + 1}"
          clean_saved = AUTO_NAME_RE.match?(saved_code) ? '' : saved_code
          auto_code = !clean_saved.empty? ? clean_saved : (preferred || label)
          {
            'idx' => idx,
            'entity' => ent,
            'label' => label,
            'code' => auto_code,
            'doc_id' => doc_id,
            'qr_id' => qr_id,
            'material' => guess_material("#{label} #{mat_name}"),
            'thickness' => thick_mm,
            'color' => mat_name,
            'location' => saved_loc.empty? ? 'A1' : saved_loc,
            'grain' => w_mm >= h_mm ? 'long' : 'cross',
            'width_mm' => w_mm,
            'height_mm' => h_mm,
            'outline' => outline
          }
        end
      end

      def export_entity_skp_base64(model, ent)
        tmp_path = File.join(Dir.tmpdir, "mkg_board_#{SecureRandom.hex(6)}.skp")
        saved = false
        begin
          if ent.is_a?(Sketchup::ComponentInstance) && ent.definition
            saved = ent.definition.save_as(tmp_path)
          elsif ent.is_a?(Sketchup::Group) && ent.respond_to?(:definition) && ent.definition
            saved = ent.definition.save_as(tmp_path)
          else
            # Face lẻ hoặc SU cũ: đóng gói tạm trong operation rồi abort để giữ nguyên model của người dùng
            model.start_operation('MKG_Tmp_SaveSkp', true)
            begin
              g = model.active_entities.add_group([ent])
              saved = g.definition.save_as(tmp_path) if g && g.respond_to?(:definition) && g.definition
            ensure
              model.abort_operation
            end
          end
          return '' unless saved && File.exist?(tmp_path)
          Base64.strict_encode64(File.binread(tmp_path))
        rescue StandardError
          ''
        ensure
          File.delete(tmp_path) if tmp_path && File.exist?(tmp_path)
        end
      end

      def pull_board_into_sketchup(model, board_meta, skp_bytes = nil)
        doc_id = board_meta['doc_id'].to_s
        qr_id  = board_meta['qr_id'].to_s
        code   = (board_meta['code'] || board_meta['title'] || 'VAN').to_s
        loc    = (board_meta['location'] || 'A1').to_s
        thick  = [board_meta['thickness'].to_f, 3.0].max
        outline = board_meta['outline'] || []

        # Đặt lệch bên phải model hiện tại để không đè lên đồ sẵn có
        bb = model.bounds
        insert_x = bb.empty? ? 0.0 : (bb.max.x + 250.mm)
        insert_tr = Geom::Transformation.translation(Geom::Vector3d.new(insert_x, 0, 0))

        model.start_operation('MKG: Nhập Tấm Ván Từ Kho', true)
        begin
          inst = nil
          if skp_bytes && !skp_bytes.empty?
            tmp_path = File.join(Dir.tmpdir, "mkg_pull_#{SecureRandom.hex(6)}.skp")
            begin
              File.binwrite(tmp_path, skp_bytes)
              defn = model.definitions.load(tmp_path)
              inst = model.active_entities.add_instance(defn, insert_tr) if defn
            ensure
              File.delete(tmp_path) if File.exist?(tmp_path)
            end
          end

          unless inst
            pts_3d = outline.map do |pt|
              Geom::Point3d.new(pt['x'].to_f.mm, (-pt['y'].to_f).mm, 0)
            end
            if pts_3d.length < 3
              w = [board_meta['width_mm'].to_f, 1220.0].max
              h = [board_meta['height_mm'].to_f, 2440.0].max
              pts_3d = [
                Geom::Point3d.new(0, 0, 0),
                Geom::Point3d.new(w.mm, 0, 0),
                Geom::Point3d.new(w.mm, (-h).mm, 0),
                Geom::Point3d.new(0, (-h).mm, 0)
              ]
            end
            # Chuẩn hoá đáy Y >= 0 về ORIGIN
            min_y = pts_3d.map(&:y).min
            pts_norm = pts_3d.map { |p| Geom::Point3d.new(p.x, p.y - min_y, 0) }
            defn = model.definitions.add(code)
            face = defn.entities.add_face(pts_norm)
            if face
              face.reverse! if face.normal.z < 0
              face.pushpull(thick.mm)
            end
            inst = model.active_entities.add_instance(defn, insert_tr)
          end

          if inst
            inst.name = code
            stamp_board_attrs(inst, doc_id: doc_id, qr_id: qr_id, code: code, location: loc)
            model.selection.clear
            model.selection.add(inst)
            model.active_view.zoom(inst) if model.active_view
          end
          model.commit_operation
          inst
        rescue StandardError
          model.abort_operation
          raise
        end
      end
    end
  end
end
