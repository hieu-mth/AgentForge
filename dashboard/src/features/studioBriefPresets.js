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

// A separate local identity/motion probe; never substitutes for the 30-second sample.
export const BAP_REACTION_SECONDS = 4;
const bapReactionScript = `Tên phim: Bắp thử phản ứng 4 giây
Nhân vật: Bắp là một con mèo nhà bốn chân, giữ nguyên mặt, lông và kích thước của cùng một con mèo. Không có người trong khung hình.
Bối cảnh: Một phòng khách, máy cố định ngang sàn cạnh ghế; ánh sáng cửa sổ ổn định. Một góc túi snack xanh dương trơn đứng yên sát mép khung bên phải.
Cảnh 1 (0–2 giây): Bắp nằm trên sàn, thấy rõ mặt và hai tai mèo. Mắt nhìn phía trước; thân và túi đứng yên, chỉ thở tự nhiên.
Cảnh 2 (2–4 giây): Vẫn đúng Bắp và góc máy. Mèo vểnh tai rồi nhẹ nhàng xoay đầu về phía túi xanh dương; thân và túi đứng yên.
Ràng buộc xuyên suốt:
Không thêm người, mèo khác, đạo cụ khác, chữ hoặc logo. Giữ tốc độ tự nhiên 1×.
Hậu kỳ riêng, không phải hành động trong hình: cắt thẳng; đặt một tiếng soạt ngay trước phản ứng tai ở Cảnh 2, nếu có WAV phù hợp.`;
const isBapProfile=character=>character?.kind==='animal' &&
  /^bắp(?:\s+v\d+)?$/iu.test(character.name?.trim().normalize('NFC')??'');

function isBapProbeBrief(idea) {
  // The title remains stable when the owner adjusts shots or reloads the local editor.
  return typeof idea==='string'&&['Tên phim: Bắp nghe nhầm tiếng snack','Tên phim: Bắp thử phản ứng 4 giây'].includes(
    idea.trimStart().split(/\r?\n/,1)[0].trim().normalize('NFC'));
}

// Distinguish selecting a profile, having a primary photo, and explicit reference consent.
export function bapReferenceStatus({idea,loading,error,chosenActors,selected,referenceEnabled}){
  if(!isBapProbeBrief(idea))return null;
  if(loading||error)return 'unavailable';
  const baps=chosenActors.filter(isBapProfile);
  if(baps.length!==1||chosenActors.length!==1)return 'unbound';
  const bap=baps[0];
  if(!bap.reference_pack?.roles?.includes('primary'))return 'no-photo';
  if(selected?.id!==bap.id||!referenceEnabled)return 'not-enabled';
  return 'pinned';
}

function bapPreset(activeCharacters,idea,targetSeconds) {
  const candidates = activeCharacters.filter(isBapProfile);
  const bap = candidates.length === 1 ? candidates[0] : null;
  return {
    idea,
    durationMode: 'manual',
    targetSeconds,
    ratio: '16:9',
    mode: 'motion',
    routeStrategy: 'assigned',
    reviewImages: true,
    casting: bap ? 'manual' : 'none',
    characterIds: bap ? [bap.id] : [],
    subjectIds: [],
  };
}

export function bapSnackPreset(activeCharacters){
  return bapPreset(activeCharacters,bapSnackScript,BAP_SNACK_SECONDS);
}

export function bapReactionPreset(activeCharacters){
  return bapPreset(activeCharacters,bapReactionScript,BAP_REACTION_SECONDS);
}
