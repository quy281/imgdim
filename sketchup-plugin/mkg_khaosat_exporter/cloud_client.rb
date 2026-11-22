# encoding: UTF-8
# MKG Khảo Sát — HTTP & Auth Client cho Cloud do.mkg.vn (tương thích Ruby 2.7 -> 3.2+)
require 'net/http'
require 'uri'
require 'openssl'
require 'json'

module MKG
  module KhaoSatExporter
    module CloudClient
      extend self

      PREF_SECTION = 'MKG_KhaoSat_Exporter'.freeze unless defined?(PREF_SECTION)
      DEFAULT_API_BASE = 'https://do.mkg.vn'.freeze unless defined?(DEFAULT_API_BASE)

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
        http.open_timeout = 15
        http.read_timeout = 90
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

      def http_json(method, url_str, body_obj = nil, token = nil)
        uri = URI.parse(url_str)
        http = build_http(uri)
        req_cls = case method.to_s.upcase
                  when 'POST' then Net::HTTP::Post
                  when 'PATCH' then Net::HTTP::Patch
                  else Net::HTTP::Get
                  end
        req = req_cls.new(uri.request_uri)
        req['Accept'] = 'application/json'
        req['Authorization'] = "Bearer #{token}" if token && !token.empty?
        if body_obj
          req['Content-Type'] = 'application/json; charset=utf-8'
          req.body = JSON.generate(body_obj).encode('UTF-8')
        end
        res = exec_http(http, req)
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
        http = build_http(uri)
        req = Net::HTTP::Get.new(uri.request_uri)
        req['Authorization'] = "Bearer #{token}" if token && !token.empty?
        res = exec_http(http, req)
        raise "HTTP #{res.code}: không tải được file nhị phân" unless res.code.to_i >= 200 && res.code.to_i < 300
        res.body
      end

      def authenticate!(base_url, identity, secret)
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
            write_pref('api_base', base_url)
            write_pref('auth_token', token)
            write_pref('auth_identity', ident)
            write_pref('auth_name', disp)
            return { 'token' => token, 'name' => disp, 'identity' => ident }
          elsif res[:data]['message'].to_s != '' && res[:code] >= 500
            last_msg = "Lỗi máy chủ (#{res[:code]}): #{res[:data]['message']}"
            break
          end
        end

        raise last_msg
      end

      def resolve_auth(api_base_arg = nil, identity_arg = nil, secret_arg = nil)
        base_url = normalize_api_base(api_base_arg || read_pref('api_base', DEFAULT_API_BASE))
        token = read_pref('auth_token', '')
        ident = identity_arg.to_s.strip
        sec = secret_arg.to_s.strip

        if !ident.empty? && !sec.empty?
          auth_res = authenticate!(base_url, ident, sec)
          token = auth_res['token']
        elsif token.empty?
          raise 'Chưa đăng nhập tài khoản do.mkg.vn — hãy nhập Email/Username và PIN hoặc Mật khẩu.'
        else
          write_pref('api_base', base_url)
        end
        [base_url, token, ident, sec]
      end

      def request_authed_json(method, path, body_obj = nil, api_base_arg: nil, identity: nil, secret: nil)
        base_url, token, ident, sec = resolve_auth(api_base_arg, identity, secret)
        url = "#{base_url}/api/#{path.sub(%r{\A/+}, '')}"
        res = http_json(method, url, body_obj, token)
        if res[:code] == 401
          write_pref('auth_token', '')
          if !ident.empty? && !sec.empty?
            auth_res = authenticate!(base_url, ident, sec)
            res = http_json(method, url, body_obj, auth_res['token'])
          else
            raise 'Phiên đăng nhập đã hết hạn — vui lòng nhập lại tài khoản/PIN.'
          end
        end
        unless res[:code] >= 200 && res[:code] < 300
          msg = res[:data]['message'].to_s
          msg = "HTTP #{res[:code]}: #{res[:raw][0, 180]}" if msg.empty?
          raise msg
        end
        { base_url: base_url, token: token, data: res[:data] }
      end
    end
  end
end
