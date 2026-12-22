import {expect,it} from 'vitest';
import {workBuddyRegistration,hostConfig,hostConfigText,queryConfig,verificationPrompt} from '../src/components/HostDesk';

const command='C:\\用户 & 100%\\python.exe';
const args=['/用户 路径/chives_mcp.py'];
const mcp={command,args};
it('keeps native argument arrays and local transport',()=>{
  expect(hostConfig({selected:'opencode',mcp})).toEqual({mcp:{
    chivesmcp:{type:'local',command:[command,...args],enabled:true},
  }});
  expect(hostConfig({selected:'dsh',mcp})).toEqual([{insert:[{
    id:'chivesmcp-local',name:'@deepseek-ai/dsh-mcp-client',
    config:{serverName:'chivesmcp',transport:'stdio',command,args,failOnStartupError:true},
  }]}]);
});
it('adds Hermes assets only when supplied',()=>{
  const hermesAssets={command,args:[...args,'--hermes-assets']};
  expect(hostConfig({selected:'hermes',mcp,hermesAssets})).toEqual({mcp_servers:{chives:mcp,chivesassets:hermesAssets}});
  const pull={command,args:[...args,'--assist','hermes']};
  expect(hostConfig({selected:'hermes',mcp:pull})).toEqual({mcp_servers:{chives:pull}});
});
it.each(['claude','workbuddy','doubao','trae','mcp'])('retains %s registration',selected=>{
  expect(hostConfig({selected,mcp})).toEqual({mcpServers:{chivesmcp:mcp}});
});

it('serializes Codex TOML with quoted Windows paths and separate arguments',()=>{
  const input={command,args:[...args,'--assist','codex']};
  const [table,exe,argv]=hostConfigText({selected:'codex',mcp:input}).split('\n');
  expect(table).toBe('[mcp_servers.chivesmcp]');
  expect(JSON.parse(exe.slice('command = '.length))).toBe(command);
  expect(JSON.parse(argv.slice('args = '.length))).toEqual(input.args);
  expect(hostConfigText({selected:'codex',mcp:{command:'a"\nb\x7f',args:[]}}))
    .toContain('command = "a\\"\\nb\\u007f"');
});

it('formats Hermes entries as mergeable YAML without repeating the root',()=>{
  const hermesAssets={command,args:[...args,'--hermes-assets']};
  const config=hostConfigText({selected:'hermes',mcp,hermesAssets});
  expect(config.split('\n')).toEqual(['mcp_servers:','  chives:',
    '    command: '+JSON.stringify(command),'    args: '+JSON.stringify(args),
    '  chivesassets:','    command: '+JSON.stringify(command),
    '    args: '+JSON.stringify(hermesAssets.args)]);
  expect(hostConfigText({selected:'hermes',mcp})).not.toContain('chivesassets');
});

it.each(['codex','opencode','dsh','hermes','workbuddy','trae','doubao','mcp'])('limits %s copied config to reads',selected=>{
  const full={selected,mcp:{command,args:[...args,'--assist',selected]},hermesAssets:{command,args:[...args,'--hermes-assets']}};
  expect(queryConfig(full)).toBe(hostConfigText({selected,mcp}));
  expect(full.mcp.args).toContain('--assist');
  expect(queryConfig(full)).not.toContain('chivesassets');
});
it('keeps the verification fixture out of the model question',()=>{
  expect(verificationPrompt).toContain('market_bars');
  expect(verificationPrompt).not.toMatch(/1556|1549|1568/);
});

it('preserves the Trae desktop JSON and switches to CLI TOML without changing the task identity',()=>{
  const profile={selected:'traecli',mcp:{command,args:[...args,'--assist','trae']}};
  expect(JSON.parse(hostConfigText({...profile,selected:'trae'})).mcpServers.chivesmcp).toEqual(profile.mcp);
  expect(hostConfigText(profile)).toContain('[mcp_servers.chivesmcp]');
  expect(hostConfigText(profile)).toContain('"--assist", "trae"');
  expect(queryConfig(profile)).toEqual(hostConfigText({selected:'codex',mcp}));
});

it('uses the active interpreter and absolute installer in a POSIX terminal',()=>{
  const posix={command:"/Users/O'Neil/本机 Python",args:['/Users/a # $x/chivesmcp/scripts/chives_mcp.py']};
  expect(workBuddyRegistration(posix,false)).toEqual({shell:'终端',
    line:"'/Users/O'\"'\"'Neil/本机 Python' '/Users/a # $x/chivesmcp/install.py' register --agent workbuddy --assist workbuddy"});
  expect(workBuddyRegistration(posix,true)?.line).not.toContain('--assist');
  expect(workBuddyRegistration(mcp,false)).toBeNull();
});
it('quotes Windows paths as literal PowerShell arguments',()=>{
  const win={command,args:["D:\\O'Neil $x\\scripts\\chives_mcp.py"]};
  expect(workBuddyRegistration(win,true)).toEqual({shell:'PowerShell',
    line:"& 'C:\\用户 & 100%\\python.exe' 'D:\\O''Neil $x\\install.py' register --agent workbuddy"});
});
