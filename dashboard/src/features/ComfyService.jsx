import {useEffect,useState} from 'react';
import {Alert,Button,Card,Form,Input,Modal,Select,Space,Spin,Tag} from 'antd';
import {useResource} from '../use_resource.jsx';
import {requestError} from '../api.js';
import './comfy-launcher.css';

const statusPath='/api/ops/comfyui';
const states={
  UNCONFIGURED:['Chưa cấu hình','default'],
  STOPPED:['Đã dừng','default'],
  STARTING:['Đang khởi động','processing'],
  STOPPING:['Đang dừng','processing'],
  RUNNING:['Đang chạy','success'],
  ERROR:['Lỗi','error'],
};
const gib=bytes=>Number.isFinite(bytes)?(bytes/2**30).toFixed(1)+' GB':'—';

export function ComfyService({mutate}){
  const {data,error,loading,reload,setData}=useResource(statusPath);
  const [dialog,setDialog]=useState(false);
  const [pending,setPending]=useState(null);
  const [failure,setFailure]=useState(null);
  const transitioning=['STARTING','STOPPING'].includes(data?.state);
  const managed=data?.managed;
  useEffect(()=>{
    if(loading||(!transitioning&&!pending&&!managed))return;
    const timer=setTimeout(reload,transitioning||pending?2000:10000);
    return ()=>clearTimeout(timer);
  },[transitioning,managed,pending,reload,loading]);

  async function submit(operation,body){
    setPending(operation);
    setFailure(null);
    try{
      const result=await mutate(statusPath+(operation==='config'?'/config':'/control'),body,{inlineError:true});
      setData({...result,can_manage:data?.can_manage});
      if(operation==='config')setDialog(false);
    }catch(err){
      setFailure(requestError(err));
      await reload();
    }finally{
      setPending(null);
    }
  }

  const badge=states[data?.state];
  const blocked=Boolean(pending||transitioning||error);
  const stopBlocked=blocked||data?.busy;
  return <Card className="env-panel" title="Dịch vụ ComfyUI" extra={
    <Button aria-label="Kiểm tra ComfyUI" onClick={reload} loading={loading&&!pending}>Kiểm tra</Button>
  }>
    <Space orientation="vertical" size="middle" style={{display:'flex'}}>
      {error&&<Alert type="error" showIcon message={requestError(error)}/>}
      {!data&&loading&&<span role="status"><Spin size="small"/> Đang kiểm tra ComfyUI…</span>}
      {badge&&<div role="status"><Tag color={badge[1]}>{badge[0]}</Tag>
        {data.managed?'AgentForge quản lý':data.state==='RUNNING'?'Chạy bên ngoài':''}
      </div>}
      {data?.endpoint&&<div className="env-break">
        {data.endpoint}{data.pid?' · PID '+data.pid:''}
      </div>}
      {!!data?.devices?.length&&data.devices.map((device,i)=><div key={i}>
        {device.name||device.type} · VRAM khả dụng {gib(device.vram_free)} / {gib(device.vram_total)}
      </div>)}
      {data?.busy&&<Alert type="info" showIcon
        message="Đang có tác vụ hoặc chưa xác minh được hàng đợi. Đợi kiểm tra lại trước khi dừng."/>}
      {data&&data.can_manage===false&&<Alert type="info" showIcon message="Phiên AgentForge hiện ở chế độ chỉ đọc công cụ local."/>}
      {data?.error&&<Alert type="error" showIcon message={data.error}/>}
      {failure&&!dialog&&<Alert type="error" showIcon message={failure}
        action={<Button size="small" onClick={reload}>Kiểm tra lại</Button>}/>}
      {data&&<Space wrap>
        <Button type="primary" loading={pending==='start'} disabled={blocked||!data.can_manage||!data.configured||data.managed||data.state==='RUNNING'}
          onClick={()=>submit('start',{action:'start'})}>{data.state==='ERROR'&&!data.managed?'Thử khởi động lại':'Khởi động'}</Button>
        <Button loading={pending==='stop'} disabled={stopBlocked||!data.can_manage||!data.managed}
          onClick={()=>submit('stop',{action:'stop'})}>Dừng</Button>
        <Button loading={pending==='restart'} disabled={stopBlocked||!data.can_manage||!data.managed}
          onClick={()=>submit('restart',{action:'restart'})}>Khởi động lại</Button>
        <Button disabled={blocked||data.managed} onClick={()=>{
          setFailure(null);setDialog(true);
        }}>Cấu hình launcher</Button>
      </Space>}
    </Space>
    {dialog&&<LauncherSettings initialValues={{profile_id:data?.profile_id,install_root:data?.install_root}}
      pending={pending==='config'} failure={failure} submit={body=>submit('config',body)}
      onClose={()=>{setDialog(false);setFailure(null);}}/>}
  </Card>;
}

function launcherProfile(profile){
  if(!profile.enabled||profile.provider!=='comfyui')return false;
  // The Portable launcher binds IPv4. Other ComfyUI profiles remain usable in Model AI.
  try{return ['127.0.0.1','localhost'].includes(new URL(profile.base_url).hostname);}
  catch{return false;}
}

function LauncherSettings({initialValues,pending,failure,submit,onClose}){
  const [form]=Form.useForm();
  const hub=useResource('/api/model-hub');
  const selected=Form.useWatch('profile_id',form)??initialValues.profile_id;
  const profiles=(hub.data?.profiles||[]).filter(launcherProfile);
  const checked=Boolean(hub.data&&!hub.loading&&!hub.error);
  const valid=id=>checked&&profiles.some(profile=>profile.id===id);
  const stale=checked&&Boolean(selected)&&!valid(selected);
  const options=profiles.map(profile=>({value:profile.id,label:profile.id+' · '+profile.base_url}));
  if(selected&&!options.some(option=>option.value===selected))
    options.unshift({value:selected,label:selected+(stale?' · Không còn khả dụng':''),disabled:true});
  return <Modal open centered className="notice-flow-dialog comfy-launcher-dialog" title="Cấu hình ComfyUI Portable"
    onCancel={onClose} closable={!pending} keyboard={!pending} mask={{closable:false}}
    onOk={()=>form.submit()} confirmLoading={pending} okButtonProps={{disabled:!valid(selected)||pending}}
    okText="Lưu" cancelText="Hủy" cancelButtonProps={{disabled:pending}}>
    <Form className="notice-flow" form={form} layout="vertical" initialValues={initialValues}
      disabled={pending} onFinish={values=>{if(!pending&&valid(values.profile_id))submit(values);}}>
      {hub.loading&&<div role="status"><Spin size="small"/> Đang đọc hồ sơ ComfyUI…</div>}
      {hub.error&&<Alert type="error" showIcon message="Không đọc được hồ sơ ComfyUI"
        description={requestError(hub.error)}/>}
      {stale&&<Alert type="warning" showIcon message="Hồ sơ ComfyUI đã lưu không còn khả dụng"
        description={profiles.length?'Chọn một hồ sơ đang bật bên dưới. AgentForge không tự đổi hồ sơ.':
          'Mở Cài đặt → Model AI để đăng ký hoặc bật ComfyUI tại localhost hay 127.0.0.1.'}/>}
      {checked&&!stale&&!profiles.length&&<Alert type="info" showIcon message="Chưa có hồ sơ dùng được cho launcher"
        description="Mở Cài đặt → Model AI để đăng ký hoặc bật ComfyUI tại localhost hay 127.0.0.1."/>}
      <Form.Item name="profile_id" label="Hồ sơ ComfyUI trong Model Hub" rules={[{required:true}]}>
        <Select virtual={false} options={options} disabled={!checked||!profiles.length||pending} loading={hub.loading}
          placeholder="Chọn hồ sơ ComfyUI đang bật"/>
      </Form.Item>
      <Form.Item name="install_root" label="Thư mục ComfyUI Windows Portable"
        rules={[{required:true,whitespace:true}]} extra="AgentForge xác minh Python Portable và khởi chạy với --cache-none.">
        <Input maxLength={500}/>
      </Form.Item>
      <Button onClick={hub.reload} loading={hub.loading} disabled={pending}>Tải lại hồ sơ</Button>
      {failure&&<Alert type="error" showIcon message={failure}/>}
    </Form>
  </Modal>;
}
