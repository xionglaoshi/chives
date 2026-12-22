import {expect,it,vi} from 'vitest';
import {installationReceipts} from '../src/bots/hub-client.js';
it('回执中断或被拒绝时重试，成功后跨重启去重',async()=>{
 const saved=new Set<string>();
 const send=vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce({accepted:false}).mockResolvedValue({accepted:true});
 const start=()=>installationReceipts(send,id=>saved.has(id),id=>saved.add(id));
 const confirm=start();
 await expect(confirm('a')).rejects.toThrow();
 await expect(confirm('a')).rejects.toThrow();
 expect(saved.size).toBe(0);
 await Promise.all([confirm('a'),confirm('a')]);
 await start()('a');
 expect(saved.has('a')).toBe(true);
 expect(send).toHaveBeenCalledTimes(3);
});
