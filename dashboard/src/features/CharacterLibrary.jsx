import './CharacterLibrary.css';
import { useEffect, useState } from 'react';
import { Alert, Button, Card, Col, Collapse, Empty, Form, Image, Input, Modal, Popconfirm, Row, Select, Space, Tag, Typography } from 'antd';
import { useResource, ResourceStatus } from '../use_resource.jsx';

const { Text, Paragraph } = Typography;
const ROLES = [
  ['primary','Chính diện / chân dung','Khuôn mặt và dấu hiệu nhận diện rõ'],
  ['full_body','Toàn thân','Tỷ lệ cơ thể, dáng đứng tự nhiên'],
  ['alternate','Góc 3/4','Thấy rõ mặt và chiều sâu'],
  ['left','Bên trái','Thấy đặc điểm phía trái'],
  ['right','Bên phải','Thấy đặc điểm phía phải'],
  ['rear','Phía sau','Lưng, đuôi, hoa văn'],
  ['sheet','Bản thiết kế tổng hợp','Ảnh đa góc do Owner duyệt; có thể tạo bằng AI'],
];
const FIELDS = [
  ['name','Tên nhân vật',100],['species','Loài / kiểu nhân vật',80],
  ['appearance','Đặc điểm nhận diện cố định',2000],['personality','Tính cách / vai trò',2000],
  ['voice','Giọng nói / phong cách kể chuyện',300],['model_ref','Model / LoRA tham chiếu (nếu có)',200],
  ['reference_notes','Nguồn ảnh, ghi chú bản thiết kế',2000],
];
const KINDS = {unspecified:'Chưa phân loại',human:'Người',animal:'Động vật',prop:'Đạo cụ / đồ vật',location:'Bối cảnh'};
const KIND_OPTIONS = Object.entries(KINDS).map(([value,label])=>({value,label}));
const ASSET_VIEWS = {
  prop: [['primary','Ảnh chính của đạo cụ','Hình dáng, màu và chi tiết nhận diện'],
    ['full_body','Toàn bộ đạo cụ','Tỷ lệ và hình dáng đầy đủ']],
  location: [['primary','Góc chính của bối cảnh','Không gian, bố cục và điểm mốc'],
    ['full_body','Toàn cảnh','Vị trí các vật thể và hướng nhìn']],
};
const MAX_FILE = 1024*1024;
const MAX_SOURCE = 20*1024*1024;
const readURL = file => new Promise((resolve,reject)=>{
  const reader=new FileReader();
  reader.onload=()=>resolve(String(reader.result));
  reader.onerror=()=>reject(new Error('Không đọc được ảnh.'));
  reader.readAsDataURL(file);
});
const decodeImage = src => new Promise((resolve,reject)=>{
  const image=new window.Image();
  image.onload=()=>resolve(image);
  image.onerror=()=>reject(new Error('Ảnh không hợp lệ.'));
  image.src=src;
});
async function normalizeImage(file){
  if(!['image/png','image/jpeg'].includes(file.type)||file.size>MAX_SOURCE)
    throw new Error('Chọn PNG/JPEG tối đa 20 MiB.');
  const src=await readURL(file);
  const image=await decodeImage(src);
  if(file.size<=MAX_FILE&&image.width*image.height<=12000000)return src;
  const canvas=document.createElement('canvas');
  const scale=Math.min(1,2048/Math.max(image.width,image.height));
  canvas.width=Math.max(1,Math.round(image.width*scale));
  canvas.height=Math.max(1,Math.round(image.height*scale));
  const ctx=canvas.getContext('2d');
  if(!ctx)throw new Error('Không thể chuẩn hóa ảnh.');
  ctx.fillStyle='#ffffff';ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(image,0,0,canvas.width,canvas.height);
  for(const quality of [0.9,0.8,0.65,0.5]){
    const result=canvas.toDataURL('image/jpeg',quality);
    if(result.split(',')[1].length<=4*Math.floor(MAX_FILE/3))return result;
  }
  throw new Error('Ảnh vẫn quá lớn sau khi chuẩn hóa. Hãy chọn ảnh khác.');
}
function field([key,label,max]){
  return <Form.Item key={key} name={key} label={label} rules={key==='name'?[{required:true,whitespace:true,message:'Nhập tên nhân vật'}]:[]}>
    {max>300?<Input.TextArea rows={3} maxLength={max} showCount/>:<Input maxLength={max}/>}
  </Form.Item>;
}

export function CharacterLibrary({mutate,onNavigate,setPending}) {
  const registry=useResource('/api/characters');
  const [editing,setEditing]=useState(null);
  const [archived,setArchived]=useState(false);
  const [filter,setFilter]=useState('all');
  const [busy,setBusy]=useState(false);
  const all=registry.data?.characters||[];
  const active=all.filter(item=>!item.archived);
  const names=new Map(all.map(item=>[item.id,item.name]));
  const items=all.filter(item=>Boolean(item.archived)===archived&&(filter==='all'||(item.kind||'unspecified')===filter));
  async function archive(item){
    setBusy(true);
    try{
      const result=await mutate('/api/characters/archive',{ack:'SET_CHARACTER_ARCHIVED',character_id:item.id,
        expected_version:item.version,archived:!item.archived});
      if(result)await registry.reload();
    }finally{setBusy(false);}
  }
  return <Space direction="vertical" size="large" style={{width:'100%'}}>
    <Alert type="info" showIcon message="Thư viện nhân vật và tài sản phim"
      description="Lưu diện mạo, ảnh tham chiếu và quan hệ giữa người, động vật, đạo cụ, bối cảnh. Mô tả hỗ trợ storyboard; ảnh chỉ được dùng khi bật tùy chọn và chọn model hỗ trợ."/>
    <Card className="character-collection" title={(archived?'Hồ sơ lưu trữ':'Hồ sơ phim')+' · '+items.length} extra={<Space wrap>
      <Select aria-label="Lọc loại hồ sơ" style={{width:155}} value={filter} onChange={setFilter}
        options={[{value:'all',label:'Tất cả loại'},...KIND_OPTIONS]}/>
      <Button onClick={()=>setArchived(!archived)}>{archived?'Về thư viện':'Đã lưu trữ ('+(all.length-active.length)+')'}</Button>
      <Button onClick={registry.reload} loading={registry.loading}>Làm mới</Button>
      <Button type="primary" onClick={()=>setEditing({})}>Tạo nhân vật</Button>
    </Space>}>
      <ResourceStatus resource={registry} label="danh sách nhân vật"/>
      {!items.length&&!registry.loading&&!registry.error&&<Empty description={archived?'Không có hồ sơ lưu trữ phù hợp':'Không có hồ sơ phù hợp'}/>}
      <Row gutter={[16,16]}>{items.map(item=>{
        const pack=item.reference_pack;
        return <Col key={item.id} xs={24} sm={12} lg={8} xl={6}><Card size="small" style={{height:'100%'}}
          cover={pack?.preview_url?<Image alt={'Ảnh nhận diện '+item.name} src={pack.preview_url} height={180}
            style={{objectFit:'contain',background:'rgba(128,128,128,.08)'}}/>:
            <div style={{height:180,display:'grid',placeItems:'center',background:'rgba(128,128,128,.08)'}}><Text type="secondary">Chưa có ảnh</Text></div>}>
          <Space direction="vertical" style={{width:'100%'}}>
            <Text strong>{item.name}</Text>
            <Space wrap><Tag color="blue">{KINDS[item.kind]||KINDS.unspecified}</Tag>
              {item.species&&<Text type="secondary">{item.species}</Text>}</Space>
            <Paragraph ellipsis={{rows:2}} style={{margin:0,minHeight:42}}>{item.appearance||'Chưa có mô tả nhận diện'}</Paragraph>
            <Space wrap><Tag>{pack?pack.roles.length+'/'+ROLES.length+' ảnh · v'+pack.revision:'Chưa có bộ ảnh'}</Tag>
              {pack?.roles.includes('sheet')&&<Tag color="success">Có bản thiết kế</Tag>}</Space>
            {item.relationships?.length>0&&<div aria-label="Quan hệ trong phim">
              {item.relationships.slice(0,2).map(relation=><Paragraph key={relation.target_id}
                ellipsis={{rows:1,tooltip:true}} style={{margin:0}}>
                {names.get(relation.target_id)||'Hồ sơ khác'}: {relation.label}
              </Paragraph>)}
              {item.relationships.length>2&&<Text type="secondary">+{item.relationships.length-2} quan hệ</Text>}
            </div>}
            <Space wrap>
              {!item.archived&&<Button onClick={()=>setEditing(item)}>Xem / Sửa</Button>}
              <Popconfirm title={item.archived?'Khôi phục nhân vật?':'Lưu trữ nhân vật?'}
                description={item.archived?'Nhân vật sẽ trở lại danh sách casting.':'Ẩn khỏi casting mới, giữ ảnh và dữ liệu cũ.'}
                onConfirm={()=>archive(item)} okText="Xác nhận" cancelText="Hủy">
                <Button loading={busy}>{item.archived?'Khôi phục':'Lưu trữ'}</Button>
              </Popconfirm>
            </Space>
          </Space>
        </Card></Col>;
      })}</Row>
    </Card>
    <Button onClick={()=>onNavigate('media-studio')}>Mở Studio video</Button>
    {editing&&(editing.id?<ExistingEditor key={editing.id} character={editing} subjects={all} mutate={mutate} setPending={setPending}
      onClose={()=>setEditing(null)} onSaved={async()=>{setEditing(null);await registry.reload();}}/>:
      <CharacterEditor character={editing} subjects={all} mutate={mutate} setPending={setPending} onClose={()=>setEditing(null)}
        onSaved={async()=>{setEditing(null);await registry.reload();}}/>)}
  </Space>;
}

function ExistingEditor(props){
  const resource=useResource('/api/characters/'+props.character.id+'/references');
  if(!resource.data||resource.loading||resource.error)return <Modal open title="Đọc hồ sơ nhân vật"
    footer={null} onCancel={props.onClose}><ResourceStatus resource={resource} label="bộ ảnh nhận diện"/></Modal>;
  return <CharacterEditor {...props} resource={resource.data}/>;
}
function CharacterEditor({character,subjects,resource,mutate,setPending,onClose,onSaved}){
  const [form]=Form.useForm();
  const initial={...Object.fromEntries(FIELDS.map(([key])=>[key,character[key]||''])),
    kind:character.kind||'unspecified',relationships:character.relationships||[]};
  const kind=Form.useWatch('kind',form)??initial.kind;
  const assetViews=[...(ASSET_VIEWS[kind]||ROLES.slice(0,2)),...ROLES.slice(2)];
  const relationOptions=subjects.filter(item=>item.id!==character.id)
    .map(item=>({value:item.id,label:item.name+(item.archived?' (lưu trữ)':'')}));
  const [files,setFiles]=useState({});
  const [removed,setRemoved]=useState([]);
  const [profileDirty,setProfileDirty]=useState(false);
  const [discard,setDiscard]=useState(false);
  const [processing,setProcessing]=useState(false);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState(null);
  const [sheetPrompt,setSheetPrompt]=useState('');
  const [analyzing,setAnalyzing]=useState(false);
  const [suggestion,setSuggestion]=useState(null);
  const latest=resource?.packs?.[0];
  const previous=Object.fromEntries((latest?.images||[]).map(item=>[item.role,item]));
  const existing=role=>!removed.includes(role)&&previous[role];
  const has=role=>Boolean(files[role]||existing(role));
  const changed=Object.keys(files).length>0||removed.length>0;
  const busy=processing||saving||analyzing;
  const dirty=changed||profileDirty;
  useEffect(()=>{setPending(busy?'busy':dirty?'dirty':null);},[busy,dirty,setPending]);
  useEffect(()=>()=>setPending(null),[setPending]);
  function profileChanged(){
    const values=form.getFieldsValue(true);
    const relations=values.relationships??[];
    return values.kind!==initial.kind||FIELDS.some(([key])=>values[key]!==initial[key])||
      relations.length!==initial.relationships.length||relations.some((row,index)=>
        row?.target_id!==initial.relationships[index]?.target_id||row?.label!==initial.relationships[index]?.label);
  }
  function trackProfile(){
    setProfileDirty(profileChanged());
    setDiscard(false);
  }
  function requestClose(){
    if(busy)return;
    // Check the current fields even if Escape arrives before a render commits the dirty flag.
    if(changed||profileChanged())setDiscard(true);
    else onClose();
  }
  async function choose(role,file){
    if(!file)return;
    setProcessing(true);setError(null);
    if(role==='primary')setSuggestion(null);
    try{
      const src=await normalizeImage(file);
      setFiles(old=>({...old,[role]:src}));
      setRemoved(old=>old.filter(value=>value!==role));
    }catch(e){setError(e.message||'Không nhập được ảnh.');}
    finally{setProcessing(false);}
  }
  function remove(role){
    if(role==='primary')setSuggestion(null);
    setFiles(old=>Object.fromEntries(Object.entries(old).filter(([key])=>key!==role)));
    if(previous[role])setRemoved(old=>[...new Set([...old,role])]);
  }
  async function save(values){
    if(busy)return;
    if(changed&&!has('primary')){setError('Cần ảnh chính để lưu bộ nhận diện.');return;}
    setSaving(true);setError(null);
    try{
      const data={ack:'SAVE_CHARACTER',character:{...values,relationships:values.relationships||[]}};
      if(character.id)Object.assign(data.character,{id:character.id,expected_version:character.version});
      if(changed)data.pack={expected_revision:resource?.latest_revision||0,
        images:Object.entries(files).map(([role,src])=>({role,data_base64:src.split(',')[1]})),
        keep_roles:ROLES.map(([role])=>role).filter(role=>!files[role]&&existing(role))};
      const result=await mutate('/api/characters/save',data);
      if(result?.character)await onSaved();
      else setError('Chưa lưu được hồ sơ. Hãy kiểm tra thông báo hoặc tải lại hồ sơ nếu đã bị thay đổi.');
    }finally{setSaving(false);}
  }
  async function analyze(){
    if(busy||!has('primary'))return;
    setAnalyzing(true);setError(null);setSuggestion(null);
    try{
      const reference=files.primary?{data_base64:files.primary.split(',')[1]}:
        {character_id:character.id,revision:latest.revision};
      const result=await mutate('/api/characters/analyze',{ack:'ANALYZE_CHARACTER_PRIMARY',reference,allow_cloud:true});
      if(result?.appearance)setSuggestion(result);
      else setError('Không nhận được mô tả AI. Kiểm tra phân công Vision và quyền gọi model.');
    }finally{setAnalyzing(false);}
  }
  function buildPrompt(){
    const values=form.getFieldsValue(true);
    setSheetPrompt('Create a clean character turnaround reference sheet for ONE subject: '+(values.name||'[name]')+
      '. Species/type: '+(values.species||'[type]')+'. Fixed identity: '+(values.appearance||'[describe identity]')+
      '. Use the attached real reference photos as the source of truth. Show front, three-quarter, left profile, right profile and rear full-body views, same scale, neutral pose, plain background, neutral lighting. Preserve face, proportions, markings, colors and distinctive features exactly. Do not add accessories or invent unseen markings. Keep each view separate and clearly labeled. The result is a design reference, not a scene. Also provide separate single-view images if supported. Owner must verify against the original photos.');
  }
  const imageSlots=roles=>(
        <Row gutter={[12,12]}>{roles.map(([role,label,hint])=>{
          const src=files[role]||existing(role)?.preview_url;
          return <Col key={role} xs={24} sm={roles.length===1?24:12}><Card size="small" style={{height:"100%"}}>
            <Space direction="vertical" style={{width:'100%'}}>
              <Text strong>{label}</Text>
              {src?<Image alt={label} src={src} width="100%" height={100} style={{objectFit:'contain'}}/>:null}
              <Text type="secondary" style={{fontSize:12}}>{hint}</Text>
              <label className='character-image-picker'>{src?'Đổi ảnh':'Chọn ảnh'}<input aria-label={'Nhập ảnh '+label} type="file" accept="image/png,image/jpeg" disabled={busy}
                style={{width:'100%'}} onChange={event=>{const file=event.target.files?.[0];event.target.value='';void choose(role,file);}}/></label>
              {src&&<Button size="small" disabled={busy} onClick={()=>remove(role)}>Bỏ ảnh</Button>}
            </Space>
          </Card></Col>;
        })}</Row>
  );
  return <Modal open centered width={720} className="character-editor-dialog" title={character.id?'Chỉnh sửa nhân vật':'Tạo nhân vật'} footer={discard?
      <Space direction="vertical" align="end">
        <Typography.Text role="alert">Bạn có thay đổi chưa lưu.</Typography.Text>
        <Space wrap>
          <Button onClick={()=>setDiscard(false)}>Tiếp tục chỉnh</Button>
          <Button danger onClick={onClose}>Bỏ thay đổi</Button>
        </Space>
      </Space>:
      <Space><Button disabled={busy} onClick={requestClose}>Hủy</Button><Button type="primary" form="character-editor" htmlType="submit" loading={saving} disabled={processing||analyzing}>Lưu nhân vật</Button></Space>}
    onCancel={requestClose} closable={!busy} keyboard={!busy} mask={{closable:false}}>
    <Form id="character-editor" scrollToFirstError form={form} layout="vertical" onFinish={save}
      onValuesChange={trackProfile} initialValues={initial}>
      <Space direction="vertical" size="middle" style={{width:'100%'}}>
        <Row gutter={12}>
          <Col xs={24} sm={8}>{field(FIELDS[0])}</Col>
          <Col xs={24} sm={8}><Form.Item name="kind" label="Loại hồ sơ">
            <Select aria-label="Loại hồ sơ" options={KIND_OPTIONS}/></Form.Item></Col>
          <Col xs={24} sm={8}>{field(FIELDS[1])}</Col>
        </Row>
        <Collapse items={[{key:'relationships',label:'Quan hệ trong phim',forceRender:true,children:
          <Form.List name="relationships">{(fields,{add,remove})=><Space direction="vertical" style={{width:'100%'}}>
            <Text type="secondary">Ví dụ: Mèo thường giấu điện thoại của người trong nhà. Tạo hồ sơ liên quan trước khi chọn.</Text>
            {fields.map(({key,name})=><Row key={key} gutter={[8,0]} align="bottom">
              <Col xs={24} sm={9}><Form.Item name={[name,'target_id']} label="Hồ sơ liên quan" rules={[{required:true}]}>
                <Select aria-label="Hồ sơ liên quan" showSearch optionFilterProp="label" options={relationOptions}/>
              </Form.Item></Col>
              <Col xs={20} sm={12}><Form.Item name={[name,'label']} label="Mô tả quan hệ" rules={[{required:true,whitespace:true}]}>
                <Input maxLength={160} placeholder="Ví dụ: chủ sở hữu, bạn cùng nhà"/>
              </Form.Item></Col>
              <Col xs={4} sm={3}><Form.Item><Button onClick={()=>remove(name)} aria-label="Xóa quan hệ">×</Button></Form.Item></Col>
            </Row>)}
            <Button disabled={busy||fields.length>=8||!relationOptions.length} onClick={()=>add()}>Thêm quan hệ</Button>
          </Space>}</Form.List>}]}/>
        {imageSlots(assetViews.slice(0,1))}
        <Text type="secondary">Chọn ảnh PNG hoặc JPEG tối đa 20 MiB. Ảnh lớn sẽ được giảm xuống tối đa 1 MiB.</Text>
        <Collapse items={[{key:'angles',label:'Ảnh tham chiếu bổ sung ('+ROLES.slice(1).filter(([role])=>has(role)).length+'/'+(ROLES.length-1)+')',children:imageSlots(assetViews.slice(1))}]}/>
        <Popconfirm title="Phân tích ảnh chính bằng AI?"
          description="Dùng model Vision đã phân công. Nếu là cloud, ảnh sẽ được gửi ra ngoài và có thể phát sinh phí."
          onConfirm={analyze} okText="Đồng ý gọi AI" cancelText="Hủy">
          <Button loading={analyzing} disabled={busy||!has('primary')}>AI phân tích ngoại hình</Button>
        </Popconfirm>
        {suggestion&&<Alert type="info" showIcon message="Mô tả AI đề xuất · chưa lưu"
          description={<Space direction="vertical">
            <Text>{suggestion.appearance}</Text>
            {suggestion.uncertainties&&<Text type="secondary">{suggestion.uncertainties}</Text>}
            <Button onClick={()=>{form.setFieldValue('appearance',suggestion.appearance);trackProfile();}}>Dùng mô tả này</Button>
          </Space>}/>}

        {FIELDS.slice(2,4).map(field)}
        <Collapse items={[{key:'sheet',label:'Chuẩn bị bản thiết kế bằng AI (tùy chọn)',children:<Space direction="vertical" style={{width:'100%'}}>
          <Paragraph>Đính kèm ảnh gốc vào công cụ tạo ảnh hỗ trợ tham chiếu. Dùng prompt dưới đây, kiểm tra kết quả rồi nhập sheet và từng góc vào hồ sơ. AgentForge không tự gọi API.</Paragraph>
          <Button onClick={buildPrompt}>Tạo prompt bản thiết kế</Button>
          {sheetPrompt&&<Input.TextArea value={sheetPrompt} readOnly autoSize={{minRows:4,maxRows:12}}/>}
        </Space>},{key:'advanced',label:'Thiết lập nâng cao',forceRender:true,children:<>{FIELDS.slice(4).map(field)}</>},
        ...(resource?.packs?.length?[{key:'history',label:'Lịch sử bộ ảnh ('+resource.packs.length+')',children:<Space direction="vertical">
          {resource.packs.map(pack=><details key={pack.revision}><summary>Phiên bản {pack.revision} · hồ sơ v{pack.character_version}</summary>
            <Space wrap>{pack.images.map(item=><Image key={item.role} width={80} src={item.preview_url}
              alt={ROLES.find(([role])=>role===item.role)?.[1]||item.role}/>)}</Space></details>)}
        </Space>}]:[])]}/>
        {error&&<Alert type="error" showIcon message={error}/>}
        
      </Space>
    </Form>
  </Modal>;
}
