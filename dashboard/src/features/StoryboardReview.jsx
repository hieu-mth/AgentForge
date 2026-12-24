import {useCallback,useEffect,useRef,useState} from 'react';
import {Alert,Button,Checkbox,Image,Input,Modal,Segmented,Select,Space,Tag} from 'antd';
import {api,requestError} from '../api.js';
import {useReadSequence} from '../use_resource.jsx';
import {NumberField} from '../components/NumberField.jsx';
import {ScriptContent} from './ScriptContent.jsx';
import {draftTitle} from './scriptPresentation.js';
import {StudioBlockingPreview,StudioBlockingEditor} from './StudioBlockingMap.jsx';
import {pinnedReviewRepresentative,referenceRoleLabels} from './studioReferences.js';
import {groupDraftScenes,shotModel,priorShotTake} from './studioScenes.js';
import {productionMethodLabels,cloudSecondsRemainingEstimate} from './studioDuration.js';
import './storyboard-review.css';

const sampleSourceLabels={
  OWNER_SUPPLIED_STILL:'Ảnh nguồn do bạn chọn và frame mẫu',
  GENERATED_STILL:'Ảnh nguồn do AI tạo và frame mẫu',
  PREVIOUS_DISPLAYED_FRAME:'Frame mẫu, gồm frame cuối shot trước',
  SAMPLED_ONLY:'Chỉ có frame mẫu',
};

function ShotImage({src,alt,width}){
  const [attempt,setAttempt]=useState(0);
  const [failed,setFailed]=useState(false);
  if(failed)return <div className="storyboard-frame-error" role="status">
    <span>{alt}: chưa tải được.</span>
    <Button size="small" onClick={()=>{setAttempt(n=>n+1);setFailed(false);}}>Tải lại ảnh</Button>
  </div>;
  const url=attempt?src+(src.includes('?')?'&':'?')+'retry='+attempt:src;
  return <Image loading="lazy" alt={alt} width={width} src={url} onError={()=>setFailed(true)}/>;
}

export function StoryboardReview({job,initialShot=null,initialView='scenes',modelRoutes,busy,error,onClose,onApprove,onApproveImages,onReplaceImage,onEdit,onRewrite,onAdd,onMove,onRemove,onPreview,onCompareTake,onDuration,onRegenerate,onStillIdentityReview,onVisualReview,onVisualReviewBatch,onQualityRepair,onRestoreEdit,onAudio,onLocalEffect,onContinuity,onAudioDirect,onBlocking}){
  const [shot,setShot]=useState(initialShot);
  const [seconds,setSeconds]=useState(null);
  const [view,setView]=useState(initialView);
  const audioKeyboardShortcut=useRef(false);
  const audioHeading=useCallback(heading=>{
    if(!heading||!audioKeyboardShortcut.current)return;
    audioKeyboardShortcut.current=false;
    heading.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
    heading.focus({preventScroll:true});
  },[]);
  const [blocking,setBlocking]=useState(null);
  const [localShot,setLocalShot]=useState(null);
  const [localAsset,setLocalAsset]=useState('');
  const [localStart,setLocalStart]=useState(0);
  const [engine,setEngine]=useState(job.audio_plan?.engine??'none');
  const [voice,setVoice]=useState(job.audio_plan?.voice_name??'');
  const [voices,setVoices]=useState(job.audio_plan?.voices??{});
  const [generateAudio,setGenerateAudio]=useState(Boolean(job.audio_plan?.generated_profiles));
  const [fitCheck,setFitCheck]=useState(null);
  const nextFitCheck=useReadSequence();

  const scenes=job.board.scenes;
  const nativeAudio=job.brief.mode==='motion'&&['hybrid','cloud'].includes(job.production_plan?.method)
    &&job.production_plan.native_audio===true;
  const directed=job.audio_plan?.format==='directed.v1';
  const plannedSound=directed?job.audio_plan.cues.length>0:Boolean(job.audio_plan)||nativeAudio;
  const soundIssues=directed?job.audio_plan.unresolved.length:0;
  const audioSummary=directed?(plannedSound?'Kế hoạch âm thanh · '+job.audio_plan.cues.length+' cue':'Kế hoạch âm thanh chưa có cue'):
    job.audio_plan?'Lời thoại từ phụ đề · '+job.audio_plan.engine:nativeAudio?'Dự kiến lấy tiếng từ model video':'Chưa có nguồn âm thanh';
  const routeAssigned=id=>modelRoutes?.some(route=>route.id===id&&['CONFIG_ONLY','LOCAL_RUNTIME'].includes(route.status));
  const index=Math.max(0,scenes.findIndex((s,i)=>(s.shot_id??i)===shot));
  const scene=scenes[index];
  const priorTake=onCompareTake?priorShotTake(job,scene):null;
  const selectedShot=scene?.shot_id??index;
  // Modal portals do not have to mount with the parent on the same commit.
  const scenePicker=useCallback(picker=>{
    if(!picker)return;
    function showSelection(){
      const button=picker.querySelector('button[aria-pressed="true"]');
      if(!button||!picker.clientHeight)return;
      const top=button.offsetTop;
      const bottom=top+button.offsetHeight;
      const current=picker.scrollTop;
      const height=picker.clientHeight;
      if(top<current||button.offsetHeight>height)picker.scrollTop=top;
      else if(bottom>current+height)picker.scrollTop=bottom-height;
    }
    showSelection();
    // A polling response for the same shot must not override an intentional scroll.
    // Re-align only when this picker is actually resized or its selected shot changes.
    let width=picker.clientWidth,height=picker.clientHeight;
    const observer=new ResizeObserver(()=>{
      if(width===picker.clientWidth&&height===picker.clientHeight)return;
      width=picker.clientWidth;
      height=picker.clientHeight;
      showSelection();
    });
    observer.observe(picker);
    return ()=>observer.disconnect();
  },[index,selectedShot]);
  const reference=job.character_reference;
  const shotReference=scene?.reference_image;
  const referenceName=job.cast?.[reference?.character_id]?.name??'nhân vật';
  const noReferenceShot=Boolean(reference&&!scenes.some(item=>item.character_ids?.includes(reference.character_id)));
  const shotUsesReference=Boolean(reference&&scene?.character_ids?.includes(reference.character_id)&&
    (reference.mode!=='angle'||shotReference));
  const failedShot=job.status==='FAILED'&&job.failed_scene===index+1;
  const chained=scene?.continuity_plan?.transition==='CONTINUE';
  const previous=index>0?scenes[index-1]:null;
  const reviewing=job.status==='STORYBOARD_REVIEW';
  const reviewingImages=job.status==='IMAGE_REVIEW';
  const directMotion=job.production_plan?.method==='cloud'||
    (job.production_plan?.input_modes?.length===1&&job.production_plan.input_modes[0]==='text-to-video');
  const needsImageReview=job.brief.review_images&&!directMotion;
  const imageReviewShots=job.image_review_shots??[];
  let dependencyEnd=index+1;
  while(scenes[dependencyEnd]?.continuity_plan?.transition==='CONTINUE')dependencyEnd++;
  const canReplaceImage=onReplaceImage&&imageReviewShots.includes(index)&&
    !scenes.slice(index,dependencyEnd).some(item=>item.motion_job||item.motion_sha);
  const retiredEdit=scenes.some(scene=>Object.hasOwn(scene,'edit_window'));
  const review=job.visual_reviews?.[scene?.shot_id];
  const visualReview=review?.video_sha===job.video_sha&&review?.storyboard_sha===job.storyboard_sha?review:null;
  const authoredScenes=job.duration_plan?.content_scene_count;
  const needsFit=reviewing&&job.deferred_media_binding===true&&!job.production_plan&&
    Boolean(job.planning_output&&authoredScenes)&&job.brief.mode==='motion';
  const activeFit=fitCheck?.sha===job.storyboard_sha?fitCheck:null;
  const referenceFit=activeFit?.result?.reference_check;
  const fitMatches=activeFit?.result?.status==='MATCH'&&activeFit.result.storyboard_sha===job.storyboard_sha&&
    (!reference||referenceFit?.status==='MATCH')&&/^[a-f0-9]{64}$/.test(activeFit.result.fit_sha??'');
  const checkMotionFit=useCallback(async()=>{
    const current=nextFitCheck();
    const sha=job.storyboard_sha;
    setFitCheck({sha,loading:true});
    try {
      const result=await api('/api/film/drafts/'+job.id+'/motion-fit');
      if(result.storyboard_sha!==sha)throw new Error('Storyboard đã thay đổi. Tải lại bản nháp trước khi kiểm tra.');
      if(current())setFitCheck({sha,result});
    } catch(failure) {
      if(current())setFitCheck({sha,error:requestError(failure)});
    }
  },[job.id,job.storyboard_sha,nextFitCheck]);
  useEffect(()=>{
    if(!needsFit)return;
    checkMotionFit();
    return ()=>{nextFitCheck();};
  },[needsFit,checkMotionFit,nextFitCheck]);

  const creativeScenes=job.duration_plan?.creative_plan?.scenes;
  const creativeCount=creativeScenes?.reduce((sum,entry)=>sum+entry.creative_shots.length,0);
  const groups=groupDraftScenes(job);
  const activeGroup=groups.find(group=>group.shots.some(shot=>shot.index===index));
  const countLabel=creativeCount?`${authoredScenes} cảnh · ${creativeCount} góc quay · ${scenes.length} segment`:
    authoredScenes?`${authoredScenes} cảnh · ${scenes.length} shot`:`${scenes.length} cảnh`;
  const canCompareStills=reviewingImages&&imageReviewShots.includes(index)&&scene?.asset&&!chained&&!directMotion;
  const representative=canCompareStills?pinnedReviewRepresentative(reference,scene):null;
  const displayedReference=representative??(reference?.mode==='angle'?shotReference:null);
  const hasShotReference=Boolean(reference&&displayedReference&&!chained&&!directMotion);
  const compareStills=canCompareStills&&shotUsesReference&&hasShotReference;
  const identityReports=reviewingImages?scenes.flatMap((item,i)=>{
    const report=job.still_identity_reviews?.[item.shot_id];
    return report&&imageReviewShots.includes(i)&&report.image_review_sha===job.image_review_sha&&report.asset_sha===item.asset?
      [{index:i,report}]:[];
  }):[];
  const badIdentity=identityReports.filter(({report})=>report.verdict==='FAIL');
  const staleSensitiveReport=compareStills?job.still_identity_reviews?.[scene.shot_id]:null;
  const stillReport=staleSensitiveReport?.image_review_sha===job.image_review_sha&&
    staleSensitiveReport?.asset_sha===scene?.asset?staleSensitiveReport:null;
  const referenceStill=hasShotReference&&<div className={compareStills?'storyboard-comparison-ref':'storyboard-context'}>
    <strong>{representative?'Ảnh trong bộ tham chiếu đã khóa':'Ảnh tham chiếu cho shot'} · {referenceRoleLabels[displayedReference.role]}</strong>
    <p className="env-muted">{representative?
      (representative.role==='primary'?'Ảnh chân dung đại diện. Bộ có thể gồm thêm ảnh tham chiếu.':'Bản tổng hợp trong bộ tham chiếu đã khóa.'):
      scene.reference_override?'Đã chọn thủ công':displayedReference.role==='primary'?'Tự chọn chân dung nếu chưa rõ góc hoặc thiếu ảnh đúng góc':'Tự chọn theo góc máy'}</p>
    <ShotImage key={displayedReference.sha256} width={compareStills?104:80} alt={'Ảnh tham chiếu: '+referenceRoleLabels[displayedReference.role]}
      src={`/api/characters/${reference.character_id}/references/${reference.revision}/${displayedReference.role}`}/>
  </div>;
  const candidateStill=scene?.asset&&<div className="storyboard-image">
    {scene.owner_image_sha===scene.asset&&<Tag>Ảnh do bạn chọn</Tag>}
    <p className="env-muted">{chained?'Ảnh dự kiến (không phải frame nguồn tiếp nối)':reviewingImages?'Ảnh nguồn sẽ dùng để tạo chuyển động':'Ảnh keyframe đã tạo'}</p>
    <ShotImage key={scene.asset} alt={'Ảnh cảnh '+(index+1)}
      src={'/api/film/drafts/'+job.id+'/scene-'+index+'?v='+scene.asset}/></div>;
  return <Modal open centered width={1080} rootClassName="storyboard-review" title={draftTitle(job)}
    onCancel={onClose} footer={<div className="storyboard-footer">
      <div><strong>{job.brief.seconds} giây · {countLabel}{job.storyboard_version&&' · Phiên bản '+job.storyboard_version}</strong>
        {reviewing&&<div className="env-muted">{needsImageReview?
          'Nếu tuyến dùng ảnh nguồn, Studio sẽ dừng để duyệt ảnh trước khi tạo chuyển động.':
          'Duyệt phiên bản này để '+(directMotion?'tạo chuyển động từ văn bản':'tạo ảnh'+(job.brief.mode==='motion'?' và chuyển động':''))+
            ' tuần tự cho '+scenes.length+' '+(authoredScenes?'shot':'cảnh')+'.'}</div>}
      </div>
      <Space wrap><Button onClick={onClose}>{reviewing||reviewingImages?'Xem sau':'Đóng'}</Button>
        {reviewing&&<Button type="primary" disabled={busy||retiredEdit||noReferenceShot||(needsFit&&!fitMatches)} onClick={()=>
          onApprove({missingAudio:!plannedSound,unresolved:soundIssues,fitSha:needsFit?activeFit.result.fit_sha:undefined})}>
          Duyệt và bắt đầu sản xuất</Button>}
        {reviewingImages&&<Button type="primary" disabled={busy||!onApproveImages} onClick={onApproveImages}>Duyệt ảnh và tạo chuyển động</Button>}
      </Space>
    </div>}>
    {reviewingImages&&<Alert showIcon type="warning" message="Kiểm tra ảnh nguồn trước khi tạo chuyển động"
      description={imageReviewShots.length+' cảnh dùng ảnh nguồn. Nếu mặt, dáng hoặc đạo cụ chưa đúng, sửa cảnh hoặc tạo lại riêng ảnh đó. Các cảnh tiếp nối dùng frame cuối của clip trước.'}/>}
    {badIdentity.length>0&&<Alert showIcon type="warning" message={badIdentity.length+' ảnh nguồn có sai khác do AI phát hiện'}
      description={<Space wrap>{badIdentity.map(({index:i})=><Button key={scenes[i].shot_id} size="small"
        onClick={()=>{setView('scenes');setShot(scenes[i].shot_id??i);}}>Xem cảnh {i+1}</Button>)}</Space>}/>}
    {!blocking&&error&&<Alert type="error" showIcon message={error}/>}
    {blocking&&<StudioBlockingEditor scene={blocking} busy={busy} error={error} onClose={()=>setBlocking(null)}
      options={scenes.flatMap((item,i)=>item.shot_id?[{value:item.shot_id,label:'Shot '+(i+1)+' · '+item.description.slice(0,48)}]:[])}
      onSave={(ids,cells)=>onBlocking(ids,cells,()=>setBlocking(null))}/>}
    {retiredEdit&&<Alert type="warning" showIcon message="Phiên bản dùng AI hậu kỳ thử nghiệm đã ngừng"
      description="Video cũ và lịch sử vẫn được giữ. Khôi phục cách dựng mặc định trước khi sản xuất lại."
      action={onRestoreEdit&&<Button disabled={busy} onClick={onRestoreEdit}>Khôi phục cách dựng mặc định</Button>}/>}
    {job.film_subjects?.length>0&&<details className="storyboard-context">
      <summary>Đạo cụ và bối cảnh đã khóa · {job.film_subjects.length}</summary>
      <ul>{job.film_subjects.map(item=><li key={item.id}>
        <strong>{item.name}</strong> · {item.kind==='prop'?'Đạo cụ':'Bối cảnh'} · v{item.version}
        {item.appearance&&<p>{item.appearance}</p>}
        {item.relationships?.length>0&&<p>{item.relationships.map(relation=>relation.subject+': '+relation.relation).join(' · ')}</p>}
      </li>)}</ul>
      <p className="env-muted">Đây là mô tả đã dùng cho storyboard, không phải ảnh gửi sang model.</p>
    </details>}
    {reference&&<Alert type="info" showIcon message="Ảnh tham chiếu nhân vật đã khóa"
      description={`${referenceName} · Bộ ảnh v${reference.revision}. Không tự áp dụng cho mọi shot. ${reviewing?'Kiểm tra mục ảnh tham chiếu từng shot; nếu nhân vật xuất hiện mà chưa dùng ảnh, chọn Sửa cảnh. ':''}Ảnh gửi cho model tạo keyframe sau khi bạn duyệt sản xuất; chỉ gửi thêm cho AI đối chiếu ảnh nguồn nếu bạn xác nhận riêng. Không đảm bảo tuyệt đối nhận diện.`}/>}
    {reviewing&&noReferenceShot&&<Alert type="warning" showIcon message="Storyboard chưa có shot chứa nhân vật tham chiếu"
      description="Ảnh tham chiếu vẫn được khóa. Nếu nhân vật xuất hiện trong khung, chọn Sửa cảnh để bổ sung; không chọn chỉ vì được gọi tên."/>}
    {job.production_plan&&<Alert showIcon type="info" message={"Phương pháp: "+productionMethodLabels[job.production_plan.method]+" · "+job.production_plan.motion_ref}
      description={<><p>{job.production_plan.reason}</p>{job.production_plan.method!=="local"&&<p>Cloud đã giữ ngân sách: {job.cloud_motion_seconds??0} giây. Dự kiến cần thêm {cloudSecondsRemainingEstimate(job)??'—'} giây; giới hạn đã lập kế hoạch {job.production_plan.max_cloud_seconds+(job.retry_seconds??0)} giây. Cloud có thể tính phí theo toàn bộ clip được sinh, kể cả phần bị cắt.</p>}</>}/>}
    {reviewing&&job.deferred_media_binding&&<Alert type="info" showIcon
      message="Storyboard chưa khóa model media"
      description="Bạn có thể xem và chỉnh nội dung trước khi duyệt. Khi duyệt sản xuất, hệ thống kiểm tra và khóa các model media theo tuyến đã chọn."/>}
    {needsFit&&<Alert showIcon type={activeFit?.error?'error':activeFit?.result&&!fitMatches?'warning':'info'}
      message={activeFit?.result?.model?'Giới hạn timeline · '+activeFit.result.model:'Kiểm tra giới hạn timeline'}
      description={<>{activeFit?.error??activeFit?.result?.message??
        'Đang đọc giới hạn model đang phân công; không gọi model hay thay đổi storyboard.'}
        {referenceFit&&<p className="env-muted">{referenceFit.model?'Ảnh tham chiếu · '+referenceFit.model+': ':''}{referenceFit.message}</p>}
        {reference&&activeFit?.result?.status==='MATCH'&&!referenceFit&&<p className="env-muted">Chưa có kết quả kiểm tra bộ ảnh tham chiếu. Khởi động lại AgentForge bằng phiên bản mới rồi kiểm tra lại.</p>}</>}
      action={<Button disabled={busy} loading={activeFit?.loading} onClick={checkMotionFit}>
        {activeFit?.result||activeFit?.error?'Kiểm tra lại model':'Kiểm tra model hiện tại'}
      </Button>}/>}
    {reviewing&&<Alert type={!plannedSound||soundIssues?'warning':'info'} showIcon message={audioSummary}
      description={!plannedSound?'Ghi chú tiếng động và phụ đề trong kịch bản không tự tạo track âm thanh. Có thể thêm hiệu ứng từ WAV mà không cần chọn giọng.':
        soundIssues?soundIssues+' chỗ thiếu âm thanh. Kiểm tra cue trước khi sản xuất.':
        'Đây là kế hoạch, chưa phải kiểm tra được track âm thanh sau khi dựng.'}
      action={onAudio&&view!=='source'&&<Button onClick={event=>{
        // Keyboard and assistive activation must not leave focus on the removed button.
        audioKeyboardShortcut.current=event.detail===0;
        setView('source');
      }}>Kiểm tra âm thanh</Button>}/>}
    {onVisualReviewBatch&&<div className="storyboard-context">
      <Space wrap>
        <Button disabled={busy} onClick={onVisualReviewBatch}>AI đánh giá tối đa 8 cảnh chưa kiểm tra</Button>
        {onQualityRepair&&<Button disabled={busy||(job.qa_repairs??0)>=2||!scenes.some(s=>job.visual_reviews?.[s.shot_id]?.verdict==='FAIL'&&job.visual_reviews[s.shot_id].video_sha===job.video_sha)}
          onClick={onQualityRepair}>AI đề xuất sửa cảnh lỗi ({job.qa_repairs??0}/2)</Button>}
      </Space>
      <p className="env-muted">Chỉ kiểm tra frame mẫu. AI sửa tối đa 2 cảnh mỗi production; cần duyệt storyboard mới trước khi render.</p>
    </div>}
    <div className="storyboard-toolbar">
      <Segmented aria-label="Chế độ xem storyboard" value={view} onChange={setView}
        options={[{label:'Các cảnh',value:'scenes'},{label:'Nội dung & phiên bản',value:'source'}]}/>
    </div>
    {view==='source'?<section className="storyboard-source" aria-label="Nội dung video và phiên bản">
      {job.duration_plan&&<div className="storyboard-context">
        <p>{authoredScenes?'Thời lượng kịch bản':'AI đề xuất'} <strong>{job.duration_plan.estimated_duration_seconds} giây</strong> ·
          {' '+countLabel}. Timeline hiện tại <strong>{job.brief.seconds} giây</strong>.</p>
        <p className="env-muted">{job.duration_plan.duration_reasoning}</p>
        {onDuration&&<Space wrap>
          <NumberField aria-label="Thời lượng storyboard" min={job.editor_constraints.duration.min} max={job.editor_constraints.duration.max}
            precision={0} value={seconds??job.brief.seconds} onChange={setSeconds} suffix="giây"/>
          <Button disabled={busy||seconds===null||seconds===job.brief.seconds} onClick={()=>onDuration(seconds)}>Cập nhật thời lượng</Button>
        </Space>}
      </div>}
      {onContinuity&&<div className="storyboard-context">
        <h3>Liên tục chuyển động</h3>
        <p>AI chọn chuyển cảnh, đổi góc hoặc tiếp nối từ frame cuối thực tế. Thay đổi kế hoạch sẽ cần duyệt lại.</p>
        <Button disabled={busy} onClick={onContinuity}>AI lập liên tục chuyển động</Button>
      </div>}
      <h3 ref={audioHeading} tabIndex={-1}>Âm thanh</h3>
      <p>{audioSummary}</p>
      {job.audio_plan?.format==='directed.v1'&&<div className="storyboard-context">
        {job.audio_plan.cues.map((cue,i)=><p key={i}>{cue.kind} · Cảnh {scenes.findIndex(s=>s.shot_id===cue.shot_id)+1}
          {' · frame '+cue.start_frame+'–'+cue.end_frame+' · '+cue.gain_db+' dB · '+(cue.text||cue.asset)}
          {cue.voice?' · '+cue.voice:''}{cue.generate_route?' · sinh cloud':''}</p>)}
        {job.audio_plan.unresolved.map((item,i)=><Alert key={i} type="warning" showIcon message={item.detail}/>)}
      </div>}
      {onLocalEffect&&<details className="storyboard-context">
        <summary>Thêm hiệu ứng WAV không dùng AI</summary>
        <p>Đặt WAV PCM có quyền sử dụng trong <code>workspace/audio-library</code>. Nhập tên tệp, chọn shot và frame bắt đầu (0 là đầu shot). Hiệu ứng dừng ở cuối shot. Lưu chỉ tạo kế hoạch; chưa dựng hay gửi tệp đi.</p>
        <Space wrap>
          <Select aria-label="Shot nhận WAV" value={localShot??index} onChange={value=>{setLocalShot(value);setLocalStart(0);}}
            options={scenes.map((_,i)=>({label:'Shot '+(i+1),value:i}))}/>
          <Input aria-label="Tên tệp WAV" value={localAsset} maxLength={84} placeholder="tieng-goi-snack.wav"
            onChange={event=>setLocalAsset(event.target.value)}/>
          <NumberField aria-label="Frame bắt đầu WAV" min={0} max={Math.max(0,(scenes[localShot??index]?.frames??1)-1)}
            precision={0} value={localStart} onChange={setLocalStart} suffix="frame"/>
          <Button disabled={busy||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}\.wav$/i.test(localAsset.trim())||
              !Number.isInteger(localStart)||localStart<0||localStart>=(scenes[localShot??index]?.frames??0)}
            onClick={()=>onLocalEffect(localShot??index,localAsset.trim(),localStart)}>Thêm hiệu ứng WAV</Button>
        </Space>
      </details>}
      {onAudio&&<div className="storyboard-context">
        {job.status==='REVIEW'&&<Alert showIcon type="info"
          message="Chỉnh tiếng từ bản dựng hiện tại"
          description="Giữ các ảnh và clip đã xác minh. Lưu kế hoạch để tạo phiên bản mới, sau đó duyệt lại để dựng MP4; thêm kế hoạch riêng thay thế tiếng gốc của model, không trộn hai nguồn."/>}
        <p className="env-muted">AI lập lời thoại, thuyết minh, nhạc, môi trường và hiệu ứng. Ưu tiên WAV trong workspace/audio-library. Có thể cho phép sinh cloud riêng; chỉ chạy sau duyệt. Không tự tải model.</p>
        <Space wrap>
          <Select aria-label="Nguồn lời thoại" value={engine} onChange={setEngine} options={[
            {value:'none',label:'Không lời thoại'},{value:'windows',label:'Windows SAPI'},
            {value:'piper',label:'Piper local'},{value:'cloud',label:'Model tạo thoại cloud',disabled:!routeAssigned('film.tts')&&engine!=='cloud'},
          ]}/>
          {engine!=='none'&&<Input aria-label="Mã giọng đọc" value={voice} maxLength={100}
            onChange={e=>setVoice(e.target.value)} placeholder={engine==='piper'?'voice.onnx':engine==='cloud'?'Mã voice cloud':'Voice mặc định nếu để trống'}/>}
          <Button disabled={busy||engine==='cloud'||engine==='piper'&&!voice}
            onClick={()=>onAudio(engine,engine==='none'?'':voice)} >{engine==='none'?'Bỏ kế hoạch âm thanh':'Chỉ đọc phụ đề'}</Button>
          {onAudioDirect&&<Button type="primary" disabled={busy||['cloud','piper'].includes(engine)&&!voice}
            onClick={()=>onAudioDirect(engine,engine==='none'?'':voice,engine==='none'?{}:voices,generateAudio)}>AI lập kế hoạch âm thanh</Button>}
        </Space>
        {onAudioDirect&&<p><Checkbox checked={generateAudio} disabled={!generateAudio&&!routeAssigned('film.sound')&&!routeAssigned('film.music')} onChange={event=>setGenerateAudio(event.target.checked)}>Cho phép AI sinh hiệu ứng/nhạc cloud khi thiếu WAV phù hợp</Checkbox></p>}
        {engine!=='none'&&Object.entries(job.cast??{}).map(([id,character])=><p key={id}>
          <label>{character.name} · voice riêng <Input value={voices[id]??''} maxLength={100}
            onChange={e=>setVoices(old=>({...old,[id]:e.target.value}))} placeholder="Để trống dùng voice mặc định"/></label>
        </p>)}
      </div>}
      <h3>Nội dung video</h3>
      <ScriptContent text={job.brief.idea}/>
      {!!job.storyboard_history?.length&&<>
        <h3>Phiên bản trước</h3>
        {job.storyboard_history.map(entry=><p key={entry.sha256}>Phiên bản {entry.storyboard.version} · {entry.storyboard.scenes.length} cảnh{entry.video_sha?' · Có MP4 đã lưu':''}</p>)}
      </>}
    </section>:<div className="storyboard-layout">
      <nav ref={scenePicker} aria-label="Danh sách cảnh" className="storyboard-scenes">
        {groups.map(group=><div className={authoredScenes?'storyboard-scene-group storyboard-authored-group':'storyboard-scene-group'} key={group.key}>
          {authoredScenes&&<header><h4>{group.title??group.label}</h4>
            {group.title&&<span>{group.label}</span>}</header>}
          <div className={authoredScenes?'storyboard-shot-strip':undefined}>
          {group.shots.map(({scene:item,index:i})=><button key={item.shot_id??i} type="button" aria-pressed={index===i}
            aria-label={item.creative_shot?`${group.label} · Góc ${item.creative_shot} · Segment ${item.segment}/${item.segment_count}`:
              authoredScenes?`${group.label} · Shot ${item.content_shot}/${item.content_shot_count}`:undefined}
            onClick={()=>setShot(item.shot_id??i)}>
            <div className="storyboard-shot-meta">
              <strong>{item.creative_shot?`Góc ${item.creative_shot} · Segment ${item.segment}/${item.segment_count}`:
                authoredScenes?`Shot ${item.content_shot}`:group.label}</strong>
              <span>{Number(item.seconds.toFixed(2)).toLocaleString('vi-VN')} giây</span>
            </div>
            {!authoredScenes&&<span>{item.description}</span>}
          </button>)}
          </div>
        </div>)}
        {onAdd&&<Button disabled={busy} onClick={onAdd}>Thêm cảnh</Button>}
      </nav>
      {scene&&<article key={scene.shot_id??index} className="storyboard-detail">
        <header className="storyboard-scene-title"><h3>{scene.creative_shot?
          `${activeGroup.label} · Góc ${scene.creative_shot} · Segment ${scene.segment}/${scene.segment_count}`:scene.content_scene?
          `${activeGroup.label} · Shot ${scene.content_shot}/${scene.content_shot_count}`:'Cảnh '+(index+1)}</h3>
          <span>{Number(scene.seconds.toFixed(2)).toLocaleString('vi-VN')} giây</span>
        </header>
        {failedShot&&<Alert type="error" showIcon message="Shot cần xử lý"
          description={job.error??'Kiểm tra nội dung và ảnh nguồn trước khi sửa shot.'}/>}
        <p>{scene.shot_description??scene.description}</p>
        {scene.creative_camera&&<p className="env-muted">Góc máy · {scene.creative_camera}</p>}
        {reference&&<div className="storyboard-context">
          <Tag style={{whiteSpace:'normal',overflowWrap:'anywhere'}} color={chained||directMotion?'default':shotUsesReference?'success':'warning'}>
            {chained?'Chuyển động lấy frame cuối shot trước':directMotion?'Tuyến này không dùng ảnh nguồn':
              shotUsesReference?'Đã gắn ảnh tham chiếu '+referenceName:'Chưa gắn ảnh tham chiếu '+referenceName}
          </Tag>
        </div>}
        {compareStills?<section className="storyboard-comparison" aria-label="So sánh ảnh tham chiếu và ảnh nguồn">
          {referenceStill}{candidateStill}
        </section>:referenceStill}
        {stillReport&&<Alert showIcon type={stillReport.verdict==='FAIL'?'warning':'info'}
          message={'AI đối chiếu ảnh nguồn · '+({PASS:'Đặc điểm nhìn thấy nhất quán',FAIL:'Có sai khác',UNCERTAIN:'Chưa đủ bằng chứng'}[stillReport.verdict]??stillReport.verdict)}
          description={<div><p>{stillReport.summary}</p>{stillReport.issues.map((issue,i)=><p key={i}>• {issue}</p>)}
            {stillReport.repair_hint&&<p><strong>Gợi ý sửa:</strong> {stillReport.repair_hint}</p>}
            <p className="env-muted">{stillReport.model_id} · Chỉ đối chiếu ảnh tĩnh và ảnh tham chiếu đã khóa, không xác minh danh tính hay chuyển động.</p></div>}/>}
        {scene.shot_reason&&!authoredScenes&&<p className="env-muted">{scene.shot_reason}</p>}
        {scene.continuity_plan&&<div className="storyboard-context">
          <strong>{({CUT:'Chuyển cảnh',CAMERA_CHANGE:'Đổi góc',CONTINUE:'Tiếp nối frame cuối'})[scene.continuity_plan.transition]}</strong>
          <p>Bắt đầu: {scene.continuity_plan.start_state}</p><p>Kết thúc: {scene.continuity_plan.end_state}</p>
          {scene.continuity_plan.transition==='CONTINUE'&&<p className="env-muted">{scene.asset?'Ảnh bên dưới là ảnh dự kiến; ':''}Clip dùng frame cuối đã xác minh của cảnh trước.</p>}
        </div>}
        {scene.action_check&&<div className="storyboard-context">
          <strong>Dấu hiệu kiểm cảnh</strong>
          <p>{scene.action_check}</p>
          <p className="env-muted">Xác nhận khi xem clip ở tốc độ thường. AI chỉ đánh giá frame mẫu.</p>
        </div>}
        {scene.blocking_map&&<StudioBlockingPreview cells={scene.blocking_map}/>}
        {onBlocking&&scene.shot_id&&<Button disabled={busy} onClick={()=>setBlocking(scene)}>Sửa sơ đồ bối cảnh</Button>}
        {!compareStills&&candidateStill}
        {chained&&previous?.motion_sha&&<Button onClick={()=>onPreview(index-1,previous.motion_sha)}>Xem clip nguồn tiếp nối (shot trước)</Button>}
        {activeGroup?.original&&<div className="storyboard-original-scene"><ScriptContent text={activeGroup.original}/></div>}
        {!!scene.character_ids?.length&&<Space wrap>{scene.character_ids.map(id=><Tag key={id}>{job.cast?.[id]?.name??id}</Tag>)}</Space>}
        {(scene.scene_notes||scene.continuity||job.board.continuity)&&<p>{scene.scene_notes||scene.continuity||job.board.continuity}</p>}
        {scene.caption&&<p><strong>Phụ đề</strong><br/>{scene.caption}</p>}
        {scene.script_range&&!activeGroup?.original&&<details><summary>Kịch bản gốc</summary>
          <ScriptContent text={Array.from(job.brief.idea).slice(...scene.script_range).join('')}/>
        </details>}
        <details open={failedShot||undefined}><summary>Chi tiết AI</summary>
          {(scene.asset||scene.motion_sha)&&<dl className="storyboard-origins">
            {scene.asset&&<><dt>Model tạo ảnh</dt><dd>{scene.owner_image_sha===scene.asset?'Ảnh từ máy, không dùng model':
              shotModel(scene.image_origin,scene.asset)??'Không có ghi nhận cho ảnh này'}</dd></>}
            {scene.motion_sha&&<><dt>Model chuyển động</dt>
              <dd>{shotModel(scene.motion_origin,scene.motion_sha)??'Không có ghi nhận cho clip này'}</dd></>}
          </dl>}
          <p><strong>{job.production_plan?.method==='cloud'?'Mô tả hình ảnh':'Prompt ảnh'}</strong><br/>{scene.image_prompt}</p>
          {scene.motion_prompt&&<p><strong>Prompt chuyển động</strong><br/>{scene.motion_prompt}</p>}
          {scene.audio&&<p><strong>Âm thanh dự kiến</strong><br/>{scene.audio}</p>}
        </details>
        {visualReview&&<Alert showIcon type={visualReview.verdict==='FAIL'?'warning':'info'}
          message={'AI đánh giá frame mẫu · '+({PASS:'Frame mẫu nhất quán',FAIL:'Có lỗi',UNCERTAIN:'Chưa đủ bằng chứng'}[visualReview.verdict]??visualReview.verdict)}
          description={<div><p>{visualReview.summary}</p>{visualReview.issues.map((issue,i)=><p key={i}>• {issue}</p>)}
            {visualReview.repair_hint&&<p><strong>Gợi ý sửa:</strong> {visualReview.repair_hint}</p>}
            <p className="env-muted">{sampleSourceLabels[visualReview.still_evidence]??'Báo cáo cũ không ghi rõ nguồn ảnh'}. Không đối chiếu ảnh nhận diện riêng.</p>
            <p className="env-muted">{visualReview.model_id} · Không thay thế duyệt toàn bộ video.</p></div>}/>}
        <Space wrap className="storyboard-actions">
          {compareStills&&onStillIdentityReview&&<Button disabled={busy} onClick={()=>onStillIdentityReview(index)}>AI đối chiếu ảnh nguồn</Button>}
          {onVisualReview&&<Button disabled={busy} onClick={()=>onVisualReview(index)}>AI đánh giá cảnh</Button>}
          {onEdit&&<Button type={failedShot?'primary':'default'} disabled={busy} onClick={()=>onEdit(index,scene)}>Sửa cảnh</Button>}
          {onRewrite&&<Button disabled={busy} onClick={()=>onRewrite(index,scene)}>AI viết lại</Button>}
          {onMove&&index>0&&<Button disabled={busy} onClick={()=>onMove(index,index-1)}>Đưa lên</Button>}
          {onMove&&index+1<scenes.length&&<Button disabled={busy} onClick={()=>onMove(index,index+1)}>Đưa xuống</Button>}
          {onRemove&&<Button danger disabled={busy} onClick={()=>onRemove(index)}>Bỏ cảnh</Button>}
          {canReplaceImage&&<Button disabled={busy} onClick={()=>onReplaceImage(index)}>Dùng ảnh từ máy</Button>}
          {onRegenerate&&scene.asset&&(!reviewingImages||imageReviewShots.includes(index))&&<Button disabled={busy} onClick={()=>onRegenerate(index,'image')}>Tạo lại ảnh{job.brief.mode==='motion'&&!reviewingImages?' và chuyển động':''}</Button>}
          {onRegenerate&&!reviewingImages&&scene.motion_sha&&job.brief.mode==='motion'&&<Button disabled={busy} onClick={()=>onRegenerate(index,'motion')}>Tạo lại chuyển động</Button>}
          {scene.motion_sha&&<Button onClick={()=>onPreview(index,scene.motion_sha)}>Xem chuyển động</Button>}
          {priorTake&&<Button onClick={()=>onCompareTake(index,scene.motion_sha,priorTake)}>So sánh take trước · v{priorTake.version}</Button>}
        </Space>
      </article>}
    </div>}
  </Modal>;
}
