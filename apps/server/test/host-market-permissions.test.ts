import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {expect,it} from 'vitest';
import {HostDriver} from '../src/harness/host.js';

it.each(['claude','codebuddy'])('%s only receives the local market and its approvals in authorized tasks',async(agent)=>{
  const dir=mkdtempSync(join(tmpdir(),'chives host '));
  const host=new HostDriver(dir,dir,'http://127.0.0.1:19099');
  try{
    for(const market of [true,false,true]){
      const args=host['command'](agent,'python',{market,bot:'advisor',persona:'',tools:[],env:{},connections:[]});
      expect(args).toContain('--strict-mcp-config');
      const cfg=JSON.parse(args[args.indexOf('--mcp-config')+1]!);
      const chives={command:'python',args:[join(dir,'scripts/chives_mcp.py'),'--port','19099']};
      expect(cfg.mcpServers).toEqual(market?{chives}:{});
      expect(args.includes('--allowedTools')).toBe(market);
      expect(args.includes('mcp__chives__market_bars')).toBe(market);
    }
  }finally{
    await host.shutdown();
    rmSync(dir,{recursive:true,force:true});
  }
});

it('Hermes reads one full stdin query with only the authorized MCP server',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'chives hermes '));
  const host=new HostDriver(dir,dir,'http://127.0.0.1:19099');
  try{
    for(const market of [true,false,true]){
      const args=host['command']('hermes','python',{market,bot:'advisor',persona:'',tools:[],env:{},connections:[]});
      const withSkills=host['command']('hermes','python',{market,bot:'advisor',persona:'',tools:['read_skill'],env:{},connections:[]});
      expect(withSkills.at(-1)).toBe(market?'mcp-chives,mcp-chivesassets':'mcp-chivesassets');
      expect(args).toEqual(['chat','-Q','--query-file','-','--oneshot','--toolsets',market?'mcp-chives':'no_mcp']);
    }
  }finally{
    await host.shutdown();
    rmSync(dir,{recursive:true,force:true});
  }
});
