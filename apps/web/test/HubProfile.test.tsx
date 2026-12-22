import {render,screen,fireEvent,cleanup} from '@testing-library/react';
import {it,expect,vi,afterEach} from 'vitest';
import {HubProfile} from '../src/components/HubProfile';
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it('only submits public nickname with account and revision, retains edits after a conflict',async()=>{
 const profile={owner:'tester',nickname:'',official:false,revision:5};
 const api=vi.fn().mockResolvedValueOnce(Response.json(profile))
 .mockResolvedValueOnce(Response.json({},{status:409}))
 .mockResolvedValueOnce(Response.json({...profile,nickname:'长线',revision:6}));
 vi.stubGlobal('fetch',api);
 const saved=vi.fn();
 render(<HubProfile onSaved={saved}/>);
 fireEvent.click(screen.getByText('市场账号'));
 const field=await screen.findByLabelText('公开昵称') as HTMLInputElement;
 fireEvent.change(field,{target:{value:'长线'}});
 fireEvent.click(screen.getByText('保存昵称'));
 await screen.findByText(/未确认保存/);
 expect(saved).not.toHaveBeenCalled();
 expect(field.value).toBe('长线');
 expect(JSON.parse(api.mock.calls[1]![1].body)).toEqual({owner:'tester',revision:5,nickname:'长线'});
 fireEvent.click(screen.getByText('保存昵称'));
 await screen.findByText('已保存公开昵称');
 expect(saved).toHaveBeenCalledTimes(1);
});
it('requires a fresh scope and explicit owner confirmation before closure',async()=>{
 const profile={owner:'tester',nickname:'',official:false,revision:1};
 const api=vi.fn().mockResolvedValueOnce(Response.json(profile))
 .mockResolvedValueOnce(Response.json({bots:1,versions:2,releases:1,days:15,challenge:'one'}))
 .mockResolvedValueOnce(Response.json({closed:true}));
 vi.stubGlobal('fetch',api);
 render(<HubProfile/>);
 fireEvent.click(screen.getByText('市场账号'));
 fireEvent.click(await screen.findByText('注销市场账号'));
 fireEvent.click(screen.getByText('查看注销范围'));
 const field=await screen.findByLabelText(/请在 3 分钟/);
 fireEvent.change(field,{target:{value:'注销 other'}});
 fireEvent.click(screen.getByText('确认永久注销'));
 expect(api).toHaveBeenCalledTimes(2);
 fireEvent.change(field,{target:{value:'注销 tester'}});
 fireEvent.click(screen.getByText('确认永久注销'));
 await screen.findByText(/市场账号已注销/);
 expect(JSON.parse(api.mock.calls[2]![1].body)).toEqual({action:'close',owner:'tester',challenge:'one',confirmation:'注销 tester'});
});
