import {useRef,useState} from 'react';
import {Alert,Button,Space} from 'antd';

export function StudioAudioCheck({draft,mutate,derivative,trackPresent,onRepair}){
  const [result,setResult]=useState(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const active=useRef(false);
  const video=derivative?.video_sha??draft.video_sha;
  const path='/api/film/drafts/'+draft.id;

  async function check(){
    if(active.current)return;
    active.current=true;setBusy(true);setError('');setResult(null);
    try{
      const status=await mutate(path+'/audio-check',{
        ack:'CHECK_LOCAL_SOUND',video_sha:video,receipt_sha:draft.receipt_sha,
        ...(derivative?{portrait_asset:derivative.url.slice((path+'/portrait-').length)}:{}),
      },{inlineError:true});
      if(status?.video_sha!==video||!['NO_TRACK','BELOW_THRESHOLD','SIGNAL'].includes(status?.status)||
        !Number.isFinite(status.threshold_dbfs))throw new Error('Kết quả không khớp video đang xem. Hãy kiểm tra lại.');
      setResult(status);
    }catch(e){setError(e.message||'Không kiểm tra được tiếng trên máy.');}
    finally{active.current=false;setBusy(false);}
  }

  const absent=trackPresent===false||result?.status==='NO_TRACK';
  const quiet=result?.status==='BELOW_THRESHOLD';
  const checkLabel=derivative?'Kiểm tra tiếng bản dọc':'Kiểm tra tín hiệu âm thanh';
  const showRepair=onRepair&&(!derivative||absent||quiet);
  return <section className="studio-sound-check notice-flow" aria-label={derivative?'Âm thanh bản dọc':'Âm thanh bản dựng'}>
    {absent?<Alert type="warning" showIcon message={derivative?'MP4 dọc không có track âm thanh':'MP4 không có track âm thanh'}
      description={onRepair?'Nếu clip cần tiếng, mở Chỉnh âm thanh để thêm hiệu ứng WAV cục bộ.':'Nếu clip cần tiếng, thêm âm thanh trước khi đăng. Không có tiếng vẫn có thể là chủ ý.'}/>:
      quiet?<Alert type="warning" showIcon message="Có track nhưng tín hiệu rất nhỏ hoặc im lặng"
        description={'Mức đỉnh không vượt '+result.threshold_dbfs+' dBFS. Mở tiếng kiểm tra trước khi dùng clip.'}/>:
        result?.status==='SIGNAL'?<p role="status">Đã phát hiện tín hiệu trên {result.threshold_dbfs} dBFS. Hãy nghe lại ở tốc độ thật để kiểm tra nhịp, độ rõ và âm lượng.</p>:null}
    {error&&<Alert type="warning" showIcon message={error}/>}
    <Space wrap>
      {!absent&&draft.receipt_sha&&<Button size="small" loading={busy} aria-label={checkLabel}
        aria-busy={busy} onClick={check}>
        {checkLabel}
      </Button>}
      {showRepair&&<Button size="small" disabled={busy} onClick={onRepair}>{derivative?'Bổ sung âm thanh bản dựng':'Chỉnh âm thanh'}</Button>}
    </Space>
  </section>;
}
