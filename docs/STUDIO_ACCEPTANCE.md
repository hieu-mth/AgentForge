# Nghiệm thu Studio bằng phim thật

Mục tiêu là một phim hoàn chỉnh 120–180 giây, không phải một lần gọi model dài vài phút.
Chấm kỹ thuật, chất lượng biên tập và hiệu quả kênh riêng. Không dùng kết quả CI để
khẳng định một phim đạt chất lượng hoặc kiếm được tiền.

## Cổng 1: ba shot có cùng nhân vật và đạo cụ

Dùng bộ ảnh mèo được Owner duyệt, một mèo thứ hai dễ phân biệt và một điện thoại
màu xanh. Giữ nguyên kịch bản, bản ảnh, tỷ lệ xuất, các tiêu chí chấm và seed nếu
model hỗ trợ khi so sánh hai phương án. Trong Studio, chọn đạo cụ và bối cảnh
riêng với nhân vật; mục đã khóa trên storyboard là mô tả dùng để lập cảnh, không
phải ảnh gửi đi hoặc chứng nhận giữ được vật thể. Đi theo thứ tự:

1. **6 giây, trung cảnh:** mèo đi tới cạnh ghế, quay nhìn điện thoại màu xanh.
2. **6 giây, máy quay thấp:** mèo đi khuất sau chân ghế rồi xuất hiện lại, vẫn đúng
   dấu hiệu nhận diện, hướng di chuyển và vị trí điện thoại.
3. **6 giây, góc đối diện:** mèo thứ hai bước vào khung hình; mèo đầu đẩy nhẹ
   điện thoại. Đạo cụ phải phản ứng đúng với lực chạm, không tự đổi màu hoặc biến mất.

Chỉ chạy model đã sẵn sàng và được phép dùng ảnh tham chiếu đó. Ưu tiên một phương án
nhẹ để xem nhịp; chỉ so với một phương án chất lượng cao khi giá, trần chi và quyền gửi ảnh
đã rõ. Không tự chạy nhiều nhà cung cấp, dùng tài khoản khác hoặc tự fallback.
Giữ lại cả shot bị loại; tối đa một lượt làm lại được duyệt cho mỗi shot thử.
Nếu đã tạo lại một shot, mở storyboard → **So sánh take trước · vN** để xem
clip nguồn của đúng shot ở hai phiên bản khác nhau. Không tự chọn take,
khôi phục phiên bản hoặc tạo lại clip. Chỉ hiển thị khi lịch sử còn checkpoint
motion và adapter đã khóa; clip thiếu hoặc thay đổi sẽ không phát, không
thay bằng bản mới.

### Kiểm tra âm thanh trước khi duyệt storyboard

Khi bản dựng chuyển động không dùng tiếng gốc của model, Studio đặt các frame đã
chọn vào đúng nhịp FPS của storyboard; không nội suy hoặc tự chọn lại đoạn.
Đường dùng tiếng gốc của model giữ cách dựng theo mốc thời gian của clip nguồn.
Chưa nghiệm thu đồng bộ hình/tiếng với clip nguồn có nhịp frame không đều trên
đường tiếng gốc; cần xem và nghe bản xuất trước khi duyệt.

Ghi chú tiếng động trong kịch bản không tạo track âm thanh. Với clip không thoại,
chọn **Kiểm tra âm thanh → Không lời thoại → AI lập kế hoạch âm thanh**. Đặt
WAV 16-bit PCM đã có quyền sử dụng vào `workspace/audio-library` để lập cue hiệu
ứng, môi trường hoặc nhạc; không cần cài giọng đọc chỉ để có tiếng động.
Kiểm tra cue chưa xử lý trước khi duyệt. Một kế hoạch không có cue không tạo
track im lặng giả. Sau khi dựng, kiểm tra track thật và nghe các điểm nhấn trên
timeline; tải SRT riêng nếu cần phụ đề.

## Cổng 2: tăng độ dài theo từng mức

- Xem clip thử ở tốc độ thường, rồi kiểm tra các điểm cắt. Chỉ đạt khi không có lỗi
  nghiêm trọng về nhận diện, hình thể, chuyển động, vật lý, vị trí vật thể hoặc âm thanh.
- Làm một phân đoạn 45–60 giây trước, có mở đầu, diễn biến và kết thúc. Nếu chất
  lượng giảm ở ranh giới shot, sửa cách chia cảnh hoặc giữ frame nối trước khi mở rộng.
- Sau đó dựng phim 120–180 giây từ các phân đoạn đã duyệt. Tái sử dụng clip đã qua
  kiểm tra và lưu phiên bản từng shot. Không nâng giới hạn Studio, lặp clip hoặc
  kéo thời lượng chỉ để đạt con số. Chỉ khóa master sau khi xem từ đầu đến cuối.
- Xem riêng master và bản dọc. Nếu bản dọc che/chật chủ thể hoặc không tận dụng
  được khung hình, làm lại bố cục. Viền đen của lệnh xuất dọc chỉ giữ nội dung,
  không thay thế khâu thiết kế khung hình dọc.

## Bằng chứng phải lưu

- Theo shot: phiên bản kịch bản/storyboard, SHA bộ ảnh và đầu ra, model/provider,
  ID job, seed nếu có, thời gian chờ/render, số giây sinh/giữ, lý do loại, chi phí
  thực ghi trên hóa đơn khi có. Với local, ghi đỉnh VRAM/RAM/Windows commit.
- Theo phim: master, bản dọc, phiên bản phụ đề và bản ghi kiểm tra decode, thời lượng,
  frame, nhạc/giọng có quyền sử dụng. Người xem chấm nhận diện, chuyển động, câu chuyện
  và âm thanh (mục tiêu từ 4/5 từng mục, không lỗi nghiêm trọng).
- Sau đăng thủ công: đo xem tiếp/hoàn thành, phản hồi và số liệu doanh thu thực nếu có.
  Không gọi một clip “viral” trước khi có dữ liệu khán giả; không tự đăng hay tiêu tiền.

Xem [quy trình sản xuất](PRODUCTION.md) để tái sử dụng receipt, kiểm tra mẫu frame,
soát đầu ra FFmpeg và chuẩn bị handoff.

### Ghi kết quả cổng 1 bằng lệnh local

Đặt JSON, các file tham chiếu và MP4 cùng thư mục (có thể ở thư mục con).
Ví dụ manifest một shot đang chờ xem. Mỗi cấu hình so sánh có manifest riêng;
giữ nguyên phiên bản thử, mã SHA ảnh và tỷ lệ khung hình giữa các lượt.

```json
{
  "trial": "studio-occlusion-v1",
  "aspect": "9:16",
  "references": {"lead": "cat-a.png", "second_cat": "cat-b.png", "blue_phone": "phone.png"},
  "attempts": [{"shot": "approach", "clip": "approach-1.mp4", "model": "provider / exact model version"}]
}
```

Chạy `python -m scripts.studio_film_benchmark path/to/trial.json`. Lệnh chỉ đọc
file local, xác minh decode bằng FFmpeg/ffprobe và xuất JSON. Dùng mã SHA trong
kết quả để ghim phần chấm tay vào đúng MP4; thêm hai shot `occlusion` và `reverse`.
Sau khi xem toàn bộ mỗi shot, điền `review` dạng:

```json
{"sha256": "<SHA MP4>", "scores": {"identity": 4, "motion": 4, "continuity": 4,
 "framing": 4, "audio": 4}, "critical": false, "note": "Không có lỗi nghiêm trọng"}
```

Nếu loại shot, ghi lý do trong `note`, giữ lượt loại trong manifest. Ghi
`runtime_seconds`, `job_id`, `seed`, `cost_usd` nếu biết. Thiếu chi phí thì để
trống, không điền 0 thay cho số chưa biết. Chi phí mỗi giây giữ lại tính cả lượt
loại và chỉ hiện khi cổng đạt và có đủ số tiền. Mã thoát 0 là đạt cổng shot,
1 là chưa đạt/chưa chấm, 2 là đầu vào lỗi. Cổng này **không** thay việc xem cả
chuỗi ở tốc độ thường và kiểm tra các điểm cắt.

### Đối chứng ảnh tổng hợp và một ảnh đúng góc

Trong Studio, chọn Bắp từ thư viện (có thể chọn thêm một mèo diễn cùng), bật
ảnh tham chiếu cho Bắp và chọn **Một ảnh theo góc máy**. Cần ảnh chân dung và
ít nhất một ảnh riêng khác; ảnh tổng hợp không thay thế ảnh riêng. Storyboard
hiện ảnh dự kiến cho từng shot có Bắp. Nếu storyboard được lập trước khi gán
model, với kịch bản có mốc cảnh rõ ràng, bước kiểm tra giới hạn model còn
đối chiếu bộ ảnh đã khóa và cấu hình model tạo ảnh. Timeline khớp không
có nghĩa model hỗ trợ tham chiếu. Khi đổi hồ sơ model tạo ảnh, kiểm tra
lại trước khi duyệt; đây vẫn là kiểm tra local/metadata, không chạy model. Nếu mô tả góc không rõ hoặc thiếu ảnh,
Studio dùng ảnh chân dung. Vào **Sửa cảnh → Ảnh tham chiếu cho shot** để chọn
lại. Bản nháp cũ dùng chân dung và ảnh toàn thân như trước.

Thử **Ảnh tổng hợp (đối chứng)** trong bản nháp khác từ cùng bộ ảnh. Trước khi
duyệt, đối chiếu đúng shot, prompt ảnh/chuyển động, mô tả bối cảnh, thời lượng,
tỷ lệ, model và seed (nếu provider hỗ trợ); đừng so hai storyboard viết lại với
nhau. Ví dụ với shot thấp ngang tầm mèo: cố định điện thoại ngay chân ghế,
để Bắp khuất rồi xuất hiện, và mô tả rõ điện thoại chỉ trượt sau khi chân Bắp
chạm vào. Giữ sơ đồ bối cảnh giống nhau ở góc quay đối diện.

Kiểm tra nhận diện ở keyframe lẫn video (đặc biệt trước/sau khi Bắp khuất),
chuyển động chân và vị trí điện thoại. Biên nhận Studio ghi vai trò và SHA của
ảnh đã khóa cho mỗi shot ở chế độ theo góc. Nếu model tạo ảnh chưa nhận được
ảnh tham chiếu hoặc chưa có quyền gửi ảnh, dừng ở storyboard; không đổi model
hay tuyến sản xuất ngầm. Một ảnh riêng chỉ tốt hơn ảnh tổng hợp nếu clip thật
cho thấy điều đó.


### Khóa sơ đồ bối cảnh trước khi đổi góc

Trong storyboard, vào **Sửa sơ đồ bối cảnh** từ một shot và đặt các mốc nhìn từ
trên xuống: chân ghế ở Giữa · Giữa, điện thoại xanh ở Gần · Phải. Chọn cùng sơ đồ
cho các shot dùng chung bối cảnh. Giữ hệ quy chiếu nhìn từ trên xuống, kể cả khi
trái/phải trên màn hình đổi vì góc máy. Nếu đạo cụ chủ ý đổi vị trí, điều chỉnh
sơ đồ trạng thái đầu của shot sau thay vì áp sơ đồ cũ cho nó.

Sơ đồ được khóa cùng storyboard, có trong biên nhận và được đưa vào chỉ dẫn
tạo ảnh/chuyển động. Đây là chỉ dẫn bằng chữ theo sơ đồ, không phải ảnh đầu vào
hay ràng buộc hình học. Khi xem clip, vẫn phải kiểm tra vị trí và hướng đi ở
hai phía của điểm cắt.

### Chấm hành động bằng mốc thời gian của clip thật

Trong **Sửa cảnh → Dấu hiệu kiểm cảnh**, ghi điều nhìn thấy được, chẳng hạn
“Điện thoại chỉ bắt đầu trượt sau khi chân Bắp chạm vào”. Tiêu chí được lưu
trong storyboard và biên nhận; không phải câu lệnh thay đổi prompt hay kết
luận từ AI. AI chỉ đọc frame mẫu và không thể xác nhận các việc xảy ra giữa
hai frame.

Khi nghiệm thu hai phương án thật, đặt `trial` thành `studio-occlusion-v2`.
Giữ các điểm và SHA MP4 như cũ, thêm `review.action_evidence` cho mỗi lần thử
sau khi xem toàn bộ shot. Ví dụ với shot `reverse`:

```json
{"verdict":"PASS","observed_seconds":{"phone_still":0.9,"paw_contact":2.1,"phone_slides":2.3},"note":"Điện thoại đứng yên đến khi chân mèo chạm, rồi mới trượt."}
```

Với `approach`, dùng `cat_arrives` rồi `looks_at_phone`. Với `occlusion`,
dùng `cat_hidden` rồi `same_cat_reappears`. Mốc phải nằm trong clip và tăng
theo thứ tự dự kiến. Nếu xảy ra sai thứ tự, ghi `FAIL`; nếu bị khuất, không
đủ khung hình hoặc không chắc là cùng một mèo, ghi `UNSEEN` và giải thích.
Không suy ra PASS từ một tấm ảnh. Công cụ kiểm tra mốc do người xem ghi, không
tự nhận diện chúng. Bản `v1` còn đọc được báo cáo cũ nhưng không thay cho
nghiệm thu hành động ở bản `v2`.

### Chỉ một nhân vật: Bắp và điện thoại xanh

Nếu chỉ thử Bắp, dùng trial riêng `studio-occlusion-v2-lead-only`. Chỉ cần
hai ảnh tham chiếu khác nhau: `lead` là ảnh Bắp, `blue_phone` là ảnh điện
thoại xanh. Không thêm vai `second_cat`, cũng không lấy ảnh Bắp điền vào vai
mèo thứ hai. Hai trial `studio-occlusion-v1` và `studio-occlusion-v2` vẫn
bắt buộc đủ ba ảnh tham chiếu khác nhau.

```json
{
  "trial": "studio-occlusion-v2-lead-only",
  "aspect": "16:9",
  "references": {"lead": "bap.png", "blue_phone": "phone.png"},
  "attempts": [{"shot": "approach", "clip": "approach-1.mp4", "model": "provider / exact model version"}]
}
```

Giữ Bắp là con mèo duy nhất trên cả ba shot khoảng 6 giây. Xem từng MP4
và ghi cùng mốc `action_evidence` như V2: Bắp tới rồi nhìn điện thoại;
Bắp khuất rồi chính Bắp xuất hiện lại; điện thoại đứng yên, chân Bắp chạm
rõ, rồi điện thoại mới trượt. Nếu không nhìn thấy mốc chạm, ghi `UNSEEN`;
nếu điện thoại trượt trước khi chạm, ghi `FAIL`. Vẫn chấm đủ năm mục,
ghi lỗi nghiêm trọng và ghim SHA của đúng MP4 như V2. Lệnh chấm offline
không tự nhận diện Bắp hoặc xác nhận chất lượng cả phim.

### Bắp: thử ngắn trước, chấm ba clip 6 giây sau

Trên máy chạy Studio, dùng Python của AgentForge (3.13 trở lên) và chạy từ
thư mục AgentForge:

```powershell
python -m scripts.studio_film_benchmark --preflight
python -m scripts.studio_film_benchmark --preflight --strategy auto
```

Lệnh đầu đọc tuyến **Theo model đã phân công**; lệnh sau chỉ liệt kê các phương
án đã cấu hình, không tự chọn, đổi tuyến hay gọi model. Báo cáo phân biệt
`short_probe` (một slot 2 giây) với `lead_only_benchmark` (một slot 6 giây,
nguồn khoảng 6 giây). `declared_source_seconds` là thời lượng theo cấu hình,
không phải MP4 đã tạo. Tuyến video trực tiếp từ chữ không tính là có đầu vào
ảnh Bắp, kể cả khi cùng model có tuyến ảnh → video riêng. Nếu thiếu FFmpeg
hoặc ffprobe, công cụ ghi rõ tên thiếu.

`metadata_compatible` chỉ xét cấu hình tuyến/quyền hiện có, công cụ local và
hợp đồng thời lượng/đầu vào. Không kiểm tra API key, máy chủ model, VRAM/tốc
độ, chất lượng ảnh Bắp hay quyền gửi ảnh. Mã thoát preflight 0
(`BENCHMARK_METADATA_COMPATIBLE`) nghĩa là có ít nhất một tuyến thỏa điều kiện
cấu hình cho bài 6 giây. `runtime_status` vẫn là `NOT_CHECKED`: lần chạy thật
có thể lỗi hoặc cho kết quả chưa đạt. Mã 1 là chưa có tuyến trong phạm vi thỏa
cấu hình bài 6 giây (bài thử ngắn có thể vẫn phù hợp), 2 là đầu vào/cấu hình lỗi.

- **CogVideoX-Flash:** adapter Studio hiện yêu cầu nguồn 5 giây; đủ phủ một
  slot 2 giây nhưng không phải nguồn 6 giây. Đừng suy ra shot ngắn làm giảm
  số giây nhà cung cấp tính phí.
- **LTX preset local của Studio:** 49 frame ở 24 fps, khoảng 2,04 giây mỗi
  nguồn. Các workflow ComfyUI cấu hình được hiện cũng bị giới hạn tối đa
  5 giây trong Studio. Đó là giới hạn hợp đồng của AgentForge, không phải
  bằng chứng về khả năng phần cứng hay model ngoài Studio.

**Thử nhanh 12 giây:** vào **Video Studio → Bàn dựng → Tạo video mới**.
Ở **Nhân vật → Chọn từ thư viện**, chỉ chọn Bắp. Dùng điện thoại xanh không
logo và một phòng có chân ghế cố định; nếu đã đăng ký, chọn trong **Đạo cụ
và bối cảnh**. Chọn **Có chuyển động**, **Nhập thủ công → 12 giây**, **Duyệt
ảnh trước khi tạo chuyển động**. Chỉ dùng ảnh Bắp nếu tuyến hỗ trợ và bạn
có quyền sử dụng.
Các mốc dưới dùng cú pháp cảnh của Studio; khi duyệt kiểm tra thực tế đã ra
sáu slot khoảng 2 giây, đúng vị trí điện thoại và không có mèo thứ hai:

```text
Cảnh 1 (0–2 giây): Ngang tầm Bắp. Bắp nằm cạnh chân ghế, liếc điện thoại xanh đứng yên.
Cảnh 2 (2–4 giây): Máy cố định. Bắp bước một bước về phía chân ghế; điện thoại không di chuyển.
Cảnh 3 (4–6 giây): Máy thấp. Bắp khuất sau chân ghế; điện thoại vẫn ở vị trí cũ.
Cảnh 4 (6–8 giây): Bắp xuất hiện lại từ phía bên kia chân ghế, cùng diện mạo và hướng đi.
Cảnh 5 (8–10 giây): Thấy rõ chân Bắp chạm mép điện thoại trước; điện thoại mới trượt nhẹ.
Cảnh 6 (10–12 giây): Điện thoại dừng. Cận mặt Bắp nhìn theo, rồi cắt.
```

Xem đúng bản MP4 ở 1×: kiểm tra nhận diện, điện thoại chỉ trượt sau khi thấy
chạm, các điểm nối không nhảy vị trí và tiếng động (nếu có) đúng mốc. Ghi
là **thử luồng ngắn**, không chấm bằng manifest 3×6 giây. Một bản dựng Bắp
đã có đủ hình và tiếng vẫn dùng được để xem và thử xuất dọc; không gọi lại
model chỉ để chạy preflight.

**Chấm 3×6 giây:** chỉ chuyển sang khi có tuyến ảnh → video được cấu hình
cho nguồn gần 6 giây, ảnh và chi phí đã được phép, và mỗi clip thật đã giải
mã được ở độ dài 6 ± 0,25 giây. Dùng ba clip nguồn cho `approach`,
`occlusion`, `reverse` theo mục Bắp ở trên. Không ghép các clip 2 giây,
lặp, chèn thêm khung hoặc đổi tốc độ để đủ thời lượng. Nếu chưa có nguồn
đúng thì giữ kết quả thử ngắn, chưa đánh dấu đạt cổng.

### Bản dọc MP4 để xem trước khi đăng

Trong **Video Studio**, mở một video đã dựng có biên nhận, chọn **Xuất clip
dọc 9:16**. Từng cảnh có thể giữ trọn khung (thêm viền) hoặc cắt sang trái,
giữa hay phải. Nếu bản dựng có SRT đã xác minh, có thể chọn **In phụ đề lên
bản dọc**. Chọn **Tạo bản dọc để xem**, xem đúng file vừa xuất rồi tải MP4.
Phụ đề dọc dùng chính lời trong timeline; hãy xem cả có tiếng và tắt tiếng
để kiểm tra chữ, hành động, khung cắt và nhịp ở điểm nối. **Nhịp bản xuất**
để mặc định 1×. Chỉ chọn 1,25× nếu chuyển động đã tự nhiên nhưng nhịp tổng
thể còn chậm. Khi chọn, FFmpeg tăng cùng lúc hình, tiếng và phụ đề in trên
bản dọc; không đổi MP4/SRT gốc. Tùy chọn này khác **Tốc độ xem**, vốn chỉ
đổi cách phát preview.

Cần chế độ công cụ local và FFmpeg/ffprobe; in chữ cần gói media (Pillow)
và font Arial hoặc DejaVu Sans có dấu tiếng Việt. Không cần GPU/model, không thay bản MP4 gốc, SRT hay
trạng thái duyệt, và không tự đăng. Bản dọc được lưu riêng cho từng video
và biên nhận nguồn; cùng cấu hình đã xuất thì dùng lại đúng bản đó.

**Nếu Bắp quay đầu muộn:** mở **Chọn đoạn từ clip nguồn** trong phần xuất
dọc, chọn cảnh và xem clip đầy đủ ở tốc độ thường. Ví dụ cảnh dài 2 giây
đang lấy 0–2 giây đầu từ clip 5 giây, nhưng Bắp quay đầu ở giây 2,5. Kéo
**Điểm đầu** tới giây 2 để lấy 2–4 giây, hoặc tạm dừng ở vị trí muốn lấy rồi
bấm **Chọn từ đây**. Chọn **Tạo bản dọc để xem** và kiểm tra đoạn nối cùng tiếng
“soạt”. Mốc phụ đề và hiệu ứng không tự dời theo hành động. **Về đầu clip**
bỏ thay đổi của cảnh đó. Đóng trình xem không thay đổi bản dựng gốc.

Có thể đổi tối đa 4 cảnh mỗi bản dọc. Cần clip nguồn đã xác minh, còn đủ
khung hình và không thuộc cặp cảnh nối tiếp. Không cho đổi đoạn khi bản dựng
dùng tiếng gốc của model video. Không cần gọi lại model để chọn đoạn.

**Nếu video không nghe thấy tiếng:** xem cảnh báo ngay dưới trình phát.
Bản dọc kiểm tra đúng MP4 sẽ tải. Nếu có track nhưng chưa chắc có tiếng,
bấm **Kiểm tra tiếng bản dọc** (hoặc **Kiểm tra tín hiệu âm thanh** ở bản
dựng). Công cụ chạy FFmpeg cục bộ và chỉ phân biệt không có track, tín hiệu
không vượt −50 dBFS hoặc có tín hiệu trên ngưỡng. Kết quả _có tín hiệu_ không
chứng minh tiếng “soạt” đến đúng lúc hay thoại rõ. Không đổi tệp, không gọi AI.
Với bản đang chờ duyệt, dùng **Chỉnh âm thanh** để thêm WAV cục bộ rồi nghe
lại ở 1×. Có thể xuất video im lặng nếu đó là chủ ý.

**Lưu đúng phiên bản dọc để dùng sau:** với bản dựng gốc đã duyệt, xem clip 9:16,
mở **Lưu hồ sơ bản dọc trên máy** và xác nhận đã xem đúng MP4 và có quyền
dùng hình/tiếng. Clip và bản dựng gốc vẫn tách riêng. Trong **Kênh xuất
bản → Hồ sơ bản dọc trên máy**, tải đúng MP4 đã xem. Tệp dọc có tên
`clip-doc-<16 ký tự đầu SHA>.mp4`; bản dựng gốc là file riêng để đối chiếu.
Mở **Chuẩn bị đăng thủ công** để kiểm tra khung, tiếng và phụ đề, soạn/sao
chép mô tả không lưu và mở TikTok Studio, YouTube Studio hoặc Meta Business
Suite. AgentForge không gửi file hay mô tả sang nền tảng và không xác minh
điều kiện kiếm tiền. Đây không phải hồ sơ upload YouTube; không có SRT đi
kèm bản dọc. Clip đã xuất trước khi có biên nhận dọc vẫn tải được, nhưng
không tự nhận hồ sơ. Nếu byte MP4 hoặc biên nhận đã đổi, mở lại bản dựng
và xuất đúng phiên bản trước khi lưu.

**Sau khi tự đăng:** chọn lại đúng hồ sơ MP4 và mở **Ghi nhận bài đã đăng
thủ công**. Chọn nền tảng, dán đường dẫn HTTPS đến bài đã đăng, nhập ngày
quan sát UTC và lượt xem nếu đã thấy. Dùng URL đầy đủ thay vì đường dẫn
chia sẻ rút gọn TikTok/Facebook. Ô trống là chưa biết, khác số 0. Mỗi bài
có một mốc mỗi ngày UTC; không ghi đè hoặc chuyển bài sang SHA khác.
Với YouTube Shorts, nếu có số liệu **Từ khi đăng** của đúng Short trong
YouTube Studio, nhập thêm **Engaged views** (lượt ở lại qua những giây đầu,
không tính lặp) và **Stayed to watch (%)** (tỷ lệ ở lại thay vì lướt).
Chỉ nhập đúng số nền tảng hiển thị; không suy ra từ lượt xem công khai,
không nhầm với tỷ lệ xem hết và không so ngang ba nền tảng.
[Xem định nghĩa của YouTube](https://support.google.com/youtube/answer/12220281).
Số liệu chỉ do bạn tự ghi, không phải thống kê API hoặc doanh thu đã xác
minh. Nếu file dọc không còn xác minh được, lịch sử vẫn đọc được nhưng
không ghi mốc mới cho file đó.

### Pilot Bắp: tách lỗi ảnh nguồn khỏi nhịp chuyển động

Ở Video Studio, mẫu **Test nhận diện Bắp · 4 giây** là thử nghiệm nhỏ riêng
(2 cảnh × 2 giây, 48 frame/cảnh ở 24 FPS), không thay mẫu 30 giây. Chọn
đúng hồ sơ và nếu model hỗ trợ thì bật dùng ảnh tham chiếu; kiểm tra
ảnh nguồn trước khi tạo chuyển động. Cả hai nhịp dùng cùng góc máy, một
túi không di chuyển; chỉ chấm nhận diện và phản ứng tai/đầu. Mốc kỹ thuật
khớp giới hạn 49 frame của cấu hình LTX hiện hành, không chứng minh runtime
trên máy Owner hoặc chất lượng clip thật.


Dùng kịch bản 12 giây có các dòng đánh số như `Cảnh 1 (0–2 giây): …`,
`Cảnh 2 (2–4 giây): …`. Dòng chỉ có `0–2s | …` là mô tả tự do,
không khóa ranh giới cảnh. Runtime vẫn có thể chia một cảnh thành nhiều
shot: kiểm tra storyboard trước khi duyệt.

1. Bật **Duyệt ảnh trước khi tạo chuyển động**. Ở **Ảnh nguồn chờ duyệt**,
   kiểm tra Bắp, chân ghế và hai túi trước khi chạy model video. Nếu ảnh sai,
   sửa hoặc tạo lại đúng cảnh đó. Có thể dùng ảnh ngang từ máy; kiểm tra ảnh
   đã chuẩn hóa trước lần duyệt mới.
2. Tập trung kiểm tra một cảnh Bắp quay đầu trong bản dựng (nếu tạo bản mới,
   tối thiểu 4 giây và 2 cảnh chuyển động). Giữ cùng ảnh và chỉ dẫn: một lần quay rõ,
   máy quay đứng yên. Trong **Chi tiết AI**, xem model được ghi theo đúng ảnh/clip của cảnh; bản cũ có thể chưa có ghi nhận. Xem ở **1×** trước để kiểm tra mặt, tai, chân và đạo cụ.
   **Tốc độ xem** giúp thử nhịp nhanh hơn, nhưng không đổi file xuất.
3. Kiểm tra tiếng “soạt” đến trước lúc Bắp quay đầu, không bị nhạc che.
   Nếu MP4 không có track âm thanh, gắn WAV/âm thanh hậu kỳ trước khi đánh
   giá nhịp; chữ trong kịch bản không tự tạo tiếng. Chỉ tăng quy mô sau khi
   cảnh ngắn đạt cả hình, hành động và âm thanh.

## Nhập clip quay thật để đăng thủ công

Nếu chuyển động do model tạo chưa tự nhiên, có thể dùng **Kênh xuất bản → Hồ sơ bản dọc trên máy → Nhập clip quay thật từ máy**. Chọn MP4 dọc 9:16 đã xuất sẵn, H.264, tối đa 1080 × 1920 / 30 giây / 16 MiB, AAC hoặc im lặng. Không nhận MOV/HEVC hay MP4 chỉ trông thẳng do cờ xoay; hãy xuất một bản MP4 dọc tương thích trước. Đây là giới hạn nhập của AgentForge, không phải giới hạn của nền tảng đăng.

Phép kiểm tra này chạy FFmpeg trên máy: khởi động AgentForge với `--allow-external-tools` và không tạm dừng vận hành khi nhập. Chỉ đối chiếu các hồ sơ đã lưu thì không cần bật cờ này. AgentForge không gọi AI hay tải clip lên mạng. Xem đủ clip ở 1×, xác nhận quyền dùng hình và tiếng rồi bấm **Lưu clip đã xem**. Chưa bấm lưu thì bản xem trước hết hạn sau 10 phút. File tải lại giữ nguyên byte, kể cả metadata gốc (có thể có vị trí hoặc thông tin thiết bị). Không có “bản dựng gốc” do AgentForge tạo và không có SRT kèm theo; đánh giá nội dung/âm thanh vẫn do bạn xem, không phải kết luận của FFmpeg. Sau khi tự đăng đúng tệp, có thể ghi quan sát thủ công cho chính hồ sơ đó.

### Khi điện thoại xuất MOV, HEVC, cờ xoay hoặc file quá nặng

Giữ nguyên clip gốc. Với clip quay dọc 8–12 giây, ưu tiên xuất một bản mới
**MP4 / H.264 / SDR / 720 × 1280 / 30 fps**, âm thanh AAC nếu cần tiếng.
Kiểm tra bản mới dưới **16 MiB** rồi chọn nó trong AgentForge. Nếu clip gốc
là HDR, chọn xuất SDR bằng trình dựng và xem lại màu trước khi đăng.

Nếu đã có `ffmpeg` trong PowerShell, có thể tạo một bản tương thích từ clip
SDR sau khi chọn đoạn ngắn cần dùng. Thay hai tên tệp dưới đây bằng đường
dẫn của bạn. Lệnh giữ trọn khung, có thể thêm viền đen, không tăng tốc và
không ghi đè file đã có:

```powershell
ffmpeg -v error -n -i ".\Bap-goc.mov" -map 0:v:0 -map "0:a:0?" -map_metadata -1 -map_chapters -1 -vf "scale=720:1280:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=720:1280:(ow-iw)/2:(oh-ih)/2,setsar=1" -r 30 -c:v libx264 -threads 2 -preset medium -crf 21 -maxrate 3M -bufsize 3M -pix_fmt yuv420p -c:a aac -b:a 128k -ar 48000 -ac 2 -movflags +faststart ".\Bap-dang.mp4"
```

Mở `Bap-dang.mp4` để xác nhận đứng đúng chiều, mặt Bắp không bị che, tiếng
“soạt” đến trước phản ứng và clip phát tự nhiên ở 1×. Lệnh bỏ metadata
nguồn thông thường, nhưng không xóa được thông tin hiện trong hình hoặc
âm thanh. Nếu bản mới vẫn vượt giới hạn, cắt đoạn cần giữ ở ngoài
AgentForge rồi xuất lại; không đổi đuôi tệp để thay định dạng.


### Optional identity advice before motion

At IMAGE_REVIEW, a shot with a locked reference and its own source still can use
**AI đối chiếu ảnh nguồn**. The explicit confirmation covers those exact
reference bytes, the source still and shot context if the assigned vision
provider is cloud; no automatic upload or motion dispatch occurs. Local vision
can run without FFmpeg. The bounded labeled sheet is advisory: a visible
species/marking discrepancy can be reported, but absence of a discrepancy
does not verify identity or motion. Owner remains responsible for approval.
The result is bound to the image review receipt, shot ID, source hash and
selected reference revision/roles/hashes and is suppressed for stale receipts.

### Check a join on the assembled master

In **Xem video**, choose **Kiểm tra điểm nối** to load the exact verified
receipt (not estimated storyboard seconds). Select a shot boundary and
**Phát từ trước điểm nối · 1×**. Playback starts from up to one second before
the join using the decoded frame clock; the owner can watch it with sound
and muted, check the character and prop, cue before reaction, and caption
continuity. This does not trim, export, alter the approved master or mark
it reviewed. A stale or inconsistent receipt/timeline disables this shortcut.

### Local motion-change diagnostic

For an exact master with a verified receipt, **Đo khoảng hình ít thay đổi**
runs FFmpeg locally and reports frame-clock intervals of low whole-frame
variation (heuristic -40 dB, at least 0.7 seconds). It does not call AI,
modify video, assert that a cat is frozen or approve a shot. Deliberately
still scenes may be flagged; local subject motion can be missed when the
background moves. Watch the interval with the intended action in mind.
The threshold is a diagnostic starting point, not a quality score.
