import {useId,useState} from 'react';
import {Alert,Button,Checkbox,Input,Space} from 'antd';
import {useResource} from '../use_resource.jsx';

const base='/api/publishing/local-portraits/import';
const maxSize=16*1024*1024;
const goodStage=stage=>stage&&/^[a-f0-9]{32}$/.test(stage.stage_id??'')&&
  /^[a-f0-9]{64}$/.test(stage.video_sha??'')&&stage.preview_url===base+'/'+stage.stage_id+'/preview';

function ImportPanel({mutate,onSaved,onRefresh}){
  const {data,loading,error:loadError,reload,setData}=useResource(base);
  const [busy,setBusy]=useState('');
  const [error,setError]=useState('');
  const [showFormatHelp,setShowFormatHelp]=useState(false);
  const fileId=useId();
  const helpId=useId();
  const candidate=data?.stage;
  const stage=goodStage(candidate)?candidate:null;

  async function choose(event){
    const file=event.target.files[0];event.target.value='';
    if(!file)return;
    setError('');
    if(!/\.mp4$/i.test(file.name)||file.size<1024||file.size>maxSize){
      setError(!/\.mp4$/i.test(file.name)?'Tệp này không có đuôi .mp4. Hãy xuất một bản MP4 mới, không chỉ đổi đuôi.':
        file.size>maxSize?'Tệp vượt giới hạn nhập 16 MiB. Hãy xuất một bản nhẹ hơn.':'Tệp nhỏ hơn 1 KiB. Hãy kiểm tra bản xuất rồi chọn lại.');
      setShowFormatHelp(true);
      return;
    }
    setBusy('checking');
    try{
      const next=await mutate(base,file,{inlineError:true});
      if(!goodStage(next))throw new Error('Không đọc được đúng bản xem trước. Hãy kiểm tra lại.');
      setData({stage:next});
    }catch(e){
      setError(e.message);
      if(e.status===400||e.status===413)setShowFormatHelp(true);
      await reload();
    }
    finally{setBusy('');}
  }

  async function act(path,body){
    setError('');setBusy(path);
    try{
      const result=await mutate(base+'/'+path,{stage_id:stage.stage_id,...body},{inlineError:true});
      setData({stage:null});
      if(path==='confirm')await onSaved(result.edition_id);
    }catch(e){
      setError(e.message);
      if(path==='confirm')onRefresh();
      await reload();
    }finally{setBusy('');}
  }

  return <div className="portrait-manual-content">
    <p>Dùng clip quay thật thay cho clip tạo bằng AI. Chọn MP4 dọc 9:16 (H.264, AAC hoặc không tiếng), tối đa 30 giây và 16 MiB. Không đổi khung hay tốc độ.</p>
    <p className="env-muted">Chỉ xử lý trên máy này. Tệp lưu giữ nguyên dữ liệu gốc, có thể bao gồm vị trí quay hoặc thông tin thiết bị. Không gửi lên mạng.</p>
    {loadError&&<Alert showIcon type="error" message="Không đọc được trạng thái nhập clip" action={<Button onClick={reload}>Thử lại</Button>}/>}
    {candidate&&!stage&&<Alert showIcon type="error" message="Bản xem trước không khớp. Hãy mở lại mục nhập clip."/>}
    {error&&<Alert showIcon type="warning" message={error}/>}
    {busy==='checking'&&<p role="status">Đang kiểm tra MP4 trên máy…</p>}
    {!stage&&<>
      <label htmlFor={fileId}>Chọn một MP4 từ máy</label>
      <input id={fileId} type="file" accept=".mp4,video/mp4" disabled={loading||!!loadError||!!busy} onChange={choose}/>
      <Button htmlType="button" aria-expanded={showFormatHelp} aria-controls={helpId}
        onClick={()=>setShowFormatHelp(open=>!open)}>Cách xuất MP4 từ điện thoại</Button>
      <div id={helpId} hidden={!showFormatHelp}>
        <Alert showIcon type="info" message="Giữ clip gốc, xuất thêm một bản để nhập" description={<>
          <p>Trong trình dựng, chọn MP4 / H.264 / SDR, dọc 720 × 1280, 30 fps. Giữ tiếng AAC nếu cần. Xem lại chiều khung và chọn bản tối đa 30 giây, 16 MiB.</p>
          <a href="https://github.com/hieu-mth/AgentForge/blob/main/docs/STUDIO_ACCEPTANCE.md#khi-điện-thoại-xuất-mov-hevc-cờ-xoay-hoặc-file-quá-nặng" target="_blank" rel="noopener noreferrer">Xem cách chuyển tệp bằng FFmpeg</a>
        </>}/>
      </div>
    </>}
    {stage&&<ImportReview key={stage.stage_id} stage={stage} busy={busy} act={act}/>}
  </div>;
}

function ImportReview({stage,busy,act}){
  const [playable,setPlayable]=useState(false);
  const [mediaError,setMediaError]=useState('');
  const [watched,setWatched]=useState(false);
  const [rights,setRights]=useState(false);
  const [title,setTitle]=useState('');
  const titleId=useId();
  return <>
    <p>{stage.width} × {stage.height} · 1× · Chưa lưu. Bản xem trước tạm tối đa 10 phút.</p>
    <video className="studio-preview owner-mp4-preview" controls controlsList="nodownload noplaybackrate"
      playsInline preload="auto" aria-label="Xem clip nhập từ máy" src={stage.preview_url}
      onLoadedData={()=>{setPlayable(true);setMediaError('');}} onError={event=>{
        setPlayable(false);
        setMediaError(event.currentTarget.canPlayType('video/mp4; codecs="avc1.42001e"')?'file':'codec');
      }}/>
    {mediaError&&<Alert showIcon type="warning" message="Không phát được bản xem trước."
      description={mediaError==='codec'?'Trình duyệt này chưa hỗ trợ phát H.264. Hãy thử trình duyệt có hỗ trợ rồi xem lại MP4.':'Tệp có thể đã hết hạn hoặc đã bị bỏ ở cửa sổ khác. Hãy bỏ bản xem trước và chọn lại.'}/>}
    <label htmlFor={titleId}>Tên clip (không bắt buộc)</label>
    <Input id={titleId} value={title} maxLength={72} disabled={!!busy} onChange={event=>setTitle(event.target.value)}/>
    <Checkbox disabled={!playable||!!busy} checked={watched} onChange={event=>setWatched(event.target.checked)}>
      Tôi đã xem hết đúng MP4 này
    </Checkbox>
    <Checkbox disabled={!playable||!!busy} checked={rights} onChange={event=>setRights(event.target.checked)}>
      Tôi có quyền sử dụng hình ảnh và âm thanh trong clip
    </Checkbox>
    <Space wrap>
      <Button type="primary" loading={busy==='confirm'} disabled={!playable||!watched||!rights||!!busy}
        onClick={()=>act('confirm',{video_sha:stage.video_sha,owner_watched:true,rights_attested:true,title:title.trim()})}>
        Lưu clip đã xem
      </Button>
      <Button loading={busy==='discard'} disabled={!!busy} onClick={()=>act('discard',{})}>Bỏ bản xem trước</Button>
    </Space>
  </>;
}

export function OwnerMP4Import(props){
  const [open,setOpen]=useState(false);
  return <details className="portrait-manual-handoff owner-mp4-intake" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>Nhập clip quay thật từ máy</summary>
    {open&&<ImportPanel {...props}/>}
  </details>;
}
