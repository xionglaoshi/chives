import {createRoot} from 'react-dom/client';
import {MarkdownDocument} from './MarkdownDocument';
import './StrategyMarket.css';

// Direct package and market installs do not have a studio conversation.
export function reviewPublication(info:string,copy:{introduction:string;guide:string}){
  const dialog=document.createElement('dialog');
  dialog.className='strategy-detail strategy-guide-dialog';
  dialog.setAttribute('aria-label','创建前核对资料');
  document.body.append(dialog);
  const root=createRoot(dialog);
  return new Promise<boolean>(resolve=>{
    const cancel=()=>dialog.close();
    window.addEventListener('hashchange',cancel,{once:true});
    dialog.addEventListener('close',()=>{
      window.removeEventListener('hashchange',cancel);
      root.unmount();
      dialog.remove();
      resolve(dialog.returnValue==='create');
    },{once:true});
    root.render(<>
      <header className="strategy-guide__header">
        <div className="strategy-guide__title"><h2>创建前核对资料</h2><button type="button" onClick={cancel}>返回</button></div>
      </header>
      <p>{info}</p><p>{copy.introduction}</p>
      <MarkdownDocument>{copy.guide}</MarkdownDocument>
      <div className="strategy-guide__title"><p>确认后将接续模拟账户，并公开策略、资料和模拟历史。</p>
        <button type="button" onClick={()=>dialog.close('create')}>同意创建</button></div>
    </>);
    dialog.showModal();
  });
}
