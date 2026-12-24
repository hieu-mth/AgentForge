# Video Gateway trong AgentForge

Studio phân biệt **Sáng tạo kịch bản** với **Tạo chuyển động**. GPT, Claude và các API văn bản tương thích có thể viết storyboard, hành động, góc máy và chỉ dẫn chuyển động. Chỉ endpoint thực sự trả về clip mới được gán cho **Tạo chuyển động**. Đổi model điều phối không tự đổi model render.

## Thêm model video

1. Vào **Model → Đăng ký model → Cloud → Video Gateway (tùy chọn model)**. Nhập URL gốc HTTPS của gateway do bạn tin cậy và API key của chính gateway đó. Nhập Model ID do gateway công bố, đúng loại đầu vào và số giây thật mà gateway/provider sinh hoặc tính phí cho mỗi lượt (2–15 giây cố định).
2. Vào **AI điều phối**, phân công hồ sơ cho **Tạo chuyển động** nếu muốn dùng tuyến được gán; với nhiều hồ sơ, cũng có thể chọn phương thức và model ở Studio. Hồ sơ **Chỉ ảnh** đi theo tuyến kết hợp (cần model tạo ảnh), **Chỉ văn bản** đi theo cloud trực tiếp. Đăng ký hoặc xem trước hồ sơ không gửi yêu cầu sinh video.
3. Kiểm tra quyền gọi cloud, FFmpeg/ffprobe và ngân sách. Duyệt storyboard rồi mới render. Trần giây của Studio không phải trần tiền; kiểm tra giá và quota ở gateway. Tuyến chuyển ảnh sẽ gửi ảnh tham chiếu tới gateway; chỉ dùng với dữ liệu bạn đồng ý chia sẻ.

Video Gateway không nhận thẳng API chat hoặc API video có giao thức khác. Với API khác schema, một bridge nhỏ do bạn chạy phải chuyển request/response giữa hai giao thức. Mỗi Model ID mới không cần sửa AgentForge nếu gateway đã hỗ trợ nó. Các adapter ComfyUI, LTX API, BigModel và Agnes giữ nguyên.

## Hợp đồng HTTPS cho người tích hợp

URL gốc ví dụ: `https://video.example.com/v1`. Chỉ HTTPS cổng 443, DNS công khai, xác thực Bearer, không redirect. Không cho phép AI tự chọn URL hoặc key. Endpoint phải giới hạn tần suất, chi phí và các model mà tài khoản được dùng.

- `POST /jobs` nhận JSON. Ví dụ: `{"model":"vendor/model-id","prompt":"Bắp quay đầu về phía chiếc túi","duration_seconds":5,"input_mode":"text-to-video"}`. Với `image-to-video`, thêm `image_base64` là bytes PNG hoặc JPEG (tối đa 5 MiB, 12 megapixel) và `image_mime` tương ứng. Trả HTTP 202 cùng `{"id":"<UUID v4 chữ thường>","model":"vendor/model-id"}` sau khi chấp nhận yêu cầu. Gateway cấp UUID riêng cho từng job, lưu ánh xạ với job ID của nhà cung cấp và không tự gửi lại POST khi kết quả chưa rõ.
- `GET /jobs/{id}` trả HTTP 200 và cùng `id`/`model`, thêm `status` là `processing`, `failed` hoặc `completed`. Với `completed`, thêm `video_url` là URL HTTPS tải MP4 công khai hoặc có chữ ký, không cần Bearer header và không redirect. Chỉ báo hoàn thành khi video tải được, landscape, và đủ số giây đã yêu cầu.
- Studio chuẩn hóa hình sang 1280×720/24 fps, kiểm tra thời lượng, giải mã và ghi SHA trước khi ghép timeline. Không giữ audio gốc của gateway trong tuyến này; dùng Audio Director hoặc WAV hậu kỳ. Khi POST chưa rõ có thu phí hay không, Studio giữ ledger để đối soát, không tự gửi lại.

Prompt chuyển động mới ưu tiên động tác, các mốc bố cục cố định và trạng thái
đầu/cuối trong giới hạn adapter thực tế. Tuyến chỉ văn bản cần thêm mô tả
hình ảnh; tuyến dùng ảnh nguồn không lặp lại toàn bộ prompt tạo ảnh.
Với model giới hạn ngắn, diễn đạt súc tích phần hành động và trạng thái vì
nội dung dài có thể bị rút gọn. Job đã bị từ chối chỉ được thử lại khi
payload khớp đúng mã băm đã lưu, kể cả payload cũ trước khi đổi cách tạo prompt.

Xem [Cloud video](CLOUD_VIDEO.md) về duyệt, ngân sách và đối soát.
