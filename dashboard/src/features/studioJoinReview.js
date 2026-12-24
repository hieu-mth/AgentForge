// The server pins receipt bytes in the URL. Only its decoded frame clock is used
// for the viewing shortcuts, never estimated story durations or source clips.
export function receiptJoins(receipt,expected){
  const fps=receipt?.technical?.fps,frames=receipt?.technical?.frames_decoded;
  const shots=receipt?.shots;
  const sha=value=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value);
  if(!/^[a-f0-9]{32}$/.test(expected?.id??"")||!Number.isSafeInteger(expected?.version)||expected.version<1||
    !sha(expected.videoSha)||!sha(expected.storyboardSha)||
    receipt?.production_id!==expected.id||receipt?.version!==expected.version||
    receipt?.video_sha!==expected.videoSha||receipt?.storyboard_sha!==expected.storyboardSha||
    !Number.isSafeInteger(fps)||fps<1||fps>120||!Number.isSafeInteger(frames)||frames<1||
    !Array.isArray(shots)||shots.length<2||shots.length>32||
    shots.some(shot=>!Number.isSafeInteger(shot?.frames)||shot.frames<1)||
    shots.reduce((sum,shot)=>sum+shot.frames,0)!==frames)
    throw new Error('Biên nhận không có timeline frame khớp bản dựng đang xem.');
  let elapsed=0;
  const joins=[];
  for(let i=0;i<shots.length-1;i++){
    elapsed+=shots[i].frames;
    joins.push({index:i+1,seconds:elapsed/fps,start:Math.max(elapsed-shots[i].frames,elapsed-fps)/fps});
  }
  return {fps,duration:frames/fps,joins};
}
