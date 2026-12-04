import type {Store} from '../store/index.js';
import type {Updates} from './updates.js';
import {preferences} from './workbench.js';

export async function checkDailyUpdates(store:Store,updates:Pick<Updates,'check'|'applyLatest'|'job'>,now:Date,
 notify:(key:string,revision:string,title:string,body:string)=>void){
 const auto=preferences(store).autoUpdateOnCheck;
 const day=[now.getFullYear(),now.getMonth()+1,now.getDate()].join('-');
 if(updates.job().state==='installing'||(!auto&&store.settings.get<string>('updates.repositoryDay')===day))return;
 const info=await updates.check(true);
 if(info.changedRevision||info.count){
  if(auto&&preferences(store).autoUpdateOnCheck&&!info.protected)await updates.applyLatest();
  else if(info.changedRevision)notify('updates.app',info.revision,'Chives 有可用更新',info.summary.join(' ')+' 可在「升级更新」查看。');
 }
 store.settings.set('updates.repositoryDay',day);
}
