import {useRef,useState} from 'react';
import {Alert,Button,Checkbox,Form,Input,Select} from 'antd';
import {NumberField} from '../components/NumberField.jsx';
import {requestError} from '../api.js';
import {ResourceStatus,useReadSequence,useResource} from '../use_resource.jsx';

const platforms={tiktok:'TikTok',youtube:'YouTube',facebook:'Facebook'};
const options=Object.entries(platforms).map(([value,label])=>({value,label}));
const number=new Intl.NumberFormat('vi-VN');
const percent=new Intl.NumberFormat('vi-VN',{maximumFractionDigits:2});
const saveLabel='Lưu mốc quan sát';
const labels={platform:'Nền tảng',post:'Liên kết bài đã đăng',date:'Ngày quan sát (UTC)'};

export function PortraitObservations({editionId,edition,mutate}){
  const path='/api/publishing/local-portraits/'+editionId+'/observations';
  const history=useResource(path);
  const [form]=Form.useForm();
  const confirmed=Form.useWatch('owner_observed',form)===true;
  const platform=Form.useWatch('platform',form);
  const [pending,setPending]=useState(false);
  const [error,setError]=useState('');
  const [saved,setSaved]=useState(false);
  const active=useRef(false);
  const begin=useReadSequence();
  const rows=history.data?.edition_id===editionId?history.data.observations??[]:[];

  async function save(values){
    if(active.current||!edition||values.owner_observed!==true)return;
    active.current=true;
    const current=begin();
    setPending(true);setError('');setSaved(false);
    try{
      const out=await mutate(path,{ack:'RECORD_OWNER_PORTRAIT_OBSERVATION',owner_observed:true,
        video_sha:edition.video_sha,platform:values.platform,post_url:values.post_url,
        date:values.date,views:values.views??null,
        ...(values.platform==='youtube'?{youtube_engaged_views:values.youtube_engaged_views??null,
          youtube_stayed_to_watch_pct:values.youtube_stayed_to_watch_pct??null}:{})},{inlineError:true});
      if(!current())return;
      if(out?.edition_id!==editionId||out.video_sha!==edition.video_sha||out.owner_reported!==true)
        throw new Error('Kết quả không khớp bản dọc đã xem. Kiểm tra lại lịch sử trước khi ghi lại.');
      form.resetFields(['views','youtube_engaged_views','youtube_stayed_to_watch_pct','owner_observed']);
      setSaved(true);
      await history.reload();
    }catch(failure){if(current())setError(requestError(failure));}
    finally{active.current=false;if(current())setPending(false);}
  }

  return <details className="portrait-manual-handoff portrait-observations">
    <summary>Ghi nhận bài đã đăng thủ công</summary>
    <div className="portrait-manual-content">
      <p>Bạn tự nhập số liệu đã thấy trên nền tảng. AgentForge không tải dữ liệu, không xác minh lượt xem hoặc doanh thu.</p>
      <ResourceStatus resource={history} label="mốc quan sát"/>
      {rows.length>0?<ul className="portrait-observation-list" aria-label="Các mốc chủ dự án đã ghi">
        {rows.map(row=><li key={row.platform+':'+row.post_url+':'+row.observation_date}>
          <strong>{platforms[row.platform]??row.platform} · {row.observation_date} UTC</strong>
          <span>{row.views===null?'Chưa có số liệu lượt xem':number.format(row.views)+' lượt xem'}</span>
          {row.platform==='youtube'&&(row.youtube_engaged_views!=null||row.youtube_stayed_to_watch_pct!=null)&&
            <span>{row.youtube_engaged_views==null?'Chưa biết Engaged views':number.format(row.youtube_engaged_views)+' Engaged views'}
              {' · '}{row.youtube_stayed_to_watch_pct==null?'Chưa biết Stayed to watch':percent.format(row.youtube_stayed_to_watch_pct)+'% Stayed to watch'}</span>}
          <code>{row.post_url}</code>
        </li>)}
      </ul>:!history.loading&&!history.error&&<p className="env-muted">Chưa ghi mốc nào.</p>}
      {edition?
        <Form form={form} layout="vertical" name="portrait-observation" disabled={pending} onFinish={save}
          initialValues={{date:new Date().toISOString().slice(0,10),owner_observed:false}}>
          <Form.Item label={labels.platform} name="platform" rules={[{required:true,message:'Chọn nền tảng.'}]}>
            <Select aria-label={labels.platform} placeholder="Chọn nền tảng" options={options} virtual={false}/>
          </Form.Item>
          <Form.Item label={labels.post} name="post_url" rules={[{required:true,whitespace:true,
            message:'Dán liên kết HTTPS của bài đã đăng.'}]}
            extra="Dùng đường dẫn đến đúng bài, ví dụ TikTok /video/, YouTube /shorts/ hoặc Facebook /reel/.">
            <Input aria-label={labels.post} maxLength={500} placeholder="https://…"/>
          </Form.Item>
          <Form.Item label={labels.date} name="date" rules={[{required:true,message:'Chọn ngày quan sát.'}]}>
            <Input aria-label={labels.date} type="date"/>
          </Form.Item>
          <Form.Item label="Lượt xem" name="views" extra="Để trống nếu chưa biết. Nhập 0 nếu nền tảng hiển thị 0."
            rules={[{type:'integer',min:0,max:10**12,message:'Nhập số nguyên từ 0 trở lên.'}]}>
            <NumberField min={0} max={10**12} precision={0}/>
          </Form.Item>
          {platform==='youtube'&&<>
            <p className="env-muted">YouTube Studio → Analytics của đúng Short → Từ khi đăng. Hai chỉ số sau đo mức độ giữ người xem, không dùng lượt xem công khai để suy ra.</p>
            <Form.Item label="Engaged views" name="youtube_engaged_views" preserve={false}
              extra="Số lượt xem qua những giây đầu, không tính lượt lặp. Để trống nếu chưa biết."
              rules={[{type:'integer',min:0,max:10**12,message:'Nhập số nguyên từ 0 trở lên.'}]}>
              <NumberField min={0} max={10**12} precision={0}/>
            </Form.Item>
            <Form.Item label="Stayed to watch (%)" name="youtube_stayed_to_watch_pct" preserve={false}
              extra="Tỷ lệ người ở lại xem thay vì lướt qua; không phải tỷ lệ xem hết clip."
              rules={[{type:'number',min:0,max:100,message:'Nhập tỷ lệ từ 0 đến 100%.'}]}>
              <NumberField min={0} max={100} precision={2} suffix="%"/>
            </Form.Item>
          </>}
          <Form.Item valuePropName="checked" name="owner_observed">
            <Checkbox>Tôi đã tự đăng đúng MP4 này và tự kiểm tra số liệu.</Checkbox>
          </Form.Item>
          {error&&<Alert type="error" showIcon message={error}/>}
          {saved&&<p role="status" className="env-muted">Đã lưu số liệu tự ghi trên máy.</p>}
          <Button type="primary" htmlType="submit" aria-label={saveLabel} aria-busy={pending}
            loading={pending} disabled={!confirmed||pending}>{saveLabel}</Button>
        </Form>:
        <Alert type="warning" showIcon message="Không xác minh được MP4 dọc để ghi mốc mới."
          description="Lịch sử vẫn đọc được. Mở lại đúng bản dọc trước khi ghi thêm."/>}
    </div>
  </details>;
}
