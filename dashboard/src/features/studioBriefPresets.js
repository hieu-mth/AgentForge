// Repeatable Bắp-only quality probe. Loading it must never submit or call a provider.
export const bapSnackScript = `Tên phim: Bắp nghe nhầm tiếng snack
Một phòng khách, ánh sáng cửa sổ ổn định, máy ngang tầm mắt mèo. Chỉ có Bắp và bàn tay người; giữ nguyên diện mạo Bắp, chiếc ghế thấp, túi snack người trong suốt và túi snack mèo màu xanh. Hai túi không đổi hình, màu hoặc vị trí giữa các cảnh, trừ khi tay di chuyển túi xanh. Không sinh chữ, logo hay hiệu ứng trong hình. Cắt thẳng, phát tự nhiên ở 1×.
Cảnh 1 (0–2 giây): Góc thấp cố định. Tay đặt túi trong suốt cạnh ghế rồi bóp nhẹ một lần.
Cảnh 2 (2–4 giây): Cận mặt Bắp đang nằm. Tai vểnh sau tiếng soạt, thân vẫn nằm yên.
Cảnh 3 (4–6 giây): Máy ngang tầm Bắp. Bắp đứng lên và bước một bước về phía túi trong suốt.
Cảnh 4 (6–8 giây): Cận mũi. Bắp ngửi rồi quay đi; túi trong suốt đứng yên.
Cảnh 5 (8–10 giây): Góc thấp. Tay đưa túi xanh vào khung và bóp một lần; túi trong suốt vẫn cạnh ghế.
Cảnh 6 (10–12 giây): Cận mặt. Bắp quay đầu về túi xanh sau tiếng soạt. Cắt ngay khi thấy phản ứng.
Hậu kỳ: đặt hai tiếng soạt ngay trước từng phản ứng, không dùng nhạc che tiếng. Kiểm ở 1×: cùng một Bắp, đúng hai túi, không khựng, chuyển cảnh không nhảy vị trí.`;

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
