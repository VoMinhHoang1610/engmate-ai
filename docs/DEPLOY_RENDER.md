# Triển khai EngMate-AI lên Render bằng Docker

Hướng dẫn triển khai EngMate-AI lên **Render** (gói Free hoặc Starter) bằng **1 container Docker duy nhất** ([deploy/Dockerfile.render](../deploy/Dockerfile.render)), phục vụ đồng thời giao diện React/Vite (+ Silero VAD), REST API, SSE streaming và WebSocket thoại trực tiếp qua HTTPS miễn phí của Render (`https://<ten-app>.onrender.com`).

## Lưu ý kiến trúc trên Render

1. **Cơ sở dữ liệu MySQL 8.0 ngoài:** Render không có dịch vụ MySQL miễn phí (chỉ có PostgreSQL), trong khi EngMate-AI dùng **MySQL 8.0**. Bạn chỉ cần tạo 1 MySQL 8.0 miễn phí tại **[Aiven Free MySQL](https://aiven.io/free-mysql-database)** (Always Free 1 GB, không cần thẻ tín dụng, hỗ trợ đầy đủ trigger & `utf8mb4_0900_as_ci`) rồi dán chuỗi kết nối vào `DATABASE_MYSQL_URL`.
2. **Gói Render Free:**
   - Tự ngủ sau 15 phút không có truy cập (lần mở lại đầu tiên mất ~30–50 giây).
   - Ổ đĩa container là tạm thời (avatar người dùng và bộ đếm SQLite phát âm sẽ bị reset khi redeploy; toàn bộ tài khoản, lịch sử chat, lộ trình TOEIC, từ vựng và tiến độ Shadowing nằm an toàn trong MySQL nên **không bị mất**). Nếu muốn giữ cả avatar sau khi redeploy, gắn thêm Render Persistent Disk vào `/data` ở gói Starter.
3. **1 Worker:** Image đã cố định `--workers 1` để phiên thoại trực tiếp và bộ hủy tác vụ hoạt động ổn định trong tiến trình.

---

## Bước 1: Tạo MySQL 8.0 miễn phí trên Aiven

1. Đăng ký tài khoản miễn phí tại [https://console.aiven.io](https://console.aiven.io).
2. Nhấn **Create service** → chọn **MySQL** → chọn gói **Free** → chọn Region gần Việt Nam (ví dụ **Singapore**).
3. Chờ 2–3 phút để dịch vụ chuyển sang trạng thái **Running**.
4. Tại trang tổng quan của MySQL service, sao chép các thông tin:
   - `Host`, `Port`, `User` (`avnadmin`), `Password`.
5. Tạo chuỗi kết nối chuẩn cho EngMate-AI (đổi tên database cuối URL thành `EngMateAI`, giữ nguyên `mysql+pymysql://`):

```text
mysql+pymysql://avnadmin:<PASSWORD>@<HOST>:<PORT>/EngMateAI?charset=utf8mb4
```

*(Nếu mật khẩu có ký tự đặc biệt như `@`, `#`, `/`, `%`, hãy percent-encode trước khi dán.)*

---

## Bước 2: Khởi tạo bảng cơ sở dữ liệu trên MySQL Aiven (làm 1 lần)

Chạy từ máy cá nhân (trong thư mục repo `EngMate_AI`) để tạo 13 bảng nền + 3 nhóm bảng bổ sung (OAuth, Từ vựng AI, Shadowing):

### 2.1. Chạy file SQL nền `gemini-code-1791478978574.sql`

Nếu máy bạn có MySQL CLI (`mysql`), hoặc dùng MySQL Workbench / DBeaver kết nối tới Aiven rồi chạy toàn bộ nội dung file `gemini-code-1791478978574.sql`:

```bash
mysql --host=<HOST> --port=<PORT> --user=avnadmin --password=<PASSWORD> --ssl-mode=REQUIRED < gemini-code-1791478978574.sql
```

*(File này sẽ tự `CREATE DATABASE IF NOT EXISTS EngMateAI` và tạo đủ 13 bảng nền + 7 trình độ CEFR.)*

### 2.2. Tạo 3 nhóm bảng bổ sung (OAuth, Từ vựng, Shadowing)

Trong PowerShell tại thư mục repo:

```powershell
$env:DATABASE_MYSQL_URL = "mysql+pymysql://avnadmin:<PASSWORD>@<HOST>:<PORT>/EngMateAI?charset=utf8mb4"
$env:DATABASE_MYSQL_SSL = "no-verify"
$env:JWT_SECRET = "temp-secret-only-for-table-install-32-chars-minimum"
$env:PYTHONPATH = "backend"
.venv\Scripts\python.exe -c "from app.core.config import get_settings; from app.db.database import Database; from app.db import oauth, vocabulary, shadowing; db = Database(get_settings()); eng = db.get_engine(); [m.metadata.create_all(eng, checkfirst=True) for m in (oauth, vocabulary, shadowing)]; db.close(); print('ALL_TABLES_READY')"
```

Khi thấy dòng `ALL_TABLES_READY` là cơ sở dữ liệu đã hoàn chỉnh 100%.

---

## Bước 3: Deploy lên Render bằng Docker

Bạn có thể chọn **1 trong 2 cách** (Cách A nhanh nhất):

### Cách A — Dùng Blueprint `render.yaml` (khuyến nghị)

1. Vào [https://dashboard.render.com](https://dashboard.render.com) → **New +** → **Blueprint**.
2. Kết nối GitHub repo `VoMinhHoang1610/engmate-ai` và chọn nhánh **`develop`**.
3. Render sẽ tự đọc file `render.yaml` và hiển thị các biến môi trường cần nhập. Điền các biến sau:

| Biến môi trường | Giá trị |
|---|---|
| `DATABASE_MYSQL_URL` | `mysql+pymysql://avnadmin:<PASSWORD>@<HOST>:<PORT>/EngMateAI?charset=utf8mb4` |
| `GEMINI_API_KEY` | Khóa Gemini API thật của bạn |
| `BLAZE_API_KEY` | Khóa Blaze API thật của bạn |
| `CORS_ORIGINS` | `https://<ten-service-cua-ban>.onrender.com` |
| `OAUTH_PUBLIC_ORIGIN` | `https://<ten-service-cua-ban>.onrender.com` |

*(Các biến `GOOGLE_CLIENT_*`, `FACEBOOK_CLIENT_*` có thể để trống nếu chưa bật đăng nhập mạng xã hội; `JWT_SECRET` được Render tự sinh ngẫu nhiên.)*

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
   - `BLAZE_LOCAL_DEMO=false`
   - `DATABASE_MYSQL_SSL=no-verify`
   - `DATABASE_MYSQL_URL=mysql+pymysql://avnadmin:<PASSWORD>@<HOST>:<PORT>/EngMateAI?charset=utf8mb4`
   - `JWT_SECRET=<chuoi-ngau-nhien-it-nhat-32-ky-tu>`
   - `GEMINI_API_KEY=<khoa-gemini>`
   - `BLAZE_API_KEY=<khoa-blaze>`
   - `CORS_ORIGINS=https://<ten-app>.onrender.com`
   - `OAUTH_PUBLIC_ORIGIN=https://<ten-app>.onrender.com`
4. Nhấn **Create Web Service**.

---

## Bước 4: Kiểm tra sau khi deploy

1. Sau khi Render báo **Live**, mở URL `https://<ten-app>.onrender.com/api/ready`:
   - Nếu trả về trạng thái `ready` là kết nối MySQL và toàn bộ bảng đã sẵn sàng.
2. Lưu ý: Nếu Render tạo tên miền khác với giá trị bạn nhập ban đầu (ví dụ `engmate-ai-xxxx.onrender.com`), hãy vào **Environment** trên Render cập nhật lại đúng `CORS_ORIGINS` và `OAUTH_PUBLIC_ORIGIN` khớp URL thực tế rồi nhấn **Save, rebuild, and deploy**.
3. Mở `https://<ten-app>.onrender.com` trên trình duyệt để đăng ký tài khoản, kiểm tra chat, lộ trình TOEIC, từ vựng AI, thư viện 50 truyện và micro (Thoại trực tiếp / Shadowing).
