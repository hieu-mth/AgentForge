export const referenceRoleLabels={
  primary:'Chân dung',full_body:'Toàn thân',alternate:'Góc 3/4',left:'Nghiêng trái',
  right:'Nghiêng phải',rear:'Sau lưng',sheet:'Ảnh tổng hợp',
};

// Only choose an existing exact role from the shot's production pin.
export function pinnedReviewRepresentative(pin,scene){
  if(!pin||!Number.isSafeInteger(pin.revision)||pin.revision<1||
    !/^[a-f0-9]{32}$/.test(pin.character_id??'')||!scene?.character_ids?.includes(pin.character_id))return null;
  const role=pin.mode==='sheet'?'sheet':
    pin.mode===undefined||pin.mode==='standard'?'primary':null;
  return role&&Array.isArray(pin.images)
    ?pin.images.find(item=>item?.role===role&&/^[a-f0-9]{64}$/.test(item.sha256??''))??null
    :null;
}
