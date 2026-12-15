export function closeStudioEditor(modal,{dirty,busy,onClose}) {
  if(busy)return;
  if(!dirty){onClose();return;}
  modal.confirm({
    title:'Bỏ thay đổi chưa lưu?',
    content:'Những gì bạn vừa sửa sẽ không được lưu.',
    okText:'Bỏ thay đổi',cancelText:'Tiếp tục chỉnh sửa',
    okButtonProps:{danger:true},autoFocusButton:'cancel',
    onOk:onClose,
  });
}
