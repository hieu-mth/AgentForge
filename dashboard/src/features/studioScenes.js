export function groupDraftScenes(job) {
  const groups=new Map();
  const source=Array.from(job?.brief?.idea??'');
  for(const [index,scene] of (job?.board?.scenes??[]).entries()){
    const key=scene.content_scene??index+1;
    if(!groups.has(key)){
      const original=scene.content_scene&&scene.script_range?source.slice(...scene.script_range).join('').trim():'';
      const heading=original.split('\n')[0].replace(/^#{1,6}\s+/,'').replace(/\*\*/g,'');
      const title=heading.match(/^(?:Cảnh|Scene)\s+\d+\s*[:—–-]\s*(.+?)(?:\s*\([^)]*\))?$/iu)?.[1];
      groups.set(key,{key,label:'Cảnh '+String(key).padStart(2,'0'),title,original,shots:[]});
    }
    groups.get(key).shots.push({scene,index});
  }
  return [...groups.values()];
}

// Historical assets without a matching record must not inherit today's assignment.
export function shotModel(origin,sha){
  return sha&&origin?.sha256===sha&&typeof origin.model==='string'&&origin.model?origin.model:null;
}

// Match the saved take by stable shot ID, not its possibly reordered index.
// The server still verifies version hash, adapter and exact checkpoint bytes.
export function priorShotTake(job,scene){
  const sha=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
  const ident=value=>typeof value==='string'&&/^[a-f0-9]{32}$/.test(value);
  if(!sha(scene?.motion_sha)||!ident(scene?.shot_id))return null;
  for(const entry of [...(job.storyboard_history??[])].reverse()){
    const board=entry.storyboard;
    if(!sha(entry.sha256)||!board?.motion_plan?.adapter||
       !Array.isArray(board.scenes)||!Array.isArray(entry.checkpoints)||
       board.scenes.length!==entry.checkpoints.length||!Number.isInteger(board.version)||
       !Number.isInteger(job.storyboard_version)||board.version<1||board.version>=job.storyboard_version)continue;
    if(board.scenes.filter(shot=>shot.shot_id===scene.shot_id).length!==1)continue;
    const index=board.scenes.findIndex(shot=>shot.shot_id===scene.shot_id);
    const checkpoint=entry.checkpoints[index];
    if(index<0||checkpoint?.shot_id!==scene.shot_id||!ident(checkpoint.motion_job)||
       !sha(checkpoint.motion_sha)||checkpoint.motion_sha===scene.motion_sha)continue;
    return {version:board.version,versionSha:entry.sha256,shotId:scene.shot_id,sha:checkpoint.motion_sha};
  }
  return null;
}
