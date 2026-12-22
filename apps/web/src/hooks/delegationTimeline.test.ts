import {expect,it} from 'vitest';
import type {TaskDto,ServerEvent,TimelinePage} from '@chives/server/protocol';
import {initialTimelineState,timelineReducer} from './useTimeline';

const task=(id:string,delegated:boolean):TaskDto=>({
  id,botId:'analyst',title:id,status:'running',harnessSessionId:null,startedAt:'2026-12-02T01:00:00Z',
  endedAt:null,parentTaskId:delegated?'ceo-task':null,depth:delegated?1:0,delegated,brief:id
});
const delta=(id:number,taskId:string,text:string):ServerEvent=>({
  type:'draft.delta',id,at:'2026-12-02T01:01:00Z',botId:'analyst',taskId,sessionId:taskId,kind:'text',text
});

it('resumes assignment text at the snapshot and keeps parallel conversations separate',()=>{
  const first=task('first',true),second=task('second',true),direct=task('direct',false);
  const page:TimelinePage={tasks:[first,second,direct],messages:[],toolEvents:[],hasMore:false,nextBeforeSeq:null,
    assignmentSnapshot:{eventId:8,drafts:[{taskId:first.id,text:'甲',committed:false}]}};
  let state=timelineReducer({...initialTimelineState,botId:'analyst'},{type:'page',page});
  for(const event of [delta(8,first.id,'甲'),delta(9,first.id,'乙'),delta(10,second.id,'丙'),delta(11,direct.id,'丁')]){
    state=timelineReducer(state,{type:'event',event});
  }
  expect(state.assignmentDrafts[first.id]?.text).toBe('甲乙');
  expect(state.assignmentDrafts[second.id]?.text).toBe('丙');
  expect(state.draft?.text).toBe('丁');
  state=timelineReducer(state,{type:'event',event:{type:'task.updated',id:12,at:first.startedAt,
    botId:'analyst',taskId:first.id,task:{...first,status:'failed'}}});
  expect(Object.keys(state.assignmentDrafts)).toEqual([second.id]);
  expect(state.draft?.text).toBe('丁');
});
