import {useState} from 'react';
import {Alert,App as AntApp,Input,Modal,Select} from 'antd';
import {closeStudioEditor} from './studioDiscard.js';

const rows=[['far','Xa'],['middle','Giữa'],['near','Gần']];
const columns=[['left','Trái'],['center','Giữa'],['right','Phải']];
const grid=rows.flatMap(([row,r])=>columns.map(([column,c])=>[row+'-'+column,r+' · '+c]));

function BlockingGrid({cells,onChange,disabled=false}) {
  return <div className="storyboard-blocking-grid" aria-label="Sơ đồ nhìn từ trên xuống">
    {grid.map(([key,label])=><div className="storyboard-blocking-cell" key={key}>
      <label>
        <span className="env-muted">{label}</span>
        {onChange?<Input aria-label={label} maxLength={32} disabled={disabled} value={cells[key]??''}
          onChange={event=>onChange(key,event.target.value)}/>:<strong>{cells[key]||'—'}</strong>}
      </label>
    </div>)}
  </div>;
}

export function StudioBlockingPreview({cells}){
  return <details className="storyboard-context">
    <summary>Sơ đồ bối cảnh đã khóa</summary>
    <p className="env-muted">Tọa độ trong bối cảnh, không phải trái/phải trên màn hình.</p>
    <BlockingGrid cells={cells}/>
  </details>;
}

export function StudioBlockingEditor({scene,options,busy,error,onClose,onSave}){
  const {modal}=AntApp.useApp();
  const [cells,setCells]=useState(scene.blocking_map??{});
  const [ids,setIds]=useState([scene.shot_id]);
  const entries=Object.entries(cells).map(([id,value])=>[id,value.trim()]).filter(([,value])=>value);
  const duplicates=new Set(entries.map(([,value])=>value.normalize('NFC').toLocaleLowerCase('vi'))).size!==entries.length;
  const invalid=entries.some(([,name])=>/[\[\];]|\p{C}/u.test(name));
  const warning=entries.length>6?'Chọn tối đa 6 mốc.':duplicates?'Mỗi mốc cần một tên riêng.':invalid?'Tên mốc không được chứa dấu [ ] ;.':null;
  const changedCells=new Set([...Object.keys(cells),...Object.keys(scene.blocking_map??{})]);
  const dirty=ids.length!==1||ids[0]!==scene.shot_id||[...changedCells].some(
    key=>(cells[key]?.trim()??'')!==(scene.blocking_map?.[key]??''));
  return <Modal open centered className="notice-flow-dialog" title="Sơ đồ bối cảnh" width={600}
    maskClosable={false} closable={!busy} keyboard={!busy} cancelButtonProps={{disabled:busy}}
    onCancel={()=>closeStudioEditor(modal,{dirty,busy,onClose})}
    okText={entries.length?'Lưu cho shot đã chọn':'Xóa sơ đồ ở shot đã chọn'} cancelText="Đóng"
    confirmLoading={busy} okButtonProps={{disabled:ids.length===0||Boolean(warning)}}
    onOk={()=>!busy&&onSave(ids,Object.fromEntries(entries))}>
    <p>Đặt tối đa 6 mốc nhìn từ trên xuống. Ví dụ: chân ghế ở ô Giữa · Giữa; điện thoại xanh ở ô Gần · Phải.</p>
    <p className="env-muted">Giữ nguyên hướng quy chiếu dù máy quay đổi góc. Đây là chỉ dẫn cho model, không khóa vật thể bằng phần mềm 3D.</p>
    <BlockingGrid cells={cells} disabled={busy} onChange={(key,value)=>setCells(old=>({...old,[key]:value}))}/>
    <p><label htmlFor="studio-blocking-shots">Áp dụng cùng sơ đồ cho các shot</label></p>
    <Select id="studio-blocking-shots" getPopupContainer={trigger=>trigger.parentElement} style={{width:'100%'}} mode="multiple" disabled={busy} value={ids} options={options} onChange={setIds}/>
    <p className="env-muted">Chỉ thay sơ đồ ở các shot đã chọn. Shot thay đổi và clip nối tiếp phụ thuộc sẽ cần duyệt lại.</p>
    {warning&&<Alert showIcon type="warning" message={warning}/>}
    {error&&<Alert showIcon type="error" message={error}/>}
  </Modal>;
}
