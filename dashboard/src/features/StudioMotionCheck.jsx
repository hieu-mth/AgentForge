import {useRef,useState} from 'react';
import {Alert,Button} from 'antd';

export function StudioMotionCheck({draft,mutate}){
  const [result,setResult]=useState(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const active=useRef(false);
  async function check(){
    if(active.current)return;
    active.current=true;setBusy(true);setError('');setResult(null);
    try {
      const evidence=await mutate('/api/film/drafts/'+draft.id+'/motion-check',{
        ack:'CHECK_LOCAL_MOTION',video_sha:draft.video_sha,receipt_sha:draft.receipt_sha,
      },{inlineError:true});
      if(evidence?.video_sha!==draft.video_sha||evidence?.receipt_sha!==draft.receipt_sha||
        evidence?.scope!=='LOW_CHANGE_ADVISORY'||!Number.isSafeInteger(evidence.fps)||evidence.fps<1||
        !Number.isSafeInteger(evidence.frames)||evidence.frames<1||!Number.isFinite(evidence.noise_db)||
        !Number.isFinite(evidence.minimum_seconds)||!Array.isArray(evidence.ranges)||
        evidence.ranges.some(({start_frame:start,end_frame:end},i)=>
          !Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<=start||
          end>evidence.frames||(i>0&&start<evidence.ranges[i-1].end_frame)))
        throw new Error('Kết quả không khớp video đang xem.');
      setResult(evidence);
    }catch(failure){setError(failure.message||'Không đo được chuyển động.');}
    finally{active.current=false;setBusy(false);}
  }
  const asSeconds=frames=>(frames/result.fps).toLocaleString('vi-VN',{maximumFractionDigits:3});
  const count=result?.ranges?.length;
  return <section className="studio-sound-check notice-flow" aria-label="Chuyển động bản dựng">
    <Button size="small" aria-label="Đo khoảng hình ít thay đổi" aria-busy={busy} loading={busy} onClick={check}>Đo khoảng hình ít thay đổi</Button>
    {error&&<Alert type="warning" showIcon message={error}/>}
    {result&&<Alert type={count?'warning':'info'} showIcon
      message={count?count+' khoảng cần xem lại':'Không phát hiện khoảng ít thay đổi theo ngưỡng này'}
      description={<>
        <p>FFmpeg đo thay đổi toàn khung · {result.noise_db} dB / tối thiểu {result.minimum_seconds} giây.
          Không xác nhận chuyển động tự nhiên; cảnh đứng yên chủ ý cũng có thể xuất hiện.</p>
        {!!count&&<details><summary>Thời điểm trên MP4 ({count})</summary>
          <ul>{result.ranges.map(({start_frame:start,end_frame:end})=><li key={start}>
            {asSeconds(start)} – {asSeconds(end)} giây ({asSeconds(end-start)} giây)</li>)}</ul>
        </details>}
      </>}/>}
  </section>;
}
