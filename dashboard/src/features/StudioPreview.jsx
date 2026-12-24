import {AppTooltip} from '../components/AppTooltip.jsx';
import {useRef,useState} from 'react';
import {Alert,Button,Segmented,Space} from 'antd';
import {DownloadOutlined} from '@ant-design/icons';
import {api,requestError} from '../api.js';
import {receiptJoins} from './studioJoinReview.js';

const previewRates=[0.5,0.75,1,1.25,1.5,1.75,2];

export function StudioPreview({url,filename,label,reviewActions,initiallyOpen=false,portraitPreview=false,captionsUrl,pacingPreview=false,onPlayable,prominentDownload=false,joinReceipt}){
  const [preview,setPreview]=useState(initiallyOpen?'open':'idle');
  const [playable,setPlayable]=useState(false);
  const [captionError,setCaptionError]=useState(false);
  const [framing,setFraming]=useState('original');
  const [position,setPosition]=useState('center');
  const [rate,setRate]=useState(1);
  const videoRef=useRef(null);
  const [joins,setJoins]=useState(null);
  const [joinLoading,setJoinLoading]=useState(false);
  const joinRequest=useRef(false);
  const [joinError,setJoinError]=useState(null);
  const [selectedJoin,setSelectedJoin]=useState(0);
  async function readJoins(){
    if(!joinReceipt||joinRequest.current)return;
    joinRequest.current=true;setJoinLoading(true);setJoinError(null);
    try {
      const timeline=receiptJoins(await api(joinReceipt.url),joinReceipt);
      setJoins(timeline);setSelectedJoin(0);
    } catch(error) {setJoinError(requestError(error));}
    finally {joinRequest.current=false;setJoinLoading(false);}
  }
  function playJoin(){
    const player=videoRef.current;
    const join=joins?.joins[selectedJoin];
    if(!player||!join||!playable)return;
    if(!Number.isFinite(player.duration)||Math.abs(player.duration-joins.duration)>Math.max(.1,2/joins.fps)){
      setJoinError('Thời lượng phát không khớp biên nhận. Không thể định vị điểm nối.');
      return;
    }
    try {
      setJoinError(null);player.playbackRate=1;setRate(1);
      player.currentTime=join.start;
      player.play().catch(()=>setJoinError('Đã chọn đoạn xem. Bấm Phát trên video nếu trình duyệt chưa tự phát.'));
    } catch {
      setJoinError('Không thể nhảy đến điểm nối. Hãy dùng thanh thời gian của video.');
    }
  }
  const rates=previewRates.includes(rate)?previewRates:[...previewRates,rate].sort((a,b)=>a-b);
  const portrait=portraitPreview&&framing==='portrait';
  const failed=preview==='error';
  return <>
    <div className="studio-preview-actions">
      <Space wrap>
        {preview!=='open'&&<Button type={reviewActions||prominentDownload?'default':'primary'} onClick={()=>{setPlayable(false);setCaptionError(false);setPreview('open');}}>
          {preview==='error'?'Thử xem lại':label}
        </Button>}
        {typeof reviewActions==='function'?reviewActions(playable):reviewActions}
      </Space>
      <AppTooltip title="Tải MP4">
        <Button size={prominentDownload?'middle':'small'} type={prominentDownload?'primary':'default'}
          aria-label="Tải MP4" icon={<DownloadOutlined aria-hidden="true"/>}
          href={url} download={filename}>{prominentDownload?'Tải MP4':null}</Button>
      </AppTooltip>
    </div>
    {portraitPreview&&preview==='open'&&<div className="studio-framing-tools">
      <Space wrap>
        <Segmented aria-label="Khung xem trước" value={framing} onChange={setFraming}
          options={[{label:'Khung gốc',value:'original'},{label:'Mô phỏng cắt 9:16',value:'portrait'}]}/>
        {portrait&&<Segmented aria-label="Vị trí khung cắt" value={position} onChange={setPosition}
          options={[{label:'Trái',value:'left'},{label:'Giữa',value:'center'},{label:'Phải',value:'right'}]}/>}
      </Space>
      {portrait&&<p className="env-muted">Chỉ xem thử vùng cắt. Không đổi, không lưu hoặc xuất lại MP4.</p>}
    </div>}
    {pacingPreview&&preview==='open'&&<div className="studio-pacing-tools">
      <label>Tốc độ xem
        <select value={rate} disabled={!playable} onChange={event=>{
          const next=Number(event.target.value);
          if(videoRef.current)videoRef.current.playbackRate=next;
          setRate(next);
        }}>
          {rates.map(value=><option key={value} value={value}>{String(value).replace('.',',')}×</option>)}
        </select>
      </label>
      <span className="env-muted">Chỉ xem thử nhịp. MP4 không đổi.</span>
    </div>}
    {joinReceipt&&preview==='open'&&<div className="studio-pacing-tools">
      {!joins?<Button size="small" aria-label="Kiểm tra điểm nối" aria-busy={joinLoading} loading={joinLoading} disabled={!playable} onClick={readJoins}>Kiểm tra điểm nối</Button>:<>
        <label>Điểm nối
          <select value={selectedJoin} onChange={event=>{setSelectedJoin(Number(event.target.value));setJoinError(null);}}>
            {joins.joins.map((join,i)=><option key={join.index} value={i}>Shot {join.index} → {join.index+1} · {join.seconds.toLocaleString('vi-VN',{maximumFractionDigits:3})}s</option>)}
          </select>
        </label>
        <Button size="small" disabled={!playable} onClick={playJoin}>Phát từ trước điểm nối · 1×</Button>
        <span className="env-muted">Xem mạch hình, tiếng và phụ đề tại chỗ nối. Không thay đổi hoặc duyệt MP4.</span>
      </>}
      {joinError&&<Alert type="warning" showIcon message={joinError}/>}
    </div>}
    {preview==='open'&&<video ref={videoRef} className={'studio-preview'+(portrait?' studio-preview-portrait':'')}
      style={portrait?{objectPosition:position+' center'}:undefined} controls playsInline preload={reviewActions?"auto":"metadata"}
      aria-label={label} src={url} onLoadedData={()=>{setPlayable(true);onPlayable?.(true);}}
      onLoadedMetadata={pacingPreview?event=>{event.currentTarget.playbackRate=rate;}:undefined}
      onRateChange={pacingPreview?event=>setRate(event.currentTarget.playbackRate):undefined}
      onError={()=>{setPlayable(false);onPlayable?.(false);setPreview('error');}}>
      {captionsUrl&&<track kind="subtitles" srcLang="vi" label="Phụ đề bản dựng" src={captionsUrl}
        default onError={()=>setCaptionError(true)}/>}
    </video>}
    {preview==='open'&&captionsUrl&&<p className="env-muted">
      Phụ đề chỉ hiển thị khi xem và tải SRT riêng; không chèn vào MP4.
    </p>}
    {preview==='open'&&captionError&&<Alert type="warning" showIcon message="Không tải được phụ đề xem trước"
      description="Kiểm tra tệp SRT trước khi duyệt nội dung."/>}
    {failed&&<Alert type="error" showIcon message="Không phát được MP4"
      description="Hãy kiểm tra lại tính toàn vẹn của clip và phiên đăng nhập."/>}
  </>;
}
