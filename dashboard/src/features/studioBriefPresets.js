// Repeatable Bắp-only quality probe. Loading it must never submit or call a provider.
export const BAP_SNACK_SECONDS = 30;

const bapSnackScript = `Tên phim: Bắp nghe nhầm tiếng snack
Nhân vật: Bắp là một con mèo nhà bốn chân. Giữ nguyên mặt, bộ lông và kích thước của cùng một con mèo. Người chỉ xuất hiện dưới dạng bàn tay hoặc cổ tay trong Cảnh 1 và Cảnh 5.
Bối cảnh: Cùng một phòng khách, ghế thấp và ánh sáng cửa sổ. Túi trong suốt không chữ đặt bên trái khung hình cạnh ghế; túi xanh dương trơn không chữ chỉ xuất hiện từ Cảnh 5, ở bên phải. Giữ nguyên hình dáng, màu sắc và vị trí hai túi sau khi đặt xuống.
Cảnh 1 (0–5 giây): Máy cố định ngang sàn. Một bàn tay đặt túi trong suốt cạnh chân ghế, ngừng một nhịp rồi bóp nhẹ đúng một lần gần cuối cảnh. Túi ở nguyên chỗ.
Cảnh 2 (5–10 giây): Cận mặt mèo Bắp đang nằm. Tai vểnh trước, sau đó mắt nhìn sang trái về phía túi trong suốt. Thân mèo vẫn nằm yên, không đứng dậy.
Cảnh 3 (10–15 giây): Góc ngang tầm mèo, thấy cả Bắp lẫn túi trong suốt. Mèo chống chân trước đứng lên, bước một bước về phía túi rồi dừng ngay cạnh ghế.
Cảnh 4 (15–20 giây): Cận ngang mũi mèo Bắp. Mèo đưa mũi tới gần túi trong suốt, ngửi rồi quay mặt đi. Mũi không chạm túi; túi không dịch chuyển.
Cảnh 5 (20–25 giây): Góc thấp như Cảnh 1. Một bàn tay đặt túi xanh dương bên phải rồi bóp nhẹ đúng một lần gần cuối cảnh. Túi trong suốt vẫn nằm cạnh ghế bên trái.
Cảnh 6 (25–30 giây): Cận mặt mèo Bắp, thấy mép túi xanh dương ở bên phải. Mèo quay đầu về bên phải rồi giữ ánh mắt vào túi. Không để mèo chạm túi.
Ràng buộc xuyên suốt:
Giữ đúng mèo Bắp, căn phòng và hai túi. Không sinh phụ đề, chữ thương hiệu hay logo. Chuyển động tự nhiên ở tốc độ 1×; không kéo chậm hay lặp động tác để đủ thời lượng.
Hậu kỳ riêng, không phải hành động trong hình: cắt thẳng; đặt hai tiếng soạt theo nhịp bóp túi, ngay trước phản ứng ở Cảnh 2 và Cảnh 6. Không để nhạc che tiếng soạt.`;

const isBapProfile=character=>character?.kind==='animal' &&
  /^bắp(?:\s+v\d+)?$/iu.test(character.name?.trim().normalize('NFC')??'');

export function isBapSnackBrief(idea) {
  // The title remains stable when the owner adjusts shots or reloads the local editor.
  return typeof idea==='string'&&idea.trimStart().split(/\r?\n/,1)[0].trim().normalize('NFC')===
    'Tên phim: Bắp nghe nhầm tiếng snack';
}

// Distinguish selecting a profile, having a primary photo, and explicit reference consent.
export function bapReferenceStatus({idea,loading,error,chosenActors,selected,referenceEnabled}){
  if(!isBapSnackBrief(idea))return null;
  if(loading||error)return 'unavailable';
  const baps=chosenActors.filter(isBapProfile);
  if(baps.length!==1||chosenActors.length!==1)return 'unbound';
  const bap=baps[0];
  if(!bap.reference_pack?.roles?.includes('primary'))return 'no-photo';
  if(selected?.id!==bap.id||!referenceEnabled)return 'not-enabled';
  return 'pinned';
}

export function bapSnackPreset(activeCharacters) {
  const candidates = activeCharacters.filter(isBapProfile);
  const bap = candidates.length === 1 ? candidates[0] : null;
  return {
    idea: bapSnackScript,
    durationMode: 'manual',
    targetSeconds: BAP_SNACK_SECONDS,
    ratio: '16:9',
    mode: 'motion',
    routeStrategy: 'assigned',
    reviewImages: true,
    casting: bap ? 'manual' : 'none',
    characterIds: bap ? [bap.id] : [],
    subjectIds: [],
  };
}
