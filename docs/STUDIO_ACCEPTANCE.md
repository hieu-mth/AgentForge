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
