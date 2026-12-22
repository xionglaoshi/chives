import {expect,it} from 'vitest';
import {StructuredReply,publicModel} from '../src/harness/host-reply.js';

it('keeps final Claude text and counts both cache directions',()=>{
 const r=new StructuredReply();
 r.accept('claude',JSON.stringify({type:'result',result:'完成',usage:{input_tokens:2,output_tokens:3,cache_creation_input_tokens:4,cache_read_input_tokens:7},modelUsage:{'model-a':{},'/private/name':{}}}));
 expect([r.text,r.model,r.usage]).toEqual(['完成','model-a',{total_tokens:16}]);
});
it('counts each completed step once and leaves incomplete totals unknown',()=>{
 const r=new StructuredReply();
 const step=(id:string,tokens:unknown)=>r.accept('opencode',JSON.stringify({type:'step_finish',part:{id,tokens}}));
 r.accept('opencode','malformed');
 r.accept('opencode',JSON.stringify({type:'text',part:{text:'ok'}}));
 step('a',{input:3,output:4,reasoning:2,cache:{read:1,write:1}});
 step('a',{total:11});step('b',{total:6});
 expect([r.text,r.usage]).toEqual(['ok',{total_tokens:17}]);
 step('c',{input:0,output:0});expect(r.usage).toBeUndefined();
});
it('excludes local paths and opaque configuration from model labels',()=>{
 for(const s of ['https://invalid.example','a b','a'.repeat(65),'user@host','C:/models'])expect(publicModel(s)).toBeUndefined();
});
