import {AppTooltip} from '../components/AppTooltip.jsx';
import {useEffect,useId,useRef,useState} from 'react';
import {Alert,App as AntApp,Button,Card,Checkbox,Collapse,Empty,Form,Input,Modal,Select,Space,Tabs,Tag} from 'antd';
import {StudioBriefForm} from './StudioBriefForm.jsx';
import {StudioStage} from './StudioStage.jsx';
import {CaretRightFilled,CloseOutlined,DeleteOutlined,FileTextOutlined,PlayCircleOutlined,ReloadOutlined} from '@ant-design/icons';
import {useResource,ResourceStatus} from '../use_resource.jsx';
import {api,requestError} from '../api.js';
import {formatMemory,formatVram} from '../environment_format.js';
import {StudioPreview} from './StudioPreview.jsx';
import {draftAssetUrls,draftAssetRevision} from './studioDraftAssets.js';
import {StudioMotionCheck} from './StudioMotionCheck.jsx';
import {StudioAudioCheck} from './StudioAudioCheck.jsx';
import {StudioPortrait} from './StudioPortrait.jsx';
import {StudioStillUpload} from './StudioStillUpload.jsx';
import {closeStudioEditor} from './studioDiscard.js';
import {referenceRoleLabels} from './studioReferences.js';
import {StoryboardReview} from './StoryboardReview.jsx';
import {ProductionProgress} from './ProductionProgress.jsx';
import {ScriptContent} from './ScriptContent.jsx';
import {draftTitle} from './scriptPresentation.js';
import {storyboardShotLimits,videoModes} from './studioDuration.js';
import './studio-draft-progress.css';
import './studio-shot-editor.css';

const API='/api/film/drafts';
function draftError(failure) {
  if(failure.code==='draft_storage_unavailable')return failure.message;
  if(failure.code==='draft_not_found')return 'Bản nháp này không còn tồn tại. Bạn có thể tạo bản nháp mới.';
  if(failure.status===404)return 'Backend đang chạy chưa hỗ trợ bản nháp. Hãy khởi động lại AgentForge bằng phiên bản mới rồi thử lại.';
  return requestError(failure);
}
const labels={QUEUED:'Đã tiếp nhận',PLANNING:'Đang lập kế hoạch',STORYBOARD:'Đang viết storyboard',
  STORYBOARD_REVIEW:'Storyboard chờ duyệt',IMAGE_REVIEW:'Ảnh nguồn chờ duyệt',NEEDS_RECONCILIATION:'Cần đối soát',INTERRUPTED:'Đã gián đoạn',
  IMAGES:'Đang tạo ảnh từng cảnh',MOTION:'Đang tạo chuyển động',RENDER:'Đang dựng MP4',VERIFY:'Đang xác minh MP4',
  REVIEW:'Bản dựng · chờ duyệt nội dung',RUNNING:'Đang sản xuất',
  FAILED:'Cần xử lý',APPROVED:'Đã duyệt',REJECTED:'Đã từ chối',
  WAITING_RESOURCES:'Chờ tài nguyên',WAITING_CLOUD_RESOURCES:'Chờ tài nguyên Cloud',CANCELLED:'Đã hủy'};
const warnings={RAM_LOW:'RAM khả dụng không đủ',COMMIT_LOW:'Hạn mức bộ nhớ cam kết không đủ',
  VRAM_LOW:'VRAM khả dụng không đủ',GPU_BUSY:'Một tác vụ local đang sử dụng GPU',
  RAM_UNAVAILABLE:'Không đo được RAM khả dụng',COMMIT_UNAVAILABLE:'Không đo được dư địa commit Windows',
  VRAM_UNAVAILABLE:'Không đo được VRAM khả dụng',
  COMFYUI_QUEUE_BUSY:'ComfyUI còn tác vụ đang chạy hoặc đang chờ.',
  COMFYUI_QUEUE_UNAVAILABLE:'Chưa xác minh được hàng đợi ComfyUI.',
  CLOUD_MOTION_RECONCILIATION_REQUIRED:'Có yêu cầu cloud chưa đối soát. Kiểm tra job nhà cung cấp trước khi tiếp tục.',
  MOTION_RECONCILIATION_REQUIRED:'Cần đối soát tác vụ chuyển động trước khi nhận GPU.',
  GPU_RESOURCE_FAILURE:'ComfyUI báo lỗi bộ nhớ. Kiểm tra tài nguyên trước khi tiếp tục từ checkpoint.',
  OLLAMA_RESOURCE_OR_SERVER_ERROR:'Ollama trả lỗi máy chủ. Kiểm tra tài nguyên và log trước khi tiếp tục.',
  COMFYUI_LAUNCHER_REQUIRED:'ComfyUI đang tắt và chưa có launcher. Vào Cài đặt → Môi trường & Tài nguyên → Cấu hình launcher, chọn hồ sơ FLUX và thư mục ComfyUI Portable, rồi tiếp tục từ checkpoint.',
  COMFYUI_ENDPOINT_MISMATCH:'Cổng của hồ sơ FLUX khác với launcher đã lưu. Kiểm tra endpoint trong Model Hub, sau đó lưu lại launcher trong Môi trường & Tài nguyên và tiếp tục từ checkpoint.',
  COMFYUI_UNAVAILABLE:'ComfyUI không phản hồi. Kiểm tra trạng thái và launcher tại Cài đặt → Môi trường & Tài nguyên, rồi tiếp tục từ checkpoint.',
  'ComfyUI scene result: COMFYUI_STOPPED':'ComfyUI đã dừng giữa cảnh. Chọn Tiếp tục từ checkpoint để khởi động lại và xử lý cảnh còn thiếu.'};
function usage(total,available,format) {
  if(!Number.isFinite(total)||!Number.isFinite(available)||available<0||available>total)return 'Chưa đo được';
  return format(total-available)+' / '+format(available);
}

const historyStates=new Set(['APPROVED','REJECTED','CANCELLED']);
const statusColors={RUNNING:'processing',QUEUED:'blue',STORYBOARD_REVIEW:'orange',IMAGE_REVIEW:'orange',REVIEW:'orange',FAILED:'error',
  WAITING_RESOURCES:'warning',WAITING_CLOUD_RESOURCES:'warning',APPROVED:'success'};
const draftDate=new Intl.DateTimeFormat('vi-VN',{dateStyle:'short',timeStyle:'short'});

const draftTimestamp=job=>Number.isFinite(Date.parse(job.updated_at))?job.updated_at:job.created_at;
const draftTime=job=>Date.parse(draftTimestamp(job))||0;

function DraftLabel({job}){
  const title=draftTitle(job);
  const stamp=draftTimestamp(job);
  const date=stamp&&new Date(stamp);
  const status=job.status==='RUNNING'&&!job.worker_active?'Đã gián đoạn':
    labels[job.status==='RUNNING'?job.stage:job.status]??job.status;
  return <div className="draft-row-label">
    <div className="draft-row-heading">
      <AppTooltip title={title}><strong>{title}</strong></AppTooltip>
      <Tag color={job.status==='RUNNING'&&!job.worker_active?'warning':statusColors[job.status]}>{status}</Tag>
    </div>
    <div className="draft-row-meta env-muted">
      {date&&Number.isFinite(date.getTime())&&<time dateTime={stamp}>
        {stamp!==job.created_at?'Cập nhật ':'Tạo '}{draftDate.format(date)}
      </time>}
      {job.brief.seconds&&<span>{job.brief.seconds} giây</span>}
      {job.brief.ratio&&<span>{job.brief.ratio}</span>}
      <span>{videoModes[job.brief.mode==='motion'?'motion':'still']}</span>
      {job.duration_plan?.content_scene_count&&<span>{job.duration_plan.content_scene_count} cảnh · {job.brief.scene_count} shot</span>}
      {job.board&&<span>{job.board.scenes.filter(scene=>job.brief.mode==='motion'?scene.motion_sha:scene.asset).length}/{job.board.scenes.length} {job.brief.mode==='motion'?'clip':'ảnh'}</span>}
    </div>
    {job.status==='FAILED'&&<div className="draft-row-error">
      {labels[job.stage]??'Tạo video'} · {warnings[job.error]??job.error??'Mở để xem chi tiết'}
    </div>}
  </div>;
}

export function StudioDrafts({mutate,onCharacters}) {
  const {modal}=AntApp.useApp();
  const {data,reload,setData,...resource}=useResource(API);
  const {data:capacity,reload:refreshCapacity}=useResource(API+'/resources');
  const hub=useResource('/api/model-hub');

  const busy=useRef(false);
  const request=useRef(null);
  const filmsRef=useRef(null);
  const scriptRef=useRef(null);
  const [pendingPath,setPendingPath]=useState(null);
  const pending=pendingPath!==null;
  const creating=pendingPath==='/start';
  const starting=creating||Boolean(pendingPath?.endsWith('/resume'));
  const [scenePreview,setScenePreview]=useState(null);
  const [takeCompare,setTakeCompare]=useState(null);
  const [error,setError]=useState(null);
  const [editor,setEditor]=useState(null);
  const [stillUpload,setStillUpload]=useState(null);
  const [editorChanges,setEditorChanges]=useState({});
  const [editorConflict,setEditorConflict]=useState(false);
  const editorFormId=useId();
  const editorErrorRef=useRef(null);
  useEffect(()=>{
    if(!editor||!error||pending)return;
    editorErrorRef.current?.scrollIntoView({block:'nearest',behavior:'instant'});
    editorErrorRef.current?.focus({preventScroll:true});
  },[editor,error,pending]);
  function closeShotEditor(){
    closeStudioEditor(modal,{dirty:editorDirty,busy:busy.current,onClose:()=>setEditor(null)});
  }
  function editShot(next){
    setError(null);
    setEditorChanges({});
    setEditorConflict(false);
    setEditor(next);
  }
  const [missing,setMissing]=useState([]);
  const [filter,setFilter]=useState('work');
  const [openedPreview,setOpenedPreview]=useState(null);
  const [selectedByFilter,setSelectedByFilter]=useState({});
  const selectedId=selectedByFilter[filter]??null;
  function selectDraft(id,scope=filter){
    setSelectedByFilter(current=>({...current,[scope]:id}));
  }
  function clearDraftSelection(id){
    setSelectedByFilter(current=>Object.fromEntries(Object.entries(current)
      .map(([scope,selection])=>[scope,selection===id?'':selection])));
  }
  const [storyboardSelection,setStoryboardSelection]=useState(null);
  const storyboardId=storyboardSelection?.id;
  const [sourceId,setSourceId]=useState(null);
  const [reconcile,setReconcile]=useState(null);
  async function inspectCloudJobs(job){
    setError(null);
    try{
      const result=await api(API+'/'+job.id+'/cloud-jobs');
      setReconcile({job,jobs:result.jobs||[]});
    }catch(failure){setError(draftError(failure));}
  }
  const drafts=Array.isArray(data?.drafts)?data.drafts.filter(job=>!missing.includes(job.id)):[];
  const visibleDrafts=drafts.filter(job=>historyStates.has(job.status)===(filter==='history'))
    .sort((a,b)=>draftTime(b)-draftTime(a));
  const preview=openedPreview&&drafts.find(job=>job.id===openedPreview.id&&job.video_sha&&
    draftAssetRevision(job)===draftAssetRevision(openedPreview));
  const previewAssets=preview?draftAssetUrls(preview):null;
  const previewReview=preview?{sha256:preview.video_sha,
    ...(preview.receipt_sha?{receipt_sha:preview.receipt_sha}:{})}:null;
  const audioTrack=preview?.draft_output_audio?.video_sha===preview?.video_sha
    ?preview?.draft_output_audio?.track_present:undefined;
  const listError=resource.error?draftError(resource.error):
    data&&!Array.isArray(data.drafts)?'API bản nháp trả dữ liệu không hợp lệ.':null;
  const active=drafts.find(job=>['RUNNING','WAITING_CLOUD_RESOURCES'].includes(job.status)&&job.worker_active);
  const firstVisibleId=visibleDrafts[0]?.id;
  const featured=selectedId===null?visibleDrafts[0]:visibleDrafts.find(job=>job.id===selectedId);
  // Follow the initial default once, not a different draft on every checkpoint poll.
  // An empty string is an explicit close, including when the selected draft leaves this filter.
  const featuredId=featured?.id;
  useEffect(()=>{
    if(listError||resource.loading||!data)return;
    const next=selectedId===null?firstVisibleId:selectedId&&!featuredId?'':undefined;
    if(next!==undefined)setSelectedByFilter(current=>(current[filter]??null)===selectedId
      ?{...current,[filter]:next}:current);
  },[data,featuredId,filter,firstVisibleId,listError,resource.loading,selectedId]);
  const reviewing=drafts.find(job=>job.id===storyboardId&&job.board);
  const sourceDraft=drafts.find(job=>job.id===sourceId);
  const retiredEdit=reviewing?.board?.scenes?.some(scene=>Object.hasOwn(scene,'edit_window'));
  const canEdit=!retiredEdit&&reviewing?.storyboard_version&&['STORYBOARD_REVIEW','IMAGE_REVIEW','FAILED','REVIEW'].includes(reviewing.status);
  const canChangeLayout=canEdit&&reviewing.editor_constraints?.layout_editable===true;
  const sceneCount=reviewing?.board.scenes.length;
  const [minScenes,maxScenes]=storyboardShotLimits(reviewing);
  const running=!listError&&Boolean(active);
  const repairSound=preview?.status==='REVIEW'&&preview.storyboard_version&&preview.board?.scenes.length>0&&
    !pending&&!running&&!preview.board.scenes.some(scene=>Object.hasOwn(scene,'edit_window'))
    ?()=>{setOpenedPreview(null);openStoryboard(preview,0,'source');}:undefined;
  const queued=drafts.filter(job=>job.status==='QUEUED').length;
  const waiting=drafts.filter(job=>['WAITING_RESOURCES','WAITING_CLOUD_RESOURCES'].includes(job.status)).length;
  useEffect(()=>{
    if(!running&&!waiting&&!queued)return;
    const timer=setInterval(refreshCapacity,15000);
    return ()=>clearInterval(timer);
  },[running,waiting,queued,refreshCapacity]);
  useEffect(()=>{
    if((!running&&(!queued||waiting))||resource.loading||listError)return;
    const timer=setTimeout(reload,2500);
    return ()=>clearTimeout(timer);
  },[reload,running,queued,waiting,resource.loading,listError]);

  async function run(path,body,done) {
    if(busy.current)return;
    busy.current=true;
    setPendingPath(path);
    setError(null);
    try {
      const result=await mutate(API+path,body,{inlineError:true});
      if(result?.id) {
        const remaining=drafts.filter(job=>job.id!==result.id);
        setData({drafts:result.deleted?remaining:[
          {...result,worker_active:result.worker_active??result.status==='RUNNING'},...remaining]});
      }
      done?.(result);
      await reload();
    } catch(failure) {
      setError(draftError(failure));
      if(failure.code==='storyboard_revision_conflict'&&
          /\/storyboard-(?:rewrite|add|edit)$/.test(path))setEditorConflict(true);
      if(failure.code==='draft_not_found'&&path!=='/start') {
        setMissing(ids=>[...ids,path.split('/')[1]]);
        // Keep open input readable so deleted drafts do not also discard the user's text.
        setStoryboardSelection(null);
        setStillUpload(null);
        clearDraftSelection(path.split('/')[1]);
      }
      if(path==='/start'&&failure.status>=400&&failure.status<500)request.current=null;
      if(failure.code==='draft_not_found'||!failure.status||
          ((path.includes('/storyboard-')||/\/images-(?:approve|replace)$/.test(path)||
            (path.endsWith('/resume')&&body.resume_motion_job))&&[400,409].includes(failure.status)))await reload();
    } finally {
      busy.current=false;
      setPendingPath(null);
    }
  }

  function draftAction(job) {
    const canDelete=['CANCELLED','FAILED','STORYBOARD_REVIEW','IMAGE_REVIEW'].includes(job.status)&&
      !job.video_sha&&!job.storyboard_history?.some(entry=>entry.video_sha);
    const canCancel=['QUEUED','RUNNING','WAITING_RESOURCES','WAITING_CLOUD_RESOURCES','IMAGE_REVIEW'].includes(job.status)||
      (job.status==='INTERRUPTED'&&job.stage!=='MOTION');
    if(!canCancel&&!canDelete)return null;
    const label=canDelete?'Xóa bản nháp':'Hủy tác vụ';
    return <AppTooltip title={label}><Button size="small" type="text" danger disabled={pending}
      className={canDelete?'draft-icon-action draft-danger-action draft-delete-action':'draft-icon-action draft-danger-action'}
      aria-label={label} icon={canDelete?<DeleteOutlined/>:<CloseOutlined/>}
      onKeyDown={event=>event.stopPropagation()} onClick={event=>{
        event.stopPropagation();
        modal.confirm({
          title:label+'?',
          content:canDelete?'Bản nháp và các tệp riêng của nó sẽ bị xóa vĩnh viễn.':
            'Yêu cầu dừng tác vụ. Khi đã hủy, bạn có thể xóa bản nháp.',
          okText:label,cancelText:'Giữ lại',okButtonProps:{danger:true},
          onOk:()=>run('/'+job.id+(canDelete?'/delete':'/cancel'),{},result=>{
            if(result?.deleted)clearDraftSelection(job.id);
          }),
        });
      }}/></AppTooltip>;
  }

  function openStoryboard(job,index=job.status==='FAILED'?job.failed_scene-1:job.image_review_shots?.[0]??0,view='scenes'){
    const scene=job.board?.scenes?.[index];
    setError(null);
    setStoryboardSelection({id:job.id,shot:scene?.shot_id??(scene?index:0),view});
  }

  function draftViews(job) {
    const views=[
      {key:'storyboard',available:job.board,label:job.status==='IMAGE_REVIEW'?'Xem ảnh nguồn':'Xem storyboard',icon:<FileTextOutlined/>,open:()=>{
        openStoryboard(job);
      }},
      {key:'video',available:job.video_sha,label:'Xem video',icon:<PlayCircleOutlined/>,open:()=>setOpenedPreview(job)},
    ].filter(view=>view.available);
    return <>
      {views.map(view=><AppTooltip key={view.key} title={view.label}>
        <Button size="small" type="text" icon={view.icon} aria-label={view.label}
          className={view.key==='video'?'draft-icon-action draft-preview-action draft-video-action':
            'draft-icon-action draft-preview-action'}
          onKeyDown={event=>event.stopPropagation()} onClick={event=>{
            event.stopPropagation();
            selectDraft(job.id);
            view.open();
          }}/>
      </AppTooltip>)}
      {draftAction(job)}
    </>;
  }

  function submit(values,onAccepted) {
    if(busy.current)return;
    const motion=values.mode==='motion';
    const payload={idea:values.idea,mode:values.mode,duration_mode:values.durationMode,
      seconds:values.durationMode==='manual'?values.targetSeconds:null,scene_count:null,
      ratio:motion?'16:9':values.ratio};
    if(motion){
      payload.route_strategy=values.routeStrategy??'assigned';
      if(values.reviewImages)payload.review_images=true;
    }
    if(values.casting==='manual')payload.character_ids=values.characterIds;
    else if(values.casting==='none')payload.character_ids=[];
    if(values.subjectIds?.length)payload.subject_ids=values.subjectIds;
    if(values.characterReferenceRevision!==undefined){
      payload.character_reference_revision=values.characterReferenceRevision;
      if(values.characterIds.length>1)payload.character_reference_id=values.characterReferenceId;
      if(values.characterReferenceMode!=='standard')payload.character_reference_mode=values.characterReferenceMode;
    }
    const brief=JSON.stringify(payload);
    if(request.current?.brief!==brief)request.current={brief,id:crypto.randomUUID().replaceAll('-','')};
    return run('/start',{...payload,id:request.current.id},result=>{
      if(!result?.id)return;
      request.current=null;
      onAccepted();
      setFilter('work');
      selectDraft(result.id,'work');
      requestAnimationFrame(()=>filmsRef.current?.scrollIntoView({
        block:'start',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',
      }));
    });
  }

  function storyboard(job,action,fields={}){
    return run('/'+job.id+'/storyboard-'+action,{sha256:job.storyboard_sha,...fields});
  }

  const editorMissing=editor&&missing.includes(editor.job.id);
  const editorCannotSave=Boolean(editorMissing||editorConflict);
  const recoverableFields={description:'Nội dung cảnh',image_prompt:'Prompt ảnh',motion_prompt:'Prompt chuyển động',
    scene_notes:'Ghi chú hình ảnh',caption:'Phụ đề',action_check:'Dấu hiệu kiểm cảnh',
    feedback:'Yêu cầu viết lại',reference_override:'Góc ảnh tham chiếu',character_ids:'Nhân vật trong khung hình'};
  const editorDirty=Object.keys(editorChanges).length>0;
  const recoveryText=Object.entries(recoverableFields).filter(([key])=>Object.hasOwn(editorChanges,key))
    .map(([key,label])=>label+':\n'+(key==='character_ids'
      ?editorChanges[key].map(id=>editor?.job.cast?.[id]?.name??id).join(', ')||'[không có nhân vật]'
      :editorChanges[key]||'[đã xóa]')).join('\n\n');
  const editorCanEditCast=editor&&!editor.adding&&!editor.rewrite&&
    editor.job.status==='STORYBOARD_REVIEW'&&Boolean(editor.job.character_reference);
  const initialEditorValues=editor?{
    ...editor.scene,description:editor.scene.shot_description??editor.scene.description,
    ...(editor.adding?{motion_prompt:videoModes.still}:{}),
    ...(editor.scene.reference_image?{reference_override:editor.scene.reference_override??'auto'}:{}),
  }:null;

  return <>
    <div className="studio-workbench">
    <div className="studio-workbench-main">
      <StudioStage job={featured??visibleDrafts[0]} labels={labels}
        onWrite={()=>scriptRef.current?.focus()}
        onFailure={job=>{selectDraft(job.id);filmsRef.current?.scrollIntoView({block:'nearest'});}}
        onStoryboard={openStoryboard} onVideo={setOpenedPreview}/>
      <StudioBriefForm hub={hub} blocked={pending} submitting={creating} waiting={waiting}
        onCharacters={onCharacters} onSubmit={submit} scriptRef={scriptRef}/>
    </div>
    <Card ref={filmsRef} className="env-panel studio-drafts-list notice-flow-card" title="Video của bạn"
      extra={!listError&&<Button icon={<ReloadOutlined/>} onClick={()=>{reload();refreshCapacity();}}
        loading={resource.loading}>Làm mới</Button>}>
    <details className="draft-resource-details env-muted">
      <summary>Tài nguyên{queued>0&&' · '+queued+' trong hàng đợi'}{waiting>0&&' · '+waiting+' đang chờ'}</summary>
      <Space wrap>
        <span>RAM dùng / khả dụng: {usage(capacity?.ram_total,capacity?.ram_available,formatMemory)}</span>
        <span>VRAM dùng / khả dụng: {usage(capacity?.vram_total_mib,capacity?.vram_free_mib,formatVram)}</span>
      </Space>
    </details>
    {error&&!reviewing&&!editor&&<Alert showIcon type="error" message={error}/>}
    {listError?<Alert showIcon type="error" message="Không đọc được bản nháp"
      description={listError} action={<Button onClick={reload}>Thử lại bản nháp</Button>}/>:
      <ResourceStatus resource={{...resource,loading:resource.loading&&!data&&!starting,data,reload}}
        label="bản nháp"/>}
    {data&&!listError&&<Tabs className="draft-filters" activeKey={filter} onChange={setFilter}
      items={[{key:'work',label:'Đang xử lý & chờ duyệt'},{key:'history',label:'Đã kết thúc'}]}/>}
    {!starting&&!resource.loading&&!listError&&data&&visibleDrafts.length===0&&
      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={filter==='history'?'Chưa có bản nháp đã kết thúc':'Chưa có bản nháp'}/>}
    {!listError&&starting&&!featured&&<ProductionProgress starting labels={labels} warnings={warnings}/>}
    {visibleDrafts.length>0&&<Collapse className="draft-list" accordion destroyOnHidden
      activeKey={featured?.id??[]} onChange={key=>selectDraft((Array.isArray(key)?key[0]:key)??'')}
      items={visibleDrafts.map(job=>({key:job.id,
        label:<DraftLabel job={job}/>,
        extra:<div className="draft-row-actions">
          {['QUEUED','WAITING_RESOURCES','WAITING_CLOUD_RESOURCES','INTERRUPTED','NEEDS_RECONCILIATION','FAILED'].includes(job.status)&&
            <AppTooltip title="Tiếp tục từ checkpoint"><Button size="small" type="text" className="draft-icon-action"
              disabled={pending||running||job.local_motion_recovery?.action==='BLOCKED'} icon={<CaretRightFilled/>}
              loading={pendingPath==='/'+job.id+'/resume'}
              aria-busy={pendingPath==='/'+job.id+'/resume'} aria-label="Tiếp tục từ checkpoint"
              onKeyDown={event=>event.stopPropagation()}
              onClick={event=>{
                event.stopPropagation();
                selectDraft(job.id);
                const shot=job.board?.scenes?.[job.failed_scene-1];
                const recovery=job.local_motion_recovery;
                if(recovery?.action==='RESUME_EXISTING'){
                  run('/'+job.id+'/resume',{resume_motion_job:recovery.motion_job});
                  return;
                }
                const retryJob=recovery?(recovery.action==='RETRY_NEW'&&recovery.motion_job):
                  job.stage==='MOTION'&&['FAILED','WAITING_RESOURCES'].includes(job.status)
                  &&!shot?.motion_sha&&shot?.motion_job;
                if(retryJob){
                  modal.confirm({
                    title:'Thử lại shot chuyển động bị lỗi?',
                    content:(job.retry_extra_seconds?'Duyệt thêm '+job.retry_extra_seconds+' giây video cloud. ':'')+'Studio sẽ thử lại shot đã được xác nhận thất bại hoặc bị từ chối, không gửi lại job chưa rõ kết quả. Ảnh và clip đã xác minh được dùng lại.',
                    okText:'Thử lại và tiếp tục',
                    cancelText:'Để sau',
                    onOk:()=>run('/'+job.id+'/resume',{retry_motion_job:retryJob,retry_extra_seconds:job.retry_extra_seconds??0}),
                  });
                }else{
                  run('/'+job.id+'/resume',{});
                }
              }}/></AppTooltip>}
          {draftViews(job)}
        </div>,
        children:<>
          <ProductionProgress job={job} labels={labels} warnings={warnings}
            onInspect={index=>openStoryboard(job,index)}
            onPreview={(index,sha)=>setScenePreview({id:job.id,index,sha})}/>
          {job.local_motion_recovery?.action==='BLOCKED'&&<Alert type="warning" showIcon
            message="Chưa xác nhận được checkpoint chuyển động cục bộ"
            description="Kiểm tra tác vụ cũ trong ComfyUI và tải lại bản nháp; Studio không gửi yêu cầu mới thay cho checkpoint này."/>}
          {job.status==='WAITING_CLOUD_RESOURCES'&&job.cloud_wait&&<Alert type="info" showIcon
            message={`Cloud đang đầy · lần thử lại ${job.cloud_wait.attempt}/${job.cloud_wait.max_retries}`}
            description={`Dự kiến gửi lại lúc ${new Date(job.cloud_wait.retry_at*1000).toLocaleTimeString('vi-VN')}. Giữ nguyên ảnh và clip đã tạo.`}/> }
          {job.status==='NEEDS_RECONCILIATION'&&job.stage==='IMAGES'&&
            <Alert type="warning" showIcon message="Cần đối soát ảnh với nhà cung cấp" description={<>
              {job.board?.scenes?.map((s,i)=>s.job_id&&!s.asset?<div key={s.job_id}>Cảnh {i+1} · Mã nội bộ {s.job_id}</div>:null)}
              <p>Kiểm tra lịch sử tạo ảnh và phí bên nhà cung cấp. Studio giữ nguyên lượt đã gửi.</p>
              <Button disabled={pending||running} onClick={()=>modal.confirm({title:'Dừng bản nháp và giữ lịch sử? Tác vụ từ xa có thể vẫn chạy.',onOk:()=>run('/'+job.id+'/cancel',{})})}>Dừng bản nháp</Button>
            </>}/>}
          {job.status==='NEEDS_RECONCILIATION'&&job.stage!=='IMAGES'&&['cloud','hybrid'].includes(job.production_plan?.method)&&
            <Button disabled={pending||running} onClick={()=>inspectCloudJobs(job)}>Đối soát job cloud</Button>}
          {!job.board&&<Button type="default" aria-label="Xem nội dung video" icon={<FileTextOutlined/>}
            onClick={()=>setSourceId(job.id)}>
            Xem nội dung video
          </Button>}

        </>,
      }))}/>}
    </Card>
    </div>
    {reviewing&&<StoryboardReview key={reviewing.id+':'+storyboardSelection.shot} initialShot={storyboardSelection.shot} initialView={storyboardSelection.view} job={reviewing} modelRoutes={hub.data?.routes} busy={pending||running} error={editor||stillUpload?null:error}
      onClose={()=>setStoryboardSelection(null)}
      onApprove={({missingAudio,unresolved,fitSha})=>{
        const approve=()=>run('/'+reviewing.id+'/storyboard-approve',{
          sha256:reviewing.storyboard_sha,...(fitSha?{fit_sha:fitSha}:{}),
        },()=>setStoryboardSelection(null));
        if(!missingAudio&&!unresolved)return approve();
        return modal.confirm({
          title:missingAudio?'Sản xuất khi chưa có track âm thanh?':'Sản xuất khi còn cue âm thanh chưa xử lý?',
          content:missingAudio?'Clip có thể xuất im lặng. Nếu kịch bản cần tiếng, quay lại kiểm tra kế hoạch âm thanh trước khi chạy.':
            'Một số tiếng động trong kịch bản chưa có nguồn. Chỉ tiếp tục nếu chấp nhận thiếu các cue này.',
          okText:'Vẫn sản xuất',cancelText:'Quay lại',onOk:approve,
        });
      }}
      onReplaceImage={reviewing.status==='IMAGE_REVIEW'?index=>{
        setError(null);
        setStillUpload({id:reviewing.id,index,sha:reviewing.image_review_sha});
      }:null}
      onStillIdentityReview={reviewing.status==='IMAGE_REVIEW'?index=>modal.confirm({
        title:'AI đối chiếu ảnh nguồn cảnh '+(index+1)+'?',
        content:'AI kiểm tra ảnh nguồn với ảnh nhận diện đã khóa cho cảnh này. Nếu model vision được phân công là cloud, hai loại ảnh này và mô tả cảnh sẽ được gửi đến model đó, có thể tính phí. Kết quả chỉ là gợi ý, không tự duyệt hoặc tạo video.',
        okText:'Đối chiếu bằng AI',cancelText:'Hủy',
        onOk:()=>run('/'+reviewing.id+'/still-identity-review',{index,sha256:reviewing.image_review_sha,allow_cloud:true}),
      }):null}
      onApproveImages={reviewing.status==='IMAGE_REVIEW'?()=>modal.confirm({
        title:'Duyệt bộ ảnh nguồn này?',
        content:(Object.values(reviewing.still_identity_reviews??{}).some(report=>report.image_review_sha===reviewing.image_review_sha&&report.verdict==='FAIL')?
          'AI đã báo sai khác ở ảnh nguồn. Nếu vẫn chọn duyệt, bạn chấp nhận các ảnh hiện tại. ':'')+
          'Chỉ tiếp tục nếu đã kiểm tra đúng nhân vật, đạo cụ và bối cảnh của các cảnh dùng ảnh nguồn. Bước tiếp theo có thể gọi model video theo ngân sách đã duyệt.',
        okText:'Duyệt và tạo chuyển động',cancelText:'Kiểm tra lại',
        onOk:()=>run('/'+reviewing.id+'/images-approve',{sha256:reviewing.image_review_sha},()=>setStoryboardSelection(null)),
      }):null}
      onEdit={canEdit?(index,scene)=>editShot({job:reviewing,index,scene}):null}
      onRewrite={canEdit?(index,scene)=>editShot({job:reviewing,index,scene,rewrite:true}):null}
      onRegenerate={canEdit&&((reviewing.status==='REVIEW'&&reviewing.video_sha)||reviewing.status==='IMAGE_REVIEW')?(index,scope)=>modal.confirm({
        title:'Tạo lại cảnh '+(index+1)+'?',
        content:reviewing.status==='IMAGE_REVIEW'?'Giữ các ảnh khác. Bạn sẽ duyệt storyboard và kiểm tra ảnh mới trước khi tạo chuyển động.':scope==='motion'?'Giữ ảnh; làm lại chuyển động cảnh này và các cảnh tiếp nối phụ thuộc nếu có. Cần duyệt storyboard mới trước khi chạy.':
          'Tạo lại ảnh, chuyển động và các cảnh tiếp nối phụ thuộc nếu có. Giữ cảnh độc lập và phiên bản cũ. Cần duyệt storyboard mới trước khi chạy.',
        okText:'Tạo phiên bản mới',cancelText:'Để sau',
        onOk:()=>storyboard(reviewing,'regenerate',{index,scope}),
      }):null}
      onBlocking={canEdit?(shot_ids,cells,done)=>
        run('/'+reviewing.id+'/storyboard-blocking',{sha256:reviewing.storyboard_sha,shot_ids,cells},done):null}
      onContinuity={canEdit&&reviewing.brief.mode==='motion'?()=>modal.confirm({
        title:'AI lập lại liên tục chuyển động?',content:'AI sẽ chọn kiểu nối từng cảnh. Các cảnh thay đổi và cảnh phụ thuộc cần tạo lại; giữ phiên bản cũ. Model cloud có thể tính phí theo ngân sách production.',
        okText:'Lập kế hoạch',cancelText:'Hủy',onOk:()=>storyboard(reviewing,'continuity'),
      }):null}
      onAudioDirect={canEdit?(engine,voice_name,voices,generate_audio)=>modal.confirm({
        title:'AI lập kế hoạch âm thanh?',content:'Model storyboard lập các cue. Nếu chọn speech cloud, khi sản xuất lời thoại sẽ gửi đến endpoint đã gán và tính vào ngân sách production. Nhạc/hiệu ứng ưu tiên WAV local; nếu bật sinh cloud, prompt âm thanh sẽ được gửi đến model đã gán và có thể tính phí.',
        okText:'Lập kế hoạch',cancelText:'Hủy',onOk:()=>storyboard(reviewing,'audio-direct',{engine,voice_name,voices,generate_audio}),
      }):null}
      onLocalEffect={canEdit?(index,asset,start_frame)=>storyboard(reviewing,'audio-local',{index,asset,start_frame}):null}
      onAudio={canEdit?(engine,voice_name)=>storyboard(reviewing,'audio',{engine,voice_name}):null}
      onMove={canChangeLayout?(index,target)=>storyboard(reviewing,'move',{index,target}):null}
      onRemove={canChangeLayout&&sceneCount>minScenes?index=>storyboard(reviewing,'remove',{index}):null}
      onAdd={canChangeLayout&&sceneCount<maxScenes?()=>editShot({job:reviewing,adding:true,index:sceneCount,scene:{}}):null}
      onDuration={canChangeLayout&&reviewing.editor_constraints?.duration_editable?seconds=>storyboard(reviewing,'duration',{seconds}):null}
      onVisualReviewBatch={reviewing.status==='REVIEW'&&reviewing.video_sha?()=>modal.confirm({
        title:'Đánh giá các cảnh chưa kiểm tra?',content:'Tối đa 8 lượt AI. Nếu dùng cloud, hệ thống gửi frame mẫu, mô tả cảnh và ảnh nguồn của cảnh nếu có (kể cả ảnh bạn chọn). Không gửi thêm ảnh nhận diện đã khóa. Các lượt này tính vào ngân sách.',
        okText:'Đánh giá',cancelText:'Hủy',onOk:()=>run('/'+reviewing.id+'/visual-review-batch',{sha256:reviewing.storyboard_sha,video_sha:reviewing.video_sha,max_reviews:8,allow_cloud:true}),
      }):null}
      onRestoreEdit={retiredEdit&&['STORYBOARD_REVIEW','FAILED','REVIEW','APPROVED','REJECTED','CANCELLED'].includes(reviewing.status)?()=>modal.confirm({
        title:'Khôi phục cách dựng mặc định?',content:'Bỏ phương án cắt/tăng tốc thử nghiệm. Giữ nguyên clip nguồn, timeline, lịch sử và ngân sách cloud. Duyệt phiên bản mới để dựng lại.',
        okText:'Khôi phục',cancelText:'Hủy',onOk:()=>storyboard(reviewing,'restore-edit'),
      }):null}
      onQualityRepair={!retiredEdit&&reviewing.status==='REVIEW'&&reviewing.video_sha?()=>modal.confirm({
        title:'AI đề xuất sửa các cảnh lỗi?',content:'Tối đa 2 cảnh mỗi production. Với cảnh chuyển động có ảnh do bạn chọn, AI chỉ sửa prompt chuyển động. Nếu ảnh sai, hãy thay ở bước duyệt ảnh nguồn. Cloud có thể tính phí; chỉ dựng sau khi bạn duyệt phiên bản mới.',
        okText:'Đề xuất sửa',cancelText:'Hủy',onOk:()=>storyboard(reviewing,'quality-repair',{video_sha:reviewing.video_sha,max_repairs:2,allow_cloud:true}),
      }):null}
      onVisualReview={reviewing.status==='REVIEW'&&reviewing.video_sha?index=>modal.confirm({
        title:'AI đánh giá cảnh '+(index+1)+'?',
        content:'Nếu dùng cloud, hệ thống gửi frame mẫu, mô tả cảnh và ảnh nguồn của cảnh nếu có (kể cả ảnh bạn chọn), có thể tính phí. Không gửi thêm ảnh nhận diện đã khóa. Kết quả chỉ là gợi ý.',
        okText:'Đánh giá bằng AI',cancelText:'Hủy',
        onOk:()=>run('/'+reviewing.id+'/visual-review',{index,sha256:reviewing.storyboard_sha,
          video_sha:reviewing.video_sha,allow_cloud:true}),
      }):null}
      onCompareTake={(index,sha,prior)=>setTakeCompare({id:reviewing.id,index,sha,prior})}
      onPreview={(index,sha)=>setScenePreview({id:reviewing.id,index,sha})}/>}
    {reconcile&&<Modal open className="notice-flow-dialog" title="Đối soát job cloud" footer={null} onCancel={()=>setReconcile(null)}>
      <Alert type="warning" showIcon message="Chỉ gắn ID của chính request đã gửi"
        description="Kiểm tra trên hệ thống nhà cung cấp. AgentForge chỉ xác minh ID và trạng thái bằng GET; không thể chứng minh ID đó thuộc request cũ nếu phản hồi POST bị mất. Không nhập ID của video khác."/>
      {error&&<Alert type="error" showIcon message={error}/>}
      {reconcile.jobs.length===0&&<Empty description="Không có ledger đang chờ đối soát cho production này"/>}
      {reconcile.jobs.map(row=><Card key={row.id} size="small" title={row.model+' · '+row.seconds+' giây'}>
        <p>Trạng thái: {row.state} · <code>{row.id}</code></p>
        {row.provider_id?<p>Provider ID: <code>{row.provider_id}</code>. Dùng Tiếp tục từ checkpoint.</p>:
          <Form layout="vertical" onFinish={values=>run('/'+reconcile.job.id+'/cloud-reconcile',{
            sha256:reconcile.job.approved_storyboard_sha,motion_job:row.id,request_sha:row.request_sha,
            provider_id:values.provider_id,owner_matched:true,
          },()=>setReconcile(null))}>
            <Form.Item name="provider_id" label="Provider job ID đã đối chiếu" rules={[{required:true,pattern:/^[A-Za-z0-9_-]{1,160}$/}]}>
              <Input maxLength={160}/>
            </Form.Item>
            <Form.Item name="owner_matched" rules={[{validator:(_,v)=>v?Promise.resolve():Promise.reject(new Error('Cần xác nhận đối chiếu'))}]}>
              <Select placeholder="Xác nhận đã đối chiếu" options={[{value:true,label:'Tôi đã xác nhận đây là request cũ'}]}/>
            </Form.Item>
            <Button htmlType="submit" disabled={pending} type="primary">Gắn lại ID (không tạo video mới)</Button>
          </Form>}
        {!row.provider_id&&<details className="notice-flow" style={{marginTop:12}}>
          <summary>Nhà cung cấp đã xác nhận request cũ bị từ chối</summary>
          <Alert type="warning" showIcon message="Chỉ dùng nếu có xác nhận cho đúng request gốc."
            description="Lỗi từ một lần test PowerShell khác không phải bằng chứng. Không dùng khi chỉ không tìm thấy video. AgentForge không xác minh được lời xác nhận này độc lập."/>
          <Form layout="vertical" onFinish={values=>run('/'+reconcile.job.id+'/cloud-rejected',{
            sha256:reconcile.job.approved_storyboard_sha,motion_job:row.id,request_sha:row.request_sha,
            provider_request_id:values.provider_request_id,owner_confirmed_rejected:true,
          },()=>setReconcile(null))}>
            <Form.Item name="provider_request_id" label="Mã request gốc được nhà cung cấp xác nhận từ chối"
              rules={[{required:true,pattern:/^[A-Za-z0-9_-]{8,160}$/}]}>
              <Input maxLength={160}/>
            </Form.Item>
            <Form.Item name="confirmed" rules={[{validator:(_,v)=>v===true?Promise.resolve():Promise.reject(new Error('Cần xác nhận bằng chứng'))}]}>
              <Select placeholder="Xác nhận bằng chứng" options={[{value:true,label:'Đúng request gốc, đã xác nhận không tạo job'}]}/>
            </Form.Item>
            <Button htmlType="submit" disabled={pending}>Ghi nhận từ chối (không tự tạo lại)</Button>
          </Form>
        </details>}
      </Card>)}
    </Modal>}
    {sourceDraft&&<Modal open centered width={760} rootClassName="script-reader" title="Nội dung video"
      onCancel={()=>setSourceId(null)} footer={<Button onClick={()=>setSourceId(null)}>Đóng</Button>}>
      <ScriptContent text={sourceDraft.brief.idea}/>
    </Modal>}
    {scenePreview&&<Modal open title={'Chuyển động cảnh '+(scenePreview.index+1)} footer={null}
      onCancel={()=>setScenePreview(null)}>
      <StudioPreview key={scenePreview.sha} initiallyOpen portraitPreview pacingPreview label="Xem clip chuyển động" filename="motion.mp4"
        url={API+'/'+scenePreview.id+'/motion-'+scenePreview.index+'-'+scenePreview.sha}/>
    </Modal>}
    {takeCompare&&<Modal open width={920} className="notice-flow-dialog studio-take-compare"
      title={'So sánh hai take · Shot '+(takeCompare.index+1)} footer={null}
      onCancel={()=>setTakeCompare(null)}>
      <p className="env-muted">Xem lần lượt ở tốc độ thường: nhận diện, động tác, đạo cụ và nhịp.
        Hai clip nguồn riêng, chưa ghép nhạc hoặc phụ đề của bản dựng. Chỉ đối chiếu, không tự thay clip hay ghi đè phiên bản.</p>
      <div className="studio-take-grid">
        <section aria-label="Take trước"><h3>Take trước · v{takeCompare.prior.version}</h3>
          <StudioPreview key={takeCompare.prior.sha} initiallyOpen label="Xem take trước" filename="motion-history.mp4"
            url={API+'/'+takeCompare.id+'/history-motion-'+takeCompare.prior.versionSha+'-'+takeCompare.prior.shotId+'-'+takeCompare.prior.sha}/>
        </section>
        <section aria-label="Take hiện tại"><h3>Take hiện tại</h3>
          <StudioPreview key={takeCompare.sha} initiallyOpen label="Xem take hiện tại" filename="motion.mp4"
            url={API+'/'+takeCompare.id+'/motion-'+takeCompare.index+'-'+takeCompare.sha}/>
        </section>
      </div>
    </Modal>}
    {openedPreview&&<Modal open className="notice-flow-dialog" title={draftTitle(openedPreview)} footer={null}
      onCancel={()=>setOpenedPreview(null)}>
      {preview?<><StudioPreview key={draftAssetRevision(preview)} url={previewAssets.video}
        filename="draft.mp4" label="Xem bản nháp MP4" initiallyOpen pacingPreview
        captionsUrl={previewAssets.captionPreview}
        joinReceipt={previewAssets.receipt&&preview.storyboard_version&&preview.board?.scenes?.length>1?
          {url:previewAssets.receipt,id:preview.id,version:preview.storyboard_version,videoSha:preview.video_sha,
            storyboardSha:preview.approved_storyboard_sha}:null}
        portraitPreview={preview.brief.ratio==='16:9'} reviewActions={preview.status==='REVIEW'?playable=><>
        <Button type="primary" disabled={pending||!playable} onClick={()=>modal.confirm({
          title:'Xác nhận đã xem bản dựng?',
          content:audioTrack===false?'MP4 không có track âm thanh. Chỉ duyệt nếu bạn chủ ý để clip im lặng và đã kiểm tra các cảnh, điểm cắt và đoạn kết.':
            'Chỉ duyệt khi đã xem hình, điểm cắt, đoạn kết và kiểm tra tiếng/phụ đề theo kịch bản. Kiểm tra kỹ thuật không đánh giá nội dung.',
          okText:'Xác nhận duyệt',cancelText:'Xem lại',
          onOk:()=>run('/'+preview.id+'/approve',previewReview,()=>setOpenedPreview(null)),
        })}>Duyệt bản nháp</Button>
        <Button danger disabled={pending||!playable}
          onClick={()=>run('/'+preview.id+'/reject',previewReview,()=>setOpenedPreview(null))}>Từ chối</Button>
      </>:null}/>
      {preview.receipt_sha&&<StudioMotionCheck key={preview.video_sha+':'+preview.receipt_sha}
        draft={preview} mutate={mutate}/>}
      <StudioAudioCheck key={preview.video_sha+':'+preview.receipt_sha} draft={preview} mutate={mutate}
        trackPresent={audioTrack} onRepair={repairSound}/>
      <StudioPortrait key={preview.video_sha+':'+preview.receipt_sha} draft={preview} mutate={mutate}
        onRepair={repairSound}/>
      {preview.receipt_sha&&<Space wrap>
        <Tag>Kỹ thuật đã xác minh</Tag>
        <Tag>{preview.status==='APPROVED'?'Chủ dự án đã duyệt':preview.status==='REJECTED'?'Đã từ chối':'Nội dung chưa được duyệt'}</Tag>
        <a href={previewAssets.receipt}>Tải biên nhận</a>
        {previewAssets.captions&&<a href={previewAssets.captions}>Tải phụ đề SRT riêng</a>}
      </Space>}</>:<Alert type="warning" showIcon message="Bản dựng đã thay đổi hoặc không còn khả dụng"
        description="Đóng cửa sổ này, làm mới danh sách rồi mở lại phiên bản cần xem. Video đang duyệt không tự đổi."/>}
    </Modal>}
    {stillUpload&&<StudioStillUpload index={stillUpload.index} error={error} busy={pending}
      onClose={()=>{setStillUpload(null);setError(null);}}
      onSave={encoded=>run('/'+stillUpload.id+'/images-replace',{
        sha256:stillUpload.sha,index:stillUpload.index,data_base64:encoded,
      },()=>setStillUpload(null))}/>}
    {editor&&<Modal open centered className="notice-flow-dialog studio-shot-editor" title={(editor.rewrite?'AI viết lại cảnh ':editor.adding?'Thêm cảnh ':'Sửa cảnh ')+(editor.index+1)}
      footer={<Space wrap>
        <Button disabled={pending} onClick={closeShotEditor}>Hủy</Button>
        <Button type="primary" htmlType="submit" form={editorFormId} loading={pending} disabled={editorCannotSave}>Lưu cảnh</Button>
      </Space>}
      mask={{closable:false}} closable={!pending} keyboard={!pending}
      onCancel={closeShotEditor}>
      {error&&<div ref={editorErrorRef} tabIndex={-1} className="studio-shot-editor-error">
        <Alert showIcon type="error" message={error}
        description={editorConflict
          ?'Bản trên máy chủ đã thay đổi. Lưu lại nội dung bên dưới rồi mở lại cảnh từ storyboard mới; hệ thống không ghi đè.'
          :editorMissing?'Bạn vẫn có thể lấy nội dung vừa nhập trước khi đóng.':undefined}
        action={editorCannotSave&&recoveryText?<Button size="small" download={'canh-'+(editor.index+1)+'-chua-luu.txt'}
          href={'data:text/plain;charset=utf-8,'+encodeURIComponent(recoveryText)}>Tải phần chưa lưu</Button>:null}/>
      </div>}
      {!editor.adding&&editor.job.status==='FAILED'&&<Alert type="info" showIcon
        message="Sửa riêng shot này"
        description="Chỉ sửa prompt chuyển động nếu ảnh nguồn đã phù hợp. Thay prompt ảnh hoặc ghi chú hình ảnh sẽ yêu cầu tạo lại ảnh. Clip độc lập đã xác minh được giữ; clip tiếp nối phụ thuộc có thể cần tạo lại. Cần duyệt phiên bản mới trước khi sản xuất."/>}
      <Form id={editorFormId} layout="vertical" initialValues={initialEditorValues}
        disabled={pending} scrollToFirstError={{focus:true}}
        onValuesChange={(_,values)=>setEditorChanges(Object.fromEntries(Object.entries(values).filter(([key,value])=>
          key==='character_ids'
            ?[...(value??[])].sort().join()!==[...(initialEditorValues[key]??[])].sort().join()
            :(value??'')!==(initialEditorValues[key]??''))))}
        onFinish={values=>{
          if(editorCannotSave)return;
          const payload={...values,index:editor.index,sha256:editor.job.storyboard_sha};
          if(editorCanEditCast&&!payload.character_ids.includes(editor.job.character_reference.character_id)){
            delete payload.reference_override;
          }
          if(payload.reference_override==='auto')payload.reference_override=null;
          return run('/'+editor.job.id+'/storyboard-'+(editor.rewrite?'rewrite':editor.adding?'add':'edit'),
            payload,()=>setEditor(null));
        }}>
        {editor.rewrite?<Form.Item label="Yêu cầu viết lại" name="feedback" rules={[{required:true,whitespace:true}]}>
          <Input.TextArea maxLength={350}/>
        </Form.Item>:<>
        <Form.Item name="description" label="Nội dung cảnh" rules={[{required:true,whitespace:true}]}>
          <Input.TextArea maxLength={350}/>
        </Form.Item>
        <Form.Item name="image_prompt" label="Prompt ảnh" rules={[{required:true,whitespace:true}]}>
          <Input.TextArea maxLength={600}/>
        </Form.Item>
        {editorCanEditCast&&<Form.Item name="character_ids" label="Nhân vật trong khung hình"
          extra="Chỉ chọn nhân vật máy quay thấy. Không chọn nhân vật chỉ được nhắc đến. Đổi dàn nhân vật sẽ cần duyệt lại.">
          <Checkbox.Group className="studio-shot-cast" aria-label="Nhân vật trong khung hình"
            options={Object.entries(editor.job.cast??{}).map(([value,subject])=>({value,label:subject.name}))}/>
        </Form.Item>}
        {!editor.adding&&editor.job.character_reference?.mode==='angle'&&editor.scene.reference_image&&
          <Form.Item name="reference_override" label="Ảnh tham chiếu cho shot">
            <select aria-label="Ảnh tham chiếu cho shot" className="storyboard-reference-select" disabled={pending}>
              <option value="auto">Tự chọn theo góc máy</option>
              {editor.job.character_reference.images.map(item=>
                <option key={item.role} value={item.role}>{referenceRoleLabels[item.role]}</option>)}
            </select>
          </Form.Item>}
        <Form.Item name="motion_prompt" label="Prompt chuyển động" rules={[{required:true,whitespace:true}]}
          hidden={editor.job.brief.mode!=='motion'}>
          <Input.TextArea maxLength={600}/>
        </Form.Item>
        <>
          <Form.Item name="scene_notes" label="Bối cảnh, trang phục, đạo cụ và góc máy"
            extra="Chỉ mô tả những gì máy quay thấy. Không nhập phụ đề, chữ chèn hay cắt sang đen vào prompt.">
            <Input.TextArea maxLength={240}/>
          </Form.Item>
          {!editor.adding&&<Form.Item name="action_check" label="Dấu hiệu kiểm cảnh"
            extra="Một điều người xem kiểm được trong clip. Không đổi prompt hay yêu cầu tạo lại ảnh/clip độc lập.">
            <Input.TextArea maxLength={180} placeholder="Ví dụ: Điện thoại chỉ bắt đầu trượt sau khi chân Bắp chạm vào."/>
          </Form.Item>}
          <Form.Item name="caption" label="Phụ đề của cảnh"
            extra="Xuất thành tệp SRT riêng, không vẽ chữ vào hình hay chèn sẵn vào MP4.">
            <Input maxLength={220}/>
          </Form.Item>
        </>
        </>}
      </Form>
    </Modal>}
  </>;
}
