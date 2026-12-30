// Only well-typed chart inputs become SVG. Public Markdown never runs model-supplied markup.
import type {FundStudy} from './fund-study.js';
export type Comparison={id:string;gain:number;dd:number};
export type Evidence={from:string;through:string;primary:string;rows:Comparison[]};

export function studyEvidence(study:FundStudy):Evidence{
  return {from:study.dates[0]!,through:study.dates.at(-1)!,primary:study.primary,rows:study.trials.map(t=>{
    let peak=1e6,dd=0;
    for(const value of t.nav){peak=Math.max(peak,value);dd=Math.max(dd,100*(1-value/peak));}
    return {id:t.id,gain:(t.nav.at(-1)!-1e6)/1e4,dd};
  })};
}
const esc=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const ink='#172520',muted='#465D55',accent='#006B50';
const text=(x:number,y:number,label:string,size=17,color=ink,weight=500,anchor='start')=>
  '<text x="'+x+'" y="'+y+'" font-size="'+size+'" font-weight="'+weight+'" fill="'+color+'" text-anchor="'+anchor+'">'+esc(label)+'</text>';
const box=(x:number,y:number,w:number,h:number,color:string,r=5)=>
  '<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="'+r+'" fill="'+color+'"/>';
function svg(title:string,height:number,body:string){
  return ['```svg','<svg xmlns="http://www.w3.org/2000/svg" width="600" height="'+height+'" viewBox="0 0 600 '+height+
    '" font-family="system-ui, sans-serif" role="img" aria-label="'+esc(title)+'"><title>'+esc(title)+'</title>',
    box(0,0,600,height,'#F3F7F5',16),body,'</svg>','```'].join('\n');
}

export function flowChart(stages:readonly string[]){
  if(stages.length!==4||new Set(stages).size!==4||stages.some(s=>!s.trim()||Array.from(s).length>16))throw Error('决策图的四步须不同，每步不超过 16 字。');
  const names=['调研','等待','买入','退出'];
  return svg('决策路径 · '+stages.join(' → '),212,stages.map((label,i)=>{
    const y=37+i*46;
    return (i<3?box(37,y+10,2,25,'#9FBBB0',1):'')+
      '<circle cx="38" cy="'+y+'" r="14" fill="'+(i===2?accent:ink)+'"/>'+
      text(38,y+6,String(i+1),16,'white',700,'middle')+text(73,y+7,names[i]!,18,muted)+
      text(149,y+8,label,22,i===2?accent:ink,650);
  }).join('\n'));
}
export function comparisonChart(data:Evidence,ids:string[]){
  const rows=ids.map(id=>data.rows.find(row=>row.id===id));
  if(!ids.includes(data.primary)||ids.length<Math.min(2,data.rows.length)||ids.length>5||
     new Set(ids).size!==ids.length||rows.some(row=>!row||!Number.isFinite(row.gain+row.dd)))
    throw Error('对照图必须使用已核验的定稿及同窗对照编号。');
  const low=Math.min(0,...rows.map(r=>r!.gain)),high=Math.max(0,...rows.map(r=>r!.gain));
  const x=(value:number)=>Math.round(173+170*(value-low)/(high-low||1));
  const height=92+rows.length*45;
  const head=text(22,32,'方案',17,muted)+text(457,32,'累计收益',17,muted,500,'end')+text(577,32,'最大回撤',17,muted,500,'end');
  const body=rows.map((r,i)=>{
    const row=r!,y=66+45*i,isPrimary=row.id===data.primary,color=isPrimary?accent:ink;
    const id=row.id.length>12?row.id.slice(0,11)+'…':row.id;
    return (isPrimary?box(10,y-21,580,42,'#DDEFE7',9):'')+
      text(22,y+7,id,id.length>8?15:19,color,isPrimary?700:500)+
      box(x(0)-1,y-13,2,26,'#8CA69B',1)+box(Math.min(x(row.gain),x(0)),y-6,Math.abs(x(row.gain)-x(0)),12,isPrimary?accent:'#81978F')+
      text(457,y+7,row.gain.toFixed(2)+'%',18,color,650,'end')+text(577,y+7,row.dd.toFixed(2)+'%',18,color,650,'end');
  }).join('\n');
  return svg('同一期间的历史模拟 · '+rows.map(r=>r!.id+' 收益 '+r!.gain.toFixed(2)+'%，回撤 '+r!.dd.toFixed(2)+'%').join('。'),
    height,head+body+text(22,height-16,data.from+' 至 '+data.through+'    绿色底纹为定稿',16,muted));
}
