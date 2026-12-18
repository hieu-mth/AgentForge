import {useId,useRef,useState} from 'react';
import {Alert,Button,Input} from 'antd';

const destinations=[
  {name:'TikTok Studio',href:'https://www.tiktok.com/tiktokstudio',tip:'Chọn tải video, xem lại ảnh bìa và chế độ hiển thị.'},
  {name:'YouTube Studio',href:'https://studio.youtube.com/',tip:'Tạo lượt tải cho Shorts, nhập tiêu đề và kiểm tra đối tượng, chế độ hiển thị.'},
  {name:'Meta Business Suite',href:'https://business.facebook.com/',tip:'Chọn đúng Trang rồi tạo Reel. Với hồ sơ cá nhân, tạo Reel trong ứng dụng Facebook.'},
];

export function PortraitManualHandoff({edition}){
  const inputId=useId();
  const input=useRef(null);
  const [postText,setPostText]=useState('');
  const [copyStatus,setCopyStatus]=useState('');

  async function copy(){
    const text=postText.trim();
    if(!text)return;
    try{
      await navigator.clipboard.writeText(text);
      setCopyStatus('Đã sao chép mô tả bài đăng.');
    }catch{
      input.current?.focus({cursor:'all'});
      setCopyStatus('Trình duyệt không cho sao chép tự động. Hãy sao chép phần văn bản đã chọn.');
    }
  }

  return <details className="portrait-manual-handoff">
    <summary>Chuẩn bị đăng thủ công</summary>
    <div className="portrait-manual-content">
      <p>Dùng đúng MP4 9:16 ở trên. AgentForge không tải tệp lên, không đăng và không kiểm tra điều kiện kiếm tiền.</p>
      {edition.audio_track_present===false&&<Alert type="warning" showIcon
        message="MP4 này không có track âm thanh."
        description={edition.source_kind==='owner_mp4'?'Nếu clip cần tiếng, chỉnh ở máy rồi nhập đúng tệp mới. Chỉ giữ im lặng nếu đó là chủ ý.':'Nếu clip cần tiếng, quay lại Studio để chỉnh. Chỉ giữ im lặng nếu đó là chủ ý.'}/>}
      <ul>
        <li>Xem hết ở 1× trên điện thoại, cả có tiếng và tắt tiếng. Kiểm tra đoạn mở đầu, khung cắt và chữ không che nhân vật.</li>
        <li>{edition.source_kind==='owner_mp4'?'Kiểm tra chữ đã có sẵn trong clip khi xem. ':edition.burn_captions?'Phụ đề đã in vào hình. ':'Không có phụ đề in vào MP4. '}
          {edition.captions_attachment==null&&'Không có SRT đi kèm bản dọc này.'}
          {edition.captions_attachment==null&&edition.source_kind!=='owner_mp4'&&' Đừng dùng SRT của bản gốc để thay thế.'}</li>
        <li>Kiểm tra quyền dùng hình, nhạc và giọng trên từng nền tảng; rà lại khai báo nội dung AI và chế độ hiển thị khi đăng.</li>
      </ul>
      <label htmlFor={inputId}>Mô tả bài đăng (không bắt buộc)</label>
      <Input.TextArea id={inputId} ref={input} value={postText} rows={3}
        placeholder="Viết một câu về tình huống trong clip…"
        onChange={event=>{setPostText(event.target.value);setCopyStatus('');}}/>
      <div>
        <Button size="small" onClick={copy} disabled={!postText.trim()}>Sao chép mô tả</Button>
        <p role="status" className="env-muted">{copyStatus||'Nội dung chỉ ở ô này, không lưu vào hồ sơ.'}</p>
      </div>
      <ul className="portrait-manual-destinations">
        {destinations.map(({name,href,tip})=><li key={name}>
          <a href={href} target="_blank" rel="noopener noreferrer">Mở {name}</a><span>{tip}</span>
        </li>)}
      </ul>
      <details className="portrait-sha"><summary>Mã kiểm tra tệp MP4</summary>
        <code>{edition.video_sha}</code>
      </details>
    </div>
  </details>;
}
