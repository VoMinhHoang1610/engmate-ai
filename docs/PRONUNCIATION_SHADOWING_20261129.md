# Thiết kế shadowing theo cụm cho mục Phát âm

Ngày 29/11/2026 · Cổng 1 đã duyệt, mở Cổng A. Ngân sách gọi thật bằng 0. Tệp thứ 16 có trước nhánh là ENGMATE_CURRENT_ARCHITECTURE.md và nằm ngoài commit.

## 1. Người học luyện một cụm mỗi lượt

Trong màn Phát âm của workspace đăng nhập, giữ luồng nghe và tự so transcript hiện có. Khi capability chấm điểm bật, thêm lựa chọn **Shadowing theo cụm** và **Luyện từ đơn**. Người học chọn bài, xem câu và bản dịch, nghe một cụm 1–4 từ ở tốc độ thường hoặc chậm, đọc theo, rồi xem phản hồi. Một lần gửi chỉ chứa phần vừa đọc. Chấm phát âm và STT trong chat phục vụ hai hoạt động riêng. Phạm vi loại trừ nhận diện người nói, xếp hạng, chấm cả câu dài, lưu audio, cập nhật tiến độ TOEIC và sử dụng cột OverallScore.

Mỗi cụm hiện điểm nhà cung cấp, điểm từng từ và từng âm, ký hiệu IPA nhận được và nhãn chữ cho âm bỏ sót hoặc cần luyện. Chỉ đối chiếu với IPA mẫu khi nội dung có phiên âm đã ghi rõ biến thể giọng. Hiển thị feedback tiếng Anh dưới dạng text node, tối đa ba mục, đề xuất tối đa 240 ký tự hiển thị/mục. Mẹo tiếng Việt tra theo chính ký hiệu IPA có trong kết quả. Với chuỗi IPA lạ, giữ nguyên ký hiệu, không tự đoán cách sửa. Mẹo tự biên soạn mang nhãn “AI tạo, chưa thẩm định”. Không gọi LLM cho từng lượt.

Người học nghe lại blob trên máy, thu lại hoặc chuyển cụm. Khi **mọi cụm** đều có lượt chấm thành công, hiện trung bình cộng điểm cụm thành công gần nhất của từng cụm, trọng số bằng nhau, làm tròn một chữ số thập phân ở bước cuối. Nhãn “Điểm luyện câu · tính từ các cụm”. Lượt retake không thay kết quả trước đó. Liệt kê cụm yếu theo điểm tăng dần. Chế độ một từ kết thúc ngay sau kết quả từ. Mọi điểm đều gắn nhãn “Gợi ý luyện tập”; micro và tiếng ồn có thể ảnh hưởng. Ngưỡng phân nhóm đọc từ cấu hình backend, chờ hiệu chỉnh rồi duyệt. Khi chưa có ngưỡng, vẫn hiển thị số, âm bỏ sót và thứ tự cụm cần ôn.

## 2. Nội dung và định danh

Tối đa hai bộ A1/A2, mỗi bộ tối đa 10 câu, trong `backend/app/content/shadowing.v1.json`. Mỗi câu có ID, CEFR, sentence, translation_vi, chunks và tips. Mỗi cụm có ID và text 1–4 từ. Validator kiểm ID duy nhất, nội dung bắt buộc và phép nối khôi phục nguyên câu. Cắt theo nhóm nghĩa; cấm biên sau mạo từ hoặc giới từ thuộc danh sách kiểm và cấm cắt bên trong collocation đánh dấu của câu. Cho phép cụm đầy đủ như “at the station”. Phần ngữ nghĩa còn cần người rà. Gửi nguyên text đã biên tập.

Đề xuất danh sách từ đơn nhỏ trong cùng catalog để quản lý phiên bản độc lập vùng Agent V. Mẹo IPA ở `pronunciation-tips.v1.json`, kiểm khóa âm duy nhất, văn bản tiếng Việt, giới hạn độ dài và tham chiếu hợp lệ. Cả hai nguồn ghi rõ “AI tạo, chưa thẩm định”. Backend cấp danh mục qua GET nội bộ có xác thực khi tính năng bật.

## 3. Ghi âm, nghe mẫu và đồng ý

1. Trước lượt đầu, nêu rõ EngMate gửi audio cùng cụm mẫu tới Blaze để chấm, EngMate chỉ giữ audio trong RAM trong thời gian xử lý. Nội dung mô tả Blaze giữ hoặc xóa dữ liệu phải dựa trên điều khoản được xác nhận trước khi bật thật. Chỉ xin quyền mic sau thao tác đồng ý. Tự mở mic sau mẫu là tùy chọn, mặc định tắt.
2. Chỉ bấm nghe mới lấy TTS. Cache RAM theo cụm/giọng/tốc độ trong màn, gộp lượt tải trùng, thu hồi URL khi rời màn. Không prefetch. Route TTS dùng chung speech_admission với STT (mặc định 16 job tổng, 4/user), độc lập quota chấm. Dùng playback, tùy chọn giọng và tốc độ trong `speech/`. Chờ sự kiện kết thúc phát thật, kể cả khi nghe chậm. Khi bấm thu trực tiếp, dừng cả mẫu và bản tự nghe. Nếu phát bị chặn/lỗi hoặc iOS yêu cầu thao tác mới, hiện nút “Bắt đầu thu”. Không âm thầm mở mic sau lỗi.
3. Tạo hook trong vùng pronunciation, tái dùng worklet PCM16 mono 16 kHz và giao diện VAD có sẵn. Giữ đệm đầu/cuối vừa đủ cho phụ âm. Cắt phần im lặng dư trước khi tạo WAV và tính thời lượng trên số frame thực gửi. Tách phần đóng WAV thuần nếu cần, có test so byte với hành vi cũ. Giới hạn cấu hình đề xuất 6 giây kể từ khi bắt đầu thu, trần cứng 15 giây. Im lặng hoặc chưa đủ frame đọc được thì mời thu lại ngay trên máy.
4. Chỉ mount bộ thu khi view đang hoạt động và phiên VoiceChat đã nhả mic. Khóa thao tác nghe/thu xung đột trong workspace, vô hiệu hóa kết quả của promise xin quyền đến muộn và dừng tracks ngay. Khi tab ẩn, rời view, đổi tài khoản hoặc hủy, dừng tracks/worklet/context, playback, timer, request và thu hồi URL. Kiểm tra thứ tự nhả mic thực tế khi tháo VoiceChat trước khi bật tự thu. Trên trình duyệt không hỗ trợ worklet hoặc từ chối mic, hướng dẫn bật quyền/đổi trình duyệt và cho phép nghe mẫu.
5. Blob chỉ ở RAM trình duyệt, thay lượt thì thu hồi URL cũ, rời màn thì xóa. Không gửi audio sang STT để đoán sai từ. Với retake, nêu lý do an toàn nếu hiểu được, nếu không thì hướng dẫn nghe và thu lại. Chỉ báo “khác từ” khi có tín hiệu được nhà cung cấp xác nhận; IPA khác tự nó chưa đủ căn cứ. Trạng thái chờ, gửi, cần thu lại, lỗi và kết quả có văn bản tiếng Việt, aria-live, focus hợp lý và thao tác bàn phím. Chữ/biểu tượng đi kèm màu. Preview chỉ dùng mô phỏng có nhãn, không xin mic.

## 4. Hợp đồng EngMate và biên tin cậy

Đường dẫn đề xuất **nội bộ EngMate**: POST `/api/pronunciation/attempts/{attempt_uuid}?reference_id=…&chunk_id=…`. Body nhị phân `audio/wav`. Owner lấy từ phiên xác thực; text và tham số provider lấy ở server. Capability riêng `pronunciation_scoring` mặc định false. Yêu cầu đồng thời cờ tính năng, khóa, cấu hình URL/path/method/encoding hợp lệ và PRONUNCIATION_CONTRACT_CONFIRMED=true (mặc định false). Kiểm lại điều kiện ở route. Phản hồi cá nhân dùng Cache-Control no-store.

Kiểm xác thực, ID, kích thước khai báo và MIME trước. Đếm byte khi đọc từng phần vào bộ đệm giới hạn trong RAM kể cả khi thiếu Content-Length. Không dùng UploadFile, file tạm hay parser multipart cho đầu vào EngMate. Đề xuất chỉ nhận WAV chuẩn do client EngMate tạo, header PCM kinh điển 44 byte, RIFF/WAVE, fmt rồi data, PCM integer, 1 channel, 16 bit, 16 kHz, block-align 2, byte rate 32000. Kiểm kích thước RIFF/data khớp byte thực, dữ liệu dương, chẵn, không cắt cụt hoặc thừa. Trần byte nội bộ đề xuất 192044 cho 6 giây và bị chặn trên bởi 480044 cho 15 giây. Áp dụng min với giới hạn provider khi biết. Không chuyển mã phía server. Giải phóng tham chiếu bộ đệm trong mọi đường thoát.

Adapter thật chưa được kiểm với Blaze. Chỉ kiểm bằng transport giả. URL gốc, path, method và encoding lấy từ cấu hình, không có giá trị suy đoán mặc định. Dùng httpx client chung, giới hạn byte response, timeout, hủy theo disconnect, không log body hoặc header. Ghim blaze-pronunciation-1, en-GB, strictness 0.3 và denoise false.

Pydantic strict kiểm trường tiêu thụ trước khi ánh xạ: boolean thật, điểm số hữu hạn 0–100, text/IPA đúng kiểu, words và phones có cấu trúc, deleted boolean, thời gian không âm và start_ms ≤ end_ms khi có cặp mốc. Cách biểu diễn mốc cho âm bị xóa cần ví dụ xác nhận. Với lượt thành công kiểm score, model/language, recognized_phones, feedback, words và usage.audio_seconds nguyên không âm. Với retake yêu cầu message và vắng score, không đòi word/phone hoặc usage của lượt thành công. Với ok=false chưa có ngữ nghĩa được xác nhận, xếp vào kết quả chưa xác định. Schema riêng trả trạng thái, mã hướng dẫn hoặc dữ liệu điểm/từ/âm đã chọn. Không trả raw body/message lỗi upstream.

## 5. Giữ hạn mức và chống gửi lặp

Mặc định cấu hình đã duyệt: cờ tắt, 6 giây/bản ghi, 1 lượt đồng thời/user, 8 lần gửi/phút/user, 30 lượt thành công và 90 giây/user/ngày, 300 giây/process/ngày. Ngày theo UTC, cửa sổ phút vẫn tính retake. Triển khai một worker.

- Sau kiểm WAV và trước dispatch, dưới cùng khóa nguyên tử: tra UUID, giữ slot, kiểm cửa sổ phút và giữ trước 1 lượt cùng ceil(số frame/16000) giây ở cả hai ngân sách. Hết hạn mức trả mã cụ thể và thời điểm thử lại. Không lấy thời lượng do client khai báo.
- UUID gắn với owner, tham chiếu và dấu vân tay payload chỉ giữ trong RAM. Bản gửi lại cùng nội dung nhận trạng thái đang xử lý hoặc kết quả đã có. Dùng lại ID với nội dung khác trả conflict. Không tiết lộ attempt của owner khác. Chỉ kết quả cuối chiếm quota thành công. Đối soát theo usage thực, hoàn phần giữ dư. Retake và từ chối xác định trước khi chấm giải phóng phần giữ, vẫn tính lượt gửi vào cửa sổ phút. Usage vượt mức giữ trước thì khóa gửi mới và đối soát sai lệch.
- Timeout, mất kết nối, phản hồi hỏng hoặc hủy sau dispatch có thể đã phát sinh phí. Giữ dự phòng riêng trong trần vận hành, báo “Chưa xác định được kết quả”, không tự gửi lại và không ghi là lượt thành công của người học. Lỗi xác định trước dispatch thì giải phóng toàn bộ dự phòng. Không kế thừa retry tạo job TTS.
- Phương án RAM cần giới hạn rõ vòng đời chống lặp. Đề xuất server cấp UUID qua POST khởi tạo lượt, TTL gửi lần đầu 2 phút; chỉ chấp nhận ID đang có trong registry. Giữ kết quả ngắn hạn 10 phút để client hỏi lại; ID hết hạn hoặc mất sau restart bị từ chối kể cả khi client gửi lại WAV. Chặn số ID khởi tạo và kích thước registry. Không tự sinh attempt mới để retry. Hạn mức ngày trong RAM mất khi restart. Khởi động lại bắt đầu bộ đếm RAM mới. Giữ cờ tắt đến khi chốt bộ đếm bền chỉ chứa lượt/giây trước khi mở thật.

## 6. Mã lỗi và nội dung hiển thị

| Tình huống | Mã EngMate đề xuất | Người học thấy / xử lý |
|---|---|---|
| Tắt tính năng / thiếu cấu hình | scoring_unavailable | Tính năng tạm không khả dụng. |
| Body/MIME/WAV/text tham chiếu sai | invalid_recording / invalid_reference | Chọn lại cụm hoặc thu lại. Chặn tại app. |
| Blaze 400 | scoring_input_rejected | Không thể xử lý bản ghi. Hoàn quota; phân biệt cấu hình/tham số nội bộ nếu có bằng chứng, không dựa vào param voice. |
| Blaze 401 / 403 | scoring_credentials / scoring_permission | Cùng thông báo tạm không khả dụng. Mã riêng để vận hành. |
| 413 từ app hoặc Blaze | recording_too_large | Thu đoạn ngắn hơn. |
| 429 Blaze | provider_busy | Dịch vụ đang bận, thử lại sau. Không tự replay. |
| 500 / timeout / mạng | provider_failure / scoring_timeout / scoring_network | Nêu chưa nhận được kết quả; xử lý dự phòng theo thời điểm dispatch. |
| JSON/schema sai / ok=false chưa rõ | invalid_provider_result / unknown_provider_state | Chưa xác định được kết quả. |
| Hết lượt, giây, cửa sổ phút, slot hoặc trần chung | daily_attempts / daily_seconds / minute_limit / attempt_busy / service_budget | Nêu giới hạn tương ứng và khi nào có thể thử lại. |
| UUID sai nội dung / hết hạn | attempt_conflict / attempt_expired | Không gửi lại bản ghi với mã đó. |

## 7. Lịch sử và riêng tư

**A — đã duyệt:** lịch sử học chỉ trong state của màn đang mở. Kết quả ngắn hạn và bộ đếm kỹ thuật trong RAM server phục vụ chống lặp/quota như trên. Không localStorage, sessionStorage, phân tích hành vi chứa điểm hoặc audio. Đổi lại, người học không xem lại buổi cũ.

Phương án B đã loại khỏi phạm vi. Cổng A không tạo bảng, SQL, installer hoặc tích hợp MySQL.

## 8. Kế hoạch kiểm chứng ngoại tuyến

| Nhóm | Ca phải có trước commit |
|---|---|
| Contract với transport giả | Thành công theo cấu trúc mẫu computer, nhiều từ, âm deleted, retake có lý do/vắng score, usage; sai kiểu, ngoài khoảng, mốc đảo, thiếu trường, JSON hỏng, ok=false. Sinh giá trị giả trong test, không lưu điểm hay bản ghi vào fixture. |
| Lỗi và hủy | Từng mã Blaze 400/401/403/413/429/500, timeout, network, response quá lớn, hủy trước/sau dispatch, mapping tiếng Việt; kiểm số lần gọi, không phụ thuộc tên param trong ví dụ lỗi. |
| WAV và hạn mức | Sinh PCM tổng hợp trong RAM; MIME sai, rỗng, stereo, sai sample rate/bit depth, WAV hỏng, vượt 6 giây cấu hình và vượt 15 giây, streamed body quá lớn. Kiểm chặn trước provider. Giây làm tròn, retake, đặt chỗ đồng thời, đổi ngày, trả dự phòng, budget chung và trạng thái mơ hồ. |
| Quyền và chống lặp | Capability/route khi tắt, thiếu phiên, sai owner, reference giả, UUID đồng thời/lặp/hết hạn, restart, replay khác payload. Kiểm quota và số lần dispatch. |
| Riêng tư | Spy log và cơ chế file tạm trên cả đường thành công/lỗi. Không khóa/audio/điểm/feedback trong log, cache HTTP hay storage trình duyệt. XSS feedback chỉ hiện chữ. |
| UI và nội dung | Vitest với getUserMedia, AudioContext/worklet, MediaRecorder khi kiểm đường cũ, playback và fetch giả. Đồng ý, tự thu tắt/bật, nghe chậm, TTS chưa kết thúc, quyền đến muộn, tab nền, chuyển view, cleanup URL/tracks, retake, đổi cụm, điểm tổng, ngưỡng chưa duyệt, keyboard/aria, preview. Validator kiểm cả bộ hợp lệ và mẫu lỗi. |

## 9. Hiệu chỉnh thật và cổng bàn giao

Đề xuất script smoke chỉ chạy thủ công sau duyệt riêng bằng văn bản. Yêu cầu cờ xác nhận tính phí, số lượt tối đa, tổng giây làm tròn từng lượt và ngân sách tiền theo đơn giá đã xác nhận. Kiểm toàn bộ danh sách trước khi gửi, giữ trước chi phí xấu nhất trước mỗi lượt, dừng khi gặp trạng thái tính phí chưa rõ. Không tự retry. Người duyệt chuẩn bị ngoài repo các mẫu có đồng ý: từ đơn đúng/sai, cụm 2–4 từ, nói rất nhỏ, ồn, im lặng, sai từ và câu ngắn tối đa khoảng 6 từ chỉ trong thử nghiệm. Đối chiếu en-GB/en-US, strictness, denoise, dấu câu/số/viết tắt, retake, usage, độ trễ và khả năng xử lý câu ngắn. Kiểm mic, loa, chuyển nền trên mobile/iOS riêng. Hiện chưa chạy bước nào trong mục này.

| Cổng | Tệp dự kiến và điều kiện dừng |
|---|---|
| A · Backend | `backend/app/{api,schemas,services}/pronunciation*.py`, content/validator, `core/config.py`, `api/routes.py`, `main.py`, `.env.example`, tests backend. Lịch sử A không thêm SQL/installer. Kiểm lock trước lệnh nặng; Ruff, Black, mypy, toàn bộ test, coverage tổng ≥80% và báo riêng module mới. Rà cached diff theo path, bí mật, đường dẫn, UTF-8, diff --check, stat. Commit **feat(pronunciation): add shadowing scoring backend** có thân, chạy đủ hook rồi dừng cho rà. |
| B · Frontend | `frontend/src/pronunciation/` cho hook, view, API, CSS và test; nối tối thiểu vào TutorWorkspace, capability types và preview. Lint, tsc, Prettier, Vitest, build, rà diff như A. Kiểm sáng/tối, desktop/mobile, reduced motion; ảnh mẫu nếu chạy được trong các cổng cho phép. Commit **feat(pronunciation): add shadowing practice UI** có thân. |
| Tài liệu | Sau B cập nhật các khối liên quan trong README, API, kiến trúc, CHANGELOG, DECISIONS, TESTING, REQUIREMENTS và mục Agent P của STATUS. Chỉ ghi ngày kiểm chứng thật cho việc đã kiểm. |

## 10. Quyết định cần duyệt

1. **Hợp đồng Blaze:** cần URL/path/method/encoding, trần byte và text, rate limit, giá/quota, lưu audio/điều khoản, ok=false, idempotency và độ trễ. Cần thêm ví dụ âm deleted và retake để chốt các trường có thể vắng. Khi chưa đủ thông tin, chỉ kiểm giao diện adapter bằng transport giả.
2. **Sản phẩm đã duyệt:** lịch sử A, en-GB, strictness 0.3, denoise false, tự thu tắt và trung bình đều các cụm gắn nhãn “tính từ các cụm”. Ngưỡng chất lượng còn chờ hiệu chỉnh.
3. **Chi phí:** các hạn mức mục 5 đã duyệt. Bộ đếm bền SQLite chỉ ghi lượt/giây (`PRONUNCIATION_USAGE_DB_PATH`) và script smoke thủ công có trần ngân sách (`scripts/smoke_pronunciation.py`) đã hoàn tất và kiểm ngoại tuyến (14/12/2026). Trước mở thật vẫn cần chốt hợp đồng Blaze thật, điều khoản dữ liệu và ngân sách riêng cho smoke.
4. **Cổng 1 đã duyệt:** triển khai backend, kiểm bằng transport giả và dừng sau Cổng A.
