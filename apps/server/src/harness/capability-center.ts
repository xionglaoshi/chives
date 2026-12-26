import {researchTools} from '../reasoning/tools.js';
import type {BotCatalog,BotManifest} from '../bots/index.js';
import type {CustomProfile} from '../bots/custom.js';
import type {Store} from '../store/index.js';
import {assetOptions,assets,type AssetProfile} from './bot-assets.js';
import {installed} from '../settings/mcp-connections.js';
import {AppError} from '../errors.js';

export const internalTools:Record<string,string>={
 'delegations':'delegate','delegations/wait':'delegate_wait','delegations/review':'collaboration_review',
 'timeline/search':'timeline_search','memory/read':'memory_read','memory/write':'memory_write',
 'routines/create':'routine_create','routines/list':'routine_list','routines/delete':'routine_delete',
 'watch-plans/create':'watch_plan_create','watch-plans/list':'watch_plan_list','watch-plans/update':'watch_plan_update','watch-plans/delete':'watch_plan_delete',
 'notifications/notify':'notify_user','desk/holdings-preview':'preview_holdings_additions','desk/portfolio':'portfolio_snapshot',
 'desk/watchlist':'user_watchlist','ceo/watchlist':'user_watchlist','desk/technical':'technical_watch','desk/behavior':'customer_behavior','desk/briefing':'briefing_inputs',
 'desk/roster':'employee_roster','desk/handoff':'handoff_request','published-valuation':'published_valuation',
 'user/attributes':'read_user_attributes','user/search':'find_user_memory','profile/options':'profile_options','profile/cards':'read_style_cards',
 'user/propose':'propose_user_attribute','user/propose-note':'propose_customer_note',
 'fund/revision':'fund_revision'
};
export const groups=['skills','tools','mcp','databases','strategies','sources'] as const;
type Group=typeof groups[number];
type Directory=Record<Group,string[]>;
const key='capabilities/disabled-v1';
const unique=(items:readonly string[])=>[...new Set(items)].sort();
export class CapabilityCenter {
 constructor(private store:Store,private data:string,private catalog:BotCatalog,private bots:()=>readonly BotManifest[],private limits?:(id:string)=>CustomProfile|undefined){}
 directory():Directory{
  const bots=this.bots();
  const options=bots.map(b=>assetOptions(this.data,b,this.catalog));
  const managed=bots.some(bot=>bot.id==='advisor');
  const mcp=unique([...this.catalog.mcp,...options.flatMap(o=>o.mcp),...installed(this.data).map(entry=>entry.id)])
    .filter(id=>!managed||!['paper_broker','portfolio'].includes(id));
  return {skills:unique(this.catalog.skills),mcp,
   tools:unique([...Object.values(internalTools),...researchTools,...options.flatMap(o=>o.tools),'export_research_document','meeting_record','read_style_cards','read_user_attributes','find_user_memory','propose_user_attribute','propose_customer_note','publish_research','profile_options','research_tools','research_call']),
   databases:unique(['daily.sqlite',...options.flatMap(o=>o.databases)]),strategies:unique(bots.flatMap(b=>b.strategies??[])),
   sources:mcp.filter(id=>!['profile','portfolio','paper_broker','hub','cn_watch','strategy'].includes(id))};
 }
 disabled(){return new Set(this.store.settings.get<string[]>(key)??[]);}
 toggle(group:unknown,id:unknown,enabled:unknown){
  if(!groups.includes(group as Group)||typeof id!=='string'||typeof enabled!=='boolean'||!this.directory()[group as Group].includes(id))
   throw new AppError(400,'invalid_capability','请选择已登记的能力。');
  const disabled=this.disabled(),name=group+'/'+id;
  if(enabled)disabled.delete(name);else disabled.add(name);
  this.store.settings.set(key,[...disabled]);
 }
 active(){
  const directory=this.directory(),disabled=this.disabled();
  for(const group of groups)directory[group]=directory[group].filter(id=>!disabled.has(group+'/'+id));
  const off=new Set(installed(this.data).filter(e=>!e.enabled).map(e=>e.id));
  directory.mcp=directory.mcp.filter(id=>!off.has(id)&&!disabled.has('sources/'+id)&&(id!=='strategy'||directory.strategies.length>0));
  return directory;
 }
 profile(bot:BotManifest):AssetProfile & Directory{
  const {instructions,preset}=assets(this.data,bot);
  const selected=this.active(),limits=this.limits?.(bot.id);
  if (bot.id !== 'advisor' && bot.strategies?.length && this.bots().some(b=>b.id==='advisor')) {
    // The manager can only read its own strategy. Chat cannot place orders.
    selected.skills=selected.skills.filter(id => bot.skills.includes(id));
    selected.strategies=selected.strategies.filter(id => bot.strategies!.includes(id));
    selected.mcp=selected.mcp.filter(id => id==='cn_market'||id==='cn_l2'||id==='strategy'&&bot.mcp.includes('strategy')&&selected.strategies.length>0);
    selected.databases=[];
    selected.sources=selected.sources.filter(id=>id==='cn_market'||id==='cn_l2');
    selected.tools=selected.tools.filter(id => [
        'remember','recall_memory','memory_read','memory_write','read_user_attributes','find_user_memory','portfolio_snapshot','user_watchlist',
        'propose_user_attribute','propose_customer_note','preview_holdings_additions','handoff_request',
        'fund_revision','read_skill',
    ].includes(id));
    this.restrict(selected,limits);
    selected.sources=selected.sources.filter(id=>selected.mcp.includes(id));
    return {...selected,skillMode:'selected',instructions:'',preset:''};
  }
  return {...this.restrict(selected,limits),skillMode:'selected',instructions,preset};
 }
 private restrict(selected:Directory,limits:CustomProfile|undefined){
  if(limits){
   for(const group of ['skills','tools','strategies','mcp'] as const){
    const allow=limits[group];
    if(allow)selected[group]=selected[group].filter(id=>allow.includes(id)||(group==='mcp'&&id.startsWith('ext_')));
   }
   if(!selected.strategies.length)selected.mcp=selected.mcp.filter(id=>id!=='strategy');
   const perms=limits.permissions;
   if(perms){
    const deny=new Set<string>();
    if(!perms.includes('delegate'))['delegate','delegate_wait','collaboration_review','handoff_request'].forEach(t=>deny.add(t));
    if(!perms.includes('userPR'))['propose_customer_note','propose_user_attribute','preview_holdings_additions'].forEach(t=>deny.add(t));
    if(!perms.includes('routines'))['routine_create','routine_list','routine_delete'].forEach(t=>deny.add(t));
    if(!perms.includes('memoryWrite'))['remember','memory_write'].forEach(t=>deny.add(t));
    if(!perms.includes('userRead')){
     selected.databases=selected.databases.filter(id=>id!=='chives-databases');
     selected.mcp=selected.mcp.filter(id=>!['profile','portfolio','cn_watch'].includes(id));
     ['remember','recall_memory','memory_read','memory_write','read_user_attributes','find_user_memory','portfolio_snapshot','user_watchlist','customer_behavior','technical_watch','briefing_inputs','read_style_cards','profile_options'].forEach(t=>deny.add(t));
    }
    selected.tools=selected.tools.filter(t=>!deny.has(t));
   }
  }
  return selected;
 }
}
