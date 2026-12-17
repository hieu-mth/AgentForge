import {useEffect,useRef,useState} from 'react';
import {Alert,App as AntApp,Button,Card,Form,InputNumber,Modal,Select,Switch,Typography} from 'antd';
import {ApartmentOutlined,ArrowRightOutlined,ControlOutlined,RollbackOutlined,SafetyCertificateOutlined,SaveOutlined,TeamOutlined} from '@ant-design/icons';
import {SectionTitle,SettingsHeading,SettingsStatus} from '../components/settings.jsx';
import {useReadSequence,useResource,ResourceStatus} from '../use_resource.jsx';
import {configurableProfiles} from '../model_hub_ui.js';
import {api,requestError} from '../api.js';
import {modeOptions,permissionLabels,profileLabel,reviewPolicy,toolOptions} from './policyReview.js';
import './orchestrator.css';

const {Text}=Typography;

function RuleRow({title,description,children}){
  return <section className="orchestrator-rule-row">
    <div className="orchestrator-rule-copy">
      <h3>{title}</h3>
      <div>{description}</div>
    </div>
    <div className="orchestrator-rule-controls">{children}</div>
  </section>;
}

function PermissionToggle({field,description}){
  const label=permissionLabels[field];
  return <div className="orchestrator-permission">
    <div><strong>{label}</strong><span>{description}</span></div>
    <Form.Item name={['permissions',field]} valuePropName="checked">
      <Switch aria-label={label}/>
    </Form.Item>
  </div>;
}

export function Orchestrator({mutate,dirty,setDirty}){
  const resource=useResource('/api/model-hub');

  return <div className="orchestrator-page">
    <ResourceStatus resource={resource} label="chính sách điều phối"/>
    {resource.data?.orchestrator&&<PolicyEditor key={resource.data.revision}
      snapshot={resource.data} mutate={mutate} dirty={dirty} setDirty={setDirty}
      accept={resource.setData}/>}
  </div>;
}

function PolicyEditor({snapshot,mutate,dirty,setDirty,accept}){
  const {message}=AntApp.useApp();
  const begin=useReadSequence();
  const [review,setReview]=useState(null);
  const [error,setError]=useState(null);
  const notice=useRef(null);
  useEffect(()=>{if(error)notice.current?.focus();},[error]);
  const [form]=Form.useForm();
  const [saving,setSaving]=useState(false);
  const profiles=snapshot.profiles??[];
  const byAdapter=Object.fromEntries((snapshot.adapters??[]).map(adapter=>[adapter.id,adapter]));

  const [routeChanges,setRouteChanges]=useState({});
  const {policy,owner_override}=snapshot.orchestrator;
  const runTools=Form.useWatch(['permissions','run_tools'],form)??policy.permissions.run_tools;
  const stale=error?.message==='MODEL_HUB_REVISION_CONFLICT';
  function trackChanges(routes){
    setDirty(reviewPolicy(snapshot,form.getFieldsValue(true),routes).length>0);
  }

  function updateRoute(route,model){
    const next={...routeChanges};
    if((model||null)===(route.model_ref??null))delete next[route.id];
    else next[route.id]=model||null;
    setRouteChanges(next);
    trackChanges(next);
  }

  useEffect(()=>{
    if(!dirty)return;
    const protect=event=>{event.preventDefault();event.returnValue='';};
    window.addEventListener('beforeunload',protect);
    return ()=>window.removeEventListener('beforeunload',protect);
  },[dirty]);

  function save(values){
    // Ant removes hidden fields from onFinish. Preserve the selected tools
    // even when their execution permission was subsequently switched off.
    const next={...values,tools:form.getFieldValue('tools')??policy.tools};
    const changes=reviewPolicy(snapshot,next,routeChanges);
    if(!changes.length)return;
    setReview({changes,body:{ack:'SAVE_ORCHESTRATOR',policy:next,route_changes:routeChanges}});
  }

  async function confirm(){
    if(saving||!review)return;
    const current=begin();
    setSaving(true);
    try{
      // A conflict is never retried. Only an explicit discard can replace this draft.
      const result=stale?await api('/api/model-hub'):await mutate('/api/model-hub/orchestrator',{
        expected_revision:snapshot.revision,...review.body,
      },{inlineError:true});
      if(!current())return;
      if(!result?.orchestrator||!(result.revision>snapshot.revision))
        throw new Error('Không xác minh được phiên bản mới.');
      setDirty(false);
      accept(result);
      message.success(stale?'Đã tải cấu hình mới':review.reset?'Đã đặt lại chính sách':'Đã lưu chính sách');
    }catch(e){
      if(current())setError(stale?{message:error.message,detail:requestError(e)}:e);
    }finally{if(current())setSaving(false);}
  }

  return <Form form={form} layout="vertical" initialValues={policy} scrollToFirstError={{block:'center'}}
    onValuesChange={()=>trackChanges(routeChanges)} onFinish={save} disabled={saving}>
    <SettingsHeading title="AI điều phối tác vụ" eyebrow="CHÍNH SÁCH OWNER"
      description="Phân công model, quản lý quyền thực thi, công cụ và giới hạn lượt gọi của Studio."/>
    <div className={'orchestrator-header'+(dirty?' is-dirty':'')}>
      <span role="status">
        <SettingsStatus tone={dirty?'warn':'neutral'}>
          {dirty?'Có thay đổi chưa lưu':'Không có thay đổi'}
        </SettingsStatus>
      </span>
      <div className="orchestrator-actions">
        {dirty&&<Button onClick={()=>{form.resetFields();setRouteChanges({});setDirty(false);}}>Hủy thay đổi</Button>}
        <Button type="primary" icon={<SaveOutlined/>} htmlType="submit" disabled={!dirty} loading={saving}>Lưu cấu hình</Button>
      </div>
    </div>
    <Card className="env-panel" title={<SectionTitle icon={<ApartmentOutlined/>}
      title="Chế độ thực thi" description="Cho phép Studio chạy theo quyền đã cấp hoặc giữ chế độ thủ công"/>}>
      <div className="orchestrator-meta">
        <span className="env-checked">{owner_override?'Owner tùy chỉnh':'Mặc định'} · Phiên bản {snapshot.revision}</span>
      </div>
      <div className="orchestrator-fields">
        <Form.Item name="mode" label="Chế độ hoạt động"><Select options={modeOptions}/></Form.Item>
      </div>
    </Card>
    {snapshot.routes?.some(route=>route.kind!=='rules')&&<Card className="env-panel"
      title={<SectionTitle icon={<TeamOutlined/>} title="Phân công model"
        description="Chọn model đã đăng ký tại Model AI cho từng năng lực. Phân công và chính sách được lưu cùng nhau khi chọn Lưu cấu hình."/>}>
      <div className="model-route-list">{snapshot.routes.filter(route=>route.kind!=='rules').map(route=>{
        const options=configurableProfiles(profiles,route.id);
        const selected=Object.hasOwn(routeChanges,route.id)?routeChanges[route.id]:route.model_ref;
        return <label key={route.id} className="model-route">
          <strong>{route.label}</strong>
          <Select disabled={saving} showSearch optionFilterProp="label" aria-label={'Model cho '+route.label} value={selected??''}
            options={[{value:'',label:'Chưa gán'},...options.map(profile=>({value:profile.id,
              label:profileLabel(profile,byAdapter[profile.provider]?.connection)})),
              ...(route.model_ref&&!options.some(profile=>profile.id===route.model_ref)
                ?[{value:route.model_ref,label:route.model_ref+' · Không khả dụng',disabled:true}]:[])]}
            onChange={model=>updateRoute(route,model)}/>
        </label>;
      })}</div>
    </Card>}
    <Card className="env-panel" title={<SectionTitle icon={<ControlOutlined/>}
      title="An toàn runtime" description="Các điều kiện bắt buộc khi xử lý media local"/>}>
      <p>GPU xử lý lần lượt. Studio dừng hoặc giữ checkpoint khi thiếu tài nguyên.</p>
      <p className="env-muted orchestrator-rule-note">AI chỉ chọn tuyến trong các model và quyền đã cấp khi Owner yêu cầu; tuyến đã duyệt không tự đổi. Luôn đối soát job local hoặc cloud chưa rõ kết quả trước khi gửi lại.</p>
    </Card>
    <Card className="env-panel" title={<SectionTitle icon={<SafetyCertificateOutlined/>}
      title="Quyền thực thi" description="Các quyền được kiểm tra trước khi Studio chạy"/>}>
      <div>
        <RuleRow title="AI được tự làm gì" description="Chọn từng bước AI được phép tự thực hiện.">
          <PermissionToggle field="plan"
            description="Cho phép Studio lập kế hoạch."/>
          <PermissionToggle field="assign_models"
            description="Cho phép sử dụng model đã phân công hoặc chọn tuyến trong phạm vi cấu hình."/>
          <PermissionToggle field="call_local"
            description="Gửi yêu cầu thực thi đến model local đã được cấp quyền."/>
          <PermissionToggle field="call_cloud"
            description="Cho phép gửi nội dung và mô tả nhân vật đến endpoint cloud đã phân công; API có thể tính phí."/>
          <Form.Item name="cloud_call_limit" label="Giới hạn lượt gọi cloud mỗi production"
            rules={[{required:true,type:'integer',min:1,max:1000}]}>
            <InputNumber min={1} max={1000} precision={0}/>
          </Form.Item>
          <Text type="secondary">Tính cả lượt lỗi và thử lại. Đây không phải giới hạn số tiền.</Text>
        </RuleRow>
        <RuleRow title="Công cụ local" description="Chọn những công cụ AI được phép chạy trên máy này.">
          <PermissionToggle field="run_tools"
            description="Cho phép Studio sử dụng công cụ dựng video."/>
          {runTools&&<Form.Item name="tools" label="Công cụ local được phép">
            <Select mode="multiple" options={toolOptions} placeholder="Chọn công cụ"/>
          </Form.Item>}
        </RuleRow>
      </div>
      <div className="orchestrator-approval-note">
        <SafetyCertificateOutlined aria-hidden="true"/>
        <div><strong>Luôn cần Owner duyệt</strong>
          <div>Cấp quyền cloud và giới hạn lượt gọi trước khi tạo production. Chạy thử cloud, tải model, xuất bản và thay đổi quyền riêng tư cần xác nhận riêng.</div>
        </div>
      </div>
    </Card>
    <div className="orchestrator-reset">
      {dirty&&<span className="env-muted">Lưu hoặc hủy thay đổi trước khi đặt lại.</span>}
      <Button type="text" disabled={dirty||saving} icon={<RollbackOutlined/>}
        onClick={()=>setReview({reset:true,body:{ack:'RESET_ORCHESTRATOR'}})}>
        Đặt lại mặc định
      </Button>
    </div>
    {review&&<Modal open centered width={560} className="orchestrator-review"
      title={review.reset?'Đặt lại chính sách điều phối?':'Xem lại thay đổi'}
      confirmLoading={saving} cancelButtonProps={{disabled:saving}} closable={!saving} keyboard={!saving}
      mask={{closable:false}} cancelText="Quay lại"
      okText={review.reset?'Đặt lại':'Lưu cấu hình'} okButtonProps={{danger:review.reset}}
      footer={stale?(_, {CancelBtn})=><CancelBtn/>:undefined} onOk={confirm}
      onCancel={()=>{if(!saving){setReview(null);setError(null);}}}>
      {error&&<div ref={notice} tabIndex={-1}>
        <Alert type="error" showIcon message={stale?'Cấu hình đã thay đổi ở phiên khác.':requestError(error)}
          description={stale&&<>
            {error.detail??(dirty?'Bản nháp vẫn còn. Tải lại sẽ bỏ các thay đổi chưa lưu.':'Tải bản mới trước khi đặt lại.')}
            <Button danger={dirty} loading={saving} onClick={confirm}>
              {dirty?'Bỏ nháp và tải lại':'Tải bản mới'}
            </Button>
          </>}/>
      </div>}
      {review.reset?<p>Đặt lại quyền thực thi, công cụ và giới hạn lượt gọi. Phân công model đã lưu không thay đổi.</p>:<>
        <div className="policy-summary">Phiên bản {snapshot.revision} · {review.changes.length} thay đổi</div>
        {review.body.policy.permissions.call_cloud&&<div className="policy-cloud">
          Gọi AI cloud có thể phát sinh phí. Giới hạn {review.body.policy.cloud_call_limit} lượt mỗi lần sản xuất, không phải hạn mức tiền.
        </div>}
        <dl className="policy-changes">
          {review.changes.map(({label,before,after})=><div key={label}>
            <dt>{label}</dt>
            <dd className={Math.max(before.length,after.length)>20?'policy-long':undefined}><span>{before}</span><ArrowRightOutlined aria-label="đổi thành"/><strong>{after}</strong></dd>
          </div>)}
        </dl>
      </>}
    </Modal>}
  </Form>;
}
