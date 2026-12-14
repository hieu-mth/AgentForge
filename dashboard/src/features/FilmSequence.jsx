import {useState} from 'react';
import {App as AntApp, Alert, Button, Select, Space, Typography} from 'antd';
import {api,requestError} from '../api.js';
import {StudioPreview} from './StudioPreview.jsx';

const {Text}=Typography;
const seconds=value=>new Intl.NumberFormat('vi-VN',{maximumFractionDigits:3}).format(value)+' giây';

export function FilmSequence({productions,mutate}){
  const {modal}=AntApp.useApp();
  const groups=new Map();
  for(const row of productions){
    if(row.state!=='RENDER_RECEIPT_PRESENT_UNINSPECTED'||!row.episode_sha256)continue;
    const rows=groups.get(row.film_slug)||[];
    groups.set(row.film_slug,[...rows,row.episode_id]);
  }
  const films=[...groups.keys()].filter(slug=>groups.get(slug).length>=2);
  const [selected,setSelected]=useState(null);
  const [episodes,setEpisodes]=useState([]);
  const [result,setResult]=useState(null);
  const [receipt,setReceipt]=useState(null);
  const [error,setError]=useState(null);
  const [busy,setBusy]=useState(false);
  const film=selected||films[0];
  const change=items=>{setEpisodes(items);setResult(null);setReceipt(null);setError(null);};
  const move=(index,offset)=>{
    const next=[...episodes];
    [next[index],next[index+offset]]=[next[index+offset],next[index]];
    change(next);
  };
  const inspect=async()=>{
    setBusy(true);setResult(null);setReceipt(null);setError(null);
    try{
      setResult(await api('/api/film/sequences/'+[film,...episodes].map(encodeURIComponent).join('/'),{timeoutMs:30000}));
    }catch(error){
      setError(error?.status===400?'Không kiểm tra được thứ tự. Hãy xem các đoạn có đủ cảnh, đúng thứ tự và cùng kế hoạch phim không.':requestError(error));
    }finally{
      setBusy(false);
    }
  };
  const confirmRender=()=>modal.confirm({
    title:'Xuất master MP4 local?',
    content:<Space direction="vertical">
      <Text>{result.segments.length} phân đoạn · {seconds(result.runtime_seconds)}</Text>
      <Text>{episodes.join(' → ')}</Text>
      <Text>FFmpeg sẽ chạy trên máy này. Không gọi model, không ghi đè và không đăng video.</Text>
    </Space>,
    okText:'Xác nhận xuất',cancelText:'Hủy',
    onOk:async()=>{
      setBusy(true);setError(null);
      try{
        setReceipt(await mutate('/api/film/sequences/render',{
          ack:'ASSEMBLE_LOCAL_SEQUENCE',film_slug:film,episodes,sequence_sha256:result.sequence_sha256,
        },{inlineError:true}));
      }catch(error){
        setResult(null);setError(requestError(error));
      }finally{
        setBusy(false);
      }
    },
  });
  const hasMaster=Boolean(receipt||result?.master_available);
  return <details className="studio-details studio-panel-note">
    <summary>Kiểm tra phim dài</summary>
    {!film?<Text type="secondary">Cần ít nhất hai bản dựng có biên nhận trong cùng một phim.</Text>:
      <Space direction="vertical" style={{width:'100%'}}>
        <Text>Chọn phân đoạn theo thứ tự chiếu. Kiểm tra điểm nối trước khi xuất MP4.</Text>
        <Select aria-label="Phim cần kiểm tra" disabled={busy} value={film} style={{width:'100%'}}
          options={films.map(slug=>({label:slug,value:slug}))}
          onChange={slug=>{setSelected(slug);change([]);}}/>
        <Space wrap>
          {groups.get(film).filter(id=>!episodes.includes(id)).map(id=><Button key={id} size="small"
            disabled={busy||episodes.length>=8} onClick={()=>change([...episodes,id])}>Thêm {id}</Button>)}
        </Space>
        {episodes.length>0&&<ol>
          {episodes.map((id,i)=><li key={id}><Space wrap>
            <Text>{id}</Text>
            <Button size="small" aria-label={'Đưa '+id+' lên'} disabled={busy||i===0} onClick={()=>move(i,-1)}>Lên</Button>
            <Button size="small" aria-label={'Đưa '+id+' xuống'} disabled={busy||i===episodes.length-1}
              onClick={()=>move(i,1)}>Xuống</Button>
            <Button size="small" aria-label={'Bỏ '+id} disabled={busy} onClick={()=>change(episodes.filter(value=>value!==id))}>Bỏ</Button>
          </Space></li>)}
        </ol>}
        <Button aria-label="Kiểm tra điểm nối" type="primary" loading={busy} disabled={busy||episodes.length<2} onClick={inspect}>Kiểm tra điểm nối</Button>
        {error&&<Alert showIcon type="error" title={error}/>}
        {result&&<>
          <Alert showIcon type="info" title={result.segments.length+' phân đoạn · '+seconds(result.runtime_seconds)}
            description={hasMaster?'Đã có master. Cần xem hình, tiếng và các điểm nối.':'Chưa xuất master từ danh sách này. Chưa đánh giá hình, tiếng và các điểm nối.'}/>
          <ul>{result.joins.map(join=><li key={join.frame}>
            {seconds(join.frame/result.fps)} · {join.from_shot} → {join.to_shot}
          </li>)}</ul>
          {result.can_render&&!hasMaster&&<Button aria-label="Xuất master MP4" onClick={confirmRender}
            disabled={busy}>Xuất master MP4</Button>}
          {hasMaster&&<>
            <StudioPreview key={result.sequence_sha256} label="Xem master" filename="master.mp4"
              url={'/api/film/sequence-master/'+encodeURIComponent(film)+'/'+result.sequence_sha256+'/preview'}/>
            <Text className="env-break">
              <code>workspace/films/{film}/sequences/{result.sequence_sha256}/master.mp4</code>
            </Text>
          </>}
          <details className="studio-details"><summary>Mã phiên bản dựng</summary>
            <Text className="env-break" copyable>{result.sequence_sha256}</Text>
          </details>
        </>}
      </Space>}
  </details>;
}
