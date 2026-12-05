# encoding: UTF-8
# MKG Khảo Sát — Bảng điều khiển Cầu nối Mặt bằng 2 chiều & Kho Ván QR (v1.2.3)
require 'json'
require 'uri'

module MKG
  module KhaoSatExporter
    module BridgeDialog
      extend self

      @bridge_dlg = nil unless defined?(@bridge_dlg)

      def close_quietly
        @bridge_dlg.close rescue nil
        @bridge_dlg = nil
      end

      def open_dialog(initial_tab: 'plan')
        model = Sketchup.active_model
        return unless model

        unless defined?(UI::HtmlDialog)
          UI.messagebox('Tính năng Cầu nối Mặt bằng & Kho Ván yêu cầu SketchUp 2017 trở lên (UI::HtmlDialog).')
          return
        end

        close_quietly

        selected_boards = BoardBridge.inspect_selected_boards(model).map do |b|
          b.reject { |k, _| k == 'entity' }
        end
        @last_sel_sig = BoardBridge.selection_signature(model)
        plan_grp = PlanBridge.find_target_plan_group(model)
        detected_plan = plan_grp ? {
          'item_id' => plan_grp.get_attribute(PlanBridge::ATTR_DICT, 'plan_item_id').to_s,
          'project_id' => plan_grp.get_attribute(PlanBridge::ATTR_DICT, 'project_id').to_s,
          'name' => plan_grp.get_attribute(PlanBridge::ATTR_DICT, 'plan_name').to_s
        } : nil

        bootstrap = {
          'version' => defined?(PLUGIN_VERSION) ? PLUGIN_VERSION : '1.2.1',
          'tab' => initial_tab,
          'auth' => {
            'api_base' => CloudClient.read_pref('api_base', CloudClient::DEFAULT_API_BASE),
            'identity' => CloudClient.read_pref('auth_identity', ''),
            'name' => CloudClient.read_pref('auth_name', ''),
            'connected' => !CloudClient.read_pref('auth_token', '').empty?
          },
          'selected_boards' => selected_boards,
          'detected_plan' => detected_plan
        }

        dlg = CloudClient.create_html_dialog(
          dialog_title: "MKG Khảo Sát v#{bootstrap['version']} — Cầu nối Mặt bằng & Kho Ván QR",
          preferences_key: 'com.mkg.khaosat.bridge',
          scrollable: true,
          resizable: true,
          width: 900,
          height: 700,
          min_width: 660,
          min_height: 540
        )
        @bridge_dlg = dlg
        dlg.set_on_closed { @bridge_dlg = nil } if dlg.respond_to?(:set_on_closed)

        emit_js = lambda do |fn_name, obj|
          return unless @bridge_dlg == dlg
          payload_json = JSON.generate(obj).gsub('</', '<\/')
          dlg.execute_script("window.#{fn_name} && window.#{fn_name}(#{payload_json});")
        end

        emit_error = lambda do |err, action_id = nil|
          CloudClient.write_pref('auth_token', '') if err.respond_to?(:instance_variable_get) && err.instance_variable_get(:@mkg_clear_token)
          msg = (err.respond_to?(:message) ? err.message : err).to_s.encode('UTF-8', invalid: :replace, undef: :replace, replace: '?')
          emit_js.call('__mkgBridgeError', { 'message' => msg, 'action_id' => action_id })
        end

        dlg.add_action_callback('loadBridge') do |_ctx, json_str|
          begin
            args = JSON.parse(json_str.to_s)
            ctx = CloudClient.capture_auth_ctx(args['api_base'], args['identity'], args['secret'])
            CloudClient.run_async(-> {
              CloudClient.request_authed_json_ctx(ctx, 'GET', 'sketchup/bridge', nil)
            }) do |ok, out|
              if ok
                CloudClient.apply_auth_ctx(out)
                emit_js.call('__mkgBridgeData', {
                  'ok' => true,
                  'auth_name' => out[:auth_name],
                  'auth_identity' => out[:auth_identity],
                  'api_base' => out[:base_url],
                  'bridge' => out[:data]
                })
              else
                emit_error.call(out, 'loadBridge')
              end
            end
          rescue StandardError => e
            emit_error.call(e, 'loadBridge')
          end
        end

        dlg.add_action_callback('refreshSelection') do |_ctx, force_flag|
          m = Sketchup.active_model
          next unless m
          sig = BoardBridge.selection_signature(m)
          next if force_flag.to_s != '1' && sig == @last_sel_sig
          @last_sel_sig = sig
          boards = BoardBridge.inspect_selected_boards(m).map { |b| b.reject { |k, _| k == 'entity' } }
          pg = PlanBridge.find_target_plan_group(m)
          det_plan = pg ? {
            'item_id' => pg.get_attribute(PlanBridge::ATTR_DICT, 'plan_item_id').to_s,
            'project_id' => pg.get_attribute(PlanBridge::ATTR_DICT, 'project_id').to_s,
            'name' => pg.get_attribute(PlanBridge::ATTR_DICT, 'plan_name').to_s
          } : nil
          emit_js.call('__mkgSelectionUpdated', { 'selected_boards' => boards, 'detected_plan' => det_plan })
        end

        dlg.add_action_callback('fetchBoardQr') do |_ctx, qr_id_str|
          begin
            qr_id = qr_id_str.to_s.strip
            next if qr_id.empty?
            base_url = CloudClient.normalize_api_base(CloudClient.read_pref('api_base', CloudClient::DEFAULT_API_BASE))
            CloudClient.run_async(-> {
              CloudClient.http_json('GET', "#{base_url}/api/board-qr/public/#{URI.encode_www_form_component(qr_id)}", nil, nil)
            }) do |ok, res|
              if ok && res[:code] == 200 && res[:data]['qr_svg'].to_s != ''
                emit_js.call('__mkgQrSvgLoaded', { 'qr_id' => qr_id, 'qr_svg' => res[:data]['qr_svg'] })
              end
            end
          rescue StandardError
            nil
          end
        end

        dlg.add_action_callback('pullPlan') do |_ctx, json_str|
          begin
            args = JSON.parse(json_str.to_s)
            m = Sketchup.active_model
            raise 'Không có model SketchUp nào đang mở.' unless m
            ctx = CloudClient.capture_auth_ctx(args['api_base'])
            item_id = args['item_id'].to_s
            queue_id = args['queue_id'].to_s
            CloudClient.run_async(-> {
              res = CloudClient.request_authed_json_ctx(
                ctx, 'GET', "sketchup/plans/#{URI.encode_www_form_component(item_id)}", nil
              )
              if queue_id != ''
                CloudClient.request_authed_json_ctx(
                  ctx, 'POST', "sketchup/queue/#{URI.encode_www_form_component(queue_id)}/ack", {}
                ) rescue nil
              end
              res
            }) do |ok, out|
              if ok
                CloudClient.apply_auth_ctx(out)
                active_m = Sketchup.active_model
                if active_m
                  info = PlanBridge.build_plan_from_cloud(active_m, out[:data])
                  emit_js.call('__mkgActionDone', {
                    'ok' => true,
                    'reload' => true,
                    'action_id' => 'pullPlan',
                    'message' => "Đã dựng mặt bằng 3D '#{info[:name]}' (#{info[:walls]} tường, #{info[:rooms]} phòng, #{info[:furniture]} đồ nội thất)!"
                  })
                end
              else
                emit_error.call(out, 'pullPlan')
              end
            end
          rescue StandardError => e
            emit_error.call(e, 'pullPlan')
          end
        end

        dlg.add_action_callback('pushPlan') do |_ctx, json_str|
          begin
            args = JSON.parse(json_str.to_s)
            m = Sketchup.active_model
            raise 'Không có model SketchUp nào đang mở.' unless m
            ctx = CloudClient.capture_auth_ctx(args['api_base'])
            body = PlanBridge.extract_plan_to_cloud(m, override_name: args['name'])
            CloudClient.run_async(-> {
              CloudClient.request_authed_json_ctx(ctx, 'POST', 'sketchup/plans', body)
            }) do |ok, out|
              if ok
                CloudClient.apply_auth_ctx(out)
                active_m = Sketchup.active_model
                pg = active_m ? PlanBridge.find_target_plan_group(active_m) : nil
                if pg && out[:data]['item_id']
                  pg.set_attribute(PlanBridge::ATTR_DICT, 'plan_item_id', out[:data]['item_id'].to_s)
                  pg.set_attribute(PlanBridge::ATTR_DICT, 'project_id', out[:data]['project_id'].to_s)
                  pg.set_attribute(PlanBridge::ATTR_DICT, 'plan_name', out[:data]['name'].to_s)
                end
                emit_js.call('__mkgActionDone', {
                  'ok' => true,
                  'reload' => true,
                  'action_id' => 'pushPlan',
                  'message' => "Đã đẩy mặt bằng '#{out[:data]['name']}' (#{body['plan']['walls'].length} tường) lên do.mkg.vn!"
                })
              else
                emit_error.call(out, 'pushPlan')
              end
            end
          rescue StandardError => e
            emit_error.call(e, 'pushPlan')
          end
        end

        dlg.add_action_callback('pushBoards') do |_ctx, json_str|
          begin
            args = JSON.parse(json_str.to_s)
            m = Sketchup.active_model
            raise 'Không có model SketchUp nào đang mở.' unless m
            ctx = CloudClient.capture_auth_ctx(args['api_base'])
            live_boards = BoardBridge.inspect_selected_boards(m)
            raise 'Hãy chọn ít nhất 1 Group / Component tấm ván trong SketchUp.' if live_boards.empty?

            rows_ui = args['boards'] || []
            payload_items = []
            entity_by_idx = {}
            live_boards.each_with_index do |lb, i|
              ui = rows_ui.find { |r| r['idx'].to_i == i } || {}
              next if ui['enabled'] == false
              ent = lb['entity']
              entity_by_idx[payload_items.length] = ent
              skp_b64 = args['include_skp'] == false ? '' : BoardBridge.export_entity_skp_base64(m, ent)
              code_val = ui['code'].to_s.strip
              code_val = lb['code'].to_s.strip if code_val.empty?
              loc_val = (ui['location'] || lb['location'] || 'A1').to_s.strip
              loc_val = 'A1' if loc_val.empty?
              item = {
                'code' => code_val,
                'material' => (ui['material'] || lb['material']).to_s,
                'thickness' => (ui['thickness'] || lb['thickness']).to_i,
                'color' => (ui['color'] || lb['color']).to_s,
                'location' => loc_val,
                'grain' => (ui['grain'] || lb['grain'] || 'long').to_s,
                'width_mm' => lb['width_mm'],
                'height_mm' => lb['height_mm'],
                'outline' => lb['outline'],
                'skpBase64' => skp_b64,
                'skpFileName' => "#{(code_val.empty? ? lb['label'] : code_val)}.skp"
              }
              item['item_id'] = lb['doc_id'] unless lb['doc_id'].to_s.empty?
              item['qr_id'] = lb['qr_id'] unless lb['qr_id'].to_s.empty?
              payload_items << item
            end
            raise 'Chưa có tấm ván nào được tích chọn.' if payload_items.empty?

            CloudClient.run_async(-> {
              CloudClient.request_authed_json_ctx(ctx, 'POST', 'sketchup/boards', { 'items' => payload_items })
            }) do |ok, out|
              if ok
                CloudClient.apply_auth_ctx(out)
                saved_items = out[:data]['items'] || []
                saved_items.each_with_index do |saved, idx|
                  ent = entity_by_idx[idx]
                  next unless ent && ent.valid?
                  BoardBridge.stamp_board_attrs(
                    ent,
                    doc_id: saved['doc_id'] || saved['item_id'],
                    qr_id: saved['qr_id'],
                    code: saved['code'],
                    location: saved['location']
                  )
                end
                active_m = Sketchup.active_model
                @last_sel_sig = BoardBridge.selection_signature(active_m) if active_m
                emit_js.call('__mkgBoardsPushed', { 'ok' => true, 'items' => saved_items, 'action_id' => 'pushBoards' })
              else
                emit_error.call(out, 'pushBoards')
              end
            end
          rescue StandardError => e
            emit_error.call(e, 'pushBoards')
          end
        end

        dlg.add_action_callback('pullBoard') do |_ctx, json_str|
          begin
            args = JSON.parse(json_str.to_s)
            m = Sketchup.active_model
            raise 'Không có model SketchUp nào đang mở.' unless m
            ctx = CloudClient.capture_auth_ctx(args['api_base'])
            item_id = args['item_id'].to_s
            queue_id = args['queue_id'].to_s
            CloudClient.run_async(-> {
              res = CloudClient.request_authed_json_ctx(
                ctx, 'GET', "sketchup/boards/#{URI.encode_www_form_component(item_id)}", nil
              )
              bdata = res[:data]
              skp_bytes = nil
              if bdata['has_skp'] && bdata['skp_download_path'].to_s != ''
                skp_url = "#{res[:base_url]}#{bdata['skp_download_path']}"
                skp_bytes = CloudClient.http_get_binary(skp_url, res[:token]) rescue nil
              end
              if queue_id != ''
                CloudClient.request_authed_json_ctx(
                  ctx, 'POST', "sketchup/queue/#{URI.encode_www_form_component(queue_id)}/ack", {}
                ) rescue nil
              end
              { res: res, bdata: bdata, skp_bytes: skp_bytes }
            }) do |ok, out|
              if ok
                CloudClient.apply_auth_ctx(out[:res])
                active_m = Sketchup.active_model
                if active_m
                  bdata = out[:bdata]
                  BoardBridge.pull_board_into_sketchup(active_m, bdata, out[:skp_bytes])
                  emit_js.call('__mkgActionDone', {
                    'ok' => true,
                    'reload' => !queue_id.empty?,
                    'action_id' => 'pullBoard',
                    'message' => "Đã đặt tấm ván '#{bdata['code']}' (Kho #{bdata['location']}) vào SketchUp (giữ sẵn QR #{bdata['qr_id']})!"
                  })
                end
              else
                emit_error.call(out, 'pullBoard')
              end
            end
          rescue StandardError => e
            emit_error.call(e, 'pullBoard')
          end
        end

        dlg.add_action_callback('pullBoardsBatch') do |_ctx, json_str|
          begin
            args = JSON.parse(json_str.to_s)
            m = Sketchup.active_model
            raise 'Không có model SketchUp nào đang mở.' unless m
            ctx = CloudClient.capture_auth_ctx(args['api_base'])
            items = Array(args['items'])
            raise 'Hàng chờ trống.' if items.empty?
            CloudClient.run_async(-> {
              loaded = []
              items.each do |it|
                item_id = it['item_id'].to_s
                queue_id = it['queue_id'].to_s
                res = CloudClient.request_authed_json_ctx(
                  ctx, 'GET', "sketchup/boards/#{URI.encode_www_form_component(item_id)}", nil
                )
                bdata = res[:data]
                skp_bytes = nil
                if bdata['has_skp'] && bdata['skp_download_path'].to_s != ''
                  skp_url = "#{res[:base_url]}#{bdata['skp_download_path']}"
                  skp_bytes = CloudClient.http_get_binary(skp_url, res[:token]) rescue nil
                end
                if queue_id != ''
                  CloudClient.request_authed_json_ctx(
                    ctx, 'POST', "sketchup/queue/#{URI.encode_www_form_component(queue_id)}/ack", {}
                  ) rescue nil
                end
                loaded << { res: res, bdata: bdata, skp_bytes: skp_bytes }
              end
              loaded
            }) do |ok, out|
              if ok
                active_m = Sketchup.active_model
                Array(out).each do |row|
                  CloudClient.apply_auth_ctx(row[:res])
                  BoardBridge.pull_board_into_sketchup(active_m, row[:bdata], row[:skp_bytes]) if active_m
                end
                emit_js.call('__mkgActionDone', {
                  'ok' => true,
                  'reload' => true,
                  'action_id' => 'pullBoardsBatch',
                  'message' => "Đã tải toàn bộ #{Array(out).length} tấm ván từ hàng chờ vào SketchUp!"
                })
              else
                emit_error.call(out, 'pullBoardsBatch')
              end
            end
          rescue StandardError => e
            emit_error.call(e, 'pullBoardsBatch')
          end
        end

        dlg.add_action_callback('pollQueueQuiet') do |_ctx, json_str|
          begin
            args = JSON.parse(json_str.to_s)
            ctx = CloudClient.capture_auth_ctx(args['api_base'])
            CloudClient.run_async(-> {
              CloudClient.request_authed_json_ctx(ctx, 'GET', 'sketchup/bridge', nil)
            }) do |ok, out|
              if ok
                CloudClient.apply_auth_ctx(out)
                emit_js.call('__mkgBridgeQuietUpdate', { 'ok' => true, 'bridge' => out[:data] })
              end
            end
          rescue StandardError
            nil
          end
        end

        dlg.add_action_callback('openUrl') do |_ctx, url|
          u = url.to_s.strip
          UI.openURL(u) unless u.empty?
        end

        dlg.add_action_callback('logoutMkg') do |_ctx|
          CloudClient.write_pref('auth_token', '')
          CloudClient.write_pref('auth_name', '')
        end

        dlg.add_action_callback('deleteBoard') do |_ctx, json_str|
          begin
            args = JSON.parse(json_str.to_s)
            id = args['id'].to_s.strip
            raise 'Thiếu mã tấm ván cần xóa' if id.empty?
            ctx = CloudClient.capture_auth_ctx(args['api_base'])
            CloudClient.run_async(proc {
              CloudClient.request_authed_json_ctx(ctx, 'DELETE', "sketchup/boards/#{URI.encode_www_form_component(id)}")
            }) do |ok, out|
              if ok
                CloudClient.apply_auth_ctx(out)
                emit_js.call('__mkgBoardDeleted', { 'ok' => true, 'id' => id, 'data' => out[:data] })
              else
                emit_error.call(out, 'deleteBoard')
              end
            end
          rescue StandardError => e
            emit_error.call(e, 'deleteBoard')
          end
        end

        dlg.add_action_callback('updateBoardMeta') do |_ctx, json_str|
          begin
            args = JSON.parse(json_str.to_s)
            qr_id = args['qr_id'].to_s.strip
            doc_id = args['doc_id'].to_s.strip
            raise 'Thiếu thông tin nhận diện tấm ván' if qr_id.empty? && doc_id.empty?
            payload = {}
            %w[location market_status photo_data_url description].each do |k|
              payload[k] = args[k] if args.key?(k)
            end
            ctx = CloudClient.capture_auth_ctx(args['api_base'])
            CloudClient.run_async(proc {
              if !qr_id.empty?
                CloudClient.request_authed_json_ctx(ctx, 'PATCH', "board-qr/#{URI.encode_www_form_component(qr_id)}/status", payload)
              else
                res = CloudClient.request_authed_json_ctx(ctx, 'POST', 'sketchup/boards', {
                  'items' => [{ 'item_id' => doc_id }.merge(payload)]
                })
                first = Array(res[:data]['items']).first || {}
                res.merge(data: first)
              end
            }) do |ok, out|
              if ok
                CloudClient.apply_auth_ctx(out)
                emit_js.call('__mkgBoardUpdated', { 'ok' => true, 'board' => out[:data] })
              else
                emit_error.call(out, 'updateBoardMeta')
              end
            end
          rescue StandardError => e
            emit_error.call(e, 'updateBoardMeta')
          end
        end

        dlg.add_action_callback('createManualBoard') do |_ctx, json_str|
          begin
            args = JSON.parse(json_str.to_s)
            b = args['board'] || {}
            w = [50, (b['width_mm'] || 1220).to_i].max
            h = [50, (b['height_mm'] || 2440).to_i].max
            t = [1, (b['thickness'] || 18).to_i].max
            item = {
              'material' => b['material'].to_s.strip.empty? ? 'MDF' : b['material'].to_s.strip,
              'thickness' => t,
              'color' => b['color'].to_s.strip,
              'location' => b['location'].to_s.strip.empty? ? 'A1' : b['location'].to_s.strip,
              'grain' => 'long',
              'width_mm' => w,
              'height_mm' => h,
              'outline' => [{ 'x' => 0, 'y' => 0 }, { 'x' => w, 'y' => 0 }, { 'x' => w, 'y' => h }, { 'x' => 0, 'y' => h }],
              'description' => b['description'].to_s.strip,
            }
            item['code'] = b['code'].to_s.strip unless b['code'].to_s.strip.empty?
            photo = b['photo_data_url'].to_s
            item['photo_data_url'] = photo if !photo.empty? && photo.length <= 160_000
            ctx = CloudClient.capture_auth_ctx(args['api_base'])
            CloudClient.run_async(proc {
              CloudClient.request_authed_json_ctx(ctx, 'POST', 'sketchup/boards', { 'items' => [item] })
            }) do |ok, out|
              if ok
                CloudClient.apply_auth_ctx(out)
                items = Array(out[:data]['items'])
                emit_js.call('__mkgBoardsPushed', { 'ok' => true, 'items' => items, 'manual' => true, 'action_id' => 'createManualBoard' })
              else
                emit_error.call(out, 'createManualBoard')
              end
            end
          rescue StandardError => e
            emit_error.call(e, 'createManualBoard')
          end
        end

        dlg.set_html(build_dialog_html(bootstrap))
        dlg.center
        dlg.show
      end

      def build_dialog_html(bootstrap)
        json_bootstrap = JSON.generate(bootstrap).gsub('</', '<\/')
        <<~HTML
          <!doctype html>
          <html lang="vi">
          <head>
          <meta charset="utf-8" />
          <title>MKG Bridge</title>
          <style id="printPageCss">@page { size: 80mm 50mm; margin: 0; }</style>
          <style>
            * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; }
            body { margin: 0; padding: 12px 14px; background: #f8fafc; color: #0f172a; font-size: 12.5px; }
            .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 10px 12px; margin-bottom: 10px; }
            .hdr { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 10px; }
            .hdr h2 { margin: 0; font-size: 15px; }
            .tabs { display: flex; gap: 6px; margin-bottom: 10px; }
            .tab { padding: 7px 14px; border-radius: 8px; border: 1px solid #cbd5e1; background: #fff; font-weight: 700; cursor: pointer; }
            .tab.on { background: #2563eb; border-color: #2563eb; color: #fff; }
            .auth-row { display: grid; grid-template-columns: 1.2fr 1fr 1fr auto; gap: 8px; align-items: end; }
            .field { display: flex; flex-direction: column; gap: 3px; }
            .field label { font-size: 11px; font-weight: 700; color: #475569; }
            input, select { padding: 5px 8px; border: 1px solid #cbd5e1; border-radius: 6px; font-size: 12px; background: #fff; width: 100%; }
            button { padding: 6px 11px; border-radius: 7px; border: 1px solid #cbd5e1; background: #fff; cursor: pointer; font-weight: 600; font-size: 12px; }
            button.primary { background: #2563eb; border-color: #2563eb; color: #fff; }
            button.ok { background: #059669; border-color: #059669; color: #fff; }
            button:disabled { opacity: 0.55; cursor: wait; }
            .badge { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; font-weight: 700; padding: 3px 9px; border-radius: 999px; background: #ecfdf5; color: #047857; border: 1px solid #a7f3d0; }
            .badge.warn { background: #fef3c7; color: #b45309; border-color: #fde68a; }
            .msg { padding: 8px 10px; border-radius: 8px; margin-bottom: 8px; font-size: 12px; font-weight: 600; display: none; }
            .msg.err { display: block; background: #fef2f2; border: 1px solid #fecaca; color: #b91c1c; }
            .msg.success { display: block; background: #ecfdf5; border: 1px solid #a7f3d0; color: #047857; }
            html { scroll-behavior: smooth; }
            .tbl-wrap { max-height: 220px; overflow: auto; -webkit-overflow-scrolling: touch; border: 1px solid #e2e8f0; border-radius: 8px; }
            table { width: 100%; border-collapse: collapse; }
            th, td { padding: 6px 8px; border-bottom: 1px solid #f1f5f9; text-align: left; font-size: 12px; vertical-align: middle; }
            th { background: #f1f5f9; font-weight: 700; position: sticky; top: 0; z-index: 2; }
            button { transition: opacity 0.14s ease, transform 0.08s ease; }
            button:active:not(:disabled) { transform: scale(0.98); }
            button.is-busy { opacity: 0.72; cursor: wait; }
            .row-actions { display: flex; gap: 5px; justify-content: flex-end; }
            .sec-title { font-weight: 800; font-size: 13px; margin-bottom: 6px; display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; }
            .loc-toolbar { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 700; color: #334155; }
            .qr-stage { background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 10px; padding: 10px; display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
            .sticker { width: 320px; background: #fff; border: 1.5px solid #0f172a; padding: 8px; display: flex; gap: 8px; align-items: stretch; }
            .sticker-qr { width: 92px; flex-shrink: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; }
            .sticker-qr svg { width: 90px; height: 90px; display: block; }
            .sticker-info { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: space-between; }
            .sticker-loc-tag { background: #0f172a; color: #fff; border-radius: 3px; padding: 2px 6px; font-weight: 900; font-size: 10.5px; white-space: nowrap; letter-spacing: 0.2px; }
            #printArea { display: none; }
            @media print {
              body { margin: 0 !important; padding: 0 !important; background: #fff !important; }
              #hubRoot { display: none !important; }
              #printArea { display: block !important; width: 100vw; height: 100vh; }
              #printArea .sticker { width: 100% !important; height: 100% !important; border-width: 0.25mm !important; padding: 2mm !important; }
              .sticker-loc-tag { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
            }
            button.danger { background: #fef2f2; border-color: #fecaca; color: #dc2626; }
            .loc-pill { display: inline-flex; align-items: center; gap: 3px; padding: 2px 7px; border-radius: 999px; background: #eff6ff; border: 1px solid #bfdbfe; color: #1d4ed8; font-weight: 800; font-size: 11px; cursor: pointer; }
            .loc-pill:hover { background: #dbeafe; }
            .chip-bar { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-bottom: 8px; }
            .chip-btn { padding: 4px 10px; border-radius: 999px; border: 1px solid #cbd5e1; background: #fff; font-size: 11.5px; font-weight: 700; color: #334155; cursor: pointer; }
            .chip-btn.on { background: #0f172a; border-color: #0f172a; color: #fff; }
            .seg-view { display: inline-flex; border: 1px solid #cbd5e1; border-radius: 8px; overflow: hidden; }
            .seg-view button { border: 0; border-radius: 0; padding: 5px 10px; font-size: 11.5px; }
            .seg-view button.on { background: #0f172a; color: #fff; }
            .board-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(205px, 1fr)); gap: 9px; margin-top: 8px; }
            .board-card { border: 1px solid #e2e8f0; border-radius: 9px; background: #fff; overflow: hidden; display: flex; flex-direction: column; }
            .board-card-thumb { height: 118px; background: #f8fafc; border-bottom: 1px solid #e2e8f0; display: flex; align-items: center; justify-content: center; position: relative; overflow: hidden; }
            .board-card-thumb img { width: 100%; height: 100%; object-fit: cover; }
            .board-card-body { padding: 8px 9px; display: flex; flex-direction: column; gap: 4px; flex: 1; }
            .board-card-title { font-weight: 800; font-size: 12.5px; color: #0f172a; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
            .board-card-meta { font-size: 11px; color: #475569; }
            .board-card-actions { display: flex; gap: 4px; flex-wrap: wrap; margin-top: auto; padding-top: 6px; border-top: 1px solid #f1f5f9; }
            .board-card-actions button { padding: 4px 7px; font-size: 11px; }
            .tbl-thumb { width: 42px; height: 42px; border-radius: 6px; border: 1px solid #e2e8f0; object-fit: cover; background: #f8fafc; display: inline-block; vertical-align: middle; }
            .manual-box { border: 1px dashed #93c5fd; background: #f8fafc; border-radius: 9px; padding: 10px; margin-bottom: 10px; }
            .manual-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin-bottom: 8px; }
            .rack-backdrop { position: fixed; inset: 0; background: rgba(15, 23, 42, .45); display: none; align-items: center; justify-content: center; padding: 14px; z-index: 99; }
            .rack-backdrop.open { display: flex; }
            .rack-dialog { width: 100%; max-width: 560px; max-height: 90vh; overflow-y: auto; background: #fff; border-radius: 12px; padding: 14px; box-shadow: 0 20px 50px rgba(0, 0, 0, .25); }
            .rack-suggest { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 9px 11px; border-radius: 8px; border: 1px solid #86efac; background: #f0fdf4; color: #166534; font-weight: 700; margin: 8px 0; text-align: left; }
            .rack-tabs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin-bottom: 8px; }
            .rack-tab { border: 1px solid #cbd5e1; border-radius: 8px; padding: 6px; text-align: center; font-weight: 700; background: #f8fafc; }
            .rack-tab.on { background: #0f172a; border-color: #0f172a; color: #fff; }
            .rack-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 7px; }
            .rack-cell { border: 1px solid #cbd5e1; border-radius: 8px; overflow: hidden; background: #fff; display: flex; flex-direction: column; }
            .rack-cell.empty { border-color: #86efac; background: #f0fdf4; }
            .rack-cell.half { border-color: #fcd34d; background: #fffbeb; }
            .rack-cell.incompat { border-color: #fca5a5; background: #fef2f2; opacity: .82; }
            .rack-cell.full { background: #f1f5f9; opacity: .7; }
            .rack-cell.selected { box-shadow: 0 0 0 2px #2563eb; border-color: #2563eb; }
            .rack-cell-btn { border: 0; background: transparent; width: 100%; text-align: left; padding: 6px 7px; cursor: pointer; }
            .rack-cell-btn:disabled { cursor: not-allowed; }
            .rack-sub-row { display: grid; grid-template-columns: 1fr 1fr; border-top: 1px solid rgba(15, 23, 42, .08); }
            .rack-sub-btn { border: 0; border-radius: 0; padding: 3px 4px; font-size: 10.5px; font-weight: 800; color: #15803d; background: transparent; }
            .rack-sub-btn + .rack-sub-btn { border-left: 1px solid rgba(15, 23, 42, .08); }
            .rack-sub-btn.used { color: #64748b; background: rgba(148, 163, 184, .18); cursor: not-allowed; }
          </style>
          </head>
          <body>
          <div id="hubRoot">
            <div class="hdr">
              <div>
                <h2>MKG Khảo Sát v#{bootstrap['version']} — Kết nối Mặt bằng &amp; Kho Ván QR</h2>
              </div>
              <div style="display:flex;gap:6px;align-items:center">
                <button type="button" id="btnRefreshSel" onclick="sketchup.refreshSelection('1')">Quét lại lựa chọn</button>
                <button type="button" id="btnLoadBridge" onclick="loadBridge()">Làm mới Cloud</button>
              </div>
            </div>

            <div class="card">
              <div id="authConnected" style="display:none;justify-content:space-between;align-items:center">
                <span class="badge">● Đã kết nối: <span id="authName"></span> (<span id="authHost"></span>)</span>
                <button type="button" onclick="switchAccount()">Đổi tài khoản / PIN</button>
              </div>
              <div id="authForm" class="auth-row">
                <div class="field"><label>Tài khoản do.mkg.vn</label><input id="ident" placeholder="Email hoặc username" /></div>
                <div class="field"><label>PIN (4-8 số) / Mật khẩu</label><input id="secret" type="password" placeholder="Nhập PIN" onkeydown="if(event.key==='Enter') loadBridge()" /></div>
                <div class="field"><label>Cloud URL</label><input id="apiBase" value="https://do.mkg.vn" /></div>
                <button type="button" class="primary" id="btnLoginBridge" onclick="loadBridge()">Kết nối</button>
              </div>
            </div>

            <div id="statusMsg" class="msg"></div>

            <div class="tabs">
              <button type="button" class="tab" id="tabPlanBtn" onclick="setTab('plan')">Mặt bằng (Web ↔ SketchUp)</button>
              <button type="button" class="tab" id="tabBoardBtn" onclick="setTab('board')">Kho Ván &amp; Tem QR</button>
            </div>

            <!-- TAB MAT BANG -->
            <div id="panePlan" style="display:none">
              <div class="card">
                <div class="sec-title">
                  <span>Đẩy Mặt bằng từ SketchUp → do.mkg.vn (2 chiều)</span>
                  <span id="detectedPlanBadge" class="badge warn"></span>
                </div>
                <div style="display:flex;gap:8px;align-items:center">
                  <input id="pushPlanName" placeholder="Tên mặt bằng trên Web (để trống giữ nguyên tên gốc)" style="flex:1" />
                  <button type="button" class="primary" id="btnPushPlan" onclick="doPushPlan()">Đẩy Mặt bằng lên Web</button>
                </div>
              </div>

              <div class="card" id="planQueueCard" style="display:none">
                <div class="sec-title"><span>Hàng chờ mới đẩy từ Web (do.mkg.vn)</span></div>
                <div class="tbl-wrap"><table><tbody id="planQueueBody"></tbody></table></div>
              </div>

              <div class="card">
                <div class="sec-title">
                  <span>Danh sách Mặt bằng trên Cloud (do.mkg.vn → dựng 3D SketchUp)</span>
                  <input id="planSearch" placeholder="Tìm mặt bằng / dự án..." oninput="renderBridge()" style="width:210px" />
                </div>
                <div class="tbl-wrap">
                  <table>
                    <thead><tr><th>Mặt bằng</th><th>Dự án</th><th>Thông số</th><th style="text-align:right">Thao tác</th></tr></thead>
                    <tbody id="planListBody"></tbody>
                  </table>
                </div>
              </div>
            </div>

            <!-- TAB KHO VAN & QR -->
            <div id="paneBoard" style="display:none">
              <div class="card" id="boardQueueCard" style="display:none;border:2px solid #10b981;background:#ecfdf5">
                <div class="sec-title">
                  <span style="color:#065f46">⬇ Hàng chờ tải xuống từ App Đo / Web (do.mkg.vn)</span>
                  <button type="button" id="btnPullAllBoardQ" class="ok" style="display:none" onclick="doPullAllBoardQueue()">⬇ Tải tất cả</button>
                </div>
                <div class="tbl-wrap"><table><tbody id="boardQueueBody"></tbody></table></div>
              </div>

              <div class="card">
                <div class="sec-title">
                  <span>Tấm ván đang chọn trong SketchUp → Push vào Kho &amp; Tạo QR (.SKP)</span>
                  <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
                    <span class="loc-toolbar">
                      <span>Kho mặc định:</span>
                      <select id="batchLocSel" onchange="onBatchLocChange(this.value)" style="width:88px"></select>
                      <button type="button" onclick="openBatchRackPicker()" title="Chọn trên bảng 12 ô A/B/C">12 ô</button>
                      <button type="button" onclick="autoAssignSelBoards()" title="Tự phát hiện ô trống (2 tấm ≤12mm vào a/b, 1 tấm dày 1 ô)">✨ Tự chia ô</button>
                      <input id="batchLocCustom" placeholder="VD: A4b" style="display:none;width:82px" onkeydown="if(event.key==='Enter') applyBatchCustomLoc()" onblur="applyBatchCustomLoc()" />
                    </span>
                    <label style="font-size:11.5px;font-weight:600;display:flex;align-items:center;gap:4px">
                      <input type="checkbox" id="chkIncSkp" checked style="width:auto" /> Kèm file .SKP gốc lên Cloud
                    </label>
                  </div>
                </div>
                <div class="tbl-wrap" style="max-height:175px;margin-bottom:8px">
                  <table>
                    <thead><tr><th><input type="checkbox" id="chkAllBoards" checked onchange="toggleAllBoards(this.checked)" /></th><th>Mã ván / Tên</th><th>Kho</th><th>Vật liệu</th><th>Dày (mm)</th><th>Màu</th><th>W × H</th></tr></thead>
                    <tbody id="selBoardsBody"></tbody>
                  </table>
                </div>
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
                  <span style="font-size:11.5px;color:#475569">Chọn sẵn vị trí kho (mặc định <b>A1</b>) trước khi đẩy — tem QR sẽ in rõ vị trí để nhân viên cất/lấy đúng kệ.</span>
                  <button type="button" class="ok" id="btnPushBoards" onclick="doPushBoards()">Đẩy vào Kho &amp; Tạo Tem QR</button>
                </div>
              </div>

              <div class="card" id="qrPreviewCard" style="display:none">
                <div class="sec-title">
                  <span>Tem QR sẵn sàng in dán lên tấm ván</span>
                  <div style="display:flex;gap:6px;align-items:center">
                    <select id="qrFmt" onchange="renderActiveQr()" style="width:165px">
                      <option value="50x30">Tem nhiệt 50×30 mm</option>
                      <option value="80x50" selected>Tem nhiệt 80×50 mm</option>
                      <option value="100x70">Tem nhiệt 100×70 mm</option>
                    </select>
                    <button type="button" class="primary" onclick="printQrNow()">In Tem Nhiệt</button>
                    <button type="button" onclick="sketchup.openUrl(activeQr.qr_url)">Mở Web / PNG</button>
                  </div>
                </div>
                <div class="qr-stage" id="qrStageBox"></div>
              </div>

              <div class="card">
                <div class="sec-title">
                  <span>Kho Ván Cloud (do.mkg.vn ↔ SketchUp)</span>
                  <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                    <input id="boardSearch" placeholder="Tìm mã, kệ A-4b, 1220x2440..." oninput="renderBridge()" style="width:185px" />
                    <div class="seg-view">
                      <button type="button" id="btnViewList" class="on" onclick="setBoardView('list')">☰ Danh sách</button>
                      <button type="button" id="btnViewGrid" onclick="setBoardView('grid')">☷ Lưới Grid</button>
                    </div>
                    <button type="button" class="primary" onclick="toggleManualForm()">+ Thêm ván thủ công</button>
                  </div>
                </div>
                <div id="rackChipBar" class="chip-bar"></div>
                <div id="manualBoardForm" class="manual-box" style="display:none">
                  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
                    <b style="font-size:12.5px">Thêm tấm ván mới chủ động vào Kho Cloud</b>
                    <button type="button" onclick="toggleManualForm(false)">Đóng</button>
                  </div>
                  <div class="manual-grid">
                    <div class="field"><label>Rộng (mm)</label><input id="mbW" type="number" value="1220" min="50" /></div>
                    <div class="field"><label>Dài (mm)</label><input id="mbH" type="number" value="2440" min="50" /></div>
                    <div class="field"><label>Vật liệu</label><input id="mbMat" value="MDF" /></div>
                    <div class="field"><label>Độ dày (mm)</label><input id="mbThick" type="number" value="18" min="1" oninput="onManualThickChange(this.value)" /></div>
                    <div class="field"><label>Màu / Bề mặt</label><input id="mbColor" placeholder="VD: Trắng, 388 EV" /></div>
                    <div class="field"><label>Mã ván (tùy chọn)</label><input id="mbCode" placeholder="Tự sinh nếu để trống" /></div>
                    <div class="field">
                      <label>Vị trí kệ A·B·C</label>
                      <div style="display:flex;gap:4px">
                        <input id="mbLoc" value="A1" placeholder="A-4b" />
                        <button type="button" onclick="openManualRackPicker()" style="flex-shrink:0">12 ô</button>
                      </div>
                    </div>
                    <div class="field"><label>Ghi chú</label><input id="mbDesc" placeholder="Ghi chú nguồn ván..." /></div>
                  </div>
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
                    <div style="display:flex;align-items:center;gap:8px">
                      <input id="mbPhotoInput" type="file" accept="image/*" style="display:none" onchange="onManualPhotoPicked(this)" />
                      <button type="button" onclick="document.getElementById('mbPhotoInput').click()">📷 Thêm ảnh thực tế</button>
                      <img id="mbPhotoPreview" class="tbl-thumb" style="display:none" alt="Ảnh ván" />
                      <button type="button" id="mbPhotoClear" style="display:none" onclick="clearManualPhoto()">Gỡ ảnh</button>
                    </div>
                    <button type="button" class="ok" id="btnManualCreate" onclick="submitManualBoard()">Lưu vào Kho Cloud + Tạo QR</button>
                  </div>
                </div>
                <div id="boardCloudListWrap" class="tbl-wrap">
                  <table>
                    <thead><tr><th>Ảnh</th><th>Mã ván</th><th>Kho</th><th>Chất liệu · Màu</th><th>W × H (mm)</th><th>QR</th><th style="text-align:right">Thao tác</th></tr></thead>
                    <tbody id="boardListBody"></tbody>
                  </table>
                </div>
                <div id="boardCloudGridWrap" class="board-grid" style="display:none"></div>
              </div>
            </div>
          </div>

          <input id="cardPhotoInput" type="file" accept="image/*" style="display:none" onchange="onCardPhotoPicked(this)" />
          <div id="rackModal" class="rack-backdrop" onclick="if(event.target===this) closeRackPicker()">
            <div class="rack-dialog">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
                <div>
                  <b id="rackModalTitle" style="font-size:14px">Chọn vị trí Kho Ván (Kệ A · B · C × 12 ô)</b>
                  <div id="rackModalSub" style="font-size:11.5px;color:#475569;margin-top:2px"></div>
                </div>
                <button type="button" onclick="closeRackPicker()">Đóng</button>
              </div>
              <button type="button" id="rackSuggestBtn" class="rack-suggest" onclick="pickSuggestedRack()"></button>
              <div id="rackTabsBox" class="rack-tabs"></div>
              <div id="rackGridBox" class="rack-grid"></div>
              <div style="display:flex;gap:8px;margin-top:10px;padding-top:10px;border-top:1px solid #e2e8f0">
                <input id="rackManualInput" placeholder="Hoặc nhập tay: A-4b, B12, Kệ ngoài..." onkeydown="if(event.key==='Enter') confirmManualRackInput()" />
                <button type="button" class="primary" style="flex-shrink:0" onclick="confirmManualRackInput()">Xác nhận</button>
              </div>
            </div>
          </div>

          <div id="printArea"></div>

          <script>
            const BOOT = #{json_bootstrap};
            const PRESET_LOCS = [
              ...Array.from({ length: 12 }, (_, i) => 'A' + (i + 1)),
              ...Array.from({ length: 12 }, (_, i) => 'B' + (i + 1)),
              ...Array.from({ length: 12 }, (_, i) => 'C' + (i + 1)),
              'KHO-CHINH', 'KHO-DU'
            ];
            const RACK_LETTERS = ['A', 'B', 'C'];
            let connected = !!(BOOT.auth && BOOT.auth.connected);
            let activeTab = BOOT.tab === 'board' ? 'board' : 'plan';
            let bridge = { queue: [], plans: [], boards: [] };
            let batchLoc = 'A1';
            let editingLocIdx = -1;
            let rackFilter = 'all';
            let boardViewMode = 'list';
            let manualPhotoDataUrl = '';
            let cardPhotoTarget = null;
            let rackModalCtx = { rack: 'A', value: 'A1', thickness: 18, excludeId: '', onSelect: null };
            let selBoards = (BOOT.selected_boards || []).map(b => ({ ...b, location: b.location || batchLoc, enabled: true }));
            let detectedPlan = BOOT.detected_plan || null;
            let activeQr = null;
            let busyActionId = '';
            let lastFocusCheckAt = 0;

            function parseRackSlot(raw) {
              const s = String(raw || '').trim();
              if (!s) return { canonical: '', base: '', display: '', rack: '', num: 0, sub: '', isStd: false };
              const m = s.match(/^\s*([A-Ca-c])\s*[-–—.\s_]*0?(\d{1,2})\s*[-–—.\s_]*([AaBb])?\s*$/);
              if (m) {
                const rack = m[1].toUpperCase();
                const num = parseInt(m[2], 10);
                const sub = m[3] ? m[3].toLowerCase() : '';
                if (num >= 1 && num <= 12) {
                  const base = rack + num;
                  const canonical = sub ? (base + sub) : base;
                  const display = sub ? (rack + '-' + num + sub) : (rack + '-' + num);
                  return { canonical, base, display, rack, num, sub, isStd: true };
                }
              }
              return { canonical: s, base: '', display: s, rack: '', num: 0, sub: '', isStd: false };
            }

            function formatRackDisplay(raw) {
              return parseRackSlot(raw).display || 'Chưa xếp kệ';
            }

            function analyzeRackOccupancy(items, excludeId) {
              const slots = {};
              RACK_LETTERS.forEach(rack => {
                for (let n = 1; n <= 12; n++) {
                  const base = rack + n;
                  slots[base] = { base, rack, num: n, occupants: [], subA: null, subB: null, thickCount: 0, thinCount: 0, status: 'empty', freeSubs: ['a', 'b'] };
                }
              });
              (items || []).forEach(b => {
                if (!b) return;
                const st = String(b.market_status || 'available').toLowerCase();
                if (st === 'used' || st === 'sold') return;
                const bid = String(b.doc_id || b.item_id || b.qr_id || '');
                if (excludeId && (bid === String(excludeId) || String(b.qr_id || '') === String(excludeId))) return;
                const p = parseRackSlot(b.location);
                if (!p.isStd || !slots[p.base]) return;
                const slot = slots[p.base];
                const thick = Number(b.thickness || 18) || 18;
                const isThin = thick > 0 && thick <= 12;
                const occ = { code: b.code || b.title || b.material || 'Tấm', thickness: thick, isThin };
                slot.occupants.push(occ);
                if (isThin) {
                  slot.thinCount += 1;
                  if (p.sub === 'b' && !slot.subB) slot.subB = occ;
                  else if (!slot.subA) slot.subA = occ;
                  else if (!slot.subB) slot.subB = occ;
                } else {
                  slot.thickCount += 1;
                }
              });
              Object.keys(slots).forEach(k => {
                const s = slots[k];
                const freeSubs = [];
                if (s.thickCount === 0) {
                  if (!s.subA) freeSubs.push('a');
                  if (!s.subB) freeSubs.push('b');
                }
                s.freeSubs = freeSubs;
                if (s.thickCount === 0 && s.thinCount === 0) s.status = 'empty';
                else if (s.thickCount === 0 && s.thinCount === 1 && freeSubs.length > 0) s.status = 'half';
                else s.status = 'full';
              });
              return slots;
            }

            function evalRackSlot(slot, thickness) {
              const thin = Number(thickness || 18) <= 12;
              if (!slot) return { state: 'full', canPlace: false, suggested: '', reason: 'Đầy' };
              if (slot.status === 'empty') {
                return { state: 'empty', canPlace: true, suggested: thin ? (slot.base + 'a') : slot.base, reason: thin ? 'Trống (a·b)' : 'Trống' };
              }
              if (slot.status === 'half') {
                if (thin && slot.freeSubs.length) {
                  const sub = slot.freeSubs[0];
                  return { state: 'half', canPlace: true, suggested: slot.base + sub, reason: 'Còn ô ' + slot.rack + '-' + slot.num + sub };
                }
                return { state: 'incompat', canPlace: false, suggested: '', reason: 'Đang giữ 9mm' };
              }
              return { state: 'full', canPlace: false, suggested: '', reason: 'Đầy' };
            }

            function suggestNextRack(items, thickness, preferredRack, excludeId) {
              const slots = analyzeRackOccupancy(items, excludeId);
              const thin = Number(thickness || 18) <= 12;
              const pref = RACK_LETTERS.includes(String(preferredRack || '').toUpperCase()) ? String(preferredRack).toUpperCase() : '';
              const order = pref ? [pref, ...RACK_LETTERS.filter(r => r !== pref)] : RACK_LETTERS;
              if (thin) {
                for (const r of order) {
                  for (let n = 1; n <= 12; n++) {
                    const ev = evalRackSlot(slots[r + n], thickness);
                    if (ev.state === 'half' && ev.canPlace) return { canonical: ev.suggested, display: formatRackDisplay(ev.suggested), rack: r, base: r + n, reason: ev.reason, overflow: false };
                  }
                }
              }
              for (const r of order) {
                for (let n = 1; n <= 12; n++) {
                  const ev = evalRackSlot(slots[r + n], thickness);
                  if (ev.state === 'empty' && ev.canPlace) return { canonical: ev.suggested, display: formatRackDisplay(ev.suggested), rack: r, base: r + n, reason: ev.reason, overflow: false };
                }
              }
              const fb = (pref || 'A') + (thin ? '1a' : '1');
              return { canonical: fb, display: formatRackDisplay(fb), rack: pref || 'A', base: (pref || 'A') + '1', reason: 'Kho A-B-C đã kín 36 ô', overflow: true };
            }

            function compressImageFile(file, done) {
              const reader = new FileReader();
              reader.onload = function(ev) {
                const img = new Image();
                img.onload = function() {
                  const maxEdge = 360;
                  const scale = Math.min(1, maxEdge / Math.max(img.width || 1, img.height || 1));
                  const cw = Math.max(1, Math.round(img.width * scale));
                  const ch = Math.max(1, Math.round(img.height * scale));
                  const canvas = document.createElement('canvas');
                  canvas.width = cw;
                  canvas.height = ch;
                  const c2d = canvas.getContext('2d');
                  c2d.fillStyle = '#ffffff';
                  c2d.fillRect(0, 0, cw, ch);
                  c2d.drawImage(img, 0, 0, cw, ch);
                  done(canvas.toDataURL('image/jpeg', 0.72));
                };
                img.src = ev.target.result;
              };
              reader.readAsDataURL(file);
            }

            const identEl = document.getElementById('ident');
            const secretEl = document.getElementById('secret');
            const apiBaseEl = document.getElementById('apiBase');
            const msgEl = document.getElementById('statusMsg');

            function escHtml(v) {
              return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
            }

            function getLocationOptions() {
              const set = new Set(PRESET_LOCS);
              if (batchLoc) set.add(batchLoc);
              (selBoards || []).forEach(b => { if (b && b.location) set.add(String(b.location).trim()); });
              (bridge.boards || []).forEach(b => { if (b && b.location) set.add(String(b.location).trim()); });
              return Array.from(set).filter(Boolean);
            }

            function renderBatchLocSelect() {
              const sel = document.getElementById('batchLocSel');
              if (!sel) return;
              const opts = getLocationOptions();
              sel.innerHTML = opts.map(loc => `<option value="${escHtml(loc)}" ${loc === batchLoc ? 'selected' : ''}>${escHtml(loc)}</option>`).join('')
                + '<option value="__custom__">+ Nhập kho...</option>';
              sel.value = opts.includes(batchLoc) ? batchLoc : 'A1';
            }

            function onBatchLocChange(val) {
              const customInp = document.getElementById('batchLocCustom');
              if (val === '__custom__') {
                customInp.style.display = 'inline-block';
                customInp.value = '';
                customInp.focus();
                return;
              }
              customInp.style.display = 'none';
              batchLoc = String(val || 'A1').trim() || 'A1';
              selBoards.forEach(b => { b.location = batchLoc; });
              editingLocIdx = -1;
              renderSelBoards();
            }

            function applyBatchCustomLoc() {
              const customInp = document.getElementById('batchLocCustom');
              const v = (customInp.value || '').trim().toUpperCase();
              customInp.style.display = 'none';
              if (v) {
                batchLoc = v;
                selBoards.forEach(b => { b.location = v; });
              }
              renderBatchLocSelect();
              renderSelBoards();
            }

            function onRowLocChange(idx, val) {
              if (val === '__custom__') {
                editingLocIdx = idx;
                renderSelBoards();
                setTimeout(() => {
                  const inp = document.getElementById('rowLocInp_' + idx);
                  if (inp) { inp.focus(); inp.select(); }
                }, 10);
                return;
              }
              editingLocIdx = -1;
              if (selBoards[idx]) selBoards[idx].location = String(val || 'A1').trim() || 'A1';
            }

            function finishRowCustomLoc(idx, val) {
              editingLocIdx = -1;
              const v = String(val || '').trim().toUpperCase();
              if (selBoards[idx] && v) selBoards[idx].location = v;
              renderBatchLocSelect();
              renderSelBoards();
            }

            function setActionBusy(actionId, busy) {
              busyActionId = busy ? actionId : '';
              const map = {
                loadBridge: [['btnLoadBridge', 'Đang tải Cloud…', 'Làm mới Cloud'], ['btnLoginBridge', 'Đang kết nối…', 'Kết nối']],
                pushPlan: [['btnPushPlan', 'Đang đẩy Mặt bằng…', 'Đẩy Mặt bằng lên Web']],
                pushBoards: [['btnPushBoards', 'Đang đẩy & tạo Tem QR…', 'Đẩy vào Kho & Tạo Tem QR']],
                createManualBoard: [['btnManualCreate', 'Đang lưu & tạo QR…', 'Lưu vào Kho Cloud + Tạo QR']],
              };
              const list = map[actionId] || [];
              list.forEach(([id, busyTxt, idleTxt]) => {
                const el = document.getElementById(id);
                if (!el) return;
                el.disabled = !!busy;
                el.classList.toggle('is-busy', !!busy);
                el.textContent = busy ? busyTxt : idleTxt;
              });
            }

            function showMsg(text, kind) {
              msgEl.textContent = text || '';
              msgEl.className = 'msg ' + (kind || 'success');
            }
            function clearMsg() { msgEl.className = 'msg'; msgEl.textContent = ''; }

            function syncAuthUI() {
              if (BOOT.auth && BOOT.auth.api_base) apiBaseEl.value = BOOT.auth.api_base;
              if (BOOT.auth && BOOT.auth.identity) identEl.value = BOOT.auth.identity;
              if (connected) {
                document.getElementById('authName').textContent = (BOOT.auth && BOOT.auth.name) || identEl.value || 'MKG';
                document.getElementById('authHost').textContent = apiBaseEl.value || 'https://do.mkg.vn';
                document.getElementById('authConnected').style.display = 'flex';
                document.getElementById('authForm').style.display = 'none';
              } else {
                document.getElementById('authConnected').style.display = 'none';
                document.getElementById('authForm').style.display = 'grid';
              }
            }

            function switchAccount() {
              connected = false;
              secretEl.value = '';
              sketchup.logoutMkg();
              syncAuthUI();
            }

            function setTab(t) {
              activeTab = t;
              document.getElementById('tabPlanBtn').className = 'tab ' + (t === 'plan' ? 'on' : '');
              document.getElementById('tabBoardBtn').className = 'tab ' + (t === 'board' ? 'on' : '');
              document.getElementById('panePlan').style.display = t === 'plan' ? 'block' : 'none';
              document.getElementById('paneBoard').style.display = t === 'board' ? 'block' : 'none';
            }

            function loadBridge() {
              clearMsg();
              setActionBusy('loadBridge', true);
              sketchup.loadBridge(JSON.stringify({
                api_base: apiBaseEl.value.trim(),
                identity: connected ? '' : identEl.value.trim(),
                secret: connected ? '' : secretEl.value.trim(),
              }));
            }

            function renderDetectedPlan() {
              const b = document.getElementById('detectedPlanBadge');
              const inp = document.getElementById('pushPlanName');
              if (detectedPlan && detectedPlan.item_id) {
                b.textContent = 'Đang liên kết Web: ' + (detectedPlan.name || detectedPlan.item_id);
                b.className = 'badge';
                if (!inp.value) inp.value = detectedPlan.name || '';
              } else {
                b.textContent = 'Đẩy thành mặt bằng mới';
                b.className = 'badge warn';
              }
            }

            function toggleAllBoards(v) {
              selBoards.forEach(b => { b.enabled = !!v; });
              renderSelBoards();
            }

            function renderSelBoards() {
              renderBatchLocSelect();
              const tbody = document.getElementById('selBoardsBody');
              if (!selBoards.length) {
                tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:#64748b">Chưa chọn tấm ván nào trong SketchUp — chọn Group/Component/Face rồi bấm Quét lại lựa chọn</td></tr>';
                return;
              }
              const locOpts = getLocationOptions();
              tbody.innerHTML = selBoards.map((b, i) => {
                const curLoc = String(b.location || batchLoc || 'A1').trim() || 'A1';
                const locCell = editingLocIdx === i
                  ? `<input id="rowLocInp_${i}" type="text" value="${escHtml(curLoc)}" style="width:76px" onblur="finishRowCustomLoc(${i}, this.value)" onkeydown="if(event.key==='Enter') finishRowCustomLoc(${i}, this.value)" />`
                  : `<div style="display:flex;gap:3px;align-items:center"><select style="width:70px" onchange="onRowLocChange(${i}, this.value)">${locOpts.map(loc => `<option value="${escHtml(loc)}" ${loc===curLoc?'selected':''}>${escHtml(loc)}</option>`).join('')}<option value="__custom__">+ Nhập...</option></select><button type="button" style="padding:3px 5px;font-size:10.5px" onclick="openSelRowRackPicker(${i})" title="Bảng 12 ô A/B/C">12ô</button></div>`;
                return `
                  <tr>
                    <td><input type="checkbox" ${b.enabled ? 'checked' : ''} onchange="selBoards[${i}].enabled=this.checked" /></td>
                    <td>
                      <input type="text" value="${escHtml(b.code || b.label || '')}" oninput="selBoards[${i}].code=this.value" />
                      ${b.qr_id ? `<div style="font-size:10.5px;color:#059669;font-weight:700">● Giữ nguyên QR ${escHtml(b.qr_id)}</div>` : ''}
                    </td>
                    <td style="width:88px">${locCell}</td>
                    <td style="width:88px">
                      <select onchange="selBoards[${i}].material=this.value">
                        ${['MDF','HDF','Plywood','Acrylic','Compact','Khác'].map(m => `<option value="${m}" ${b.material===m?'selected':''}>${m}</option>`).join('')}
                      </select>
                    </td>
                    <td style="width:76px;min-width:76px"><input type="number" style="width:70px;text-align:center;padding:5px 4px" value="${b.thickness || 18}" oninput="selBoards[${i}].thickness=Number(this.value)||18" /></td>
                    <td style="width:92px"><input type="text" value="${escHtml(b.color || '')}" oninput="selBoards[${i}].color=this.value" /></td>
                    <td style="white-space:nowrap">${b.width_mm}×${b.height_mm}</td>
                  </tr>
                `;
              }).join('');
            }

            function renderBridge() {
              const pQ = (bridge.queue || []).filter(x => x.target_type === 'plan');
              const bQ = (bridge.queue || []).filter(x => x.target_type === 'board');

              const pQCard = document.getElementById('planQueueCard');
              pQCard.style.display = pQ.length ? 'block' : 'none';
              document.getElementById('planQueueBody').innerHTML = pQ.map(q => `
                <tr>
                  <td><b>${escHtml(q.title)}</b> <span style="color:#64748b">(${escHtml(q.owner_name)})</span></td>
                  <td class="row-actions"><button type="button" class="primary" onclick="doPullPlan('${escHtml(q.item_id)}','${escHtml(q.id)}', this)">Nhận &amp; Dựng 3D Ngay</button></td>
                </tr>
              `).join('');

              const pq = (document.getElementById('planSearch').value || '').trim().toLowerCase();
              const plans = (bridge.plans || []).filter(p => !pq || (p.name + ' ' + p.project_name).toLowerCase().includes(pq));
              document.getElementById('planListBody').innerHTML = plans.length ? plans.map(p => `
                <tr>
                  <td><b>${escHtml(p.name)}</b></td>
                  <td>${escHtml(p.project_name)}</td>
                  <td>${p.walls} tường · ${p.rooms} phòng · ${p.furniture} đồ</td>
                  <td class="row-actions"><button type="button" class="primary" onclick="doPullPlan('${escHtml(p.item_id)}','', this)">Kéo 3D vào SketchUp</button></td>
                </tr>
              `).join('') : '<tr><td colspan="4" style="text-align:center;color:#64748b">Chưa có mặt bằng nào trên Cloud</td></tr>';

              const bQCard = document.getElementById('boardQueueCard');
              const tabBoardBtn = document.getElementById('tabBoardBtn');
              if (tabBoardBtn) tabBoardBtn.textContent = bQ.length ? `Kho Ván & Tem QR (${bQ.length} chờ)` : 'Kho Ván & Tem QR';
              const btnPullAll = document.getElementById('btnPullAllBoardQ');
              if (btnPullAll) {
                btnPullAll.disabled = false;
                btnPullAll.classList.remove('is-busy');
                btnPullAll.textContent = `⬇ Tải tất cả (${bQ.length})`;
                btnPullAll.style.display = bQ.length > 1 ? 'inline-block' : 'none';
              }
              bQCard.style.display = bQ.length ? 'block' : 'none';
              document.getElementById('boardQueueBody').innerHTML = bQ.map(q => `
                <tr>
                  <td><b>${escHtml(q.title)}</b> <span style="color:#64748b">(${escHtml(q.owner_name)})</span></td>
                  <td class="row-actions"><button type="button" class="ok" onclick="doPullBoard('${escHtml(q.item_id)}','${escHtml(q.id)}', this)">Đặt Tấm Ván vào SketchUp</button></td>
                </tr>
              `).join('');

              const boards = getFilteredCloudBoards();
              renderRackChips();

              const listWrap = document.getElementById('boardCloudListWrap');
              const gridWrap = document.getElementById('boardCloudGridWrap');
              if (listWrap) listWrap.style.display = boardViewMode === 'list' ? 'block' : 'none';
              if (gridWrap) gridWrap.style.display = boardViewMode === 'grid' ? 'grid' : 'none';

              document.getElementById('boardListBody').innerHTML = boards.length ? boards.map((b, idx) => `
                <tr>
                  <td>${renderBoardThumbHtml(b, 'tbl-thumb')}</td>
                  <td><b>${escHtml(b.code)}</b>${b.has_skp ? ' <span class="badge" style="padding:1px 5px;font-size:10px">.SKP</span>' : ''}${b.description ? `<div style="font-size:10.5px;color:#92400e;margin-top:2px">${escHtml(b.description)}</div>` : ''}</td>
                  <td><button type="button" class="loc-pill" onclick="openCloudRackByIndex(${idx})" title="Chạm đổi ô kệ A·B·C">${escHtml(formatRackDisplay(b.location || 'A1'))}</button></td>
                  <td>${escHtml(b.material)} ${b.thickness}mm ${escHtml(b.color || '')}</td>
                  <td>${b.width_mm}×${b.height_mm}</td>
                  <td>${escHtml(b.qr_id || '-')}</td>
                  <td class="row-actions">
                    <button type="button" onclick="pickCloudPhotoByIndex(${idx})" title="Thêm / đổi ảnh thực tế">📷 Ảnh</button>
                    ${b.qr_id ? `<button type="button" onclick="showQrFromIndex(${idx})">Tem QR</button>` : ''}
                    <button type="button" class="primary" onclick="doPullBoard('${escHtml(b.item_id)}','', this)">Kéo SKP</button>
                    <button type="button" class="danger" onclick="deleteCloudBoardByIndex(${idx})" title="Xóa khỏi Kho Cloud">Xóa</button>
                  </td>
                </tr>
              `).join('') : '<tr><td colspan="7" style="text-align:center;color:#64748b">Kho ván Cloud trống</td></tr>';

              if (gridWrap) {
                gridWrap.innerHTML = boards.length ? boards.map((b, idx) => `
                  <div class="board-card">
                    <div class="board-card-thumb">
                      ${renderBoardThumbHtml(b, '')}
                    </div>
                    <div class="board-card-body">
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
                        <div class="board-card-title">${escHtml(b.code)}</div>
                        <button type="button" class="loc-pill" onclick="openCloudRackByIndex(${idx})">${escHtml(formatRackDisplay(b.location || 'A1'))}</button>
                      </div>
                      <div class="board-card-meta">${escHtml(b.material)} ${b.thickness}mm · ${escHtml(b.color || 'chưa màu')}</div>
                      <div class="board-card-meta">${b.width_mm}×${b.height_mm} mm (${b.area_m2 || 0} m²)</div>
                      ${b.description ? `<div class="board-card-meta" style="color:#92400e">${escHtml(b.description)}</div>` : ''}
                      <div class="board-card-actions">
                        <button type="button" onclick="pickCloudPhotoByIndex(${idx})">📷 Ảnh</button>
                        ${b.qr_id ? `<button type="button" onclick="showQrFromIndex(${idx})">QR</button>` : ''}
                        <button type="button" class="primary" onclick="doPullBoard('${escHtml(b.item_id)}','', this)">Kéo SKP</button>
                        <button type="button" class="danger" onclick="deleteCloudBoardByIndex(${idx})">Xóa</button>
                      </div>
                    </div>
                  </div>
                `).join('') : '<div style="grid-column:1/-1;text-align:center;color:#64748b;padding:18px">Kho ván Cloud trống</div>';
              }
            }

            function renderBoardThumbHtml(b, imgCls) {
              if (b && b.photo_data_url) {
                return `<img class="${imgCls}" src="${escHtml(b.photo_data_url)}" alt="${escHtml(b.code)}" />`;
              }
              const pts = Array.isArray(b?.outline) && b.outline.length >= 3 ? b.outline : [{x:0,y:0},{x:b?.width_mm||1220,y:0},{x:b?.width_mm||1220,y:b?.height_mm||2440},{x:0,y:b?.height_mm||2440}];
              const xs = pts.map(p => Number(p.x)||0), ys = pts.map(p => Number(p.y)||0);
              const minX = Math.min(...xs), minY = Math.min(...ys);
              const w = Math.max(10, Math.max(...xs) - minX), h = Math.max(10, Math.max(...ys) - minY);
              const pad = Math.max(w, h) * 0.1;
              const pStr = pts.map(p => (Number(p.x)||0) + ',' + (Number(p.y)||0)).join(' ');
              const cls = imgCls ? ` class="${imgCls}"` : ' style="width:100%;height:100%"';
              return `<svg${cls} viewBox="${minX-pad} ${minY-pad} ${w+pad*2} ${h+pad*2}"><polygon points="${pStr}" fill="#dbeafe" stroke="#1d4ed8" stroke-width="${Math.max(w,h)*0.02}"/></svg>`;
            }

            function getFilteredCloudBoards() {
              const bq = (document.getElementById('boardSearch').value || '').trim().toLowerCase().replace(/[-–—._\s]+/g, '');
              return (bridge.boards || []).filter(b => {
                if (rackFilter !== 'all') {
                  const p = parseRackSlot(b.location);
                  if (p.rack !== rackFilter) return false;
                }
                if (!bq) return true;
                const hay = `${b.code} ${b.description || ''} ${b.location} ${parseRackSlot(b.location).canonical} ${b.material} ${b.color} ${b.width_mm}x${b.height_mm}`.toLowerCase().replace(/[-–—._\s]+/g, '');
                return hay.includes(bq);
              });
            }

            function setRackFilter(rf) {
              rackFilter = rf;
              renderBridge();
            }

            function setBoardView(mode) {
              boardViewMode = mode === 'grid' ? 'grid' : 'list';
              document.getElementById('btnViewList').className = boardViewMode === 'list' ? 'on' : '';
              document.getElementById('btnViewGrid').className = boardViewMode === 'grid' ? 'on' : '';
              renderBridge();
            }

            function renderRackChips() {
              const bar = document.getElementById('rackChipBar');
              if (!bar) return;
              const slots = analyzeRackOccupancy(bridge.boards || [], '');
              const stats = { A: { e: 0, h: 0 }, B: { e: 0, h: 0 }, C: { e: 0, h: 0 } };
              Object.values(slots).forEach(s => {
                if (s.status === 'empty') stats[s.rack].e += 1;
                else if (s.status === 'half') stats[s.rack].h += 1;
              });
              const total = (bridge.boards || []).length;
              bar.innerHTML = [
                `<button type="button" class="chip-btn ${rackFilter==='all'?'on':''}" onclick="setRackFilter('all')">Tất cả (${total})</button>`,
                ...RACK_LETTERS.map(r => `<button type="button" class="chip-btn ${rackFilter===r?'on':''}" onclick="setRackFilter('${r}')">Kệ ${r} (${stats[r].e} trống${stats[r].h ? ' +' + stats[r].h + '½' : ''})</button>`),
              ].join('');
            }

            function openRackPicker(cfg) {
              rackModalCtx = {
                rack: (parseRackSlot(cfg.value).rack || suggestNextRack(bridge.boards || [], cfg.thickness || 18, '', cfg.excludeId).rack || 'A'),
                value: String(cfg.value || 'A1'),
                thickness: Number(cfg.thickness || 18) || 18,
                excludeId: cfg.excludeId || '',
                title: cfg.title || 'Chọn vị trí Kho Ván (Kệ A · B · C × 12 ô)',
                onSelect: cfg.onSelect,
              };
              document.getElementById('rackModalTitle').textContent = rackModalCtx.title;
              const thin = rackModalCtx.thickness <= 12;
              document.getElementById('rackModalSub').textContent = `Độ dày ${rackModalCtx.thickness}mm (${thin ? 'tấm mỏng — xếp 2 tấm/ô: a & b' : 'tấm dày — 1 tấm/ô'})`;
              document.getElementById('rackManualInput').value = rackModalCtx.value || '';
              renderRackModal();
              document.getElementById('rackModal').classList.add('open');
            }

            function closeRackPicker() {
              document.getElementById('rackModal').classList.remove('open');
            }

            function selectRackModalValue(val) {
              const p = parseRackSlot(val);
              const clean = p.isStd ? p.canonical : String(val || '').trim();
              if (!clean) return;
              closeRackPicker();
              if (rackModalCtx.onSelect) rackModalCtx.onSelect(clean);
            }

            function pickSuggestedRack() {
              const sug = suggestNextRack(bridge.boards || [], rackModalCtx.thickness, '', rackModalCtx.excludeId);
              selectRackModalValue(sug.canonical);
            }

            function confirmManualRackInput() {
              const v = document.getElementById('rackManualInput').value;
              selectRackModalValue(v);
            }

            function setRackModalTab(r) {
              rackModalCtx.rack = r;
              renderRackModal();
            }

            function renderRackModal() {
              const slots = analyzeRackOccupancy(bridge.boards || [], rackModalCtx.excludeId);
              const sug = suggestNextRack(bridge.boards || [], rackModalCtx.thickness, '', rackModalCtx.excludeId);
              const thin = rackModalCtx.thickness <= 12;
              const sugBtn = document.getElementById('rackSuggestBtn');
              sugBtn.innerHTML = `<span>✨ <b>${sug.overflow ? 'Kho đã kín 36 ô' : 'Tự chọn ô trống: ' + sug.display}</b> — ${escHtml(sug.reason)}</span><span class="badge">${escHtml(sug.canonical)}</span>`;

              document.getElementById('rackTabsBox').innerHTML = RACK_LETTERS.map(r => {
                let empty = 0, half = 0;
                for (let n = 1; n <= 12; n++) {
                  const st = slots[r + n].status;
                  if (st === 'empty') empty++;
                  else if (st === 'half') half++;
                }
                const avail = empty + (thin ? half : 0);
                return `<button type="button" class="rack-tab ${rackModalCtx.rack===r?'on':''}" onclick="setRackModalTab('${r}')">Kệ ${r} <small>(${avail}/12 trống)</small></button>`;
              }).join('');

              const curP = parseRackSlot(rackModalCtx.value);
              let html = '';
              for (let n = 1; n <= 12; n++) {
                const base = rackModalCtx.rack + n;
                const s = slots[base];
                const ev = evalRackSlot(s, rackModalCtx.thickness);
                const sel = curP.isStd && curP.base === base;
                const subRow = thin && (s.status === 'empty' || s.status === 'half')
                  ? `<div class="rack-sub-row">${['a','b'].map(sub => {
                      const occ = sub === 'a' ? s.subA : s.subB;
                      return `<button type="button" class="rack-sub-btn ${occ?'used':''}" ${occ?'disabled':''} onclick="selectRackModalValue('${base}${sub}')">${occ ? (sub + ': ' + occ.thickness + 'mm') : ('+ ' + n + sub)}</button>`;
                    }).join('')}</div>`
                  : (s.occupants.length ? `<div style="padding:3px 6px;font-size:10px;color:#475569;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(s.occupants.map(o => o.code).join(' / '))}</div>` : '');
                html += `<div class="rack-cell ${ev.state} ${sel?'selected':''}"><button type="button" class="rack-cell-btn" ${ev.canPlace?'':'disabled'} onclick="selectRackModalValue('${ev.suggested}')"><div style="font-weight:800;font-size:12.5px">${rackModalCtx.rack}-${n}</div><div style="font-size:10.5px;color:#475569">${escHtml(ev.reason)}</div></button>${subRow}</div>`;
              }
              document.getElementById('rackGridBox').innerHTML = html;
            }

            function openBatchRackPicker() {
              openRackPicker({
                title: 'Chọn kho mặc định cho danh sách đẩy lên',
                value: batchLoc,
                thickness: (selBoards[0] && selBoards[0].thickness) || 18,
                onSelect: function(next) {
                  batchLoc = next;
                  selBoards.forEach(b => { b.location = next; });
                  renderSelBoards();
                },
              });
            }

            function openSelRowRackPicker(idx) {
              const sb = selBoards[idx];
              if (!sb) return;
              openRackPicker({
                title: 'Chọn vị trí cho ' + (sb.code || sb.label || 'tấm ván'),
                value: sb.location || batchLoc,
                thickness: sb.thickness || 18,
                excludeId: sb.doc_id || sb.qr_id || '',
                onSelect: function(next) {
                  selBoards[idx].location = next;
                  renderSelBoards();
                },
              });
            }

            function autoAssignSelBoards() {
              const working = [...(bridge.boards || [])];
              selBoards.forEach((sb, idx) => {
                if (!sb.enabled) return;
                const sug = suggestNextRack(working, sb.thickness || 18, '', sb.doc_id || sb.qr_id || '');
                sb.location = sug.canonical;
                working.push({ doc_id: '__sel_' + idx, location: sug.canonical, thickness: sb.thickness || 18, market_status: 'available' });
              });
              renderSelBoards();
              showMsg('Đã tự động phân bổ các ô trống (ghép 2 tấm ≤12mm vào a/b)!', 'success');
            }

            function toggleManualForm(force) {
              const box = document.getElementById('manualBoardForm');
              if (!box) return;
              const nextOpen = typeof force === 'boolean' ? force : box.style.display === 'none';
              box.style.display = nextOpen ? 'block' : 'none';
              if (nextOpen) {
                const t = Number(document.getElementById('mbThick').value || 18) || 18;
                const sug = suggestNextRack(bridge.boards || [], t, '', '');
                document.getElementById('mbLoc').value = sug.canonical || 'A1';
              }
            }

            function onManualThickChange(v) {
              const t = Number(v || 18) || 18;
              const sug = suggestNextRack(bridge.boards || [], t, '', '');
              document.getElementById('mbLoc').value = sug.canonical || 'A1';
            }

            function openManualRackPicker() {
              openRackPicker({
                title: 'Chọn vị trí cho tấm ván mới',
                value: document.getElementById('mbLoc').value || 'A1',
                thickness: Number(document.getElementById('mbThick').value || 18) || 18,
                onSelect: function(next) { document.getElementById('mbLoc').value = next; },
              });
            }

            function onManualPhotoPicked(inp) {
              const file = inp.files && inp.files[0];
              inp.value = '';
              if (!file) return;
              compressImageFile(file, function(dataUrl) {
                manualPhotoDataUrl = dataUrl;
                const prev = document.getElementById('mbPhotoPreview');
                prev.src = dataUrl;
                prev.style.display = 'inline-block';
                document.getElementById('mbPhotoClear').style.display = 'inline-block';
              });
            }

            function clearManualPhoto() {
              manualPhotoDataUrl = '';
              document.getElementById('mbPhotoPreview').style.display = 'none';
              document.getElementById('mbPhotoClear').style.display = 'none';
            }

            function submitManualBoard() {
              clearMsg();
              setActionBusy('createManualBoard', true);
              const rawLoc = document.getElementById('mbLoc').value;
              const parsedLoc = parseRackSlot(rawLoc);
              sketchup.createManualBoard(JSON.stringify({
                api_base: apiBaseEl.value.trim(),
                board: {
                  width_mm: Number(document.getElementById('mbW').value || 1220),
                  height_mm: Number(document.getElementById('mbH').value || 2440),
                  material: document.getElementById('mbMat').value.trim() || 'MDF',
                  thickness: Number(document.getElementById('mbThick').value || 18),
                  color: document.getElementById('mbColor').value.trim(),
                  code: document.getElementById('mbCode').value.trim(),
                  location: parsedLoc.isStd ? parsedLoc.canonical : (rawLoc.trim() || 'A1'),
                  description: document.getElementById('mbDesc').value.trim(),
                  photo_data_url: manualPhotoDataUrl,
                },
              }));
            }

            function openCloudRackByIndex(idx) {
              const b = getFilteredCloudBoards()[idx];
              if (!b) return;
              openRackPicker({
                title: 'Đổi vị trí kệ cho ' + (b.code || 'tấm ván'),
                value: b.location || 'A1',
                thickness: b.thickness || 18,
                excludeId: b.doc_id || b.item_id || b.qr_id || '',
                onSelect: function(nextLoc) {
                  clearMsg();
                  sketchup.updateBoardMeta(JSON.stringify({
                    api_base: apiBaseEl.value.trim(),
                    qr_id: b.qr_id || '',
                    doc_id: b.doc_id || b.item_id || '',
                    location: nextLoc,
                  }));
                },
              });
            }

            function pickCloudPhotoByIndex(idx) {
              const b = getFilteredCloudBoards()[idx];
              if (!b) return;
              cardPhotoTarget = b;
              document.getElementById('cardPhotoInput').click();
            }

            function onCardPhotoPicked(inp) {
              const file = inp.files && inp.files[0];
              inp.value = '';
              const target = cardPhotoTarget;
              cardPhotoTarget = null;
              if (!file || !target) return;
              compressImageFile(file, function(dataUrl) {
                clearMsg();
                sketchup.updateBoardMeta(JSON.stringify({
                  api_base: apiBaseEl.value.trim(),
                  qr_id: target.qr_id || '',
                  doc_id: target.doc_id || target.item_id || '',
                  photo_data_url: dataUrl,
                }));
              });
            }

            function deleteCloudBoardByIndex(idx) {
              const b = getFilteredCloudBoards()[idx];
              if (!b) return;
              const targetId = b.qr_id || b.doc_id || b.item_id;
              if (!targetId) return;
              if (!confirm('Xóa "' + (b.code || targetId) + '" (Kho ' + formatRackDisplay(b.location) + ') khỏi Kho Cloud và mã QR?')) return;
              clearMsg();
              sketchup.deleteBoard(JSON.stringify({ api_base: apiBaseEl.value.trim(), id: targetId }));
            }

            function showQrFromIndex(idx) {
              const boards = getFilteredCloudBoards();
              if (boards[idx]) {
                activeQr = boards[idx];
                renderActiveQr();
                if (!activeQr.qr_svg && activeQr.qr_id) {
                  sketchup.fetchBoardQr(activeQr.qr_id);
                }
              }
            }

            function renderActiveQr() {
              const card = document.getElementById('qrPreviewCard');
              if (!activeQr) { card.style.display = 'none'; return; }
              card.style.display = 'block';
              const fmt = document.getElementById('qrFmt').value || '80x50';
              const dimsMap = { '50x30': [50, 30], '80x50': [80, 50], '100x70': [100, 70] };
              const [wMm, hMm] = dimsMap[fmt] || [80, 50];
              document.getElementById('printPageCss').textContent = `@page { size: ${wMm}mm ${hMm}mm; margin: 0; }`;

              const pts = Array.isArray(activeQr.outline) && activeQr.outline.length >= 3
                ? activeQr.outline
                : [{x:0,y:0},{x:activeQr.width_mm||1220,y:0},{x:activeQr.width_mm||1220,y:activeQr.height_mm||2440},{x:0,y:activeQr.height_mm||2440}];
              const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
              const minX = Math.min(...xs), minY = Math.min(...ys);
              const maxX = Math.max(...xs), maxY = Math.max(...ys);
              const pad = Math.max(maxX - minX, maxY - minY) * 0.08;
              const vb = `${minX - pad} ${minY - pad} ${(maxX - minX) + pad*2} ${(maxY - minY) + pad*2}`;
              const poly = pts.map(p => `${p.x},${p.y}`).join(' ');
              const locLabel = escHtml(activeQr.location || 'A1');
              const qrSvgBlock = activeQr.qr_svg
                ? activeQr.qr_svg
                : '<div style="width:90px;height:90px;display:flex;align-items:center;justify-content:center;font-size:10px;color:#64748b;border:1px dashed #cbd5e1">Đang tải QR…</div>';

              const stickerHtml = `
                <div class="sticker" style="width:${wMm === 50 ? 250 : wMm === 100 ? 370 : 310}px;height:${Math.round((wMm === 50 ? 250 : wMm === 100 ? 370 : 310) * hMm / wMm)}px">
                  <div class="sticker-qr">
                    ${qrSvgBlock}
                    <div style="font-family:monospace;font-size:9.5px;font-weight:700;margin-top:2px">${escHtml(activeQr.qr_id)}</div>
                  </div>
                  <div class="sticker-info">
                    <div>
                      <div style="display:flex;justify-content:space-between;gap:4px;align-items:flex-start">
                        <b style="font-size:12px;line-height:1.15;word-break:break-word">${escHtml(activeQr.code)}</b>
                        <span class="sticker-loc-tag">KHO ${locLabel}</span>
                      </div>
                      <div style="font-size:10.5px;color:#334155;font-weight:600;margin-top:2px">${escHtml(activeQr.material)} ${activeQr.thickness}mm ${escHtml(activeQr.color || '')}</div>
                    </div>
                    <div style="display:flex;justify-content:space-between;align-items:flex-end;border-top:1px dashed #94a3b8;padding-top:4px">
                      <div style="font-size:11px;font-weight:800;line-height:1.2">
                        ${activeQr.width_mm}×${activeQr.height_mm} mm
                        <div style="font-size:9.5px;font-weight:600;color:#475569">${activeQr.area_m2} m² · ${activeQr.grain === 'cross' ? 'Vân ngang' : 'Vân dọc'}</div>
                      </div>
                      <svg style="width:36px;height:36px" viewBox="${vb}"><polygon points="${poly}" fill="#e2e8f0" stroke="#0f172a" stroke-width="20" vector-effect="non-scaling-stroke"/></svg>
                    </div>
                  </div>
                </div>`;

              document.getElementById('qrStageBox').innerHTML = stickerHtml
                + `<div style="font-size:12px;color:#334155;line-height:1.5">
                     <div>Vị trí kệ: <b>KHO ${locLabel}</b> (quét QR hiện ngay đường dẫn kho cho nhân viên)</div>
                     ${activeQr.description ? `<div style="font-size:11.5px;font-weight:700;color:#92400e">Miêu tả: ${escHtml(activeQr.description)}</div>` : ''}
                     <div style="font-size:11px;color:#475569">Link QR: <b style="font-family:monospace">${escHtml(activeQr.qr_url)}</b></div>
                   </div>`;
              document.getElementById('printArea').innerHTML = stickerHtml;
            }

            function printQrNow() {
              if (!activeQr) return;
              window.print();
            }

            function doPullPlan(itemId, queueId, btn) {
              clearMsg();
              if (btn) { btn.disabled = true; btn.classList.add('is-busy'); }
              sketchup.pullPlan(JSON.stringify({ api_base: apiBaseEl.value.trim(), item_id: itemId, queue_id: queueId }));
            }

            function doPushPlan() {
              clearMsg();
              setActionBusy('pushPlan', true);
              sketchup.pushPlan(JSON.stringify({ api_base: apiBaseEl.value.trim(), name: document.getElementById('pushPlanName').value.trim() }));
            }

            function doPushBoards() {
              clearMsg();
              setActionBusy('pushBoards', true);
              sketchup.pushBoards(JSON.stringify({
                api_base: apiBaseEl.value.trim(),
                include_skp: document.getElementById('chkIncSkp').checked,
                boards: selBoards,
              }));
            }

            function doPullBoard(itemId, queueId, btn) {
              clearMsg();
              if (btn) { btn.disabled = true; btn.classList.add('is-busy'); }
              sketchup.pullBoard(JSON.stringify({ api_base: apiBaseEl.value.trim(), item_id: itemId, queue_id: queueId }));
            }

            async function doPullAllBoardQueue() {
              const bQ = (bridge.queue || []).filter(x => x.target_type === 'board');
              if (!bQ.length) return;
              clearMsg();
              const btnAll = document.getElementById('btnPullAllBoardQ');
              if (btnAll) { btnAll.disabled = true; btnAll.classList.add('is-busy'); btnAll.textContent = 'Đang tải ' + bQ.length + ' tấm…'; }
              sketchup.pullBoardsBatch(JSON.stringify({
                api_base: apiBaseEl.value.trim(),
                items: bQ.map(q => ({ item_id: q.item_id, queue_id: q.id }))
              }));
            }

            window.__mkgBridgeData = function(res) {
              setActionBusy('loadBridge', false);
              connected = true;
              BOOT.auth = { ...(BOOT.auth || {}), name: res.auth_name, identity: res.auth_identity, api_base: res.api_base };
              bridge = res.bridge || { queue: [], plans: [], boards: [] };
              syncAuthUI();
              renderBatchLocSelect();
              renderBridge();
            };

            window.__mkgBridgeQuietUpdate = function(res) {
              if (!res || !res.bridge) return;
              const prevQ = JSON.stringify((bridge.queue || []).map(q => q.id + ':' + q.status));
              const nextQ = JSON.stringify((res.bridge.queue || []).map(q => q.id + ':' + q.status));
              if (prevQ !== nextQ || (res.bridge.boards || []).length !== (bridge.boards || []).length) {
                bridge = res.bridge;
                renderBridge();
              }
            };

            window.__mkgSelectionUpdated = function(res) {
              editingLocIdx = -1;
              selBoards = (res.selected_boards || []).map(b => ({
                ...b,
                location: b.qr_id && b.location ? b.location : (batchLoc || b.location || 'A1'),
                enabled: true,
              }));
              detectedPlan = res.detected_plan || null;
              renderSelBoards();
              renderDetectedPlan();
            };

            window.__mkgQrSvgLoaded = function(res) {
              if (!res || !res.qr_id || !res.qr_svg) return;
              (bridge.boards || []).forEach(b => {
                if (b.qr_id === res.qr_id) b.qr_svg = res.qr_svg;
              });
              if (activeQr && activeQr.qr_id === res.qr_id) {
                activeQr.qr_svg = res.qr_svg;
                renderActiveQr();
              }
            };

            window.__mkgActionDone = function(res) {
              if (res.action_id) setActionBusy(res.action_id, false);
              document.querySelectorAll('button.is-busy').forEach(b => { b.disabled = false; b.classList.remove('is-busy'); });
              showMsg(res.message || 'Thành công!', 'success');
              if (res.reload) loadBridge();
            };

            window.__mkgBoardsPushed = function(res) {
              setActionBusy('pushBoards', false);
              setActionBusy('createManualBoard', false);
              if (res.manual) {
                toggleManualForm(false);
                clearManualPhoto();
                document.getElementById('mbCode').value = '';
                document.getElementById('mbDesc').value = '';
              }
              const items = res.items || [];
              if (items.length) {
                // Cap nhat ngay trong bo nho thay vi reload lai toan bo Cloud de thao tac tuc thi
                const existing = (bridge.boards || []).filter(b => !items.some(it => it.doc_id === b.doc_id || (it.qr_id && it.qr_id === b.qr_id)));
                bridge.boards = [...items, ...existing];
                if (!res.manual) {
                  let ptr = 0;
                  selBoards = selBoards.map(sb => {
                    if (!sb.enabled) return sb;
                    const saved = items[ptr++];
                    return saved ? {
                      ...sb,
                      doc_id: saved.doc_id || sb.doc_id,
                      qr_id: saved.qr_id || sb.qr_id,
                      code: saved.code || sb.code,
                      location: saved.location || sb.location,
                    } : sb;
                  });
                }
                activeQr = items[0];
                renderSelBoards();
                renderBridge();
                renderActiveQr();
                showMsg(`Đã lưu ${items.length} tấm ván vào Kho ${formatRackDisplay(items[0].location || 'A1')} & tạo Tem QR (${items.map(x => x.code).join(', ')})!`, 'success');
              }
            };

            window.__mkgBoardUpdated = function(res) {
              const b = res && res.board;
              if (!b) return;
              bridge.boards = (bridge.boards || []).map(x =>
                ((b.qr_id && x.qr_id === b.qr_id) || (b.doc_id && x.doc_id === b.doc_id) || (b.item_id && x.item_id === b.item_id))
                  ? { ...x, ...b } : x
              );
              if (activeQr && ((b.qr_id && activeQr.qr_id === b.qr_id) || (b.doc_id && activeQr.doc_id === b.doc_id))) {
                activeQr = { ...activeQr, ...b };
                renderActiveQr();
              }
              renderBridge();
              showMsg(`Đã cập nhật ${b.code || ''} (Kệ ${formatRackDisplay(b.location || 'A1')})`, 'success');
            };

            window.__mkgBoardDeleted = function(res) {
              const id = String((res && res.id) || '');
              const d = (res && res.data) || {};
              bridge.boards = (bridge.boards || []).filter(b =>
                b.qr_id !== id && b.doc_id !== id && b.item_id !== id
                && (!d.deleted_doc_id || (b.doc_id !== d.deleted_doc_id && b.item_id !== d.deleted_doc_id))
                && (!d.deleted_qr_id || b.qr_id !== d.deleted_qr_id)
              );
              if (activeQr && (activeQr.qr_id === id || activeQr.doc_id === id || (d.deleted_doc_id && activeQr.doc_id === d.deleted_doc_id))) {
                activeQr = null;
                renderActiveQr();
              }
              renderBridge();
              showMsg('Đã xóa tấm ván khỏi Kho Cloud & gỡ mã QR', 'success');
            };

            window.__mkgBridgeError = function(res) {
              if (res && res.action_id) setActionBusy(res.action_id, false);
              document.querySelectorAll('button.is-busy').forEach(b => { b.disabled = false; b.classList.remove('is-busy'); });
              const msg = (res && res.message) || 'Có lỗi kết nối';
              showMsg(msg, 'err');
              if (/đăng nhập|hết hạn|tài khoản|PIN/i.test(msg)) {
                connected = false;
                syncAuthUI();
              }
            };

            window.addEventListener('focus', function() {
              const now = Date.now();
              if (busyActionId || now - lastFocusCheckAt < 400) return;
              lastFocusCheckAt = now;
              sketchup.refreshSelection('0');
            });

            syncAuthUI();
            setTab(activeTab);
            renderDetectedPlan();
            renderSelBoards();
            if (connected) loadBridge();
            setInterval(function() {
              if (!connected || busyActionId || document.hidden) return;
              sketchup.pollQueueQuiet(JSON.stringify({ api_base: apiBaseEl.value.trim() }));
            }, 5000);
          </script>
          </body>
          </html>
        HTML
      end
    end
  end
end
