# Quy tắc phát hành SketchUp Plugin `mkg_khaosat_exporter`

- Khi chỉnh sửa bất kỳ file nào trong `sketchup-plugin/`:
  1. Tăng `PLUGIN_VERSION` trong `sketchup-plugin/mkg_khaosat_exporter.rb` (tránh ghi đè phiên bản `.rbz` đã phát hành trước đó trên Google Drive).
  2. Chạy `npm run build:skp` (hoặc `npm run build`) để tạo `public/mkg_khaosat_exporter.rbz` (phục vụ link tải trên web `/mkg_khaosat_exporter.rbz`), đồng thời tự động đồng bộ `D:\kdt\mkg_khaosat_exporter.rbz` và bản có đuôi version sang `G:\My Drive\CNC2\su_plugin\mkg_khaosat_exporter_v<version>.rbz`.
  3. Kiểm tra file trên `G:\My Drive\CNC2\su_plugin` tồn tại và khớp hash/dung lượng trước khi báo hoàn thành.
