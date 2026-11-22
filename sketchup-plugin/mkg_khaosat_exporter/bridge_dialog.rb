# encoding: UTF-8
# MKG Khảo Sát — Bảng điều khiển Cầu nối Mặt bằng 2 chiều & Kho Ván QR (v1.2.0)
require 'json'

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
        plan_grp = PlanBridge.find_target_plan_group(model)
        detected_plan = plan_grp ? {
          'item_id' => plan_grp.get_attribute(PlanBridge::ATTR_DICT, 'plan_item_id').to_s,
          'project_id' => plan_grp.get_attribute(PlanBridge::ATTR_DICT, 'project_id').to_s,
          'name' => plan_grp.get_attribute(PlanBridge::ATTR_DICT, 'plan_name').to_s
        } : nil

        bootstrap = {
          'version' => defined?(PLUGIN_VERSION) ? PLUGIN_VERSION : '1.2.0',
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

        dlg = UI::HtmlDialog.new(
          dialog_title: "MKG Khảo Sát v#{bootstrap['version']} — Cầu nối Mặt bằng & Kho Ván QR",
          preferences_key: 'com.mkg.khaosat.bridge',
          scrollable: true,
          resizable: true,
          width: 860,
          height: 680,
          min_width: 640,
          min_height: 520
        )
        @bridge_dlg = dlg
        dlg.set_on_closed { @bridge_dlg = nil } if dlg.respond_to?(:set_on_closed)

        emit_js = lambda do |fn_name, obj|
          payload_json = JSON.generate(obj).gsub('</', '<\/')
          dlg.execute_script("window.#{fn_name} && window.#{fn_name}(#{payload_json});")
        end

        dlg.add_action_callback('loadBridge') do |_ctx, json_str|
          begin
            args = JSON.parse(json_str.to_s)
            res = CloudClient.request_authed_json(
              'GET', 'sketchup/bridge', nil,
              api_base_arg: args['api_base'],
              identity: args['identity'],
              secret: args['secret']
            )
            emit_js.call('__mkgBridgeData', {
              'ok' => true,
              'auth_name' => CloudClient.read_pref('auth_name', ''),
              'auth_identity' => CloudClient.read_pref('auth_identity', ''),
              'api_base' => res[:base_url],
              'bridge' => res[:data]
            })
          rescue StandardError => e
            msg = e.message.to_s.encode('UTF-8', invalid: :replace, undef: :replace, replace: '?')
            emit_js.call('__mkgBridgeError', { 'message' => msg })
          end
        end

        dlg.add_action_callback('refreshSelection') do |_ctx|
          m = Sketchup.active_model
          next unless m
          boards = BoardBridge.inspect_selected_boards(m).map { |b| b.reject { |k, _| k == 'entity' } }
          pg = PlanBridge.find_target_plan_group(m)
          det_plan = pg ? {
            'item_id' => pg.get_attribute(PlanBridge::ATTR_DICT, 'plan_item_id').to_s,
            'project_id' => pg.get_attribute(PlanBridge::ATTR_DICT, 'project_id').to_s,
            'name' => pg.get_attribute(PlanBridge::ATTR_DICT, 'plan_name').to_s
          } : nil
          emit_js.call('__mkgSelectionUpdated', { 'selected_boards' => boards, 'detected_plan' => det_plan })
        end

        dlg.add_action_callback('pullPlan') do |_ctx, json_str|
          begin
            args = JSON.parse(json_str.to_s)
            m = Sketchup.active_model
            raise 'Không có model SketchUp nào đang mở.' unless m
            res = CloudClient.request_authed_json(
              'GET', "sketchup/plans/#{URI.encode_www_form_component(args['item_id'].to_s)}", nil,
              api_base_arg: args['api_base']
            )
            info = PlanBridge.build_plan_from_cloud(m, res[:data])
            if args['queue_id'].to_s != ''
              CloudClient.request_authed_json(
                'POST', "sketchup/queue/#{URI.encode_www_form_component(args['queue_id'].to_s)}/ack", {},
                api_base_arg: args['api_base']
              ) rescue nil
            end
            emit_js.call('__mkgActionDone', {
              'ok' => true,
              'reload' => true,
              'message' => "Đã dựng mặt bằng 3D '#{info[:name]}' (#{info[:walls]} tường, #{info[:rooms]} phòng, #{info[:furniture]} đồ nội thất)!"
            })
          rescue StandardError => e
            msg = e.message.to_s.encode('UTF-8', invalid: :replace, undef: :replace, replace: '?')
            emit_js.call('__mkgBridgeError', { 'message' => msg })
          end
        end

        dlg.add_action_callback('pushPlan') do |_ctx, json_str|
          begin
            args = JSON.parse(json_str.to_s)
            m = Sketchup.active_model
            raise 'Không có model SketchUp nào đang mở.' unless m
            body = PlanBridge.extract_plan_to_cloud(m, override_name: args['name'])
            res = CloudClient.request_authed_json(
              'POST', 'sketchup/plans', body,
              api_base_arg: args['api_base']
            )
            pg = PlanBridge.find_target_plan_group(m)
            if pg && res[:data]['item_id']
              pg.set_attribute(PlanBridge::ATTR_DICT, 'plan_item_id', res[:data]['item_id'].to_s)
              pg.set_attribute(PlanBridge::ATTR_DICT, 'project_id', res[:data]['project_id'].to_s)
              pg.set_attribute(PlanBridge::ATTR_DICT, 'plan_name', res[:data]['name'].to_s)
            end
            emit_js.call('__mkgActionDone', {
              'ok' => true,
              'reload' => true,
              'message' => "Đã đẩy mặt bằng '#{res[:data]['name']}' (#{body['plan']['walls'].length} tường) lên do.mkg.vn!"
            })
          rescue StandardError => e
            msg = e.message.to_s.encode('UTF-8', invalid: :replace, undef: :replace, replace: '?')
            emit_js.call('__mkgBridgeError', { 'message' => msg })
          end
        end

        dlg.add_action_callback('pushBoards') do |_ctx, json_str|
          begin
            args = JSON.parse(json_str.to_s)
            m = Sketchup.active_model
            raise 'Không có model SketchUp nào đang mở.' unless m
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
              item = {
                'code' => ui['code'].to_s.strip,
                'material' => (ui['material'] || lb['material']).to_s,
                'thickness' => (ui['thickness'] || lb['thickness']).to_i,
                'color' => (ui['color'] || lb['color']).to_s,
                'location' => (ui['location'] || lb['location'] || 'A1').to_s,
                'grain' => (ui['grain'] || lb['grain'] || 'long').to_s,
                'width_mm' => lb['width_mm'],
                'height_mm' => lb['height_mm'],
                'outline' => lb['outline'],
                'skpBase64' => skp_b64,
                'skpFileName' => "#{(ui['code'].to_s.strip.empty? ? lb['label'] : ui['code'])}.skp"
              }
              item['item_id'] = lb['doc_id'] unless lb['doc_id'].to_s.empty?
              item['qr_id'] = lb['qr_id'] unless lb['qr_id'].to_s.empty?
              payload_items << item
            end
            raise 'Chưa có tấm ván nào được tích chọn.' if payload_items.empty?

            res = CloudClient.request_authed_json(
              'POST', 'sketchup/boards', { 'items' => payload_items },
              api_base_arg: args['api_base']
            )
            saved_items = res[:data]['items'] || []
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
            emit_js.call('__mkgBoardsPushed', { 'ok' => true, 'items' => saved_items })
          rescue StandardError => e
            msg = e.message.to_s.encode('UTF-8', invalid: :replace, undef: :replace, replace: '?')
            emit_js.call('__mkgBridgeError', { 'message' => msg })
          end
        end

        dlg.add_action_callback('pullBoard') do |_ctx, json_str|
          begin
            args = JSON.parse(json_str.to_s)
            m = Sketchup.active_model
            raise 'Không có model SketchUp nào đang mở.' unless m
            res = CloudClient.request_authed_json(
              'GET', "sketchup/boards/#{URI.encode_www_form_component(args['item_id'].to_s)}", nil,
              api_base_arg: args['api_base']
            )
            bdata = res[:data]
            skp_bytes = nil
            if bdata['has_skp'] && bdata['skp_download_path'].to_s != ''
              skp_url = "#{res[:base_url]}#{bdata['skp_download_path']}"
              skp_bytes = CloudClient.http_get_binary(skp_url, res[:token]) rescue nil
            end
            BoardBridge.pull_board_into_sketchup(m, bdata, skp_bytes)
            if args['queue_id'].to_s != ''
              CloudClient.request_authed_json(
                'POST', "sketchup/queue/#{URI.encode_www_form_component(args['queue_id'].to_s)}/ack", {},
                api_base_arg: args['api_base']
              ) rescue nil
            end
            emit_js.call('__mkgActionDone', {
              'ok' => true,
              'reload' => true,
              'message' => "Đã đặt tấm ván '#{bdata['code']}' (Kho #{bdata['location']}) vào SketchUp (giữ sẵn QR #{bdata['qr_id']})!"
            })
          rescue StandardError => e
            msg = e.message.to_s.encode('UTF-8', invalid: :replace, undef: :replace, replace: '?')
            emit_js.call('__mkgBridgeError', { 'message' => msg })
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
            .tbl-wrap { max-height: 210px; overflow: auto; border: 1px solid #e2e8f0; border-radius: 8px; }
            table { width: 100%; border-collapse: collapse; }
            th, td { padding: 6px 8px; border-bottom: 1px solid #f1f5f9; text-align: left; font-size: 12px; }
            th { background: #f1f5f9; font-weight: 700; position: sticky; top: 0; }
            .row-actions { display: flex; gap: 5px; justify-content: flex-end; }
            .sec-title { font-weight: 800; font-size: 13px; margin-bottom: 6px; display: flex; justify-content: space-between; align-items: center; gap: 8px; }
            .qr-stage { background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 10px; padding: 10px; display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
            .sticker { width: 320px; background: #fff; border: 1.5px solid #0f172a; padding: 8px; display: flex; gap: 8px; align-items: stretch; }
            .sticker-qr { width: 92px; flex-shrink: 0; display: flex; flex-direction: column; align-items: center; }
            .sticker-qr svg { width: 90px; height: 90px; display: block; }
            .sticker-info { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: space-between; }
            #printArea { display: none; }
            @media print {
              body { margin: 0 !important; padding: 0 !important; background: #fff !important; }
              #hubRoot { display: none !important; }
              #printArea { display: block !important; width: 100vw; height: 100vh; }
              #printArea .sticker { width: 100% !important; height: 100% !important; border-width: 0.25mm !important; padding: 2mm !important; }
            }
          </style>
          </head>
          <body>
          <div id="hubRoot">
            <div class="hdr">
              <div>
                <h2>MKG Khảo Sát v#{bootstrap['version']} — Kết nối Mặt bằng &amp; Kho Ván QR</h2>
              </div>
              <div style="display:flex;gap:6px;align-items:center">
                <button type="button" onclick="sketchup.refreshSelection()">Quét lại lựa chọn</button>
                <button type="button" onclick="loadBridge()">Làm mới Cloud</button>
              </div>
            </div>

            <div class="card">
              <div id="authConnected" style="display:none;justify-content:space-between;align-items:center">
                <span class="badge">● Đã kết nối: <span id="authName"></span> (<span id="authHost"></span>)</span>
                <button type="button" onclick="switchAccount()">Đổi tài khoản / PIN</button>
              </div>
              <div id="authForm" class="auth-row">
                <div class="field"><label>Tài khoản do.mkg.vn</label><input id="ident" placeholder="Email hoặc username" /></div>
                <div class="field"><label>PIN (4-8 số) / Mật khẩu</label><input id="secret" type="password" placeholder="Nhập PIN" /></div>
                <div class="field"><label>Cloud URL</label><input id="apiBase" value="https://do.mkg.vn" /></div>
                <button type="button" class="primary" onclick="loadBridge()">Kết nối</button>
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
                  <button type="button" class="primary" onclick="doPushPlan()">Đẩy Mặt bằng lên Web</button>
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
              <div class="card">
                <div class="sec-title">
                  <span>Tấm ván đang chọn trong SketchUp → Push vào Kho &amp; Tạo QR (.SKP)</span>
                  <label style="font-size:11.5px;font-weight:600;display:flex;align-items:center;gap:4px">
                    <input type="checkbox" id="chkIncSkp" checked style="width:auto" /> Kèm file .SKP gốc lên Cloud
                  </label>
                </div>
                <div class="tbl-wrap" style="max-height:150px;margin-bottom:8px">
                  <table>
                    <thead><tr><th><input type="checkbox" id="chkAllBoards" checked onchange="toggleAllBoards(this.checked)" /></th><th>Mã ván / Tên</th><th>Kho</th><th>Vật liệu</th><th>Dày</th><th>Màu</th><th>W × H</th></tr></thead>
                    <tbody id="selBoardsBody"></tbody>
                  </table>
                </div>
                <div style="display:flex;justify-content:flex-end;gap:8px">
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

              <div class="card" id="boardQueueCard" style="display:none">
                <div class="sec-title"><span>Tấm ván chờ từ Web (do.mkg.vn)</span></div>
                <div class="tbl-wrap"><table><tbody id="boardQueueBody"></tbody></table></div>
              </div>

              <div class="card">
                <div class="sec-title">
                  <span>Kho Ván Cloud (do.mkg.vn ↔ SketchUp)</span>
                  <input id="boardSearch" placeholder="Tìm mã, kho A1, 1220x2440..." oninput="renderBridge()" style="width:220px" />
                </div>
                <div class="tbl-wrap">
                  <table>
                    <thead><tr><th>Mã ván</th><th>Kho</th><th>Chất liệu · Màu</th><th>W × H (mm)</th><th>QR</th><th style="text-align:right">Thao tác</th></tr></thead>
                    <tbody id="boardListBody"></tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>

          <div id="printArea"></div>

          <script>
            const BOOT = #{json_bootstrap};
            let connected = !!(BOOT.auth && BOOT.auth.connected);
            let activeTab = BOOT.tab === 'board' ? 'board' : 'plan';
            let bridge = { queue: [], plans: [], boards: [] };
            let selBoards = (BOOT.selected_boards || []).map(b => ({ ...b, enabled: true }));
            let detectedPlan = BOOT.detected_plan || null;
            let activeQr = null;

            const identEl = document.getElementById('ident');
            const secretEl = document.getElementById('secret');
            const apiBaseEl = document.getElementById('apiBase');
            const msgEl = document.getElementById('statusMsg');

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
              const tbody = document.getElementById('selBoardsBody');
              if (!selBoards.length) {
                tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:#64748b">Chưa chọn tấm ván nào trong SketchUp — chọn Group/Component/Face rồi bấm Quét lại lựa chọn</td></tr>';
                return;
              }
              tbody.innerHTML = selBoards.map((b, i) => `
                <tr>
                  <td><input type="checkbox" ${b.enabled ? 'checked' : ''} onchange="selBoards[${i}].enabled=this.checked" /></td>
                  <td>
                    <input type="text" value="${String(b.code || b.label || '').replace(/"/g, '&quot;')}" oninput="selBoards[${i}].code=this.value" />
                    ${b.qr_id ? `<div style="font-size:10.5px;color:#059669;font-weight:700">● Giữ nguyên QR ${b.qr_id}</div>` : ''}
                  </td>
                  <td style="width:66px"><input type="text" value="${String(b.location || 'A1').replace(/"/g, '&quot;')}" oninput="selBoards[${i}].location=this.value" /></td>
                  <td style="width:86px">
                    <select onchange="selBoards[${i}].material=this.value">
                      ${['MDF','HDF','Plywood','Acrylic','Compact','Khác'].map(m => `<option value="${m}" ${b.material===m?'selected':''}>${m}</option>`).join('')}
                    </select>
                  </td>
                  <td style="width:58px"><input type="number" value="${b.thickness || 18}" oninput="selBoards[${i}].thickness=Number(this.value)||18" /></td>
                  <td style="width:90px"><input type="text" value="${String(b.color || '').replace(/"/g, '&quot;')}" oninput="selBoards[${i}].color=this.value" /></td>
                  <td style="white-space:nowrap">${b.width_mm}×${b.height_mm}</td>
                </tr>
              `).join('');
            }

            function renderBridge() {
              const pQ = (bridge.queue || []).filter(x => x.target_type === 'plan');
              const bQ = (bridge.queue || []).filter(x => x.target_type === 'board');

              const pQCard = document.getElementById('planQueueCard');
              pQCard.style.display = pQ.length ? 'block' : 'none';
              document.getElementById('planQueueBody').innerHTML = pQ.map(q => `
                <tr>
                  <td><b>${q.title}</b> <span style="color:#64748b">(${q.owner_name})</span></td>
                  <td class="row-actions"><button type="button" class="primary" onclick="doPullPlan('${q.item_id}','${q.id}')">Nhận &amp; Dựng 3D Ngay</button></td>
                </tr>
              `).join('');

              const pq = (document.getElementById('planSearch').value || '').trim().toLowerCase();
              const plans = (bridge.plans || []).filter(p => !pq || (p.name + ' ' + p.project_name).toLowerCase().includes(pq));
              document.getElementById('planListBody').innerHTML = plans.length ? plans.map(p => `
                <tr>
                  <td><b>${p.name}</b></td>
                  <td>${p.project_name}</td>
                  <td>${p.walls} tường · ${p.rooms} phòng · ${p.furniture} đồ</td>
                  <td class="row-actions"><button type="button" class="primary" onclick="doPullPlan('${p.item_id}','')">Kéo 3D vào SketchUp</button></td>
                </tr>
              `).join('') : '<tr><td colspan="4" style="text-align:center;color:#64748b">Chưa có mặt bằng nào trên Cloud</td></tr>';

              const bQCard = document.getElementById('boardQueueCard');
              bQCard.style.display = bQ.length ? 'block' : 'none';
              document.getElementById('boardQueueBody').innerHTML = bQ.map(q => `
                <tr>
                  <td><b>${q.title}</b> <span style="color:#64748b">(${q.owner_name})</span></td>
                  <td class="row-actions"><button type="button" class="ok" onclick="doPullBoard('${q.item_id}','${q.id}')">Đặt Tấm Ván vào SketchUp</button></td>
                </tr>
              `).join('');

              const bq = (document.getElementById('boardSearch').value || '').trim().toLowerCase();
              const boards = (bridge.boards || []).filter(b => !bq || `${b.code} ${b.location} ${b.material} ${b.color} ${b.width_mm}x${b.height_mm}`.toLowerCase().includes(bq));
              document.getElementById('boardListBody').innerHTML = boards.length ? boards.map((b, idx) => `
                <tr>
                  <td><b>${b.code}</b>${b.has_skp ? ' <span class="badge" style="padding:1px 5px;font-size:10px">.SKP</span>' : ''}</td>
                  <td>Kho ${b.location}</td>
                  <td>${b.material} ${b.thickness}mm ${b.color || ''}</td>
                  <td>${b.width_mm}×${b.height_mm}</td>
                  <td>${b.qr_id || '-'}</td>
                  <td class="row-actions">
                    ${b.qr_id ? `<button type="button" onclick="showQrFromIndex(${idx}, '${bq.replace(/'/g, '')}')">Tem QR</button>` : ''}
                    <button type="button" class="primary" onclick="doPullBoard('${b.item_id}','')">Kéo SKP</button>
                  </td>
                </tr>
              `).join('') : '<tr><td colspan="6" style="text-align:center;color:#64748b">Kho ván Cloud trống</td></tr>';
            }

            function showQrFromIndex(idx, bq) {
              const boards = (bridge.boards || []).filter(b => !bq || `${b.code} ${b.location} ${b.material} ${b.color} ${b.width_mm}x${b.height_mm}`.toLowerCase().includes(bq));
              if (boards[idx]) {
                activeQr = boards[idx];
                renderActiveQr();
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

              const stickerHtml = `
                <div class="sticker" style="width:${wMm === 50 ? 250 : wMm === 100 ? 370 : 310}px;height:${Math.round((wMm === 50 ? 250 : wMm === 100 ? 370 : 310) * hMm / wMm)}px">
                  <div class="sticker-qr">
                    ${activeQr.qr_svg || ''}
                    <div style="font-family:monospace;font-size:9.5px;font-weight:700;margin-top:2px">${activeQr.qr_id}</div>
                  </div>
                  <div class="sticker-info">
                    <div>
                      <div style="display:flex;justify-content:space-between;gap:4px;align-items:flex-start">
                        <b style="font-size:12px;line-height:1.15;word-break:break-word">${activeQr.code}</b>
                        <span style="border:1px solid #0f172a;border-radius:3px;padding:1px 4px;font-weight:800;font-size:10px;white-space:nowrap">KHO ${activeQr.location || 'A1'}</span>
                      </div>
                      <div style="font-size:10.5px;color:#334155;font-weight:600;margin-top:2px">${activeQr.material} ${activeQr.thickness}mm ${activeQr.color || ''}</div>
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

              document.getElementById('qrStageBox').innerHTML = stickerHtml + `<div style="font-size:11.5px;color:#475569">Link QR: <b style="font-family:monospace">${activeQr.qr_url}</b></div>`;
              document.getElementById('printArea').innerHTML = stickerHtml;
            }

            function printQrNow() {
              if (!activeQr) return;
              window.print();
            }

            function doPullPlan(itemId, queueId) {
              clearMsg();
              sketchup.pullPlan(JSON.stringify({ api_base: apiBaseEl.value.trim(), item_id: itemId, queue_id: queueId }));
            }

            function doPushPlan() {
              clearMsg();
              sketchup.pushPlan(JSON.stringify({ api_base: apiBaseEl.value.trim(), name: document.getElementById('pushPlanName').value.trim() }));
            }

            function doPushBoards() {
              clearMsg();
              sketchup.pushBoards(JSON.stringify({
                api_base: apiBaseEl.value.trim(),
                include_skp: document.getElementById('chkIncSkp').checked,
                boards: selBoards,
              }));
            }

            function doPullBoard(itemId, queueId) {
              clearMsg();
              sketchup.pullBoard(JSON.stringify({ api_base: apiBaseEl.value.trim(), item_id: itemId, queue_id: queueId }));
            }

            window.__mkgBridgeData = function(res) {
              connected = true;
              BOOT.auth = { ...(BOOT.auth || {}), name: res.auth_name, identity: res.auth_identity, api_base: res.api_base };
              bridge = res.bridge || { queue: [], plans: [], boards: [] };
              syncAuthUI();
              renderBridge();
            };

            window.__mkgSelectionUpdated = function(res) {
              selBoards = (res.selected_boards || []).map(b => ({ ...b, enabled: true }));
              detectedPlan = res.detected_plan || null;
              renderSelBoards();
              renderDetectedPlan();
            };

            window.__mkgActionDone = function(res) {
              showMsg(res.message || 'Thành công!', 'success');
              if (res.reload) loadBridge();
              sketchup.refreshSelection();
            };

            window.__mkgBoardsPushed = function(res) {
              const items = res.items || [];
              if (items.length) {
                activeQr = items[0];
                renderActiveQr();
                showMsg(`Đã đẩy ${items.length} tấm ván vào Kho Ván & tạo Tem QR (${items.map(x => x.code).join(', ')})!`, 'success');
              }
              loadBridge();
              sketchup.refreshSelection();
            };

            window.__mkgBridgeError = function(res) {
              const msg = (res && res.message) || 'Có lỗi kết nối';
              showMsg(msg, 'err');
              if (/đăng nhập|hết hạn|tài khoản|PIN/i.test(msg)) {
                connected = false;
                syncAuthUI();
              }
            };

            syncAuthUI();
            setTab(activeTab);
            renderDetectedPlan();
            renderSelBoards();
            if (connected) loadBridge();
          </script>
          </body>
          </html>
        HTML
      end
    end
  end
end
