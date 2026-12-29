import {useEffect,useState} from 'react';
import {desk} from './deskApi';
import './StrategyReport.css';

export type ReportInfo={id:string;created:number;title:string;origin:string;through:string;total:number;annual:number;dd:number};
type Report={info:ReportInfo;html:string;path:string};
export const studio=<T,>(data:object)=>desk<T>('bot-workshop','POST',data);
export const studioLink=(id?:string)=>'#/settings?tab=strategies&create=fund'+(id?'&session='+encodeURIComponent(id):'');
export const unreadable='链接不可读，请检查该链接是否可由AI读取';
export function Sources(){
 return <div className="idea-sources">
   <b>可尝试解析公开内容</b>
   <p>东方财富、雪球、知乎、今日头条、微信公众号、小红书的公开正文，以及公开视频字幕或文字稿。哔哩哔哩和抖音可尝试用 Mac 系统转写独立音轨，抖音需要 Chrome 或 Chromium。微信视频号仅限公开文字稿或字幕。</p>
   <p>不下载视频。仅有标题、需登录或无公开文字时，请在创建会话粘贴原文或上传文字稿。</p>
 </div>;
}
export function StrategyReport({id}:{id:string}){
 const [report,set]=useState<Report>();
 const [error,fail]=useState('');
 const [attempt,retry]=useState(0);
 useEffect(()=>{
   let alive=true;
   void studio<Report>({action:'report',reportId:id}).then(r=>{if(alive)set(r);}).catch(e=>{if(alive)fail(String(e));});
   return ()=>{alive=false;};
 },[id,attempt]);
 if(error)return <div role="alert">{error}<button onClick={()=>{fail('');retry(n=>n+1);}}>重试</button></div>;
 if(!report||report.info.id!==id)return <p role="status">正在读取研究看板…</p>;
 function download(){
   const a=document.createElement('a');
   a.href=URL.createObjectURL(new Blob([report!.html],{type:'text/html;charset=utf-8'}));
   a.download='Chives-研究看板-'+id+'.html';a.click();
   window.setTimeout(()=>URL.revokeObjectURL(a.href),1000);
 }
 return <section className="idea-board">
   <iframe title="三年历史模拟研究看板" sandbox="" srcDoc={report.html}/>
   <footer><button type="button" onClick={download}>保存 HTML 副本</button><details><summary>本地文件位置</summary>{report.path}</details></footer>
 </section>;
}
