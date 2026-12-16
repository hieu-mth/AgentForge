import {useRef,useState} from 'react';
import {Alert,Modal} from 'antd';

const MAX_BYTES=5*1024*1024;

export function StudioStillUpload({index,onClose,onSave,busy,error}){
  const serial=useRef(0);
  const [file,setFile]=useState(null);
  const [fileError,setFileError]=useState(null);
  const [reading,setReading]=useState(false);
  function choose(event){
    const picked=event.target.files?.[0];
    const id=++serial.current;
    setFile(null);setFileError(null);setReading(false);
    if(!picked)return;
    if(!['image/png','image/jpeg'].includes(picked.type)||picked.size<1||picked.size>MAX_BYTES){
      setFileError('Chọn một ảnh PNG hoặc JPEG tối đa 5 MiB.');
      return;
    }
    setReading(true);
    const reader=new FileReader();
    reader.onerror=()=>{if(serial.current===id){setFileError('Không đọc được ảnh.');setReading(false);}};
    reader.onload=()=>{
      if(serial.current!==id)return;
      const src=String(reader.result);
      setFile({src,encoded:src.split(',')[1]});setReading(false);
    };
    reader.readAsDataURL(picked);
  }
  return <Modal open centered title={'Dùng ảnh từ máy · Cảnh '+(index+1)} className="notice-flow-dialog"
    maskClosable={false} closable={!busy} keyboard={!busy}
    onCancel={onClose} okText="Thay ảnh nguồn" cancelText="Hủy"
    okButtonProps={{disabled:!file||reading,loading:busy}}
    cancelButtonProps={{disabled:busy}} onOk={()=>file&&onSave(file.encoded)}>
    <p className="env-muted">Chỉ lưu ảnh trên máy. Studio giữ trọn khung, thêm viền nếu ảnh không phải 16:9. Chỉ tạo chuyển động khi bạn duyệt bộ ảnh mới.</p>
    <input type="file" aria-label="Chọn ảnh nguồn từ máy" accept="image/png,image/jpeg" disabled={busy} onChange={choose}
      style={{display:'block',maxWidth:'100%',width:'100%'}}/>
    {file&&<img alt="Ảnh từ máy trước khi chuẩn hóa" src={file.src}
      style={{display:'block',maxWidth:'100%',maxHeight:'35dvh',objectFit:'contain'}}
      onError={()=>{setFile(null);setFileError('Không xem được ảnh này.');}}/>}
    {(fileError||error)&&<Alert type="error" showIcon message={fileError||error}/>}
  </Modal>;
}
