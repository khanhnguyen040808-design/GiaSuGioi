# GiaSuGioi (Cloudflare HTTPS + Lưu trữ D1 vĩnh viễn)

- **Link sử dụng trực tiếp (HTTPS):** https://giasugioi.pages.dev
- **Cơ sở dữ liệu đám mây:** Cloudflare D1 (`gia-su-lich-db`, khu vực `apac`)

## Tính năng chính
1. **Học sinh & Công nợ (tích hợp Điểm danh tháng):**
   - Cài **lịch dạy cố định hằng tuần** (thứ + khung giờ) cho từng học sinh → tự sinh bảng các ngày trong tháng.
   - Chạm 1 lần vào từng ngày để đổi nhanh: **Chưa học → ✓ Đã dạy → ✕ Đã nghỉ** (đồng bộ thẳng với Thời khóa biểu tuần).
   - **Chỉnh sửa số buổi đã dạy** (`✎ Sửa số buổi`) để cộng thêm các buổi đã dạy trước khi dùng web.
   - Theo dõi **Đã thu / Còn nợ** và 1 nút **Copy tin nhắn chốt học phí Zalo**.
2. **Thời khóa biểu tuần:**
   - Gộp **Lịch học đại học** và **Lịch dạy gia sư** chung 1 bảng, tự báo đỏ khi trùng khung giờ.
3. **Chia sẻ & Lưu trữ vĩnh viễn:**
   - Mọi thay đổi tự động lưu vào **Cloudflare D1** — thoát web, tắt máy hay mở trên điện thoại khác dữ liệu vẫn giữ nguyên.
   - Hỗ trợ tạo link sổ riêng cho bạn bè (`?so=ten-so`) và đặt **Mã chỉnh sửa (Edit PIN)** / **Mã chỉ xem (View PIN)**.

## Kiểm thử logic cục bộ
```bash
node test/logic.test.mjs
```
