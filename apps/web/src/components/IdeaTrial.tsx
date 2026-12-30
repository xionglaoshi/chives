import {describeRule,ops} from './IdeaRule';
import {Picture} from './IdeaCard';
import {IdeaWatches} from "./IdeaWatches";
import {IdeaReplay} from "./IdeaReplay";
import {useEffect,useState} from 'react';
import {desk} from './deskApi';

export type Rule={metric:string;period:number;compare:string;filter:string;length:number;op:string;threshold:number};
type Settings={vote?:string;blind?:boolean;claim:number;rule:Rule;codes:string[];start:string;end:string;window:number};
type Check={value:number|null;limit:number|null;passed?:boolean|null};
type Evidence={base:Check[];filters:Check[]};
type Sample=Evidence&{index:number};
type Event={code:string;date:string;change:number|null;selected:boolean|null;status:string};
type Group={count:number;valid:number;up:number;average:number|null;median:number|null;stocks:number;days:number};
export type Setup=Omit<Settings,'claim'>&{snapshot:string};
type Quality={suspended:number;symbols:number;unquoted:string[];archived:number;recovered:string[];gaps:number;unknown:number;repeats:number;
 immature:number;missingWindow:number;groups:Record<string,{lower:number|null;upper:number|null;worst:number|null;equalDay:number|null;days:number}>};
type Report={quality?:Quality;inputDigest?:string;marks:{code:string;date:string}[];snapshot:string;timeline:{label:string;count:number;valid:number;average:number|null}[];published?:string;locked:string;imported:string;books:{digest:string;mode:string;created:string}[];trial:string;revision:number;settings:Settings;events:Event[];coverage:string;checked:number;digest:string;summary:Record<string,Group>};
type Past={trial:string;revision:number;created:string;revealed:string|null};
type Item={withdrawn?:boolean;role:string;kind:string;quote:string;proposal?:Rule|null};
const example:Rule={metric:'prior_high',period:20,compare:'gt',filter:'volume_ratio',length:5,op:'gte',threshold:1.5};
const metrics:Record<string,string>={prior_high:'此前最高价',prior_low:'此前最低价',sma:'含当日均价'};
const factors:Record<string,string>={volume_ratio:'当日量 / 前期均量',return:'区间涨幅（小数）'};
const groups:Record<string,string>={all:'全部基础信号',included:'通过筛选',excluded:'未通过',unknown:'条件缺数'};
const n=(v:number|null)=>v===null?'缺数':String(+v.toFixed(5));
const pct=(v:number|null)=>v===null?'—':v.toFixed(2)+'%';
function evidence(a:Evidence,r:Rule,vote?:string){
 const rows=vote?[a.base[0],...a.filters]:[a.base[0],a.filters[0]];
 const labels=vote?['唐奇安 · 收盘与前 55 日最高价','NR7 · 量比','NR7 · 昨日振幅与七日最窄振幅','NR7 · 收盘与昨日最高价']:['收盘',factors[r.filter]];
 const signs=vote?['＞','≥','＝','＞']:[ops[r.compare],ops[r.op]];
 return rows.map((c,i)=>c?<div key={i}>{labels[i]} · {n(c.value)} {signs[i]} {n(c.limit)}
   {c.passed!==undefined&&'　'+(c.passed===null?'缺数':c.passed?'满足':'未满足')}
   {vote&&i===1&&a.filters.length===1&&'（旧版只存综合判断，请重新试算查看分项）'}</div>:null);
}
export function IdeaTrial({id,revision,claims,setup,missing=[],pinned,partner,combine}:{pinned?:boolean;partner?:{id:string;revision:number;source:{title:string};claims:Item[]}|null;combine?:(index:number,filter:number,rule:Rule)=>void;missing?:string[];setup?:Setup|undefined;id:string;revision:number;claims:Item[]}){
 const valid=claims.map((c,i)=>({c,i})).filter(({c})=>!c.withdrawn&&c.role==='作者'&&['选股','交易'].includes(c.kind));
 const [claim,choose]=useState(valid[0]?.i??0);
 const [rule,set]=useState(claims[claim]?.proposal??example);
 const [vote,voting]=useState('');
 const [templates,pool]=useState<{title:string;rules:string}[]>([]);
 const [blind,hold]=useState(false);
 const [codes,symbols]=useState(setup?.codes.join(',')??'');
 const [start,from]=useState(setup?.start??'');
 const [end,to]=useState(setup?.end??'');
 const [window,period]=useState(setup?.window??5);
 const [busy,wait]=useState(false);
 const [error,notice]=useState('');
 const [past,history]=useState<Past[]>([]);
 const [quiz,practice]=useState<{trial:string;samples:Sample[]}>();
 const [report,result]=useState<Report>();
 const [baseline,pin]=useState<Report>();
 const [picked,pick]=useState<number>();
 const [audit,explain]=useState<Evidence&{reason:string;code:string;date:string}>();
 const [symbol,stock]=useState('');
 const [day,date]=useState('');
 const [page,flip]=useState(0);
 const call=<T,>(action:string,fields:object={})=>desk<T>('ideas','POST',{id,action,...fields});
 useEffect(()=>{
   let active=true;
   void desk<{items:Past[]}>('ideas','POST',{id,action:'experiments'}).then(r=>{if(active)history(r.items);}).catch(e=>{if(active)notice(String(e));});
   return ()=>{active=false;};
 },[id]);
 async function perform(fn:()=>Promise<void>){
   wait(true);notice('');
   try{await fn();}catch(e){notice(String(e));}finally{wait(false);}
 }
 function clear(){practice(undefined);result(undefined);pick(undefined);explain(undefined);flip(0);}
 async function load(trial:string,action:'practice'|'reveal'){
   if(action==='practice')practice(await call('practice',{trial}));
   else {
     const data=await call<Report>('reveal',{trial});
     const s=data.settings;
     voting(s.vote??"");result(data);set(s.rule);symbols(s.codes.join(','));from(s.start);to(s.end);period(s.window);hold(false);
     if(data.revision===revision)choose(s.claim);
   }
   history((await call<{items:Past[]}>('experiments')).items);
 }
 function run(){
   clear();
   const settings={vote:vote||undefined,blind,rule,claim,start,end,window,codes:codes.toUpperCase().trim().split(/[，,、\s]+/)};
   void perform(async()=>{
     practice(await call('trial',{revision,settings,confirmed:true}));
     history((await call<{items:Past[]}>('experiments')).items);
   });
 }
 function inspect(code:string,d:string){
   void perform(async()=>explain(await call('explain',{trial:report?.trial,code,date:d})));
 }
 function select(field:'metric'|'compare'|'filter'|'op',map:Record<string,string>,label:string){
   return <select aria-label={label} value={rule[field]} onChange={e=>set({...rule,[field]:e.target.value})}>{Object.entries(map).map(([v,t])=><option key={v} value={v}>{t}</option>)}</select>;
 }
 function number(field:'period'|'length'|'threshold',label:string){
   return <input type="number" aria-label={label} step={field==='threshold'?'any':1} value={Number.isNaN(rule[field])?'':rule[field]} onChange={e=>set({...rule,[field]:e.target.valueAsNumber})}/>;
 }
 const s=report?.settings;
 return <article className="idea-trial">
 {missing.length>0&&<aside role="status"><h3>完整策略暂不能回测或创建 Bot</h3>
 <OpeningCoverage id={id} revision={revision}/>
 <ul>{missing.map(m=><li key={m}>{m}</li>)}</ul>
 <p>可单独研究已提取的日线条件。该结果不代表完整策略的表现。</p></aside>}
 <h2>只改一个条件，看看选股有什么不同</h2>
 {!valid.length?<p>还没有可重复检验的作者选股或交易观点。可先保留原文，补充条件。</p>:
 <fieldset disabled={busy} onChange={clear}>
 <select aria-label="待验证原话" value={claim} onChange={e=>{const i=Number(e.target.value);choose(i);set(claims[i]?.proposal??example);}}>{valid.map(({i,c})=><option key={i} value={i}>{c.quote}</option>)}</select>
 {missing.length>0&&!claims[claim]?.proposal?<p>这句话还没有可执行的日线公式。请选择其他原话，或新建研究单独验证日线条件。</p>:<>
 <small>{pinned?'本组合由你指定。要变更条件，请返回原材料另建组合。':claims[claim]?.proposal?'总顾问建议，请核对每个字段。':'以下为突破放量示例，未从原文推定。请按自己的解释调整。'}仅做指定股票的价格研究，不模拟成交。</small>
 <details onToggle={e=>{if(e.currentTarget.open&&!templates.length)void desk<{pool:typeof templates}>('bot-management').then(r=>pool(r.pool)).catch(e=>notice(String(e)));}}>
 <summary>对照内置策略模板</summary>{templates.map(t=><details key={t.title}><summary>{t.title}</summary><p>{t.rules}</p></details>)}</details>
 <fieldset disabled={pinned} style={{padding:0,margin:0,background:"transparent"}}>
 <select aria-label="验证方式" value={vote} onChange={e=>voting(e.target.value)}>
 <option value="">自定义日线条件</option><option value="all">唐奇安 + NR7 · 两票均通过</option><option value="any">唐奇安 + NR7 · 至少一票</option></select>
 {vote?<p>基础样本为至少一票通过。唐奇安要求收盘突破此前 55 日最高价。NR7 要求昨天振幅为此前七日最窄，今日收盘突破昨日最高价，成交量达到模板规定的此前 20 日均量倍数。仅比较入选，不含退出与交易。</p>:<>
 <div>基础 · 收盘价 {select('compare',ops,'基础比较')}{number('period','基础周期')} 日{select('metric',metrics,'基础指标')}</div>
 <div>筛选 · {number('length','筛选周期')} 日{select('filter',factors,'筛选指标')}{select('op',ops,'筛选比较')}{number('threshold','门槛')}</div></>}
 </fieldset>
 {partner&&!vote&&combine&&<details key={partner.id+':'+partner.revision+':'+claim}>
  <summary>与「{partner.source.title}」组合验证</summary>
  <p>先按当前原话确定基础条件，再用对照原话筛选。两条必须同时成立。请手动核对上方公式，选择原话不会自动改写数字。分别试算可回到各自原文。</p>
  {partner.claims.map((c,i)=>!c.withdrawn&&c.role==='作者'&&['选股','交易'].includes(c.kind)&&c.quote!==claims[claim]?.quote&&
    <button type="button" className="idea-item" key={i} onClick={()=>{if(confirm('按当前公式建立独立研究？\n基础：'+claims[claim]?.quote+'\n筛选：'+c.quote+'\n'+describeRule({rule})))combine(claim,i,rule);}}>用作筛选 · {c.quote}</button>)}
 </details>}
 <input aria-label="历史股票池" placeholder="股票代码，用逗号隔开，如 600519.SH,000001.SZ" value={codes} onChange={e=>symbols(e.target.value)}/>
 <div>从 <input type="date" aria-label="开始" value={start} onChange={e=>from(e.target.value)}/> 到 <input type="date" aria-label="截止" value={end} onChange={e=>to(e.target.value)}/>&#x3000;观察
 <select aria-label="观察交易日" value={window} onChange={e=>period(+e.target.value)}>{[1,5,10,20].map(v=><option key={v} value={v}>{v} 天</option>)}</select></div>
 <label><input type="checkbox" checked={blind} onChange={e=>hold(e.target.checked)}/> 作为独立留出期（与已揭晓区间不得重叠）</label>
 <button className="idea-primary" disabled={!start||!end||!codes.trim()} onClick={run}>确认实验设定并试算</button>
 </>}
 </fieldset>}
 {busy&&<button onClick={()=>void call('stopTrial').catch(e=>notice(String(e)))}>处理中 · 停止试算</button>}
 {error&&<p role="alert">{error}</p>}
 {quiz&&<div><h3>如果只看当日信息，你会选谁？</h3>
 {!report&&<small>按上面的条件判断，选一个样本揭晓全部结果。比较符号表示规则要求。</small>}
 {quiz.samples.map((a,i)=><button className="idea-item" disabled={busy||!!report} key={i} onClick={()=>{pick(a.index);void perform(()=>load(quiz.trial,'reveal'));}}>
 样本 {i+1} {picked===a.index?'· 你的选择':''}{evidence(a,rule,vote)}
 {report&&<b>{report.events[a.index]?.code}&#x3000;{report.events[a.index]?.selected==null?'缺数':report.events[a.index]?.selected?'入选':'未入选'}&#x3000;{pct(report.events[a.index]?.change??null)}</b>}</button>)}
 {!report&&<button disabled={busy} onClick={()=>void perform(()=>load(quiz.trial,'reveal'))}>{quiz.samples.length?'跳过练习，揭晓结果':'无新信号，查看覆盖'}</button>}</div>}
 {report&&s&&<><h2>第 {report.revision} 版 · {s.start} 至 {s.end}</h2>
 {setup&&<p>{setup.snapshot===report.snapshot?'本机复算与公开版本的逐日证据和结果一致。':'数据或条件有变化，结果不能直接比较。'}</p>}
 <details><summary>{s.blind?'留出期已揭晓':'历史研究'} · 时间分段</summary>
 <p>发布时间 {report.published??'未知'}（用户提供，未经独立核实） · 导入 {new Date(report.imported).toLocaleString()} · 规则锁定 {new Date(report.locked).toLocaleString()}。不计算作者实绩。</p>
 {report.timeline.map(g=><p key={g.label}>{g.label} · {g.count} 次 · 有效 {g.valid} · 平均 {pct(g.average)}</p>)}
 </details>
 <p>{report.coverage}。检查 {report.checked} 个标的日。次日开盘至第 {s.window} 个交易日收盘，按事件等权，未计费用。同股连续触发和同窗口重复信号只计一次。</p>
 {report.quality&&<details className="idea-quality"><summary>样本覆盖 · {report.checked-report.quality.unknown} / {report.checked} 个标的日可判断基础信号</summary>
 <p>仅限指定的 {report.quality.symbols} 只股票。没有重建当时的全市场名单，不可据此推断全市场表现。</p>
 <p>基础信号无法判定 {report.quality.unknown} 个标的日，其中 {report.quality.gaps} 个缺少有效行情（其中档案确认停牌 {report.quality.suspended} 个，其余可能未上市、已退市或缺数）。连续或窗口内重复 {report.quality.repeats} 次。</p>
 {report.quality.unquoted.length>0&&<p>全段无有效报价&#x3000;{report.quality.unquoted.join('、')}</p>}
 <p>退市档案补入 {report.quality.archived} 个标的日&#x3000;{report.quality.recovered.join('、')}。仅在普通日线整段为空且截止时已有匹配档案时采用。只用历史量价，不把后来退市作为选股条件。</p>
 <p>未到期 {report.quality.immature} 次，窗口报价缺失 {report.quality.missingWindow} 次，均不进入涨跌统计。按交易日历计时，不用后一笔报价替补。</p>
 <p>日线按当日价格乘复权因子，成交量用原值。没有用当前行业名单或修订后的财报补算。</p>
 {Object.entries(report.quality.groups).map(([k,g])=>g.days>0&&<p key={k}>{groups[k]} · 下四分位 {pct(g.lower)}，上四分位 {pct(g.upper)}，最差 {pct(g.worst)}。按信号日等权 {pct(g.equalDay)}（{g.days} 日，同日先取均值）。</p>)}
 </details>}
 <p>{describeRule(s)}{s.vote?' · 仅研究入选条件':''}</p>
 {report.summary.included?.average!=null&&report.summary.all?.average!=null&&report.summary.excluded?.valid?
 <b>与全部基础信号相比，入选组平均变化相差 {(report.summary.included.average-report.summary.all.average).toFixed(2)} 个百分点。</b>:<b>没有足够的有效分组，暂不能比较。</b>}
 {report.summary.included?.average!=null&&report.summary.excluded?.average!=null&&<p>与未通过组相比，入选组平均变化相差 {(report.summary.included.average-report.summary.excluded.average).toFixed(2)} 个百分点。</p>}
 <div className="idea-compare">{Object.entries(report.summary).map(([k,g])=><div key={k} className="idea-group"><b>{groups[k]} · {g.count} 次</b><strong>{pct(g.average)}</strong>平均变化 · 中位数 {pct(g.median)}<br/><small>{g.stocks} 只 / {g.days} 日&#x3000;有效 {g.valid}&#x3000;上涨 {g.up} {g.valid?'（'+pct(g.up/g.valid*100)+'）':''}</small></div>)}</div>
 <small>样本可能集中或重叠，不能由此推断未来。合计尝试 {past.length} 次。摘要 {report.digest.slice(0,12)}</small>
 <footer><button disabled={busy||!report.inputDigest||baseline?.trial===report.trial} onClick={()=>pin(report)}>设为对照</button>
 {baseline&&<button disabled={busy} onClick={()=>pin(undefined)}>取消对照</button>}</footer>
 {!report.inputDigest&&<p>旧试算没有行情摘要，请按原条件重新试算后再对照。</p>}
 {baseline&&<aside><b>对照 · {baseline.digest.slice(0,10)}</b><p>{describeRule(baseline.settings)}</p>
 {baseline.trial===report.trial?<p>修改上方条件重新试算，或回看另一份已揭晓的试算。</p>:
 <Changes key={baseline.trial+report.trial} id={id} before={baseline} after={report}/>}</aside>}
 {report.summary.all&&report.summary.included&&report.summary.excluded&&<Picture
 card={{...s,mode:'signal',digest:report.digest,all:report.summary.all,included:report.summary.included,excluded:report.summary.excluded}}
 question={describeRule(s)} poolSize={new Set(s.codes).size}/>}
 {!s.vote&&!missing.length&&<><IdeaWatches key={'watch'+report.trial} trial={report.trial}/>
 <IdeaReplay evidenceFor={async(code,date)=>{
   const v=await call<Evidence&{reason:string}>('explain',{trial:report.trial,code,date});
   return <div>{v.reason} · 信号使用复权价格和原始成交量，成交按未复权价格估算。{evidence(v,s.rule)}</div>;
 }} events={report.events} history={report.books} id={id} trial={report.trial} key={report.trial}/></>}
 <div><select aria-label="核对标的" value={symbol} onChange={e=>stock(e.target.value)}><option value="">选择标的</option>{[...new Set(s.codes)].map(c=><option key={c}>{c}</option>)}</select>
 <input aria-label="核对日期" type="date" value={day} onChange={e=>date(e.target.value)}/><button disabled={busy||!symbol||!day} onClick={()=>inspect(symbol,day)}>查询当日条件</button></div>
 {report.marks.length>0&&<details><summary>本次收藏 · {report.marks.length}</summary>{report.marks.map(m=><button disabled={busy} key={m.code+m.date} onClick={()=>inspect(m.code,m.date)}>{m.date} · {m.code}</button>)}</details>}
 {audit&&<aside>{audit.code} · {audit.date} · {audit.reason}{evidence(audit,s.rule,s.vote)}
 <button disabled={busy} onClick={()=>void perform(async()=>{
   const {code,date}=audit;
   const save=!report.marks.some(m=>m.code===code&&m.date===date);
   await call('bookmark',{trial:report.trial,code,date,save});
   result({...report,marks:save?[...report.marks,{code,date}]:report.marks.filter(m=>m.date!==date||m.code!==code)});
 })}>{report.marks.some(m=>m.code===audit.code&&m.date===audit.date)?'取消收藏':'收藏此案例'}</button></aside>}
 <div>{report.events.slice(page*20,page*20+20).map(e=><button key={e.date+e.code} disabled={busy} className="idea-item" onClick={()=>inspect(e.code,e.date)}>{e.date}&#x3000;{e.code}&#x3000;{e.selected===null?'不确定':e.selected?'入选':'落选'}&#x3000;{e.status}&#x3000;{pct(e.change)}</button>)}</div>
 {report.events.length>20&&<footer><button disabled={!page} onClick={()=>flip(page-1)}>上一页</button><button disabled={20*(page+1)>=report.events.length} onClick={()=>flip(page+1)}>下一页</button></footer>}</>}
 <details><summary>历史试算 · {past.length}</summary>{past.map(p=><button disabled={busy} className="idea-item" key={p.trial} onClick={()=>{clear();void perform(()=>load(p.trial,'reveal'));}}>第 {p.revision} 版 · {new Date(p.created).toLocaleString()} · {p.revealed?'回看':'揭晓'}</button>)}</details>
 </article>;
}

type CoverageRow={entry?:{status:string;time?:string;price?:number;vwap?:number;cap?:number};day:string;daily:boolean;exit:string;frames:number;bids:number;first:string;last:string;issue:string};
function OpeningCoverage({id,revision}:{id:string;revision:number}){
 const [code,stock]=useState(''),[start,from]=useState(''),[end,to]=useState('');
 const [rows,set]=useState<CoverageRow[]>([]),[error,notice]=useState(''),[busy,wait]=useState(false);
 const [file,selectFile]=useState<File>(),[receipt,identify]=useState('');
 async function check(){
   wait(true);set([]);notice('');
   try{
     if(file&&file.size>700000)throw Error('文件超过 700 KB，请按交易日拆分。');
     const raw=file?await file.text():undefined;
     const data=await desk<{pairs:CoverageRow[];digest?:string;benchmark?:string}>('ideas','POST',{action:'intradayAudit',id,revision,code:code.trim().toUpperCase(),start,end,raw});
     identify(data.digest?data.benchmark+' · 文件摘要 '+data.digest.slice(0,12):'');
     set(data.pairs);
   }catch(e){notice(String(e));}finally{wait(false);}
 }
 return <details><summary>核对隔夜交易数据</summary>
 <p>选择拟买入日，按交易日历查次日 09:30 至 09:35 的本机存档。最多 31 个交易日。</p>
 <fieldset disabled={busy} onChange={()=>{set([]);notice('');}}>
 <label>股票代码<input placeholder="600050.SH" value={code} onChange={e=>stock(e.target.value)}/></label>
 <label>首日<input type="date" value={start} onChange={e=>from(e.target.value)}/></label>
 <label>末日<input type="date" value={end} onChange={e=>to(e.target.value)}/></label>
 <label>隔夜套利法专项快照（选填，仅核对下方固定假设）<input type="file" accept=".json" onChange={e=>selectFile(e.target.files?.[0])}/></label>
 <details><summary>隔夜套利法 · 文件字段与假设</summary>
 <p>仅本次核对使用。JSON 包含 code、source、benchmark、history 和 snapshots。history 数组逐日提供 date、close 和 limitUp，含每个拟买入日前 20 个交易日的不复权收盘价及涨停价。</p>
 <p>snapshots 按北京时间 14:30–14:59:59 正序。每条提供 date、time（时分秒）、price、high、prevClose、volumeShares（累计股）、amountYuan（累计元）、volumeRatio、turnoverPct（百分数）、totalShares（股）、indexPrice、indexPrevClose。</p>
 <p>研究假设：主板、涨幅 3%–5%、前 20 日收盘涨停过、量比至少 1、换手 5%–10%、总市值 50–200 亿元、强于所选指数。快照间隔不超过 60 秒，创日高后回落至累计均价上方一分钱以内，期间所见价格不低于均价。快照之间的走势无法确认。</p></details>
 <button type="button" disabled={!start||!end||!code.trim()} onClick={()=>void check()}>{busy?'核对中…':'检查历史盘口'}</button></fieldset>
 {error&&<p role="alert">{error}</p>}
 {rows.length>0&&<><p>{rows.length} 日中有 {rows.filter(r=>r.bids>0).length} 日可查次日买盘。仅核对数据，未模拟成交。{receipt}</p>
 {rows.map(r=><p key={r.day}>{r.day} · {r.daily?'有日线':'缺有效日线'} → {r.exit||'待定'}<br/>
 {r.entry&&<><strong>{r.entry.status}</strong> {r.entry.time&&<span>{r.entry.time} · 价格 {r.entry.price} · 均价 {r.entry.vwap} · 市值 {r.entry.cap} 亿元</span>}<br/></>}{r.issue||r.first+'–'+r.last+' · '+r.frames+' 个报价时点，其中 '+r.bids+' 个有买盘'}</p>)}</>}
 </details>;
}

type Detail=Evidence&{reason:string};
function Changes({id,before,after}:{id:string;before:Report;after:Report}){
 const [page,setPage]=useState(0);
 const [selected,select]=useState('');
 const [pair,setPair]=useState<Detail[]>([]);
 const [error,fail]=useState('');
 const [busy,wait]=useState(false);
 if(!before.inputDigest||before.inputDigest!==after.inputDigest)
   return <p>股票池、时间区间、观察窗口或底层行情不一致。请用同一批数据重新试算。</p>;
 const map=(report:Report)=>new Map(report.events.map(e=>[e.date+' '+e.code,e]));
 const a=map(before),b=map(after);
 const state=(e?:Event)=>!e?'无新信号':e.selected===null?'缺数':e.selected?'入选':'落选';
 const rows=[...new Set([...a.keys(),...b.keys()])].sort().filter(k=>state(a.get(k))!==state(b.get(k)));
 const added=rows.filter(k=>b.get(k)?.selected).length;
 const removed=rows.filter(k=>a.get(k)?.selected).length;
 async function compare(k:string){
   const [date,code]=k.split(' ');
   wait(true);select(k);fail('');setPair([]);
   try{
     setPair(await Promise.all([before,after].map(r=>desk<Detail>('ideas','POST',{action:'explain',id,trial:r.trial,code,date}))));
   }catch(e){fail(String(e));}finally{wait(false);}
 }
 return <section aria-label="试算差异">
   <p>本次 · {describeRule(after.settings)}</p>
   <p>同一行情与窗口 · 新增入选 {added} 次 · 不再入选 {removed} 次 · 其他变化 {rows.length-added-removed} 次</p>
   <p>入选组平均变化 {pct(before.summary.included?.average??null)} → {pct(after.summary.included?.average??null)}</p>
   {rows.slice(page*10,page*10+10).map(k=><div key={k}>
     <button className="idea-item" disabled={busy} onClick={()=>void compare(k)}>{k}&#x3000;{state(a.get(k))} → {state(b.get(k))}&#x3000;{pct((b.get(k)??a.get(k))!.change)}</button>
     {selected===k&&<div role="status">{busy?'核对中…':error}
       {pair.map((v,i)=>{const s=(i?after:before).settings;return <div key={i}><b>{i?'本次':'对照'} · {v.reason}</b>{evidence(v,s.rule,s.vote)}</div>;})}
     </div>}
   </div>)}
   {rows.length>10&&<footer><button disabled={!page||busy} onClick={()=>setPage(page-1)}>上一组差异</button>
   <button disabled={(page+1)*10>=rows.length||busy} onClick={()=>setPage(page+1)}>下一组差异</button></footer>}
 </section>;
}
