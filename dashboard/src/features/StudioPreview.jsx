import {AppTooltip} from '../components/AppTooltip.jsx';
import {useState} from 'react';
import {Alert,Button,Space} from 'antd';
import {DownloadOutlined} from '@ant-design/icons';

export function StudioPreview({url,filename,label,reviewActions,initiallyOpen=false}){
  const [preview,setPreview]=useState(initiallyOpen?'open':'idle');
  const [playable,setPlayable]=useState(false);
  return <>
    <div className="studio-preview-actions">
      <Space wrap>
        {preview!=='open'&&<Button type={reviewActions?'default':'primary'} onClick={()=>{setPlayable(false);setPreview('open');}}>
          {preview==='error'?'Thử xem lại':label}
        </Button>}
        {typeof reviewActions==='function'?reviewActions(playable):reviewActions}
      </Space>
      <AppTooltip title="Tải MP4">
        <Button size="small" aria-label="Tải MP4" icon={<DownloadOutlined aria-hidden="true"/>}
          href={url} download={filename}/>
      </AppTooltip>
    </div>
    {preview==='open'&&<video className="studio-preview" controls playsInline preload={reviewActions?"auto":"metadata"}
      aria-label={label} src={url} onLoadedData={()=>setPlayable(true)}
      onError={()=>{setPlayable(false);setPreview('error');}}/>}
    {preview==='error'&&<Alert type="error" showIcon message="Không phát được MP4"
      description="Hãy kiểm tra lại tính toàn vẹn của clip và phiên đăng nhập."/>}
  </>;
}
