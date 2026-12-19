# Triển khai EngMate-AI lên Oracle Cloud Always Free

Hướng dẫn triển khai toàn bộ EngMate-AI (Frontend + Backend FastAPI + MySQL 8.0 + HTTPS tự động bằng Caddy) lên **Oracle Cloud Infrastructure (OCI) Always Free** bằng `docker-compose.prod.yml`.

## Kiến trúc triển khai

- **`caddy`** (cổng `80`, `443`): Phục vụ bản build production của React/Vite + model Silero VAD (`/vad/`), tự động cấp và gia hạn chứng chỉ SSL Let's Encrypt, đồng thời reverse-proxy `/api/*` (hỗ trợ cả SSE streaming và WebSocket thoại trực tiếp).
- **`backend`** (mạng nội bộ, `--workers 1`): FastAPI + Uvicorn 1 worker (bắt buộc để giữ phiên thoại trực tiếp trong tiến trình), lưu ảnh đại diện và bộ đếm phát âm vào Docker volume riêng.
- **`mysql`** (mạng nội bộ, không mở cổng ra ngoài): MySQL 8.0 (`utf8mb4_0900_as_ci`, UTC), tự động tạo 13 bảng nền từ `gemini-code-1791478978574.sql` trong lần khởi chạy đầu tiên.

---

## Bước 1: Tạo máy ảo trên Oracle Cloud Always Free

1. Vào **Oracle Cloud Console → Compute → Instances → Create Instance**.
2. **Image**: chọn **Ubuntu 24.04 Minimal** hoặc **Ubuntu 22.04** (Canonical Ubuntu).
3. **Shape** (khuyến nghị):
   - **Ưu tiên**: `VM.Standard.A1.Flex` (Ampere ARM64) — miễn phí tối đa 4 OCPU / 24 GB RAM (chọn **2 OCPU, 12 GB RAM** là rất dư dả).
   - **Dự phòng** (nếu region báo *Out of host capacity* cho ARM): `VM.Standard.E2.1.Micro` (AMD64, 1 GB RAM) — bắt buộc tạo thêm 2 GB swap ở Bước 3 trước khi build.
4. **Networking**: bật **Assign a public IPv4 address**.
5. **SSH keys**: tải về file private key (`.key`) để đăng nhập SSH.
6. Nhấn **Create** và ghi lại **Public IPv4 Address** của VM.

---

## Bước 2: Mở cổng 80 và 443 trên Oracle Security List

Mặc định Oracle chỉ mở cổng 22 (SSH). Bạn cần mở thêm cổng HTTP/HTTPS:

1. Tại trang Instance vừa tạo, nhấn vào tên **Subnet** (trong mục *Primary VNIC*).
2. Nhấn vào **Default Security List** → **Ingress Rules** → **Add Ingress Rules**.
3. Thêm 2 rule sau:

| Source CIDR | IP Protocol | Destination Port Range | Ghi chú |
|---|---|---|---|
| `0.0.0.0/0` | TCP | `80` | HTTP + xác thực Let's Encrypt |
| `0.0.0.0/0` | TCP | `443` | HTTPS cho ứng dụng và Micro |

---

## Bước 3: Tạo tên miền miễn phí (bắt buộc cho HTTPS và Micro)

Trình duyệt yêu cầu **HTTPS** để bật micro cho tính năng Thoại trực tiếp và Shadowing. Nếu bạn chưa có tên miền riêng, dùng **DuckDNS** miễn phí:

1. Truy cập [https://www.duckdns.org](https://www.duckdns.org) và đăng nhập.
2. Tạo một subdomain, ví dụ `engmate-demo` → tên miền đầy đủ là `engmate-demo.duckdns.org`.
3. Dán **Public IPv4 Address** của VM Oracle vào ô `current ip` và nhấn **update ip**.

---

## Bước 4: Cài đặt Docker và mở tường lửa Ubuntu trên VM

SSH vào VM Oracle:

```bash
ssh -i /duong/dan/toi/ssh-key.key ubuntu@<PUBLIC_IP>
```

### 4.1. Mở cổng 80/443 trong tường lửa nội bộ của Ubuntu Oracle

Ảnh Ubuntu trên Oracle Cloud chặn cổng 80/443 ở `iptables` dù đã mở Security List. Chạy lệnh sau:

```bash
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo netfilter-persistent save
```

### 4.2. (Chỉ làm nếu dùng máy E2.1.Micro 1 GB RAM) Tạo 2 GB swap

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

### 4.3. Cài đặt Docker Engine & Docker Compose plugin

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER
newgrp docker
docker --version
docker compose version
```

---

## Bước 5: Tải mã nguồn và cấu hình `.env`

```bash
git clone -b develop https://github.com/VoMinhHoang1610/engmate-ai.git
cd engmate-ai
cp .env.example .env
```

Tạo sẵn 3 chuỗi mật khẩu/bí mật an toàn (chỉ gồm ký tự hex, không có ký tự đặc biệt gây lỗi URL MySQL):

```bash
echo "JWT_SECRET=$(openssl rand -hex 32)"
echo "MYSQL_ROOT_PASSWORD=$(openssl rand -hex 20)"
echo "MYSQL_PASSWORD=$(openssl rand -hex 20)"
```

Mở file `.env` bằng `nano .env` và điền các giá trị tối thiểu sau:

```env
# Tên miền đã trỏ về IP VM ở Bước 3 (KHÔNG có https:// và KHÔNG có dấu / ở cuối)
DOMAIN=engmate-demo.duckdns.org

# Cơ sở dữ liệu MySQL nội bộ trong Docker
MYSQL_ROOT_PASSWORD=<dan-chuoi-hex-20-byte>
MYSQL_DATABASE=EngMateAI
MYSQL_USER=engmate
MYSQL_PASSWORD=<dan-chuoi-hex-20-byte>

# Khóa ký JWT (>= 32 ký tự)
JWT_SECRET=<dan-chuoi-hex-32-byte>

# API Keys thật
GEMINI_API_KEY=<khoa-gemini-cua-ban>
BLAZE_API_KEY=<khoa-blaze-cua-ban>

# Tùy chọn đăng nhập Google / Facebook (nếu dùng, nhớ thêm callback URL trên Console của Google/Meta)
# Callback URL: https://<DOMAIN>/api/auth/oauth/google/callback
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
FACEBOOK_CLIENT_ID=
FACEBOOK_CLIENT_SECRET=
```

Lưu và thoát `nano`: `Ctrl+O` → `Enter` → `Ctrl+X`.

---

## Bước 6: Khởi chạy ứng dụng và tạo các bảng bổ sung

Build và chạy toàn bộ stack ở chế độ nền:

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

Chờ khoảng 30–60 giây để MySQL khởi tạo 13 bảng nền và `backend` chuyển sang trạng thái `healthy`. Kiểm tra trạng thái container:

```bash
docker compose -f docker-compose.prod.yml ps
```

Sau khi `backend` ở trạng thái `healthy`, chạy **1 lần duy nhất** 3 script tạo bảng bổ sung (OAuth, Từ vựng AI, Shadowing). Cả 3 script đều dùng `checkfirst=True` nên an toàn khi chạy lại:

```bash
docker compose -f docker-compose.prod.yml exec -e PYTHONPATH=/app backend python /app/scripts/install_oauth.py
docker compose -f docker-compose.prod.yml exec -e PYTHONPATH=/app backend python /app/scripts/install_vocabulary.py
docker compose -f docker-compose.prod.yml exec -e PYTHONPATH=/app backend python /app/scripts/install_shadowing.py
```

---

## Bước 7: Kiểm tra hoạt động

Kiểm tra API qua HTTPS (thay `engmate-demo.duckdns.org` bằng tên miền của bạn):

```bash
curl -fsS https://engmate-demo.duckdns.org/api/health
curl -fsS https://engmate-demo.duckdns.org/api/ready
```

Mở trình duyệt tới `https://engmate-demo.duckdns.org`, tạo tài khoản mới và kiểm tra:
- Đăng nhập, tải lại trang vẫn giữ phiên.
- Chat và lộ trình TOEIC.
- Từ vựng + thư viện 50 câu chuyện.
- Micro (Thoại trực tiếp / Shadowing).

---

## Vận hành thường ngày

### Cập nhật code mới từ GitHub

```bash
cd ~/engmate-ai
git pull origin develop
docker compose -f docker-compose.prod.yml up -d --build
```

### Xem log khi cần kiểm tra lỗi

```bash
docker compose -f docker-compose.prod.yml logs -f backend
docker compose -f docker-compose.prod.yml logs -f caddy
```

### Sao lưu dữ liệu (MySQL + Avatar)

```bash
mkdir -p ~/backups
docker compose -f docker-compose.prod.yml exec -T mysql \
  sh -c 'exec mysqldump -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" --single-transaction "$MYSQL_DATABASE"' \
  > ~/backups/engmate_$(date +%Y%m%d).sql
```
