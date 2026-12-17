import {render,screen,fireEvent} from '@testing-library/react';
import {it,expect,vi} from 'vitest';
import {HubUpgrade} from '../src/components/HubMarket';
it('requires explicit confirmation after selecting a clone and reviewing its changes',async()=>{
 const proof={base:'a',candidate:'b',release:'c'};
 const api=vi.fn().mockResolvedValueOnce(Response.json({targets:['bot1','bot2']}))
 .mockResolvedValueOnce(Response.json({botId:'bot2',from:'1.0.0',to:'1.0.1',proof,ready:true,
 changes:[{field:'均线',before:10,after:20,conflict:false}]})).mockResolvedValueOnce(Response.json({draftId:'d'}));
 vi.stubGlobal('fetch',api);
 const view=render(<HubUpgrade offerId="offer"/>);
 try{
 fireEvent.click(screen.getByText('检查本地策略更新'));
 fireEvent.click(await screen.findByText('bot2'));
 await screen.findByText('新版 20');
 expect(api).toHaveBeenCalledTimes(2);
 fireEvent.click(screen.getByText('提交回测验证'));
 await screen.findByText(/已提交验证/);
 expect(JSON.parse(api.mock.calls[2]![1].body)).toEqual({offerId:'offer',botId:'bot2',confirm:proof});
 }finally{view.unmount();vi.unstubAllGlobals();}
});
