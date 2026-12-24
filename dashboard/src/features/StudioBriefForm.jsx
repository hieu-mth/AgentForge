import {useState} from 'react';
import {Alert,Button,Card,Checkbox,Form,Input,Popconfirm,Select,Space} from 'antd';
import {NumberField} from '../components/NumberField.jsx';
import {useResource} from '../use_resource.jsx';
import {videoModes,durationBounds} from './studioDuration.js';
import {BAP_SNACK_SECONDS,BAP_REACTION_SECONDS,bapSnackPreset,bapReactionPreset,bapReferenceStatus} from './studioBriefPresets.js';

const editorKey='agentforge.studio.video-brief.v1';
const briefDefaults={idea:'',durationMode:'auto',targetSeconds:12,ratio:'9:16',mode:'motion',routeStrategy:'assigned',reviewImages:true,casting:'auto',characterIds:[],subjectIds:[]};
function savedBrief(){
  try {
    const saved=JSON.parse(localStorage.getItem(editorKey));
    const next=Object.fromEntries(Object.entries(briefDefaults).map(([key,value])=>[
      key,typeof saved?.[key]===typeof value?saved[key]:value,
    ]));
    if(!['assigned','auto'].includes(next.routeStrategy))next.routeStrategy='assigned';
    if(!['auto','manual','none'].includes(next.casting))next.casting='auto';
    if(!Array.isArray(next.characterIds))next.characterIds=[];
    if(!Array.isArray(next.subjectIds))next.subjectIds=[];
    return next;
  } catch {
    return briefDefaults;
  }
}

export function StudioBriefForm({hub,blocked,submitting,waiting,onCharacters,onSubmit,scriptRef}){
  const [form]=Form.useForm();
  const [initialBrief]=useState(savedBrief);
  const [saveFailed,setSaveFailed]=useState(false);
  const characters=useResource('/api/characters');
  const values=Form.useWatch([],form)??initialBrief;
  const moving=(Form.useWatch('mode',form)??initialBrief.mode)==='motion';
  const casting=Form.useWatch('casting',form)??initialBrief.casting;
  const hasText=Boolean(values.idea?.trim());
  const limit=hub.data?.production_options?.brief_limit;
  const characterCount=Array.from(values.idea??'').length;
  const manual=(Form.useWatch('durationMode',form)??initialBrief.durationMode)==='manual';
  const method=values.routeStrategy??'assigned';
  const ready=hub.data?.production_options?.methods?.find(option=>option.id===method)?.execution_ready;
  const targetBounds=durationBounds(hub.data,moving?'motion':'still');
  const activeSubjects=(characters.data?.characters??[]).filter(item=>!item.archived);
  const activeCharacters=activeSubjects.filter(item=>!['prop','location'].includes(item.kind));
  const availableAssets=activeSubjects.filter(item=>['prop','location'].includes(item.kind));
  const pinnedSelection=Array.isArray(values.subjectIds)&&values.subjectIds.length>0;
  const [referenceActor,setReferenceActor]=useState(null);
  const chosenActors=casting==='manual'?activeCharacters.filter(c=>values.characterIds?.includes(c.id)):[];
  const selected=chosenActors.length===1?chosenActors[0]:chosenActors.find(c=>c.id===referenceActor);
  const eligibleActors=chosenActors.filter(c=>c.reference_pack?.roles.includes('primary'));
  const referencePack=selected?.reference_pack;
  const referenceReady=Boolean(referencePack?.roles.includes('primary')&&!characters.loading&&!characters.error);
  const [useReference,setUseReference]=useState(false);
  const [referenceMode,setReferenceMode]=useState('standard');
  const modes=[
    {value:'standard',label:'Chân dung và toàn thân'},
    {value:'angle',label:'Một ảnh theo góc máy',disabled:!referencePack?.roles.some(role=>!['primary','sheet'].includes(role))},
    {value:'sheet',label:'Ảnh tổng hợp (đối chứng)',disabled:!referencePack?.roles.includes('sheet')},
  ];
  const mode=modes.find(option=>option.value===referenceMode)?.disabled?'standard':referenceMode;
  const referenceEnabled=useReference&&referenceReady;
  const bapStatus=bapReferenceStatus({idea:values.idea,loading:characters.loading,error:characters.error,
    chosenActors,selected,referenceEnabled});
  const bapMessages={
    unavailable:'Chưa đọc được hồ sơ Bắp. Kiểm tra thư viện trước khi thử nhận diện.',
    unbound:'Mẫu Bắp chưa ghép đúng một hồ sơ mèo Bắp. Chọn thủ công một hồ sơ trong thư viện.',
    'no-photo':'Đã chọn Bắp nhưng hồ sơ chưa có ảnh chân dung chính. Bổ sung ảnh trước khi thử nhận diện.',
    'not-enabled':'Đã chọn hồ sơ Bắp nhưng chưa bật dùng ảnh tham chiếu. Kịch bản có thể tạo, nhưng chưa thử đúng nhận diện Bắp.',
    pinned:'Đã chọn ảnh tham chiếu Bắp cho storyboard. Chỉ dùng ở tuyến tạo ảnh hỗ trợ; kiểm tra ảnh nguồn trước khi duyệt chuyển động.',
  };
  function persistBrief(next){
    try {localStorage.setItem(editorKey,JSON.stringify(next));setSaveFailed(false);}
    catch {setSaveFailed(true);}
  }
  function loadBapPreset(kind='snack'){
    const next=(kind==='reaction'?bapReactionPreset:bapSnackPreset)(activeCharacters);
    form.setFieldsValue(next);
    setUseReference(false);
    setReferenceActor(null);
    setReferenceMode('standard');
    persistBrief(next);
  }
  function resetBrief(){
    form.setFieldsValue(briefDefaults);
    setUseReference(false);
    setReferenceActor(null);
    setReferenceMode('standard');
    try {
      localStorage.removeItem(editorKey);
      setSaveFailed(false);
    } catch {
      setSaveFailed(true);
    }
  }
  return (
    <Card className="env-panel studio-composer" title="Tạo video mới"
      extra={<Button onClick={onCharacters} aria-label="Thư viện nhân vật">
        <span className="studio-cast-label-full">Thư viện nhân vật</span><span className="studio-cast-label-short" aria-hidden="true">Nhân vật</span>
      </Button>}>
    <Form className="notice-flow" aria-label="Tạo video mới" form={form} layout="vertical" onFinish={values=>onSubmit({...values,...(referenceEnabled?{characterReferenceRevision:referencePack.revision,characterReferenceMode:mode,characterReferenceId:selected.id}:{})},resetBrief)} initialValues={initialBrief}
      onValuesChange={(changed,next)=>{
        if('casting' in changed||'characterIds' in changed){
          setUseReference(false);
          setReferenceActor(null);
          setReferenceMode('standard');
        }
        persistBrief(next);
      }}>
      <Space wrap size="small">
        <Popconfirm title="Thay nội dung đang nhập bằng mẫu Bắp?" description="Kịch bản và thiết lập trong ô soạn sẽ được thay. Các storyboard đã tạo không đổi."
          okText="Nạp mẫu" cancelText="Giữ bản đang soạn" disabled={!hasText} onConfirm={()=>loadBapPreset()}>
          <Button htmlType="button" disabled={submitting||characters.loading} onClick={()=>{
            if(!form.getFieldValue('idea')?.trim())loadBapPreset();
          }}>Nạp mẫu test Bắp · {BAP_SNACK_SECONDS} giây</Button>
        </Popconfirm>
        <Popconfirm title="Thay nội dung đang nhập bằng mẫu thử nhận diện Bắp?"
          description="Mẫu 4 giây gồm hai nhịp ngắn. Storyboard đã tạo và mẫu 30 giây không đổi."
          okText="Nạp mẫu" cancelText="Giữ bản đang soạn" disabled={!hasText} onConfirm={()=>loadBapPreset('reaction')}>
          <Button htmlType="button" disabled={submitting||characters.loading} onClick={()=>{
            if(!form.getFieldValue('idea')?.trim())loadBapPreset('reaction');
          }}>Test nhận diện Bắp · {BAP_REACTION_SECONDS} giây</Button>
        </Popconfirm>
        <span className="env-muted">Chỉ điền mẫu, không gọi model.</span>
      </Space>
      {bapStatus&&<Alert className="studio-bap-reference-status" type={bapStatus==='pinned'?'info':'warning'}
        showIcon message={bapMessages[bapStatus]}/>}
      <Form.Item className="draft-editor-field" label="Nội dung video" name="idea"
        rules={[{required:true,whitespace:true,message:'Nhập ý tưởng hoặc kịch bản video.'},
          {validator:(_,value)=>Number.isInteger(limit)&&Array.from(value??'').length<=limit?Promise.resolve():
            Promise.reject(new Error(Number.isInteger(limit)?'Nội dung vượt giới hạn '+limit.toLocaleString('vi-VN')+' ký tự.':'Chưa đọc được giới hạn nội dung.'))}]}
        extra={<span className="draft-editor-count">
          {characterCount.toLocaleString('vi-VN')} / {limit?.toLocaleString('vi-VN')??'—'} ký tự
        </span>}>
        <Input.TextArea ref={scriptRef} autoSize={{minRows:5,maxRows:20}} spellCheck={false}
          placeholder="Mô tả ý tưởng hoặc nhập kịch bản bạn muốn AI thực hiện..."/>
      </Form.Item>
      {hub.error&&<Alert type="warning" showIcon message="Chưa đọc được giới hạn sản xuất" action={<Button onClick={hub.reload}>Thử lại</Button>}/>}
      {saveFailed&&<Alert type="warning" showIcon message="Trình duyệt không lưu được nội dung để khôi phục khi tải lại."/>}
      <Space className="studio-composer-options" wrap align="start" size="middle">
        <Form.Item name="casting" label="Nhân vật">
          <Select aria-label="Nhân vật" style={{width:240}} options={[
            {value:'auto',label:'AI tự chọn nhân vật'},
            {value:'manual',label:'Chọn từ thư viện'},
            {value:'none',label:'Không dùng nhân vật đã đăng ký'},
          ]}/>
        </Form.Item>
        <Form.Item name="durationMode" label="Thời lượng" rules={[{required:true}]}>
          <Select aria-label="Thời lượng" style={{width:180}} options={[{value:'auto',label:'AI tự xác định'},{value:'manual',label:'Nhập thủ công'}]}/>
        </Form.Item>
        {manual&&<Form.Item name="targetSeconds" label="Số giây mong muốn"
          rules={[{required:true,type:'integer',...targetBounds}]}>
          <NumberField min={targetBounds?.min} max={targetBounds?.max} precision={0} suffix="giây"/>
        </Form.Item>}
        {moving?<Form.Item label="Tỷ lệ khung hình" extra="Studio tạo chuyển động ngang. Khi xuất 9:16, có thể chọn vùng cắt từng cảnh hoặc giữ trọn khung có viền."><span>16:9 · Ngang</span></Form.Item>:
          <Form.Item name="ratio" label="Tỷ lệ khung hình">
            <Select aria-label="Tỷ lệ khung hình" style={{width:160}} options={['9:16','16:9'].map(value=>({value,label:value}))}/>
          </Form.Item>}
      </Space>
      {casting==='manual'&&<Form.Item name="characterIds" label="Nhân vật từ thư viện"
        rules={[{validator:(_,ids)=>Array.isArray(ids)&&ids.length>=1&&ids.length<=2&&ids.every(id=>activeCharacters.some(item=>item.id===id))
          ?Promise.resolve():Promise.reject(new Error('Chọn 1–2 nhân vật đang hoạt động.'))}]}>
        <Select aria-label="Nhân vật từ thư viện" mode="multiple" maxCount={2} loading={characters.loading} placeholder="Chọn tối đa hai nhân vật"
          options={activeCharacters.map(item=>({value:item.id,label:item.name}))}
          notFoundContent={characters.error?'Không đọc được thư viện':'Chưa có nhân vật'}/>
      </Form.Item>}
      {(availableAssets.length>0||pinnedSelection)&&<Form.Item name="subjectIds" label="Đạo cụ và bối cảnh"
        extra="Chọn tối đa bốn hồ sơ. Studio giữ mô tả khi lập cảnh, không gửi ảnh và không tính vào hai chỗ nhân vật."
        rules={[{validator:(_,ids)=>Array.isArray(ids)&&ids.length<=4&&ids.every(id=>availableAssets.some(item=>item.id===id))
          ?Promise.resolve():Promise.reject(new Error('Chọn đạo cụ / bối cảnh đang hoạt động hoặc bỏ mục đã lưu trữ.'))}]}>
        <Select aria-label="Đạo cụ và bối cảnh" mode="multiple" maxCount={4} loading={characters.loading}
          placeholder="Ví dụ: điện thoại xanh, phòng khách" options={availableAssets.map(item=>({
            value:item.id,label:item.name+' · '+(item.kind==='prop'?'Đạo cụ':'Bối cảnh')}))}/>
      </Form.Item>}
      {chosenActors.length>1&&eligibleActors.length>0&&<Form.Item label="Nhân vật dùng ảnh tham chiếu">
        <Select aria-label="Nhân vật dùng ảnh tham chiếu" virtual={false} allowClear value={referenceActor??undefined}
          placeholder="Không bắt buộc · chọn một nhân vật"
          onChange={id=>{setReferenceActor(id);setUseReference(false);setReferenceMode('standard');}}
          options={eligibleActors.map(actor=>({value:actor.id,label:actor.name}))}/>
      </Form.Item>}
      {referenceReady&&<Form.Item>
        <Checkbox checked={referenceEnabled} onChange={e=>setUseReference(e.target.checked)}>Dùng ảnh tham chiếu nhân vật (thử nghiệm)</Checkbox>
        {referenceEnabled&&<Select aria-label="Cách dùng ảnh tham chiếu" value={mode} options={modes}
          style={{display:'block',marginTop:8,maxWidth:320}} onChange={setReferenceMode}/>}
        <p className="env-muted">Bộ ảnh v{referencePack.revision} của {selected.name} được khóa khi lập storyboard. Chỉ gửi ảnh đã chọn tới model tạo ảnh sau khi duyệt sản xuất, cho các shot có nhân vật này.</p>
      </Form.Item>}
      {casting==='manual'&&characters.error&&<Alert type="warning" showIcon message="Không đọc được thư viện nhân vật"
        action={<Button onClick={characters.reload}>Thử lại</Button>}/>}
      {moving&&<Form.Item name="reviewImages" valuePropName="checked"
        extra="Nếu tuyến dùng ảnh nguồn, Studio sẽ dừng sau khi tạo ảnh để bạn kiểm tra trước khi sinh chuyển động.">
        <Checkbox>Duyệt ảnh trước khi tạo chuyển động</Checkbox>
      </Form.Item>}
      <details className="draft-resource-details">
        <summary>Tùy chọn nâng cao</summary>
        <Space wrap align="start">
          <Form.Item name="mode" label="Kiểu video" rules={[{required:true}]}>
            <Select aria-label="Kiểu video" style={{width:220}} options={Object.entries(videoModes).map(([value,label])=>({value,label}))}/>
          </Form.Item>
          {moving&&<Form.Item name="routeStrategy" label="Điều phối sản xuất">
            <Select aria-label="Điều phối sản xuất" virtual={false} style={{width:260,maxWidth:'100%'}} options={[{value:'assigned',label:'Theo model đã phân công'},{value:'auto',label:'AI tự chọn model phù hợp'}]}/>
          </Form.Item>}
        </Space>
        <p className="env-muted">Model, quyền cloud và giới hạn lượt gọi được quản lý tại AI điều phối. Studio tự tính số giây cloud theo storyboard.</p>
      </details>
      {moving&&ready===false&&<p className="env-muted">Bạn vẫn có thể lập storyboard. Kiểm tra model và quyền sản xuất trước khi duyệt.</p>}
      <Space wrap style={{marginTop:12}}>
        <Button className="draft-submit" type="primary" htmlType="submit"
          aria-label="Tạo storyboard" aria-busy={submitting} loading={submitting}
          disabled={blocked||waiting>0||!Number.isInteger(limit)||characterCount>limit||(manual&&!targetBounds)}>Tạo storyboard</Button>
        <span className="env-muted">AI lập kế hoạch; chỉ sinh media sau khi bạn duyệt storyboard.</span>
      </Space>
    </Form>
    </Card>
  );
}
