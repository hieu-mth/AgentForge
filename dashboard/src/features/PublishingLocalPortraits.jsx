import {useState} from 'react';
import {Alert,Button,Card,Select,Space} from 'antd';
import {api} from '../api.js';
import {useResource,useReadSequence} from '../use_resource.jsx';
import {StudioPreview} from './StudioPreview.jsx';
import {PortraitManualHandoff} from './PortraitManualHandoff.jsx';
import {PortraitObservations} from './PortraitObservations.jsx';
import {OwnerMP4Import} from './OwnerMP4Import.jsx';

const path='/api/publishing/local-portraits';
const duration=record=>new Intl.NumberFormat('vi-VN',{maximumFractionDigits:2}).format(record.stream_seconds)+' s';

export function PublishingLocalPortraits({mutate}){
  const {data,error:loadError,reload}=useResource(path);
  const [selected,setSelected]=useState(null);
  const [detail,setDetail]=useState(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const beginRead=useReadSequence();
  const rows=data?.editions??[];

  async function inspect(id){
    const current=beginRead();
    setSelected(id);setDetail(null);setError('');
    if(!id){setBusy(false);return;}
    setBusy(true);
    try{
      const next=await api(path+'/'+id);
      if(!current())return;
      const owner=next.source_kind==='owner_mp4';
      if(next.edition_id!==id||next.status!=='LOCAL_ONLY'||next.preview_url!==path+'/'+id+'/preview'||
        next.source_url!==(owner?null:path+'/'+id+'/source')||!/^[a-f0-9]{64}$/.test(next.video_sha??'')||
        (next.download_filename!==undefined&&next.download_filename!==`clip-doc-${next.video_sha.slice(0,16)}.mp4`))
        throw new Error('Hồ sơ không khớp bản dọc đã chọn.');
      setDetail(next);
    }catch(e){if(current())setError(e.message||'Không đọc được đúng tệp đã lưu.');}
    finally{if(current())setBusy(false);}
  }

  return <Card title="Hồ sơ bản dọc trên máy" className="notice-flow-card">
    <p>Chỉ lưu các tệp đã xem trên máy này. Không tải lên mạng và không đăng.</p>
    <OwnerMP4Import mutate={mutate} onRefresh={reload} onSaved={async id=>{await reload();await inspect(id);}}/>
    {loadError&&<Alert type="warning" showIcon message="Không đọc được hồ sơ bản dọc"
      action={<Button onClick={reload}>Thử lại</Button>}/>}
    {rows.length>0&&<Select aria-label="Chọn hồ sơ bản dọc" allowClear placeholder="Chọn hồ sơ để xem đúng MP4"
      value={selected??undefined} style={{width:'100%'}} loading={busy} onChange={inspect}
      options={rows.map(row=>({value:row.edition_id,label:row.title+(row.source_kind==='owner_mp4'?' · Từ máy':'')+' · '+row.edition_id.slice(2,10)}))}/>}
    {error&&<Alert type="warning" showIcon message={error}/>}
    {detail&&<section className="notice-flow publishing-portrait" aria-label="Bản dọc đã lưu">
      <p>{detail.source_kind==='owner_mp4'?`${detail.width} × ${detail.height}`:'1080 × 1920'} · {duration(detail)} · {detail.speed_percent===125?'1,25×':'1×'} · {detail.source_kind==='owner_mp4'?'MP4 nhập từ máy':detail.burn_captions?'Phụ đề in trong hình':'Không kèm phụ đề'}</p>
      <StudioPreview key={detail.video_sha} url={detail.preview_url} filename={detail.download_filename??'clip-doc.mp4'}
        label="Xem đúng bản dọc đã lưu" prominentDownload/>
      <p className="env-muted">Tệp 9:16 để đăng thủ công: <code>{detail.download_filename??'clip-doc.mp4'}</code></p>
      <PortraitManualHandoff key={detail.edition_id+':'+detail.video_sha} edition={detail}/>
      {detail.source_url&&<Space wrap><a href={detail.source_url} target="_blank" rel="noreferrer">Xem bản dựng gốc</a>
        <span className="env-muted">File riêng để đối chiếu, không phải bản dọc để đăng.</span></Space>}
    </section>}
    {selected&&!busy&&<PortraitObservations key={selected} editionId={selected} edition={detail} mutate={mutate}/>}
  </Card>;
}
