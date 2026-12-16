import {Button} from 'antd';
import {ArrowRightOutlined,FileTextOutlined,PlayCircleOutlined,VideoCameraOutlined} from '@ant-design/icons';
import {draftTitle} from './scriptPresentation.js';
import './studio-stage.css';

const phases=['Kịch bản','Storyboard','Bản dựng'];

export function StudioStage({job,labels,onWrite,onStoryboard,onVideo,onFailure}) {
  const step=job?.video_sha?2:job?.board?1:0;
  const failed=job?.status==='FAILED';
  const reviewingImages=job?.status==='IMAGE_REVIEW';
  const storyboardAction=reviewingImages?'Xem ảnh nguồn':'Mở storyboard';
  return <section className="studio-stage" aria-label="Bàn dựng">
    <div className="studio-stage-head">
      <div><VideoCameraOutlined aria-hidden="true"/> <span>Bàn dựng</span></div>
      <span className="studio-stage-mode">{job?labels[job.status]??'Đang chuẩn bị':'Chưa chọn video'}</span>
    </div>
    <div className="studio-stage-body">
      <div className="studio-stage-copy">
        <p className="studio-stage-kicker">{job?'Video đang chọn':'BẮT ĐẦU'}</p>
        <h2>{job?draftTitle(job):'Bắt đầu câu chuyện'}</h2>
        <p className="studio-stage-hint">{failed?'Mở chi tiết để xem bước bị lỗi trước khi thử lại.':job?.video_sha?'Xem lại bản dựng trước khi duyệt.':
          reviewingImages?'Kiểm tra nhân vật và đạo cụ trên ảnh đã tạo trước khi chạy chuyển động.':
          job?.board?'Mở các cảnh để xem góc máy và chỉnh storyboard.':
          'Viết ý tưởng, chọn nhân vật và duyệt từng cảnh trước khi tạo video.'}</p>
        {failed?<Button type="primary" onClick={()=>onFailure(job)}>Xem lỗi tạo video</Button>:
          job?.video_sha?<Button type="primary" aria-label="Mở bản dựng" icon={<PlayCircleOutlined aria-hidden="true"/>} onClick={()=>onVideo(job)}>Mở bản dựng</Button>:
          job?.board?<Button type="primary" aria-label={storyboardAction} icon={<FileTextOutlined aria-hidden="true"/>} onClick={()=>onStoryboard(job)}>{storyboardAction}</Button>:
          <Button type="primary" icon={<ArrowRightOutlined aria-hidden="true"/>} iconPlacement="end" onClick={onWrite}>
            {job?'Về ô kịch bản':'Viết kịch bản'}
          </Button>}
      </div>
      <div className="studio-stage-art" aria-hidden="true">
        <div className="studio-stage-orbit"/><div className="studio-stage-frame"><VideoCameraOutlined/></div>
        <div className="studio-stage-bars"><i/><i/><i/></div>
      </div>
    </div>
    <ol className="studio-stage-phases" aria-label="Các bước sản xuất">
      {phases.map((phase,i)=><li key={phase} aria-current={step===i?'step':undefined}>
        <span>0{i+1}</span>{phase}
      </li>)}
    </ol>
  </section>;
}
