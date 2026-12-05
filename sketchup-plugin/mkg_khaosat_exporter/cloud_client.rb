# encoding: UTF-8
# MKG Khảo Sát — HTTP & Auth Client cho Cloud do.mkg.vn (tương thích Ruby 2.7 -> 3.2+)
require 'net/http'
require 'uri'
require 'openssl'
require 'json'
require 'thread'

module MKG
  module KhaoSatExporter
    module CloudClient
      extend self

      PREF_SECTION = 'MKG_KhaoSat_Exporter'.freeze unless defined?(PREF_SECTION)
      DEFAULT_API_BASE = 'https://do.mkg.vn'.freeze unless defined?(DEFAULT_API_BASE)
      HTTP_POOL_MUTEX = Mutex.new unless defined?(HTTP_POOL_MUTEX)
      @http_pool = {} unless defined?(@http_pool)

      def create_html_dialog(opts)
        if UI::HtmlDialog.respond_to?(:mkg_orig_new)
          UI::HtmlDialog.mkg_orig_new(opts)
        else
          UI::HtmlDialog.new(opts)
        end
      end

      def run_async(work_proc, &on_done)
        q = Queue.new
        Thread.new do
          begin
            q.push([:ok, work_proc.call])
          rescue StandardError => e
            q.push([:err, e])
          end
        end
        timer_id = nil
        timer_id = UI.start_timer(0.025, true) do
          next if q.empty?
          UI.stop_timer(timer_id) if timer_id
          kind, payload = q.pop
          begin
            on_done.call(kind == :ok, payload)
          rescue StandardError
            nil
          end
        end
        timer_id
      end

      def read_pref(key, fallback = '')
        v = Sketchup.read_default(PREF_SECTION, key.to_s, fallback)
        v.nil? ? fallback : v.to_s
      rescue StandardError
        fallback
      end

      def write_pref(key, val)
        Sketchup.write_default(PREF_SECTION, key.to_s, val.to_s)
      rescue StandardError
        nil
      end

      def normalize_api_base(url)
        s = url.to_s.strip.sub(%r{/+\z}, '')
        s = DEFAULT_API_BASE if s.empty?
        s = "https://#{s}" unless s.match?(%r{\Ahttps?://}i)
        s
      end

      def build_http(uri)
        http = Net::HTTP.new(uri.host, uri.port)
        http.open_timeout = 12
        http.read_timeout = 90
        http.keep_alive_timeout = 45 if http.respond_to?(:keep_alive_timeout=)
        if uri.scheme == 'https'
          http.use_ssl = true
          http.verify_mode = OpenSSL::SSL::VERIFY_PEER
        end
        http
      end

      def exec_http(http, req)
        # Tránh bị hook Net::HTTP của một số plugin SketchUp khác can thiệp
        if http.respond_to?(:mkg_orig_start)
          http.mkg_orig_start { |conn| conn.request(req) }
        else
          http.request(req)
        end
      end

      def exec_keepalive(uri, req)
        key = "#{uri.scheme}://#{uri.host}:#{uri.port}"
        HTTP_POOL_MUTEX.synchronize do
          attempts = 0
          begin
            attempts += 1
            conn = @http_pool[key]
            # Nếu plugin ngoài hook start/request thì fallback qua exec_http một lần an toàn
            if conn && !conn.started?
              conn.finish rescue nil
              @http_pool.delete(key)
              conn = nil
            end
            unless conn
              http = build_http(uri)
              if http.respond_to?(:mkg_orig_start)
                return http.mkg_orig_start { |c| c.request(req) }
              end
              http.start
              @http_pool[key] = http
              conn = http
            end
            return conn.request(req)
          rescue EOFError, IOError, Errno::ECONNRESET, Errno::EPIPE, OpenSSL::SSL::SSLError
            old = @http_pool.delete(key)
            old.finish rescue nil
            retry if attempts < 2
            raise
          end
        end
      end

      def http_json(method, url_str, body_obj = nil, token = nil)
        uri = URI.parse(url_str)
        req_cls = case method.to_s.upcase
                  when 'POST' then Net::HTTP::Post
                  when 'PATCH' then Net::HTTP::Patch
                  when 'PUT' then Net::HTTP::Put
                  when 'DELETE' then Net::HTTP::Delete
                  else Net::HTTP::Get
                  end
        req = req_cls.new(uri.request_uri)
        req['Accept'] = 'application/json'
        req['Connection'] = 'keep-alive'
        req['Authorization'] = "Bearer #{token}" if token && !token.empty?
        if body_obj
          req['Content-Type'] = 'application/json; charset=utf-8'
          req.body = JSON.generate(body_obj).encode('UTF-8')
        end
        res = exec_keepalive(uri, req)
        raw = res.body.to_s.force_encoding('UTF-8')
        parsed = begin
          JSON.parse(raw)
        rescue StandardError
          {}
        end
        { code: res.code.to_i, data: parsed, raw: raw }
      end

      def http_get_binary(url_str, token = nil)
        uri = URI.parse(url_str)
        req = Net::HTTP::Get.new(uri.request_uri)
        req['Connection'] = 'keep-alive'
        req['Authorization'] = "Bearer #{token}" if token && !token.empty?
        res = exec_keepalive(uri, req)
        raise "HTTP #{res.code}: không tải được file nhị phân" unless res.code.to_i >= 200 && res.code.to_i < 300
        res.body
      end

      # Chạy thuần HTTP (không chạm Sketchup API) để gọi an toàn trong Thread nền
      def authenticate_http(base_url, identity, secret)
        ident = identity.to_s.strip
        sec = secret.to_s.strip
        raise 'Vui lòng nhập Tài khoản (Email/Username) và PIN hoặc Mật khẩu.' if ident.empty? || sec.empty?

        candidates = []
        if /\A\d{4,8}\z/.match?(sec)
          candidates << ['collections/users/auth-with-password', "mkgks-#{sec}-v1"]
          candidates << ['collections/_superusers/auth-with-password', sec] if ident.include?('@')
          candidates << ['collections/users/auth-with-password', sec]
        elsif ident.include?('@')
          candidates << ['collections/_superusers/auth-with-password', sec]
          candidates << ['collections/users/auth-with-password', sec]
        else
          candidates << ['collections/users/auth-with-password', sec]
          candidates << ['collections/_superusers/auth-with-password', sec]
        end

        last_msg = 'Sai tài khoản, PIN hoặc mật khẩu.'
        candidates.each do |path, pw|
          res = http_json('POST', "#{base_url}/api/#{path}", { 'identity' => ident, 'password' => pw })
          if res[:code] == 200 && res[:data]['token'].to_s != ''
            token = res[:data]['token'].to_s
            rec = res[:data]['record'] || {}
            disp = rec['name'].to_s.strip
            disp = rec['username'].to_s.strip if disp.empty?
            disp = rec['email'].to_s.strip if disp.empty?
            disp = ident if disp.empty?
            return { 'base_url' => base_url, 'token' => token, 'name' => disp, 'identity' => ident }
          elsif res[:data]['message'].to_s != '' && res[:code] >= 500
            last_msg = "Lỗi máy chủ (#{res[:code]}): #{res[:data]['message']}"
            break
          end
        end

        raise last_msg
      end

      def capture_auth_ctx(api_base_arg = nil, identity_arg = nil, secret_arg = nil)
        base_url = normalize_api_base(api_base_arg || read_pref('api_base', DEFAULT_API_BASE))
        token = read_pref('auth_token', '')
        ident = identity_arg.to_s.strip
        sec = secret_arg.to_s.strip
        auth_name = read_pref('auth_name', '')
        auth_ident = read_pref('auth_identity', '')
        raise 'Chưa đăng nhập tài khoản do.mkg.vn — hãy nhập Email/Username và PIN hoặc Mật khẩu.' if ident.empty? && sec.empty? && token.empty?
        {
          base_url: base_url,
          token: token,
          ident: ident,
          sec: sec,
          auth_name: auth_name,
          auth_identity: auth_ident
        }
      end

      def apply_auth_ctx(res)
        return unless res.is_a?(Hash)
        write_pref('api_base', res[:base_url]) if res[:base_url].to_s != ''
        if res[:clear_token]
          write_pref('auth_token', '')
          write_pref('auth_name', '')
        elsif res[:new_auth]
          na = res[:new_auth]
          write_pref('api_base', na['base_url'])
          write_pref('auth_token', na['token'])
          write_pref('auth_identity', na['identity'])
          write_pref('auth_name', na['name'])
        end
      end

      def request_authed_json_ctx(ctx, method, path, body_obj = nil)
        base_url = ctx[:base_url]
        token = ctx[:token].to_s
        ident = ctx[:ident].to_s
        sec = ctx[:sec].to_s
        new_auth = nil

        if !ident.empty? && !sec.empty?
          new_auth = authenticate_http(base_url, ident, sec)
          token = new_auth['token']
        elsif token.empty?
          raise 'Chưa đăng nhập tài khoản do.mkg.vn — hãy nhập Email/Username và PIN hoặc Mật khẩu.'
        end

        url = "#{base_url}/api/#{path.sub(%r{\A/+}, '')}"
        res = http_json(method, url, body_obj, token)
        if res[:code] == 401
          if !ident.empty? && !sec.empty?
            new_auth = authenticate_http(base_url, ident, sec)
            token = new_auth['token']
            res = http_json(method, url, body_obj, token)
          else
            err = RuntimeError.new('Phiên đăng nhập đã hết hạn — vui lòng nhập lại tài khoản/PIN.')
            err.instance_variable_set(:@mkg_clear_token, true)
            raise err
          end
        end
        unless res[:code] >= 200 && res[:code] < 300
          msg = res[:data]['message'].to_s
          msg = "HTTP #{res[:code]}: #{res[:raw][0, 180]}" if msg.empty?
          raise msg
        end
        {
          base_url: base_url,
          token: token,
          auth_name: new_auth ? new_auth['name'] : ctx[:auth_name],
          auth_identity: new_auth ? new_auth['identity'] : ctx[:auth_identity],
          new_auth: new_auth,
          data: res[:data]
        }
      end

      def authenticate!(base_url, identity, secret)
        na = authenticate_http(base_url, identity, secret)
        apply_auth_ctx({ new_auth: na })
        { 'token' => na['token'], 'name' => na['name'], 'identity' => na['identity'] }
      end

      def request_authed_json(method, path, body_obj = nil, api_base_arg: nil, identity: nil, secret: nil)
        ctx = capture_auth_ctx(api_base_arg, identity, secret)
        begin
          res = request_authed_json_ctx(ctx, method, path, body_obj)
          apply_auth_ctx(res)
          { base_url: res[:base_url], token: res[:token], data: res[:data] }
        rescue StandardError => e
          write_pref('auth_token', '') if e.instance_variable_get(:@mkg_clear_token)
          raise
        end
      end
    end
  end
end
