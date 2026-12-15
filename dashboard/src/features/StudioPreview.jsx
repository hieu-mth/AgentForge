import {AppTooltip} from '../components/AppTooltip.jsx';
import {useState} from 'react';
import {Alert,Button,Segmented,Space} from 'antd';
import {DownloadOutlined} from '@ant-design/icons';

export function StudioPreview({url,filename,label,reviewActions,initiallyOpen=false,portraitPreview=false,captionsUrl}){
  const [preview,setPreview]=useState(initiallyOpen?'open':'idle');
  const [playable,setPlayable]=useState(false);
  const [captionError,setCaptionError]=useState(false);
  const [framing,setFraming]=useState('original');
  const [position,setPosition]=useState('center');
  const portrait=portraitPreview&&framing==='portrait';
  const failed=preview==='error';
  return <>
    <div className="studio-preview-actions">
      <Space wrap>
        {preview!=='open'&&<Button type={reviewActions?'default':'primary'} onClick={()=>{setPlayable(false);setCaptionError(false);setPreview('open');}}>
          {preview==='error'?'Thử xem lại':label}
        </Button>}
        {typeof reviewActions==='function'?reviewActions(playable):reviewActions}
      </Space>
      <AppTooltip title="Tải MP4">
        <Button size="small" aria-label="Tải MP4" icon={<DownloadOutlined aria-hidden="true"/>}
          href={url} download={filename}/>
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
    {preview==='open'&&<video className={'studio-preview'+(portrait?' studio-preview-portrait':'')}
      style={portrait?{objectPosition:position+' center'}:undefined} controls playsInline preload={reviewActions?"auto":"metadata"}
      aria-label={label} src={url} onLoadedData={()=>setPlayable(true)}
      onError={()=>{setPlayable(false);setPreview('error');}}>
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
