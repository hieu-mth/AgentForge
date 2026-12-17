import {useRef,useState} from 'react';
import {Alert,Button,Checkbox,Space} from 'antd';
import './studio-local-portrait.css';

const saveLabel='Lưu hồ sơ bản dọc trên máy';
const pinnedSha=/^[a-f0-9]{64}$/;

export function StudioLocalPortrait({draft,result,playable,mutate}){
  const [watched,setWatched]=useState(false);
  const [rights,setRights]=useState(false);
  const [edition,setEdition]=useState(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const active=useRef(false);
  if(!pinnedSha.test(result.portrait_receipt_sha??''))return draft.status==='APPROVED'
    ?<p className="env-muted">Bản này vẫn tải được, nhưng chưa có biên nhận riêng để lưu hồ sơ dọc.</p>:null;
  if(draft.status!=='APPROVED')return <p className="env-muted">Duyệt bản dựng gốc trước khi lưu hồ sơ dọc.</p>;

  async function save(){
    if(active.current||!playable||!watched||!rights)return;
    active.current=true;setBusy(true);setError('');
    try{
      const base='/api/film/drafts/'+draft.id+'/portrait-';
      const next=await mutate('/api/publishing/local-portraits',{
        ack:'SAVE_PORTRAIT_LOCAL',draft_id:draft.id,receipt_sha:draft.receipt_sha,
        portrait_asset:result.url.slice(base.length),portrait_receipt_sha:result.portrait_receipt_sha,
        owner_watched:watched,rights_attested:rights,
      },{inlineError:true});
      if(next?.video_sha!==result.video_sha||next?.status!=='LOCAL_ONLY'||!/^p-[a-f0-9]{64}$/.test(next.edition_id))
        throw new Error('Hồ sơ không khớp bản dọc đang xem. Hãy mở lại video.');
      setEdition(next);
    }catch(e){setError(e.message||'Không lưu được hồ sơ dọc.');}
    finally{active.current=false;setBusy(false);}
  }

  if(edition)return <Alert type="success" showIcon message="Đã lưu hồ sơ bản dọc trên máy. Chưa đăng."
    description={<a href="#/channels">Xem trong Kênh xuất bản</a>}/>;
  return <details className="studio-local-portrait">
    <summary>{saveLabel} · Không đăng</summary>
    <div className="studio-local-portrait-fields">
      {!playable&&<p className="env-muted">Cần mở được đúng MP4 dọc trước khi xác nhận.</p>}
      <Checkbox checked={watched} disabled={!playable||busy} onChange={e=>setWatched(e.target.checked)}>
        Tôi đã xem bản dọc này
      </Checkbox>
      <Checkbox checked={rights} disabled={!playable||busy} onChange={e=>setRights(e.target.checked)}>
        Tôi có quyền sử dụng hình và tiếng
      </Checkbox>
      {error&&<Alert type="error" showIcon message={error}/>}
      <Space wrap>
        <Button aria-label={saveLabel} aria-busy={busy} loading={busy} disabled={!playable||!watched||!rights}
          onClick={save}>{saveLabel}</Button>
      </Space>
    </div>
  </details>;
}
