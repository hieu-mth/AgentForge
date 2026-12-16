"""Prepare a bounded, metadata-free owner image without invoking any model."""
import base64
import binascii
import io

MAX_UPLOAD = 5 * 1024 * 1024
MAX_POST_BODY = 7 * 1024 * 1024
MAX_PIXELS = 12_000_000
FRAME_SIZE = (1280, 720)


def normalized_png(encoded):
    if not isinstance(encoded, str) or not 1 <= len(encoded) <= 4 * ((MAX_UPLOAD + 2) // 3):
        raise ValueError("Chọn ảnh PNG hoặc JPEG tối đa 5 MiB.")
    try:
        raw = base64.b64decode(encoded, validate=True)
    except (ValueError, binascii.Error):
        raise ValueError("Dữ liệu ảnh không hợp lệ.") from None
    if not 1 <= len(raw) <= MAX_UPLOAD:
        raise ValueError("Chọn ảnh PNG hoặc JPEG tối đa 5 MiB.")
    try:
        from PIL import Image, ImageOps
    except ImportError:
        raise ValueError("Cần cài phần media của AgentForge để đọc ảnh.") from None
    try:
        with Image.open(io.BytesIO(raw), formats=("PNG", "JPEG")) as source:
            if source.width * source.height > MAX_PIXELS or getattr(source, "n_frames", 1) != 1:
                raise ValueError("Chọn ảnh tĩnh tối đa 12 megapixel.")
            image = ImageOps.exif_transpose(source).convert("RGBA")
            image = ImageOps.contain(image, FRAME_SIZE, method=Image.Resampling.LANCZOS)
    except (OSError, Image.DecompressionBombError, SyntaxError):
        raise ValueError("Không giải mã được ảnh PNG hoặc JPEG.") from None
    # A new canvas prevents embedded metadata (EXIF/ICC/text) from surviving.
    canvas = Image.new("RGB", FRAME_SIZE, (16, 16, 16))
    offset = tuple((extent - length) // 2 for extent, length in zip(FRAME_SIZE, image.size, strict=True))
    canvas.paste(image, offset, image)
    with io.BytesIO() as result:
        canvas.save(result, format="PNG")
        return result.getvalue()
