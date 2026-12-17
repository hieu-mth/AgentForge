import {Component,lazy,Suspense,useCallback,useEffect,useRef,useState} from 'react';
import {Alert,App as AntApp,Button,Drawer,Form,Input,Layout,Menu,Space,Spin,Tabs,Typography} from 'antd';
import {ArrowRightOutlined,CodeOutlined,DashboardOutlined,LockOutlined,MenuOutlined,MoonOutlined,
  PlayCircleOutlined,ReloadOutlined,SendOutlined,SettingOutlined,
  SunOutlined,UserOutlined,VideoCameraOutlined} from '@ant-design/icons';
import {api,onAuthExpired,requestError} from './api.js';
import {useThemeMode} from './theme.jsx';
import {NAV_GROUPS,groupFor,defaultSection,parseSection,hashFor,tabsFor,labelFor} from './navigation.js';
const MediaStudio=lazy(()=>import('./features/MediaStudio.jsx').then(module=>({default:module.MediaStudio})));
const CharacterLibrary=lazy(()=>import('./features/CharacterLibrary.jsx').then(module=>({default:module.CharacterLibrary})));
const Projects=lazy(()=>import('./features/Projects.jsx').then(module=>({default:module.Projects})));
const ModelHub=lazy(()=>import('./features/Models.jsx').then(module=>({default:module.ModelHub})));
const Orchestrator=lazy(()=>import('./features/Orchestrator.jsx').then(module=>({default:module.Orchestrator})));
const Environment=lazy(()=>import('./features/Environment.jsx').then(module=>({default:module.Environment})));
const Publishing=lazy(()=>import('./features/Publishing.jsx').then(module=>({default:module.Publishing})));
const Overview=lazy(()=>import('./features/Overview.jsx').then(module=>({default:module.Overview})));

const {Header,Sider,Content}=Layout;
const {Text}=Typography;
const NAV_ICONS={overview:<DashboardOutlined/>,studio:<VideoCameraOutlined/>,
  characters:<UserOutlined/>,products:<PlayCircleOutlined/>,business:<SendOutlined/>,
  settings:<SettingOutlined/>};
const MENU_ITEMS=NAV_GROUPS.map(g=>({key:g.key,label:g.label,icon:NAV_ICONS[g.key]}));

class ScreenBoundary extends Component {
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  render(){
    if(this.state.failed)return <Alert type="error" showIcon
      message="Không tải được màn hình"
      description="Kiểm tra bản build Dashboard và tải lại trang."
      action={<Button onClick={()=>window.location.reload()}>Tải lại</Button>}/>;
    return this.props.children;
  }
}

function Login({onLogin,error,busy}){
  const [edited,setEdited]=useState(false);
  const message=({
    invalid_credentials:'Mã Owner không đúng. Hãy kiểm tra mã trong PowerShell.',
    login_rate_limited:'Bạn đã thử quá nhiều lần. Hãy đợi một phút rồi thử lại.',
    NETWORK_UNAVAILABLE:'Mất kết nối với AgentForge. Hãy kiểm tra PowerShell rồi thử lại.',
  })[error?.code] || 'Chưa thể đăng nhập. Hãy kiểm tra AgentForge đang chạy rồi thử lại.';
  return <main className="login-screen">
    <div className="owner-login">
      <div className="owner-login-brand">
        <div className="owner-login-wordmark"><VideoCameraOutlined aria-hidden="true"/> AgentForge</div>
        <div className="owner-login-art" aria-hidden="true">
          <span/><span/><span/><PlayCircleOutlined/>
        </div>
        <div className="owner-login-product">Video Studio</div>
      </div>
      <section className="owner-login-panel" aria-labelledby="owner-login-title">
        <div className="owner-login-heading-icon"><LockOutlined aria-hidden="true"/></div>
        <h1 id="owner-login-title">Đăng nhập</h1>
        <p>Nhập mã Owner để mở dashboard.</p>
        <Form name="owner-login" layout="vertical" requiredMark={false}
          onValuesChange={()=>setEdited(true)}
          onFinish={values=>{setEdited(false);return onLogin(values);}}>
          <Form.Item name="code" label="Mã Owner" rules={[
            {required:true,message:'Hãy nhập mã Owner.'},
            {min:12,message:'Mã Owner cần ít nhất 12 ký tự.'},
          ]}>
            <Input.Password size="large" placeholder="Nhập mã Owner" autoComplete="off"
              autoCapitalize="off" spellCheck={false} disabled={busy}
              aria-describedby="owner-login-help"/>
          </Form.Item>
          {error&&!edited&&<Alert showIcon type="error" message={message}/>}
          <Button type="primary" size="large" htmlType="submit" loading={busy} block
            icon={<ArrowRightOutlined/>} iconPlacement="end">
            {busy?'Đang đăng nhập':'Mở dashboard'}
          </Button>
        </Form>
        <div className="owner-login-help" id="owner-login-help">
          <CodeOutlined aria-hidden="true"/>
          <span>Lấy mã từ cửa sổ PowerShell đang chạy AgentForge.</span>
        </div>
      </section>
    </div>
  </main>;
}

export default function App(){
  const {modal,message}=AntApp.useApp();
  const [section,setSection]=useState(()=>parseSection(window.location.hash));
  const [session,setSession]=useState(null);
  const [status,setStatus]=useState('loading');
  const [error,setError]=useState(null);
  const [busy,setBusy]=useState(false);
  const [mobileNavOpen,setMobileNavOpen]=useState(false);
  const [draftDirty,setDraftDirty]=useState(false);
  const [characterWork,setCharacterWork]=useState(null);
  const pending=section==='characters'?characterWork:section==='orchestrator'&&draftDirty?'dirty':null;
  const discardDialog=useRef(null);
  const {mode,toggle}=useThemeMode();
  const refresh=useCallback(async(afterLogin=false)=>{
    setStatus('loading');
    try{
      const value=await api('/api/session');
      setSession(value);setStatus('ready');setError(null);
    }catch(e){
      setError(e.status===401&&!afterLogin?null:e);
      setSession(null);setStatus(e.status===401?'login':'offline');
    }
  },[]);
  useEffect(()=>{
    refresh();
    return onAuthExpired(()=>{
      discardDialog.current?.destroy();
      discardDialog.current=null;
      setDraftDirty(false);setCharacterWork(null);setError(null);setSession(null);setStatus('login');
    });
  },[refresh]);
  useEffect(()=>{
    if(!pending)return;
    const protect=event=>{event.preventDefault();event.returnValue='';};
    window.addEventListener('beforeunload',protect);
    return ()=>window.removeEventListener('beforeunload',protect);
  },[pending]);
  const confirmDiscard=useCallback(action=>{
    if(!pending){action();return;}
    if(pending==='busy'){message.info('Hãy chờ thao tác trên hồ sơ hoàn tất.');return;}
    if(discardDialog.current)return;
    discardDialog.current=modal.confirm({
      title:'Bỏ thay đổi chưa lưu?',
      content:section==='characters'?'Các chỉnh sửa và ảnh mới nhập của hồ sơ này chưa được lưu.':
        'Bạn đang có bản nháp trong AI điều phối tác vụ.',
      okText:'Bỏ thay đổi',cancelText:'Ở lại chỉnh sửa',
      okButtonProps:{danger:true},autoFocusButton:'cancel',
      onOk:()=>{
        if(section==='characters')setCharacterWork(null);
        else setDraftDirty(false);
        action();
      },
      afterClose:()=>{discardDialog.current=null;},
    });
  },[message,modal,pending,section]);
  useEffect(()=>{
    const update=()=>{
      const next=parseSection(window.location.hash);
      if(next===section)return;
      if(!pending){setSection(next);return;}
      window.history.replaceState(null,'',hashFor(section));
      confirmDiscard(()=>{
        window.history.replaceState(null,'',hashFor(next));
        setSection(next);
      });
    };
    window.addEventListener('hashchange',update);
    return ()=>window.removeEventListener('hashchange',update);
  },[section,pending,confirmDiscard]);
  const navigate=next=>{
    setMobileNavOpen(false);
    if(next===section)return;
    confirmDiscard(()=>{
      window.history.pushState(null,'',hashFor(next));
      setSection(next);
    });
  };
  const mutate=async(path,body,{inlineError=false}={})=>{
    if(!session?.csrf)throw new Error('Phiên Owner chưa sẵn sàng');
    setBusy(true);
    try{
      const result=await api(path,{method:'POST',body,csrf:session.csrf});
      setError(null);return result;
    }catch(e){
      if(inlineError)throw e;
      setError(e);return null;
    }
    finally{setBusy(false);}
  };
  const login=async({code})=>{
    setBusy(true);setError(null);
    try{await api('/api/login',{method:'POST',body:{code}});await refresh(true);}
    catch(e){setError(e);}
    finally{setBusy(false);}
  };
  if(status==='loading')return <div className="loading-screen"><Spin size="large"/><Text>Đang kết nối AgentForge…</Text></div>;
  if(status==='login')return <Login onLogin={login} error={error} busy={busy}/>;
  if(status==='offline')return <div className="loading-screen"><Alert type="error" showIcon
    message="Không kết nối được backend local" description={requestError(error)}
    action={<Button onClick={()=>refresh()}>Thử kết nối lại</Button>}/></div>;
  const group=groupFor(section);
  const tabs=tabsFor(group);
  let page;
  switch(section){
    case 'media-studio':page=<MediaStudio onNavigate={navigate} mutate={mutate}/>;break;
    case 'characters':page=<CharacterLibrary mutate={mutate} onNavigate={navigate} setPending={setCharacterWork}/>;break;
    case 'projects':page=<Projects/>;break;
    case 'models':page=<ModelHub mutate={mutate}/>;break;
    case 'orchestrator':page=<Orchestrator mutate={mutate} dirty={draftDirty} setDirty={setDraftDirty}/>;break;
    case 'environment':page=<Environment onNavigate={navigate} mutate={mutate}/>;break;
    case 'channels':page=<Publishing mutate={mutate}/>;break;
    default:page=<Overview onNavigate={navigate}/>;break;
  }
  const sidebar=<>
    <div className="af-brand">
      <span className="af-brand-mark" aria-hidden="true">Af<span>.</span></span>
      <div><strong>AgentForge</strong><small>FILM WORKSPACE</small></div>
    </div>
    <div className="af-sidebar-label">KHÔNG GIAN LÀM VIỆC</div>
    <Menu theme="dark" mode="inline" selectedKeys={[group]} items={MENU_ITEMS}
      onClick={({key})=>navigate(defaultSection(key))}/>
    <div className="af-sidebar-bottom">
      <span className="af-sidebar-bottom-indicator"/>
      <div><strong>Phiên Owner</strong><small>AgentForge local</small></div>
    </div>
  </>;
  return <Layout className="app-shell" style={{minHeight:'100vh'}}>
    <Sider className="af-sidebar" breakpoint="lg" collapsedWidth="0" width={224}
      onBreakpoint={narrow=>{if(!narrow)setMobileNavOpen(false);}}
      trigger={null}>{sidebar}</Sider>
    <Drawer className="af-mobile-drawer" placement="left" width={256} title="Điều hướng"
      open={mobileNavOpen} onClose={()=>setMobileNavOpen(false)}>
      {sidebar}
    </Drawer>
    <Layout className="af-main-layout">
      <Header className="app-header">
        <div className="af-header-left">
          <Button className="af-mobile-nav-toggle" aria-label="Mở điều hướng"
            icon={<MenuOutlined/>} onClick={()=>setMobileNavOpen(true)}/>
          <div className="af-header-title">
            <span>Không gian sản xuất</span><strong>{labelFor(section)}</strong>
          </div>
        </div>
        <Space className="af-header-actions" size={10}>
          <Button icon={<ReloadOutlined/>} aria-label="Kiểm tra đăng nhập" title="Kiểm tra đăng nhập" onClick={()=>confirmDiscard(()=>refresh())}><span className="af-utility-label">Kiểm tra đăng nhập</span></Button>
          <Button icon={mode==='dark'?<SunOutlined/>:<MoonOutlined/>}
            aria-label={mode==='dark'?'Sáng':'Tối'} title={mode==='dark'?'Bật nền sáng':'Bật nền tối'}
            onClick={toggle}><span className="af-utility-label">{mode==='dark'?'Sáng':'Tối'}</span></Button>
        </Space>
      </Header>
      <Content className="af-content">
        <div className="af-page-container">
          {tabs.length>1&&<Tabs className="af-section-tabs" activeKey={section}
            items={tabs.map(t=>({key:t.key,label:t.label}))} onChange={navigate}/>}
          {error&&<Alert closable showIcon type="error" message={requestError(error)}
            onClose={()=>setError(null)} style={{marginBottom:16}}/>}
          <ScreenBoundary key={section}><Suspense fallback={<div className="loading-screen"><Spin/><Text>Đang tải màn hình…</Text></div>}>{page}</Suspense></ScreenBoundary>
        </div>
      </Content>
    </Layout>
  </Layout>;
}
