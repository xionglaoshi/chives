// Capture final usage at the kernel boundary. Never record prompts, chunks or generated text.
import {appendFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
export const name='chives-usage-meter';
export function apply(ctx,{directory,bot}){
  const file=join(directory,randomUUID()+'.jsonl');
  function save(event){try{mkdirSync(directory,{recursive:true,mode:0o700});appendFileSync(file,JSON.stringify(event)+'\n',{mode:0o600});}
    catch(e){console.warn('Chives usage receipt unavailable:',e.code??'write');}}
  ctx.on('llm/stream',function(options,next){
    return (async function*(){
      const started=Date.now(),id=randomUUID(),base={id,started,bot,model:options.model,session:options.sessionId??'',ordinary:!options.purpose};
      save({...base,at:started,state:'pending'});
      let tokens=null,model=options.model;
      try{for await(const chunk of next()){
        if(chunk.type==='usage'&&Number.isSafeInteger(chunk.usage?.totalTokens)&&chunk.usage.totalTokens>0)tokens=chunk.usage.totalTokens;
        if(chunk.type==='finish'&&typeof chunk.replayState?.response?.responseModel==='string')model=chunk.replayState.response.responseModel;
        yield chunk;
      }}finally{save({...base,model,at:Date.now(),state:tokens===null?'unknown':'known',tokens});}
    })();
  });
}
