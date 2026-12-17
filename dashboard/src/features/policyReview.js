export const modeOptions=[
  {value:'MANUAL',label:'Thủ công'},
  {value:'SUPERVISED',label:'Có giám sát'},
];
export const toolOptions=[{value:'ffmpeg',label:'FFmpeg'}];
export const permissionLabels={
  plan:'Lập kế hoạch',
  assign_models:'Sử dụng model đã phân công',
  call_local:'Gọi model local',
  call_cloud:'Gọi AI cloud',
  run_tools:'Chạy công cụ local',
};

export function profileLabel(profile,connection){
  const name=profile.id===profile.model?profile.model:profile.id+' · '+profile.model;
  return name+(connection==='cloud'?' · Cloud':connection==='local'?' · Local':'');
}

const modeLabel=value=>modeOptions.find(option=>option.value===value)?.label??value;
const toolsLabel=tools=>tools.map(id=>toolOptions.find(option=>option.value===id)?.label??id).join(', ')||'Không có';
const enabled=value=>value?'Bật':'Tắt';

// Compare only Owner-editable fields. Never render a raw profile, endpoint or secret.
export function reviewPolicy(snapshot,policy,routeChanges){
  const initial=snapshot.orchestrator.policy;
  const changes=[];
  const add=(label,before,after,format=String)=>{
    if(before!==after)changes.push({label,before:format(before),after:format(after)});
  };
  const describe=id=>{
    if(!id)return 'Chưa gán';
    const profile=snapshot.profiles?.find(item=>item.id===id);
    if(!profile)return id+' · Không khả dụng';
    return profileLabel(profile,snapshot.adapters?.find(item=>item.id===profile.provider)?.connection);
  };
  add('Chế độ hoạt động',initial.mode,policy.mode,modeLabel);
  for(const route of snapshot.routes??[]){
    if(Object.hasOwn(routeChanges,route.id))add('Model cho '+route.label,route.model_ref??null,routeChanges[route.id],describe);
  }
  for(const [field,label] of Object.entries(permissionLabels)){
    add(label,initial.permissions[field],policy.permissions[field],enabled);
  }
  add('Giới hạn lượt gọi cloud',initial.cloud_call_limit,policy.cloud_call_limit);
  add('Công cụ local được phép',toolsLabel(initial.tools),toolsLabel(policy.tools));
  return changes;
}
