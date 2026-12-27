import {expect,it,vi} from 'vitest';
import {freeProbes,probeFree} from '../src/settings/free-probes.js';
import {freeSources} from '../src/settings/data-providers.js';

it('restricts probes to catalog samples, never forwarding source input',async()=>{
  const fetchImpl=vi.fn(async(_url:unknown,_init?:RequestInit)=>Response.json({status:'ok',as_of:'2025-04-03',data:{count:1,rows:[{price:1}]}}));
  const gateway={baseUrl:'http://127.0.0.1:1',fetchImpl};
  expect(freeProbes).toHaveLength(37);
  for(const source of freeProbes.filter(s=>s!=='China A-Share Level-2 Archive')){
    expect(freeSources.some(row=>row.name===source)).toBe(true);
    expect(await probeFree(gateway,source)).toMatchObject({state:'ok',count:1});
    const call=fetchImpl.mock.calls.at(-1)!;
    expect(call[0]).toBe('http://127.0.0.1:1/v1/call');
    const request=JSON.parse(String(call[1]?.body));
    if(request.tool==='free_adapter_probe'){
      expect(Object.keys(request.args)).toEqual(['adapter']);
    }else{
      expect(request.tool).toBe('public_market_data');
      expect(request.args.limit).toBe(2);
    }
    expect(request.args.url).toBeUndefined();
  }
  for(const s of ['__proto__','https://invalid.test','constructor','Nasdaq','美国 FINRA'])await expect(probeFree(gateway,s)).rejects.toThrow();
  expect(fetchImpl).toHaveBeenCalledTimes(36);
});

it('reports stale, empty, partial and failed responses without exposing upstream text',async()=>{
  for(const [status,stale,rows,state] of [
    ['ok',true,[{raw:'private'}],'stale'],['ok',false,[],'empty'],
    ['partial',false,[{raw:'private'}],'partial'],['unavailable',false,[],'failed'],
  ] as const){
    const fetchImpl=async()=>Response.json({status,stale,data:{rows},message:'TLS private'});
    const result=await probeFree({baseUrl:'http://127.0.0.1:1',fetchImpl},'美国 SEC · EDGAR');
    expect(result.state).toBe(state);
    expect(JSON.stringify(result)).not.toContain('private');
  }
});

it('shows local HF date coverage, never upstream text, raw records or file paths',async()=>{
  const source='China A-Share Level-2 Archive';
  expect(freeProbes).toContain(source);
  expect(freeSources.some(row=>row.name===source)).toBe(true);
  const data={start:'2025-01-02',end:'2025-01-03',total:2,books:{days:2,gap:null},
    profile:{days:1,gap:'2025-01-02'},flow:{days:0,gap:'2025-01-03'},path:'private'};
  const fetchImpl=vi.fn(async(_url:unknown,_init?:RequestInit)=>Response.json({status:'partial',data}));
  const gateway={baseUrl:'http://127.0.0.1:1',fetchImpl};
  const result=await probeFree(gateway,source);
  expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toMatchObject({tool:'free_adapter_probe',args:{adapter:'hf_local'}});
  expect(result.message).toContain('五档日包 2/2 天');
  expect(result.message).toContain('分时成交 0/2 天，最近缺 2025-01-03');
  expect(JSON.stringify(result)).not.toContain('private');
  data.flow.gap='private';
  expect((await probeFree(gateway,source)).state).toBe('failed');
});
