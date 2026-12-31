import {rotationAnswers} from './rotation-answers.js';
import {randomUUID} from 'node:crypto';
import {compileWorkshop,type Draft} from './workshop.js';
import type {ExecutionPolicy} from '../api/execution.js';

export function rotationDraft(d:Draft,execution:ExecutionPolicy){
  if(d.source||d.seed||d.mode!=='new')throw Error('行业轮动需要独立的新建会话');
  d.answers=rotationAnswers(execution.maxTotalPct);
  d.composite=false;
  d.plan={kind:'rotation',title:'资金驱动与行业轮动',execution,layout:[
    {id:'watch',label:'行业观察'},{id:'qualified',label:'组合候选'},{id:'planned',label:'计划买入'},
    {id:'holding',label:'持仓跟踪'},{id:'risk',label:'退出复核'},{id:'exited',label:'已退出'}]};
  delete d.problem;delete d.advice;
  d.ready={requestId:randomUUID(),package:compileWorkshop(d,[])};
}
