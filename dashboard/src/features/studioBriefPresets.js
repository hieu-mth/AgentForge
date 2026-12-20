// Repeatable Bắp-only quality probe. Loading it must never submit or call a provider.
const bapSnackScript = `Tên phim: Bắp nghe nhầm tiếng snack
Nhân vật: Bắp là một con mèo nhà bốn chân. Giữ nguyên diện mạo, bộ lông và kích thước của cùng một con mèo nhà Bắp. Người chỉ xuất hiện dưới dạng bàn tay hoặc cổ tay trong Cảnh 1 và Cảnh 5.
Bối cảnh: Một phòng khách, ánh sáng cửa sổ ổn định, một ghế thấp. Hai đạo cụ cố định: túi snack trong suốt không chữ và túi snack xanh dương trơn không chữ. Giữ nguyên màu, hình dạng và vị trí giữa các cảnh, trừ khi được tay di chuyển.
Cảnh 1 (0–2 giây): Góc thấp cố định. Chỉ bàn tay người đặt túi trong suốt không chữ cạnh ghế rồi bóp nhẹ một lần.
Cảnh 2 (2–4 giây): Cận mặt một con mèo nhà, Bắp, đang nằm trên sàn. Tai mèo vểnh lên khi nghe tiếng túi; thân mèo vẫn nằm yên.
Cảnh 3 (4–6 giây): Góc ngang tầm mèo. Con mèo nhà Bắp đứng bằng bốn chân và bước một bước về túi trong suốt không chữ cạnh ghế.
Cảnh 4 (6–8 giây): Cận mũi mèo. Con mèo nhà Bắp ngửi túi trong suốt không chữ rồi quay mặt đi. Túi đứng yên.
Cảnh 5 (8–10 giây): Góc thấp cố định. Chỉ bàn tay người đưa túi xanh dương trơn vào khung rồi bóp một lần. Túi trong suốt không chữ vẫn cạnh ghế.
Cảnh 6 (10–12 giây): Cận mặt con mèo nhà Bắp. Mèo quay đầu về túi xanh dương trơn sau tiếng soạt. Túi vẫn xanh dương và không chữ.
Ràng buộc xuyên suốt:
Giữ nguyên con mèo nhà Bắp, căn phòng và hai túi. Không sinh phụ đề, chữ thương hiệu hay logo. Tốc độ tự nhiên 1×.
Hậu kỳ riêng, không phải hành động trong hình: cắt thẳng; đặt hai tiếng soạt trước từng phản ứng và không để nhạc che tiếng.`;

export function bapSnackPreset(activeCharacters) {
  const candidates = activeCharacters.filter(character =>
    character.kind === 'animal' && /^bắp(?:\s+v\d+)?$/iu.test(character.name?.trim().normalize('NFC') ?? ''));
  const bap = candidates.length === 1 ? candidates[0] : null;
  return {
    idea: bapSnackScript,
    durationMode: 'manual',
    targetSeconds: 12,
    ratio: '16:9',
    mode: 'motion',
    routeStrategy: 'assigned',
    reviewImages: true,
    casting: bap ? 'manual' : 'none',
    characterIds: bap ? [bap.id] : [],
    subjectIds: [],
  };
}
