import {useRef,useState} from 'react';
import {Alert,Button,Checkbox,Space} from 'antd';
import {StudioSourceWindow} from './StudioSourceWindow.jsx';
import {StudioAudioCheck} from './StudioAudioCheck.jsx';
import {StudioLocalPortrait} from './StudioLocalPortrait.jsx';
import {StudioPreview} from './StudioPreview.jsx';

const choices=[
  {value:'pad',label:'Giữ trọn khung (có viền)'},
  {value:'crop-left',label:'Cắt dọc · Trái'},
  {value:'crop-center',label:'Cắt dọc · Giữa'},
  {value:'crop-right',label:'Cắt dọc · Phải'},
];

function PortraitResult({draft,result,windows,mutate,onRepair}){
  const [playable,setPlayable]=useState(false);
  return <section aria-label="Bản dọc đã xuất" className="notice-flow">
    <p className="env-muted">MP4 1080 × 1920 · {result.burn_captions?'Có phụ đề trên hình':'Không in phụ đề'} · {result.speed_percent===125?'1,25× · ':''}Chưa đăng</p>
    {windows.length>0&&<p>Đã đổi đoạn cảnh {windows.map(w=>w.index+1).join(', ')}. Kiểm tra lại điểm cắt và tiếng trước khi dùng.</p>}
    <StudioPreview url={result.url} filename="clip-doc.mp4"
      label="Xem bản dọc đã xuất" initiallyOpen onPlayable={setPlayable}/>
    <StudioAudioCheck draft={draft} mutate={mutate} derivative={result}
      trackPresent={result.audio_track_present} onRepair={onRepair}/>
    <StudioLocalPortrait draft={draft} result={result} playable={playable} mutate={mutate}/>
  </section>;
}

export function StudioPortrait({draft,mutate,onRepair}){
  const scenes=draft.board?.scenes??[];
  const [framing,setFraming]=useState(()=>scenes.map(()=> 'pad'));
  const [captions,setCaptions]=useState(false);
  const [windows,setWindows]=useState([]);
  const [speed,setSpeed]=useState(100);
  const [busy,setBusy]=useState(false);
  const [result,setResult]=useState(null);
  const [error,setError]=useState('');
  const active=useRef(false);
  const path='/api/film/drafts/'+draft.id+'/portrait';
  async function create(){
    if(active.current)return;
    active.current=true;
    setBusy(true);setError('');setResult(null);
    try{
      const next=await mutate(path,{ack:'EXPORT_LOCAL_PORTRAIT',video_sha:draft.video_sha,
        receipt_sha:draft.receipt_sha,framing,burn_captions:captions,...(speed===125?{speed_percent:speed}:{}),
        ...(windows.length?{source_windows:windows}:{})},{inlineError:true});
      if(!next||next.source_sha!==draft.video_sha||!next.url?.startsWith(path+'-')||(next.speed_percent??100)!==speed)
        throw new Error('Không nhận được bản xuất khớp video này.');
      const applied=next.source_windows??[];
      if(applied.length!==windows.length||windows.some((w,i)=>Object.keys(w).some(key=>applied[i]?.[key]!==w[key])))
        throw new Error('Các đoạn nguồn không khớp với lựa chọn. Hãy tải lại bản dựng.');
      setResult(next);
    }catch(e){setError(e.message||'Không xuất được MP4 dọc.');}
    finally{active.current=false;setBusy(false);}
  }
  function setMode(index,mode){
    setFraming(framing.map((current,i)=>i===index?mode:current));
    setResult(null);setError('');
  }
  if(!scenes.length||!draft.receipt_sha||!['REVIEW','APPROVED'].includes(draft.status))return null;
  return <details className="studio-portrait-editor notice-flow">
    <summary>Xuất clip dọc 9:16</summary>
    <p className="env-muted">Chọn khung cho từng cảnh, rồi xem đúng file sẽ tải. FFmpeg chạy trên máy, không tạo lại cảnh hoặc đổi bản gốc.</p>
    <div className="studio-portrait-grid">
      {scenes.map((scene,index)=><div className="studio-portrait-choice" key={scene.shot_id??index}>
        <span>Cảnh {index+1}{scene.description?' · '+scene.description.slice(0,80):''}</span>
        <select aria-label={'Khung dọc cảnh '+(index+1)} value={framing[index]}
          onChange={event=>setMode(index,event.target.value)} disabled={busy}>
          {choices.map(({value,label})=><option key={value} value={value}>{label}</option>)}
        </select>
      </div>)}
    </div>
    <StudioSourceWindow draft={draft} busy={busy} windows={windows}
      onChange={next=>{setWindows(next);setResult(null);setError('');}}/>
    <label className="studio-portrait-choice">Nhịp bản xuất
      <select aria-label="Nhịp bản xuất" value={speed} onChange={event=>{
        setSpeed(Number(event.target.value));setResult(null);setError('');
      }} disabled={busy}>
        <option value={100}>Nguyên bản · 1×</option>
        <option value={125}>Nhanh hơn · 1,25×</option>
      </select>
    </label>
    {speed===125&&<p className="env-muted">Hình, tiếng và phụ đề in (nếu có) chạy nhanh cùng nhau. MP4 và SRT gốc không đổi.</p>}
    <Space wrap>
      {draft.subtitle_sha&&<Checkbox checked={captions} disabled={busy}
        onChange={event=>{setCaptions(event.target.checked);setResult(null);setError('');}}>
        In phụ đề lên bản dọc
      </Checkbox>}
      <Button loading={busy} aria-label="Tạo bản dọc để xem" aria-busy={busy} onClick={create}>Tạo bản dọc để xem</Button>
    </Space>
    {error&&<Alert type="error" showIcon message={error}/>}
    {result&&<PortraitResult key={result.video_sha} draft={draft} result={result}
      windows={windows} mutate={mutate} onRepair={onRepair}/>}
  </details>;
}
