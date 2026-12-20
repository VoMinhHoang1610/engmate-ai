# Triển khai EngMate-AI lên Render bằng Docker + TiDB Cloud (Miễn phí)

Hướng dẫn triển khai EngMate-AI lên **Render** bằng **1 container Docker duy nhất** ([deploy/Dockerfile.render](../deploy/Dockerfile.render)) kết hợp cơ sở dữ liệu **TiDB Cloud Starter** (**5 GiB miễn phí, không cần thẻ tín dụng**, tương thích MySQL 8.0, có sẵn TLS).

## Lưu ý kiến trúc trên Render Free

1. **Cơ sở dữ liệu TiDB Cloud Starter:** Render không có MySQL miễn phí (chỉ có PostgreSQL). TiDB Cloud Starter miễn phí 5 GiB và không cần thẻ. Vì TiDB không hỗ trợ `CREATE TRIGGER`, dự án đã có sẵn:
   - File khởi tạo tương thích TiDB: [database/mysql/tidb_bootstrap.sql](../database/mysql/tidb_bootstrap.sql)
   - Biến môi trường `DATABASE_MYSQL_NO_TRIGGERS=true` (tự động tăng cột `Version` ngay trong câu lệnh `UPDATE` của backend, bật sẵn trong `render.yaml`).
2. **Gói Render Free:**
   - Tự ngủ sau 15 phút không có truy cập (lần mở lại đầu tiên mất ~30–50 giây).
   - Ổ đĩa container là tạm thời (avatar người dùng và bộ đếm SQLite phát âm sẽ reset khi redeploy; toàn bộ tài khoản, lịch sử chat, lộ trình TOEIC, từ vựng và tiến độ Shadowing nằm an toàn trên TiDB Cloud nên **không bị mất**).
3. **1 Worker:** Image cố định `--workers 1` để phiên thoại trực tiếp và bộ hủy tác vụ hoạt động ổn định trong tiến trình.

---

## Bước 1: Tạo cơ sở dữ liệu miễn phí trên TiDB Cloud

1. Đăng ký tài khoản miễn phí tại [https://tidbcloud.com](https://tidbcloud.com) (đăng nhập bằng GitHub hoặc Google, **không cần thẻ tín dụng**).
2. Nhấn **Create Cluster** → chọn gói **Starter** (**Free**, 5 GiB) → chọn Region gần Việt Nam (ví dụ **Singapore — AWS ap-southeast-1**) → nhấn **Create**.
3. Sau khi cluster chuyển sang **Available**, nhấn **Connect** (góc phải trên):
   - Nhấn **Generate Password** và lưu lại mật khẩu (chỉ hiện 1 lần).
   - Ghi lại 4 thông tin: `Host` (dạng `gateway01.ap-southeast-1.prod.aws.tidbcloud.com`), `Port` (`4000`), `Username` (dạng `xxxxxxxx.root`), `Password`.
4. Ghép thành chuỗi kết nối cho EngMate-AI:

```text
mysql+pymysql://<USERNAME>:<PASSWORD>@<HOST>:4000/EngMateAI?charset=utf8mb4
```

*(Nếu mật khẩu có ký tự đặc biệt như `@`, `#`, `/`, `%`, hãy percent-encode trước khi dán.)*

---

## Bước 2: Khởi tạo toàn bộ bảng trên TiDB Cloud (làm 1 lần)

### 2.1. Chạy file SQL nền ngay trên trình duyệt (TiDB Cloud SQL Editor)

1. Trong trang Cluster của TiDB Cloud, chọn mục **SQL Editor** ở thanh bên trái.
2. Mở file [database/mysql/tidb_bootstrap.sql](../database/mysql/tidb_bootstrap.sql), sao chép toàn bộ nội dung dán vào **SQL Editor** rồi nhấn **Run**.
3. File này sẽ tự tạo database `EngMateAI`, tạo các bảng nền + bảng lộ trình + bảng từ vựng và seed 7 trình độ CEFR + schema version `1`.

### 2.2. Tạo các bảng bổ sung còn lại (OAuth & Shadowing)

Mở PowerShell tại thư mục repo `EngMate_AI` trên máy bạn và chạy (thay `<USERNAME>`, `<PASSWORD>`, `<HOST>` bằng thông tin TiDB ở Bước 1):

```powershell
$env:DATABASE_MYSQL_URL = "mysql+pymysql://<USERNAME>:<PASSWORD>@<HOST>:4000/EngMateAI?charset=utf8mb4"
$env:DATABASE_MYSQL_SSL = "true"
$env:JWT_SECRET = "temp-secret-only-for-table-install-32-chars-minimum"
$env:PYTHONPATH = "backend"
.venv\Scripts\python.exe -c "from app.core.config import get_settings; from app.db.database import Database; from app.db import oauth, vocabulary, shadowing; db = Database(get_settings()); eng = db.get_engine(); [m.metadata.create_all(eng, checkfirst=True) for m in (oauth, vocabulary, shadowing)]; db.close(); print('ALL_TABLES_READY')"
```

Khi thấy dòng `ALL_TABLES_READY` là cơ sở dữ liệu TiDB Cloud đã sẵn sàng 100%.

---

## Bước 3: Deploy lên Render bằng Docker

### Cách A — Dùng Blueprint `render.yaml` (khuyến nghị)

1. Vào [https://dashboard.render.com](https://dashboard.render.com) → **New +** → **Blueprint**.
2. Kết nối GitHub repo `VoMinhHoang1610/engmate-ai` và chọn nhánh **`develop`**.
3. Render sẽ tự đọc file [render.yaml](../render.yaml) (đã bật sẵn `BLAZE_STT_MODE=realtime`, `DATABASE_MYSQL_SSL=true`, `DATABASE_MYSQL_NO_TRIGGERS=true` và tự sinh `JWT_SECRET`). Bạn chỉ cần điền các biến sau:

| Biến môi trường | Giá trị |
|---|---|
| `DATABASE_MYSQL_URL` | `mysql+pymysql://<USERNAME>:<PASSWORD>@<HOST>:4000/EngMateAI?charset=utf8mb4` |
| `GEMINI_API_KEY` | Khóa Gemini API thật của bạn |
| `BLAZE_API_KEY` | Khóa Blaze API thật của bạn |
| `CORS_ORIGINS` | `https://<ten-service-cua-ban>.onrender.com` |
| `OAUTH_PUBLIC_ORIGIN` | `https://<ten-service-cua-ban>.onrender.com` |

*(Các biến `GOOGLE_CLIENT_*`, `FACEBOOK_CLIENT_*` có thể để trống nếu chưa bật đăng nhập mạng xã hội.)*

4. Nhấn **Apply** và chờ Render build Docker image (~4–6 phút cho lần đầu).

### Cách B — Tạo Web Service thủ công

1. Vào **Render Dashboard → New + → Web Service** → chọn repo `VoMinhHoang1610/engmate-ai`, nhánh `develop`.
2. Cấu hình:
   - **Language / Runtime**: `Docker`
   - **Dockerfile Path**: `./deploy/Dockerfile.render`
   - **Docker Build Context Directory**: `.`
   - **Instance Type**: `Free`
   - **Health Check Path**: `/api/health`
3. Thêm các Environment Variables:
   - `LLM_PROVIDER=gemini`
   - `VOICE_PROVIDER=blaze`
   - `BLAZE_STT_MODE=realtime`
   - `BLAZE_LOCAL_DEMO=false`
   - `DATABASE_MYSQL_SSL=true`
   - `DATABASE_MYSQL_NO_TRIGGERS=true`
   - `DATABASE_MYSQL_URL=mysql+pymysql://<USERNAME>:<PASSWORD>@<HOST>:4000/EngMateAI?charset=utf8mb4`
   - `JWT_SECRET=<chuoi-ngau-nhien-it-nhat-32-ky-tu>`
   - `GEMINI_API_KEY=<khoa-gemini>`
   - `BLAZE_API_KEY=<khoa-blaze>`
   - `CORS_ORIGINS=https://<ten-app>.onrender.com`
   - `OAUTH_PUBLIC_ORIGIN=https://<ten-app>.onrender.com`
4. Nhấn **Create Web Service**.

---

## Bước 4: Kiểm tra sau khi deploy

1. Sau khi Render báo **Live**, mở `https://<ten-app>.onrender.com/api/ready`:
   - Nếu trả về trạng thái `ready` (`schema_version: 1`) là kết nối TiDB Cloud và toàn bộ bảng đã sẵn sàng.
2. Lưu ý: Nếu URL thực tế Render cấp khác với giá trị bạn nhập ban đầu (ví dụ `engmate-ai-xxxx.onrender.com`), hãy vào **Environment** trên Render cập nhật lại đúng `CORS_ORIGINS` và `OAUTH_PUBLIC_ORIGIN` rồi nhấn **Save, rebuild, and deploy**.
3. Mở `https://<ten-app>.onrender.com` trên trình duyệt để đăng ký tài khoản, kiểm tra chat, lộ trình TOEIC, từ vựng AI, thư viện 50 truyện và micro (Thoại trực tiếp / Shadowing).
