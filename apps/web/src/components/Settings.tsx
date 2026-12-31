import {StrategyManagement} from './StrategyMarket';
import {PublicEntry} from './PublicEntry';
import {UserDataLibrary} from './UserDataLibrary';
import { ResponsiveNavigation } from './ResponsiveNavigation';
import {CapabilitiesDesk} from './CapabilitiesDesk';
import {TaskManagement} from './TaskManagement';
import {UserPortrait} from './UserPortrait';
import {settingsEnglish} from './deskLanguage';
import { appPath } from '../appPath';
import { useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';

import type {
  AppearanceSettingsDto,
  ChangeColorMode,
  DataLocationDto,
  ProactiveSettingsDto,
  RuntimeSettingsDto,
  SettingsTheme
} from '@chives/server/protocol';

import {
  fetchAppearance,
  fetchDataLocation,
  fetchProactiveSettings,
  fetchRuntimeSettings,
  revealDataLocation,
  restartWorkbench,
  saveAppearance,
  saveProactiveSettings,
} from '../api/client';
import {HostDesk} from './HostDesk';
import {Automation,PublicIdentitySync} from './Automation';
import { RuntimeProcesses } from './RuntimeProcesses';

import {ChannelSettings} from './ChannelSettings';
import {Row,Picker,ProfileCard,DisplayPrefs,Behavior,Backup,Updates,HelpDesk} from './DeskPanels';
import {desk,applyDesk,type Preferences} from './deskApi';
import {UsageBill} from './UsageBill';
import {SettingsNav,sections} from './SettingsNav';
import './SettingsDesk.css';
import { applyAppearance, DEFAULT_APPEARANCE, watchSystemTheme } from '../theme/appearance';
import { formatFileSize } from '../utils/deliverables';
import './Settings.css';
import '../styles/settings.css';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : '未知错误';
}

function initialAppearance(): AppearanceSettingsDto {
  if (typeof document === 'undefined') return DEFAULT_APPEARANCE;
  const root = document.documentElement.dataset;
  const theme = root['themePreference'];
  const changeColor = root['changeColor'];
  const validTheme =
    theme === 'dark' || theme === 'light' || theme === 'system' ? theme : DEFAULT_APPEARANCE.theme;
  const validColor =
    changeColor === 'red-up' || changeColor === 'green-up'
      ? changeColor
      : DEFAULT_APPEARANCE.changeColor;
  return { theme: validTheme, changeColor: validColor };
}

export interface SettingsProps {
  creatingFund?: boolean;
  ceoPortraitId?:string;
  onPortraitSaved?:()=>void;
  initializeModel?:boolean;
  onModelInitialized?:()=>void;
  onBrowserTest?:()=>void;
  onProactiveSaved?:(settings:ProactiveSettingsDto)=>void;
  onLayoutSaved?:(unified:boolean)=>void;
}

export function Settings({ creatingFund=false, ceoPortraitId='man-01',onPortraitSaved,onBrowserTest,onProactiveSaved,onLayoutSaved }: SettingsProps): ReactElement {
  const fromHash=()=>new URLSearchParams(window.location.hash.split('?')[1]).get('tab') ?? 'account';
  const [page,select]=useState(fromHash),[prefs,setPrefs]=useState<Preferences|null>(null),[deskError,deskErr]=useState('');
  const [savedNotice, setSavedNotice] = useState(0);
  const saveQueue = useRef(Promise.resolve());
  const showSaved = () => setSavedNotice(value => value + 1);
  useEffect(() => {
    if (!savedNotice) return;
    const timer = window.setTimeout(() => setSavedNotice(0), 2600);
    return () => window.clearTimeout(timer);
  }, [savedNotice]);

  function persist<T>(operation: () => Promise<T>, apply: (value: T) => void) {
    const result = saveQueue.current.then(async () => {
      apply(await operation());
      showSaved();
    });
    saveQueue.current = result.catch(() => {});
    return result;
  }
  useEffect(()=>{const update=()=>select(fromHash());window.addEventListener('hashchange',update);
    void desk<Preferences>('prefs').then(v=>{setPrefs(v);applyDesk(v);}).catch(e=>deskErr(e.message));
    return ()=>window.removeEventListener('hashchange',update);},[]);
  const go=(id:string)=>{window.location.hash='/settings?tab='+id;select(id);deskErr('');};
  const save=async(patch:Partial<Preferences>)=>{
    try {
      // Avatar data can exceed the browser's 64 KiB limit for keepalive requests.
      await persist(() => desk<Preferences>('prefs','PATCH',patch,patch.avatar === undefined), value => {
        setPrefs(value);
        applyDesk(value);
        if (patch.unifiedBotLayout !== undefined) onLayoutSaved?.(value.unifiedBotLayout !== false);
        deskErr('');
      });
    } catch(e) { deskErr(errorText(e)); throw e; }
  };
  const group=sections.find(g=>g.items.some(item=>item[0]===page))??sections[0]!;
  const item=group.items.find(item=>item[0]===page)??group.items[0]!;
  const [proactive, setProactive] = useState<ProactiveSettingsDto | null>(null);
  const [proactiveError, setProactiveError] = useState<string | null>(null);
  const [browserPermission,setBrowserPermission]=useState(()=>typeof Notification==='undefined'?'unsupported':Notification.permission);
  const [systemTestBusy,setSystemTestBusy]=useState(false);
  const [systemTestSubmitted,setSystemTestSubmitted]=useState(false);

  const [runtime, setRuntime] = useState<RuntimeSettingsDto | null>(null);
  const refreshRuntime=useRef<()=>void>(()=>{});
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [appearance, setAppearance] = useState<AppearanceSettingsDto>(initialAppearance);
  const [appearanceReady, setAppearanceReady] = useState(false);
  const [appearanceError, setAppearanceError] = useState<string | null>(null);
  const [data, setData] = useState<DataLocationDto | null>(null);
  const [dataError, setDataError] = useState<string | null>(null);
  const [dataBusy, setDataBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    // Requests this effect aborted itself (unmount, StrictMode re-run) are not errors worth showing.
    const report = (set: (message: string) => void) => (error: unknown) => {
      if (!signal.aborted) set(errorText(error));
    };
    void fetchProactiveSettings(signal)
      .then(setProactive)
      .catch(report(setProactiveError));
    void fetchAppearance(signal)
      .then((value) => {
        setAppearance(value);
        applyAppearance(value);
        setAppearanceReady(true);
      })
      .catch(report(setAppearanceError));
    void fetchDataLocation(signal)
      .then(setData)
      .catch(report(setDataError));
    return () => controller.abort();
  }, []);

  const [creatingLink,setCreatingLink]=useState(false);
  const [shortcutNote,setShortcutNote]=useState<{error:boolean;text:string}|null>(null);
  async function createShortcut(){
    setCreatingLink(true);setShortcutNote(null);
    try{
      await desk('desktop-shortcut','POST',{});
      setShortcutNote({error:false,text:english?'Chives is on your desktop. Open it in your default browser.':'桌面快捷方式已就绪。双击 Chives 即可在默认浏览器中打开工作台。'});
    }catch(e){setShortcutNote({error:true,text:errorText(e)});}
    finally{setCreatingLink(false);}
  }
  const [restarting, setRestarting] = useState(false);
  const [restartFeedback, setRestartFeedback] = useState<{ error: boolean; text: string } | null>(null);

  async function forceRestart() {
    if(!window.confirm(english?'Restart now? This may interrupt conversations and running tasks.':'强制重启可能中断当前会话与正在执行的任务，交易判断也会短暂暂停。确认重启？'))return;
    setRestarting(true);
    setRestartFeedback(null);
    try {
      await restartWorkbench();
      setRestartFeedback({ error: false, text: english ?
        'Restart requested. Status will refresh automatically.' : '已发出重启指令，进程状态会自动刷新。' });
    } catch (error) {
      setRestartFeedback({ error: true, text: errorText(error) });
    } finally {
      setRestarting(false);
    }
  }

  useEffect(() => {
    if (page !== 'kernels') return;
    let pending:AbortController|undefined;
    let disposed=false;
    const refresh = async () => {
      if (pending||document.hidden||disposed) return;
      const request=new AbortController();
      pending=request;
      // An unresolved connection must not block every subsequent polling interval.
      const timeout=window.setTimeout(()=>request.abort(),8_000);
      try {
        const value=await fetchRuntimeSettings(request.signal);
        if (!disposed&&!request.signal.aborted) {
          setRuntime(value);
          setRuntimeError(null);
        }
      } catch (error) {
        if (!disposed) setRuntimeError(errorText(error));
      } finally {
        window.clearTimeout(timeout);
        pending=undefined;
      }
    };
    void refresh();
    refreshRuntime.current=refresh;
    document.addEventListener('visibilitychange',refresh);
    const timer = window.setInterval(() => void refresh(), 10_000);
    return () => {
      disposed=true;
      document.removeEventListener('visibilitychange',refresh);
      window.clearInterval(timer);
      pending?.abort();
    };
  }, [page]);


  useEffect(() => {
    applyAppearance(appearance);
  }, [appearance]);

  useEffect(() => {
    if (appearance.theme !== 'system') return undefined;
    return watchSystemTheme(() => applyAppearance(appearance));
  }, [appearance]);

  const saveProactive = async (patch: Partial<ProactiveSettingsDto>): Promise<void> => {
    setProactiveError(null);
    try {
      await persist(() => saveProactiveSettings(patch), saved => {
        setProactive(saved);
        onProactiveSaved?.(saved);
      });
    } catch (error) {
      setProactiveError(errorText(error));
    }
  };

  const requestBrowserPermission = async (): Promise<void> => {
    if(typeof Notification==='undefined'||Notification.permission!=='default')return;
    try {setBrowserPermission(await Notification.requestPermission());}
    catch {setBrowserPermission('unsupported');}
  };
  const toggleBrowserNotify = async (next: boolean): Promise<void> => {
    if(next)await requestBrowserPermission();
    await saveProactive({browserNotify:next});
  };
  const testSystemNotification = async (): Promise<void> => {
    setSystemTestBusy(true);
    setSystemTestSubmitted(false);
    setProactiveError(null);
    try {
      await desk('system-notification-test','POST',{});
      setSystemTestSubmitted(true);
    } catch (error) {setProactiveError(errorText(error));}
    finally {setSystemTestBusy(false);}
  };

  const changeAppearance = async (patch: Partial<AppearanceSettingsDto>): Promise<void> => {
    setAppearanceError(null);
    try {
      await persist(() => saveAppearance(patch), setAppearance);
    } catch (error) {
      setAppearanceError(errorText(error));
    }
  };

  const handleRevealData = async (): Promise<void> => {
    setDataBusy(true);
    setDataError(null);
    try {
      await revealDataLocation();
    } catch (error) {
      setDataError(errorText(error));
    } finally {
      setDataBusy(false);
    }
  };

  const english=prefs?.locale==='en-US';
  return (
    <div className={creatingFund ? "desk-settings desk-fund-studio" : "desk-settings"}>
    <div className="desk-save-status" aria-live="polite" aria-atomic="true">
      {savedNotice > 0 && <span key={savedNotice}>设置已保存</span>}
    </div>
    {!creatingFund && <ResponsiveNavigation label={english ? 'Settings navigation' : '设置目录'} shortLabel={english ? 'Menu' : '目录'} closeLabel={english ? 'Close menu' : '关闭目录'}>
      {close => <SettingsNav page={page} english={english} go={id => { close(); go(id); }}/>}
    </ResponsiveNavigation>}
    <section className="desk-content" key={page} data-page={page}><div className="desk-page">{page!=='history'&&<header className="desk-header">
      {page === 'kernels' ? <div className="desk-kernel-heading">
      <h2>{english?(settingsEnglish[item[0]!]?.[0]??item[1]):item[1]}</h2>
      <details className="runtime-tools"><summary>{english?'Maintenance':'维护操作'}</summary>
      <div className="desk-kernel-actions">
      <button type="button" className="desk-restart" disabled={creatingLink} onClick={()=>void createShortcut()}>
        {creatingLink?(english?'Creating…':'正在创建…'):(english?'Create desktop shortcut':'创建桌面快捷方式')}
      </button>
      {runtime?.canRestartWorkbench && <button type="button" className="desk-restart desk-restart--force" disabled={restarting}
        onClick={() => void forceRestart()}>
        {restarting ? (english ? 'Restarting…' : '正在重启…') : (english ? 'Force restart' : '强制重启')}
      </button>}
      </div></details>
    </div> : <h2>{english?(settingsEnglish[item[0]!]?.[0]??item[1]):item[1]}</h2>}<p>{english?(settingsEnglish[item[0]!]?.[1]??item[2]):item[2]}</p></header>}
    {deskError&&<p role="alert">{deskError}</p>}
    {page==='account'&&<PublicIdentitySync profile={uid=>prefs&&<ProfileCard uid={uid} p={prefs} save={save}/>}/>}
    {page==='history'&&<UserDataLibrary title={english?(settingsEnglish.history?.[0]??'用户数据'):'用户数据'}/>}
    {page==='public-entry'&&<PublicEntry/>}
    {page==='billing'&&<UsageBill/>}
    {page==='channels'&&<ChannelSettings onSaved={showSaved}/>}
    {page==='capabilities'&&<CapabilitiesDesk onSaved={showSaved}/>}
    {page==='strategies'&&<StrategyManagement footer={<details className="host-desk limits-panel"><summary>Bot 自动运行与调用上限</summary><Automation/></details>}/>}
    {page==='models'&&<HostDesk/>}
    {page==='help'&&<HelpDesk/>}
    {page==='updates'&&<div className="desk-updates"><Updates/></div>}
    {(page==='chat'||page==='permissions')&&prefs&&<Behavior p={prefs} save={save} page={page}/>}
    {page==='permissions'&&<>
      <Row title="允许Bot开启自动分析" hint="行情、盯盘或定时任务可自动调用模型，每日不限次数。关闭后仍可手动发起分析。">
        <input id="settings-auto-analysis" aria-label="允许Bot开启自动分析" type="checkbox" role="switch"
          checked={proactive?.autoAnalysis ?? false} disabled={proactive === null}
          onChange={event=>void saveProactive({autoAnalysis:event.currentTarget.checked})}/>
      </Row>
      <Row title="观察模式" hint="记录行情触发，暂停自动分析和定时运行。关闭后按原计划继续。">
        <input type="checkbox" role="switch" aria-label="观察模式" checked={proactive?.observeOnly??false}
          disabled={!proactive} onChange={event=>void saveProactive({observeOnly:event.currentTarget.checked})}/>
      </Row>
      {proactiveError&&<p role="alert">{proactiveError}</p>}
    </>}
    {page==='backup'&&<Backup/>}
    {page==='risk'&&<UserPortrait ceoPortraitId={ceoPortraitId} {...(onPortraitSaved?{onSaved:onPortraitSaved}:{})}/>}
        {page==='messages'&&<section className="settings__section" aria-labelledby="settings-proactive">
          <h2 className="settings__section-title" id="settings-proactive">
            主动消息
          </h2>
          {proactiveError === null ? null : (
            <div className="settings__status settings__status--error" role="alert">
              {proactiveError}
            </div>
          )}

          <div className="settings__row">
            <span className="settings__row-text">
              <span className="settings__row-label">允许 Bot 主动发消息</span>
              <span className="settings__row-hint">关闭后暂停可选主动服务和消息弹窗。常驻任务仍在工作台保留汇报和日志。</span>
            </span>
            <input
              type="checkbox"
              role="switch"
              aria-label="允许 Bot 主动发消息"
              checked={proactive?.enabled ?? false}
              disabled={proactive === null}
              onChange={event => void saveProactive({ enabled: event.currentTarget.checked })}
            />
          </div>



          <div className="settings__row">
            <span className="settings__row-text">
              <span className="settings__row-label">浏览器通知</span>
              <span className="settings__row-hint">页面打开时提醒。{browserPermission==='granted'?'浏览器已授权系统弹窗。':browserPermission==='default'?'可授权系统弹窗，也可在页面中显示。':'当前浏览器使用页面内弹窗。'}</span>
            </span>
            <input
              type="checkbox"
              role="switch"
              aria-label="浏览器通知"
              checked={proactive?.browserNotify ?? false}
              disabled={proactive === null}
              onChange={event => void toggleBrowserNotify(event.currentTarget.checked)}
            />
            <button type="button" disabled={!proactive?.browserNotify} onClick={onBrowserTest}>测试浏览器通知</button>
            {browserPermission==='default'&&<button type="button" onClick={()=>void requestBrowserPermission()}>授权浏览器通知</button>}
          </div>

          <div className="settings__row">
            <span className="settings__row-text">
              <span className="settings__row-label">系统通知</span>
              <span className="settings__row-hint">网页通知未接管时，通过工作台所在电脑的系统通知提醒。</span>
            </span>
            <input
              type="checkbox"
              role="switch"
              aria-label="系统通知"
              checked={proactive?.systemNotify ?? false}
              disabled={proactive === null}
              onChange={event => void saveProactive({ systemNotify: event.currentTarget.checked })}
            />
            <button type="button" disabled={!proactive?.systemNotify||systemTestBusy} onClick={()=>void testSystemNotification()}>测试系统通知</button>
          </div>

          <div className="settings__row">
            <span className="settings__row-text">
              <span className="settings__row-label">任务汇报</span>
              <span className="settings__row-hint">各 Bot 在自己的对话里汇报。总顾问的所有任务汇报（含盯盘）也会发到已启用的通讯频道。请在「通讯频道」管理接收会话。</span>
            </span>
          </div>

          {systemTestSubmitted&&<p role="status">已向系统提交通知，可在通知中心查看。</p>}
          <div className="settings__row">
            <span className="settings__row-text">
              <span className="settings__row-label">只通知重要及以上</span>
              <span className="settings__row-hint">普通消息只进铃铛列表，不弹窗（默认开）。</span>
            </span>
            <input
              type="checkbox"
              role="switch"
              aria-label="只通知重要及以上"
              checked={proactive?.importantOnly ?? false}
              disabled={proactive === null}
              onChange={event => void saveProactive({ importantOnly: event.currentTarget.checked })}
            />
          </div>

        </section>}

    {page==='tasks'&&<TaskManagement onSaved={showSaved}/>}
        {page === 'kernels' && <>
          {shortcutNote&&<p role={shortcutNote.error?'alert':'status'}>{shortcutNote.text}</p>}
          {restartFeedback && <p role={restartFeedback.error ? 'alert' : 'status'}>{restartFeedback.text}</p>}
          <RuntimeProcesses runtime={runtime} error={runtimeError} refresh={()=>refreshRuntime.current()}/>
        </>}
        {page==='appearance'&&<section className="settings__section" aria-labelledby="settings-appearance">
          <h2 className="settings__section-title" id="settings-appearance">
            外观与数据
          </h2>
          {appearanceError === null ? null : (
            <div className="settings__status settings__status--error" role="alert">
              {appearanceError}
            </div>
          )}

          <Row title="布局统一" hint="开启后所有 Bot 共用工作台与会话区的比例。关闭后各自记住比例。">
            <input type="checkbox" role="switch" aria-label="布局统一" disabled={!prefs}
              checked={prefs?.unifiedBotLayout !== false}
              onChange={event=>void save({unifiedBotLayout:event.currentTarget.checked}).catch(()=>{})}/>
          </Row>
          <Row title="主题">
            <Picker label="主题" value={appearance.theme} disabled={!appearanceReady}
              choices={ [['dark','深色'],['light','浅色'],['system','跟随系统']] }
              onChange={value=>void changeAppearance({theme:value as SettingsTheme})}/>
          </Row>
          <Row title="涨跌颜色" hint="同时始终显示 ▲▼ 符号">
            <Picker label="涨跌颜色" value={appearance.changeColor} disabled={!appearanceReady}
              choices={ [['red-up','红涨绿跌'],['green-up','绿涨红跌']] }
              onChange={value=>void changeAppearance({changeColor:value as ChangeColorMode})}/>
          </Row>

          {prefs&&<DisplayPrefs p={prefs} save={save}/>}
        </section>}
        {page==='backup'&&<section className="settings__section">
          <div className="settings__row">
            <div className="settings__row-text">
              <span className="settings__row-label">数据位置</span>
              <span className="settings__path">{data?.path ?? '读取中…'}</span>
              <span className="settings__row-hint">
                {data === null ? '' : `占用 ${formatFileSize(data.bytes)}`}
              </span>
            </div>
            <div className="settings__actions">
              <button
                type="button"
                className="settings__button"
                disabled={dataBusy}
                onClick={() => void handleRevealData()}
              >
                在文件管理器中显示
              </button>
              {appPath('/') !== '/' && (
                <form method="post" action={appPath('/logout')}>
                  <button type="submit" className="settings__button">退出登录</button>
                </form>
              )}
            </div>
          </div>
          {dataError === null ? null : (
            <div className="settings__status settings__status--error" role="alert">
              {dataError}
            </div>
          )}

          <p className="settings__note">
            用户数据保存在本机。宿主 Agent 可能将任务所需资料发送给模型服务。公开 Bot 的策略、研究与模拟交易会同步到市场。Chives 不连接真实券商。
          </p>
        </section>}
      </div></section>
    </div>
  );
}
