import {useRef,useState} from 'react';
import {Button,Space} from 'antd';
import './studio-source-window.css';

const seconds=value=>Number(value.toFixed(2)).toLocaleString('vi-VN')+' s';
// A browser may round k/fps down to just before a CFR frame boundary. Seek
// inside it instead, but below the half-frame threshold of “Chọn từ đây”.
const previewTime=(frame,fps)=>frame===0?0:(frame+0.25)/fps;
const continued=scene=>scene?.continuity_plan?.transition==='CONTINUE'||
  scene?.motion_source?.previous_job||scene?.motion_source?.source;

function SourcePlayer({url,index,frames,fps,frameLimit,start,busy,atLimit,onChange}){
  const video=useRef(null);
  const [duration,setDuration]=useState(null);
  const [failed,setFailed]=useState(false);
  // Media duration can include a longer audio track than the video.
  // Never offer an offset that exceeds the pinned output frame ceiling.
  const sourceFrames=Math.min(Math.round(duration*fps),frameLimit);
  const available=sourceFrames-frames;
  function choose(next){
    video.current.pause();
    video.current.currentTime=previewTime(next,fps);
    onChange(next);
  }
  return <>
    <video ref={video} src={url} muted controls playsInline preload="metadata" aria-label={'Clip nguồn cảnh '+(index+1)}
      onLoadedMetadata={event=>{
        const element=event.currentTarget;
        if(!Number.isFinite(element.duration)||element.duration<=0){setFailed(true);return;}
        setDuration(element.duration);
        if(start)element.currentTime=previewTime(start,fps);
      }} onError={()=>setFailed(true)}/>
    {failed?<span role="alert">Không mở được clip nguồn. Hãy tải lại bản dựng.</span>:
      duration!==null&&<>
        <span>Nguồn {seconds(sourceFrames/fps)} · Cảnh dùng {seconds(frames/fps)}</span>
        {available<=0?<span>Không còn đoạn dư để dịch điểm đầu.</span>:
          atLimit&&!start?<span>Đã đổi 4 cảnh. Đặt lại một cảnh để chọn cảnh khác.</span>:
          <>
            <label>Điểm đầu · Khung {start}
              <input aria-label={'Điểm đầu cảnh '+(index+1)} type="range" min={0} max={available}
                value={start} step={1} disabled={busy} onChange={e=>choose(Number(e.target.value))}/>
            </label>
            <strong>Giữ {seconds(start/fps)} → {seconds((start+frames)/fps)}</strong>
            <Space wrap>
              <Button size="small" disabled={busy} onClick={()=>choose(Math.min(available,Math.round(video.current.currentTime*fps)))}>
                Chọn từ đây
              </Button>
              <Button size="small" disabled={busy||!start} onClick={()=>choose(0)}>Về đầu clip</Button>
            </Space>
          </>}
      </>}
  </>;
}

export function StudioSourceWindow({draft,busy,windows,onChange}){
  const scenes=draft.board.scenes;
  const output=(draft.motion_plan??draft.approved_motion)?.output;
  const fps=output?.fps??24;
  const frameLimit=output?.max_frames;
  const [open,setOpen]=useState(false);
  const [selected,setSelected]=useState(null);
  if(draft.brief?.mode!=='motion'||!Number.isInteger(fps)||fps<1||fps>60||
      (frameLimit!==undefined&&(!Number.isSafeInteger(frameLimit)||frameLimit<1))||
      scenes.some(scene=>Object.hasOwn(scene,'edit_window')))return null;
  const choices=scenes.map((scene,index)=>({scene,index})).filter(({scene})=>
    scene.shot_id&&/^[a-f0-9]{64}$/.test(scene.motion_sha)&&Number.isInteger(scene.frames)&&scene.frames>0);
  const current=choices.find(item=>item.index===selected)??choices[0];
  if(!current)return null;
  const {index,scene}=current;
  const start=windows.find(item=>item.index===index)?.start_frame??0;
  const locked=continued(scene)||continued(scenes[index+1]);
  const native=!draft.audio_plan&&(draft.draft_output_audio?.track_present||
    (['hybrid','cloud'].includes(draft.production_plan?.method)&&draft.production_plan?.native_audio!==false));
  function change(next){
    const rest=windows.filter(item=>item.index!==index);
    if(next)rest.push({index,shot_id:scene.shot_id,motion_sha:scene.motion_sha,start_frame:next});
    onChange(rest.sort((a,b)=>a.index-b.index));
  }
  return <details className="studio-source-window" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>Chọn đoạn từ clip nguồn{windows.length?' · Đã đổi '+windows.length+' cảnh':''}</summary>
    {open&&<div className="source-window-controls">
      <p className="env-muted">Nếu hành động bắt đầu muộn, chọn điểm đầu mới cho bản dọc. Thời lượng cảnh, mốc tiếng và phụ đề giữ nguyên trước khi chỉnh nhịp. Mốc xem trước chỉ gần đúng; kiểm tra khung đầu trên bản dọc đã xuất.</p>
      <label className="studio-portrait-choice">Clip nguồn
        <select aria-label="Chọn cảnh để lấy đoạn" value={index} disabled={busy} onChange={e=>setSelected(Number(e.target.value))}>
          {choices.map(({index:i})=><option key={i} value={i}>Cảnh {i+1}{windows.some(w=>w.index===i)?' · Đã đổi':''}</option>)}
        </select>
      </label>
      {locked?<span>Cảnh nối tiếp cần giữ nguyên điểm cắt.</span>:
        native?<span>Không đổi đoạn hình khi đang dùng tiếng gốc của clip.</span>:
        <SourcePlayer key={scene.shot_id+':'+scene.motion_sha} url={'/api/film/drafts/'+draft.id+'/motion-'+index+'-'+scene.motion_sha}
          index={index} frames={scene.frames} fps={fps} frameLimit={frameLimit??Infinity} start={start} busy={busy} atLimit={windows.length>=4} onChange={change}/>}
      {windows.length>0&&<Button disabled={busy} onClick={()=>onChange([])}>Đặt lại mọi đoạn</Button>}
    </div>}
  </details>;
}
