import {clock} from '../strategies/minute-engine.js';
import {resolveVideo,unavailable} from './video-source.js';
import {recognize} from './video-transcript.js';
import {AppError} from '../errors.js';
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,readdirSync,renameSync,rmSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {z} from 'zod';
import type {Draft} from '../bots/workshop.js';
import {metrics} from '../bots/studio-results.js';
import type {TrialSummary} from '../strategies/creation-history.js';
import {readMaterial,type Material,publicAddress} from './article.js';

export class PublicMaterials{
  constructor(private data?:string){}
  private async load(url:string,key:string):Promise<Material>{
    const root=this.data?join(this.data,'..'):process.cwd();
    const dir=this.data&&join(this.data,'video-transcripts');
    const file=dir&&join(dir,createHash('sha256').update(key).digest('hex')+'.md');
    if(file&&existsSync(file)){
      const [platform,kind,...lines]=readFileSync(file,'utf8').split('\n');
      if(platform&&(kind==='系统口播转写'||kind==='在线字幕')&&lines.length)
        return {platform,kind,url,text:lines.join('\n')};
    }
    try{
      const source=await resolveVideo(new URL(url),root);
      if(!source)return await readMaterial(url);
      const result='audio' in source?await recognize(source,root):source;
      if(dir&&file){
        mkdirSync(dir,{recursive:true,mode:0o700});
        const temp=file+'.'+randomUUID();
        writeFileSync(temp,[result.platform,result.kind,result.text].join('\n'),{mode:0o600});
        renameSync(temp,file);
      }
      return result;
    }catch(e){if(e instanceof AppError)throw e;throw unavailable();}
  }
  private recent=new Map<string,{expires:number;value:Promise<Material>}>();
  async read(owner:string,value:string){
    const url=publicAddress(value).href,key=JSON.stringify([owner,url]),now=Date.now();
    for(const [id,entry] of this.recent)if(entry.expires<=now)this.recent.delete(id);
    const hit=this.recent.get(key);
    if(hit)return hit.value;
    while(this.recent.size>=32)this.recent.delete(this.recent.keys().next().value!);
    const pending=this.load(url,key);
    this.recent.set(key,{value:pending,expires:now+360000});
    try{return await pending;}catch(e){if(this.recent.get(key)?.value===pending)this.recent.delete(key);throw e;}
  }
}
export type ReportInfo={id:string;created:number;title:string;origin:string;through:string;total:number;annual:number;dd:number};
export type Seed={draft:Draft;brief:string;origin:string};
const escape=(v:unknown)=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
const pct=(n:number)=>n.toFixed(2)+'%';
function minuteNotes(t:TrialSummary){
 const m=t.minute;
 if(!m)return {intro:'',detail:new Map<string,string>()};
 const reasons=new Map<string,number>(),detail=new Map<string,string>();
 let mismatches=0,absent=0,checks=0;
 for(const d of m.records){
   for(const [k,v] of Object.entries(d.counts))reasons.set(k,(reasons.get(k)??0)+v);
   mismatches+=(d.audit.price??0)+(d.audit.volume??0);
   absent+=(d.audit.missing??0)+(d.audit.sparse??0);
   checks+=d.eligible;
   const lines=d.events.filter(e=>e.draw||e.gap||e.action!=='buy'&&e.action!=='sell').map(e=>{
     const x=e.details,a=e.draw;
     const evidence=(e.gap?' · '+escape(e.gap):'')+(a?' · '+(a.model==='depth-imbalance-v1'?
       (a.limit?'限价排队':'五档盘口')+'，买 '+a.bid+' / 卖 '+a.ask:a.model==='unknown-80-v1'?'缺盘口，假设成交率 80%':'估算容量')+
       ' · '+escape(new Date(Date.parse(a.at)+28800000).toISOString().slice(11,23))+
       ' · 概率 '+pct(100*a.probability)+' · 骰值 '+a.draw.toFixed(6)+' · '+(a.filled?'通过':'未通过'):'');
     return clock(e.time)+' '+escape(e.code)+'　'+escape(e.reason)+evidence+(x?.vwap?' · 新高 '+clock(x.highAt!)+' · 现价 '+x.price+
       ' · 均价 '+x.vwap.toFixed(3)+' · 涨幅 '+pct(x.change!)+ (m.rule.benchmark==='csi300'?' · 沪深300 ':' · 主板等权 ')+pct(x.market!)+' · 量比 '+x.ratio!.toFixed(2)+
       ' · 换手 '+pct(x.turn!)+' · 市值 '+x.cap!.toFixed(2)+' 亿':'');
   });
   const status=d.events.length?'已记录事件':d.counts['行情断档']||d.counts['缺参考或行情']?'可判断范围内无信号，存在缺数':'无信号';
   detail.set(d.date,'<br><small>'+status+' · 主板 '+d.universe+' · 涨停预筛 '+d.eligible+' · 参考资料受限 '+d.uncertain+
     (d.estimated?' · 成交额估算':'')+'</small><br>'+escape(Object.entries(d.counts).map(([k,v])=>k+' '+v).join(' / '))+
     (lines.length?'<br>'+lines.join('<br>'):''));
 }
 const compare=m.alternatives?.length?'<h2>固定规则对照</h2>'+m.alternatives.map(a=>'<p>'+escape(a.label)+'　累计 '+pct(a.total)+
   '　年化 '+pct(a.annual)+'　回撤 '+pct(a.dd)+'　成交 '+a.trades+' 笔</p>').join(''):'';
 const distribution=m.simulation;
 const range=(values:number[],digits:number,scale=1)=>{
   const list=[...values].sort((a,b)=>a-b);
   return [.05,.50,.95].map(q=>{
     const k=(list.length-1)*q,lo=Math.floor(k),f=k-lo;
     return (scale*(list[lo]!*(1-f)+list[Math.ceil(k)]!*f)).toFixed(digits);
   });
 };
 const table=(name:string,cells:string[])=>'<tr><th>'+name+'</th>'+cells.map(c=>'<td>'+c+'</td>').join('')+'</tr>';
 const queued=m.records.flatMap(d=>d.events.flatMap(e=>e.draw?.limit?[e.draw]:[]));
 const queuedResult=(side:'buy'|'sell')=>{
   const events=queued.filter(e=>e.side===side);
   return (side==='buy'?'涨停买入':'跌停卖出')+'通过 '+events.filter(e=>e.filled).length+' / '+events.length+' 次';
 };
 const panel=distribution?'<h2>成交概率与结果分布</h2><p>固定策略独立运行 '+distribution.paths+' 条资金路径。上方业绩与逐日账本固定显示第 0 条路径。</p>'+
   '<table><thead><tr><th>指标</th><th>第 5 百分位</th><th>中位数</th><th>第 95 百分位</th></tr></thead><tbody>'+
   table('期末净值',range(distribution.nav,4))+table('最大回撤（%）',range(distribution.dd,2,100))+
   table('买入次数',range(distribution.buys,0))+'</tbody></table>'+
   '<p>主路径共 '+distribution.draws+' 次判定，使用盘口 '+distribution.book+' 次，其中限价排队 '+distribution.limit+
   ' 次。概率介于 0 和 1 之间的判定 '+distribution.uncertain+' 次，全部判定中未通过 '+distribution.rejected+' 次。</p>'+
   (queued.length?'<p>'+queuedResult('buy')+'，'+queuedResult('sell')+'。按五档对手量除以同侧量估计概率，最高为 100%。无对手量按 0 处理，成交量另受可见档位和参与率约束。</p>':'')+
   '<p>主路径缺失或冲突 '+distribution.gaps+' 次，有 '+distribution.gapCounts.filter(n=>n>0).length+' 条路径遇到缺口，每条最多 '+Math.max(...distribution.gapCounts)+' 次。'+
   (distribution.allowEstimates?'允许用分钟成交容量估算缺失盘口，估算记录单列。':'未使用分钟成交容量代替缺失盘口。')+
   '五档来源 '+escape(distribution.source)+'。抽样范围只反映成交假设的影响，不能推断未来收益。随机种子 '+escape(distribution.seed)+'。</p>'+
   (distribution.gapExamples?.length?'<details><summary>查看各路径盘口问题样例</summary>'+distribution.gapExamples.map(escape).join('<br>')+'</details>':''):'';
 const intro='<h2>分钟研究 · '+escape(m.label)+' · '+(m.rule.benchmark==='csi300'?'沪深300同步分钟':'主板等权同步分钟')+'</h2><p>'+escape(m.scope)+'</p>'+
   '<p>预筛 '+checks+' 个股票日，入场信号 '+m.signals+' 个，受阻记录 '+m.missed+' 条，截断重放 '+m.prefixes+' 次。'+
   '成交额估算涉及 '+m.proxies+' 天，分钟缺失或稀疏 '+absent+' 个股票日，收盘或总量对账差异 '+mismatches+' 项。'+
   '仅处理已核验的现金分派。缺少逐笔排队顺序，分派与送转仍需复核。</p>'+panel+compare+
   '<details><summary>未通过的条件</summary>'+[...reasons].sort((a,b)=>b[1]-a[1]).map(([k,v])=>'<p>'+escape(k)+'<span>'+v+'</span></p>').join('')+
   '<small>同股同日按首个失效条件或当日通过的最远一步统计。全程证据指纹 '+escape(m.digest)+'</small></details>';
 return {intro,detail};
}
export function board(r:ReportInfo,seed:Seed,t:TrialSummary){
 const notes=minuteNotes(t);
 const {title,origin,total,annual,dd}=r;
 const days=t.daily!;
 let peak=1e6;
 const points=days.map(d=>{
   peak=Math.max(peak,d.equity!);
   return {...d,gain:d.equity!/10000-100,loss:100*(d.equity!/peak-1)};
 });
 const plot=(name:string,field:'gain'|'loss',color:string)=>{
   const values=points.map(p=>p[field]),max=Math.max(0,...values),min=Math.min(0,...values);
   const y=(n:number)=>18+122*(max-n)/(max-min||1);
   const coords=values.map((v,i)=>(500*i/(values.length-1)).toFixed(1)+','+y(v).toFixed(1));
   return '<figure><figcaption>'+name+'<span>'+pct(min)+' 至 '+pct(max)+'</span></figcaption><svg role="img" aria-label="'+name+'" viewBox="0 0 500 156"><path d="M0 '+y(0)+'h500" stroke="#bdcbc6" stroke-dasharray="4 4"/><polyline fill="none" stroke="'+color+'" stroke-width="2" points="'+coords.join(' ')+'"/>'+
     points.map((d,i)=>'<circle cx="'+coords[i]!.split(',')[0]+'" cy="'+y(d[field])+'" r="4" fill="transparent"><title>'+escape(d.date)+'　'+pct(d[field])+'</title></circle>').join('')+
     '</svg><footer>'+escape(t.from)+'<span>'+escape(t.through)+'</span></footer></figure>';
 };
 const rows=new Map<string,typeof points>();
 for(const p of points){const key=p.date.slice(0,7);if(!rows.has(key))rows.set(key,[]);rows.get(key)!.push(p);}
 const stress=t.stress;
 const yearly=new Map<string,number>();
 for(const d of points)yearly.set(d.date.slice(0,4),d.equity!);
 let previous=1e6;
 const split=[...yearly].map(([year,end])=>{
   const change=pct((end/previous-1)*100);previous=end;
   return '<p>'+escape(year)+' 年<span>'+change+'</span></p>';
 }).join('');
 const summary=t.trades?'本期'+(total>=0?'盈利':'亏损')+' '+Math.abs(t.equity!-1e6).toFixed(2)+' 元，期末持有 '+days.at(-1)!.holdings+' 只证券。':'整个区间保持空仓，不能据此判断策略盈利能力。';
 const strengths=!t.trades?'本次没有成交。规则可以逐日检查，暂无盈利能力的证据。':
   (total>0?'扣除模拟交易成本后，区间净值增长 '+pct(total)+'。':'明确的进出场规则留下了可逐日复核的交易记录。')+
   (stress?.segments.length===3?' 按时间等分三段，其中 '+stress.segments.filter(n=>n>0).length+' 段盈利。':'');
 const issues=!t.trades?'本期没有触发可成交的买卖。请检查筛选条件、候选与执行限制。':
   (total<=0?'本期没有取得正收益。':'')+'区间最大回撤 '+pct(dd)+'。'+(stress?
   '剔除最大贡献后的收益估算为 '+pct(stress.withoutBestPct)+'，交易成本翻倍后的估算为 '+pct(stress.doubledCostPct)+'。'+
   (stress.withoutBestPct<=0?'应关注单一盈利来源的依赖。':''):'');
 return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;"><title>'+escape(title)+' · 研究看板</title><style>'+
 'body{font:14px/1.7 system-ui;color:#182924;margin:auto;max-width:860px;padding:16px;background:#fff;overflow-wrap:anywhere}small,footer,figcaption span{color:#65716f}h1{font-size:23px;margin:6px 0}h2{font-size:16px;margin:20px 0 4px}p,figure{margin:4px 0 12px}figure{padding:10px 0}figcaption,summary{font-weight:600}span{float:right;font-weight:400}section{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin:16px 0}div{border-radius:12px;padding:10px;background:#f0f6f4;font-size:12px}b{display:block;font-size:clamp(14px,4vw,24px);color:#126b56;font-variant-numeric:tabular-nums}details{border-top:1px solid #dce4e2;padding:10px 0}summary{cursor:pointer}pre{font:inherit;white-space:pre-wrap}circle:hover{fill:#172c25}article{border-bottom:1px solid #eee;padding:8px 0}svg{width:100%}</style>'+
 '<small>CHIVES　 /　 验证想法　 /　 '+(t.years===3?'三年':t.years+' 年')+'历史模拟</small><h1>'+escape(title)+'</h1><small>'+escape(origin)+' · '+escape(t.from)+' 至 '+escape(t.through)+'</small>'+
 '<section>'+[['累计收益',total],['复合年化',annual],['最大回撤',dd]].map(([k,n])=>'<div>'+k+'<b>'+pct(n as number)+'</b></div>').join('')+'</section>'+
 '<p>'+summary+'</p><p>以 100 万元起步，逐日核验 '+t.days+' / '+t.expected+' 个结算日，成交 '+t.trades+' 笔，期末资产 '+t.equity!.toFixed(2)+' 元。'+(t.excludedCount?'数据受限 '+t.excludedCount+' 次。':'')+'</p>'+
 notes.intro+plot('累计收益','gain','#117861')+'<details><summary>查看回撤曲线</summary>'+plot('从净值高点回撤','loss','#c95345')+'</details>'+
 '<details><summary>按自然年分段（首尾可能不足一年）</summary>'+split+'</details>'+
 '<h2>可取之处</h2><p>'+strengths+'</p><h2>问题与局限</h2><p>'+issues+' 原材料可能晚于样本期，回放按当日可得数据执行。历史表现不能代表未来。</p>'+
 '<details><summary>材料解读与补充假设</summary><pre>'+escape(seed.brief)+'</pre></details><details><summary>实际执行的规则与仓位</summary><pre>'+escape(seed.draft.ready!.package.guide)+'\n'+escape(JSON.stringify(seed.draft.ready!.package.strategy.execution,null,2))+'</pre></details>'+
 '<h2>逐日账本</h2>'+[...rows].map(([month,ds])=>'<details><summary>'+escape(month)+'<span>'+ds.length+' 天 · '+pct(((ds.at(-1)!.equity!)/(points[points.indexOf(ds[0]!)-1]?.equity??1e6)-1)*100)+' · '+ds.reduce((n,d)=>n+d.fills.length,0)+' 笔成交</span></summary>'+ds.map(d=>'<article>'+escape(d.date)+'　净值 '+(d.equity!/1e6).toFixed(4)+'　现金 '+d.cash.toFixed(2)+'　持仓 '+d.holdings+' 只'+(notes.detail.get(d.date)??'')+(d.selected.length?'<br>拟买入　'+escape(d.selected.join('、')):'')+d.fills.map(f=>'<br>'+escape(f)).join('')+'</article>').join('')+'</details>').join('')+
 '<small>核验编号　'+escape(t.id)+'　仅供模拟研究，不创建账户。</small></html>';
}
export class StrategyReports{
 constructor(private data:string){}
 private dir(id:string){return join(this.data,'strategy-reports',z.uuid().parse(id));}
 private lookup(id:string,owner:string){
   const dir=this.dir(id);
   try{
     const {user,info}=JSON.parse(readFileSync(join(dir,'info.json'),'utf8'));
     if(user===owner&&info.id===id)return {dir,info:info as ReportInfo};
   }catch{/* missing or partial report */}
   throw Error('找不到本用户的研究看板。');
 }
 list(owner:string){
   const root=join(this.data,'strategy-reports');
   return (existsSync(root)?readdirSync(root):[]).flatMap(id=>{
     try{return [this.lookup(id,owner).info];}catch{return [];}
   }).sort((a,b)=>b.created-a.created);
 }
 read(id:string,owner:string){
   const {dir,info}=this.lookup(id,owner),path=join(dir,'report.html');
   return {info,path,html:readFileSync(path,'utf8')};
 }
 fork(id:string,owner:string):Seed{
   const {dir}=this.lookup(id,owner);
   return JSON.parse(readFileSync(join(dir,'source.json'),'utf8'));
 }
 save(owner:string,seed:Seed,t:TrialSummary){
   const id=randomUUID(),dir=this.dir(id),tmp=dir+'.partial';
   const info:ReportInfo={id,created:Date.now(),title:seed.draft.ready!.package.strategy.title,origin:seed.origin,through:t.through,...metrics(t)};
   const contents={'source.json':JSON.stringify(seed),'requirements.md':seed.brief,'report.html':board(info,seed,t),
    'info.json':JSON.stringify({user:owner,info}),'trial.json':JSON.stringify(t)};
   mkdirSync(tmp,{recursive:true,mode:0o700});
   try{
     for(const [key,value] of Object.entries(contents))writeFileSync(join(tmp,key),value,{mode:0o600});
     renameSync(tmp,dir);
   }catch(error){rmSync(tmp,{force:true,recursive:true});throw error;}
   return info;
 }
}
