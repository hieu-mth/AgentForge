"""Owner-pinned top-down anchors in set coordinates, independent of camera direction."""
import unicodedata

ROWS = ("far", "middle", "near")
COLUMNS = ("left", "center", "right")
CELLS = tuple(f"{row}-{column}" for row in ROWS for column in COLUMNS)
LABEL_LIMIT = 32
MAX_ANCHORS = 6


def normalize(cells):
    if not isinstance(cells, dict) or len(cells) > MAX_ANCHORS or cells.keys() - set(CELLS):
        raise ValueError("Sơ đồ cần tối đa 6 mốc ở đúng ô.")
    result = {}
    used = set()
    for cell in CELLS:
        if cell not in cells:
            continue
        name = cells[cell]
        if not isinstance(name, str):
            raise ValueError("Tên mốc không hợp lệ.")
        name = unicodedata.normalize("NFC", name).strip()
        if (not name or len(name) > LABEL_LIMIT or any(c in "[];" or unicodedata.category(c).startswith("C") for c in name)
                or name.casefold() in used):
            raise ValueError("Mỗi mốc cần tên riêng, không quá 32 ký tự và không chứa dấu [ ] ;.")
        used.add(name.casefold())
        result[cell] = name
    return result


def target_shots(scenes, ids):
    if (not isinstance(ids, list) or not ids or len(ids) > len(scenes)
            or any(not isinstance(ident, str) for ident in ids) or len(set(ids)) != len(ids)):
        raise ValueError("Chọn ít nhất một shot hợp lệ để áp dụng sơ đồ.")
    chosen = set(ids)
    targets = [scene for scene in scenes if scene["shot_id"] in chosen]
    if len(targets) != len(ids):
        raise ValueError("Shot đã thay đổi. Tải lại storyboard để chọn lại.")
    return targets


def prompt(scene):
    cells = scene.get("blocking_map")
    if not cells:
        return ""
    anchors = "; ".join(f"{cell} [{cells[cell]}]" for cell in CELLS if cell in cells)
    return ("Top-down set at shot start (set coordinates, not screen directions): " + anchors
            + ". Preserve placement when the camera turns; move objects only as scripted. ")
