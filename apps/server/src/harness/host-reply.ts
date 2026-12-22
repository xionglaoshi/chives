import {providerTokens} from '../settings/billing.js';

// Only short public model names can enter the market. Never include a path or URL.
export function publicModel(value:unknown):string|undefined{
  return typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(value)&&
    !/^(?:sk-|gh[pousr]_|eyJ|AKIA|xox[baprs]-)/i.test(value)?value:undefined;
}

export class StructuredReply{
  private chunks:string[]=[];
  private steps=new Set<string>();
  private tokens=0;
  private incomplete=false;
  private claudeTokens:number|null=null;
  model?:string;
  failed=false;

  accept(agent:string,line:string){
    let event;
    try{event=JSON.parse(line);}catch{return;}
    if(!event||typeof event!=='object')return;
    if(agent==='claude'||agent==='codebuddy'){
      if(event.type!=='result')return;
      this.failed=!!event.is_error;
      if(!this.failed&&typeof event.result==='string')this.chunks=[event.result];
      this.claudeTokens=providerTokens(event.usage);
      const models=Object.keys(event.modelUsage??{}).map(publicModel).filter((m):m is string=>!!m);
      if(models.length)this.model=models.slice(0,2).join(' + ');
      return;
    }
    const part=event.part;
    if(event.type==='error'){this.failed=true;return;}
    if(event.type==='text'&&typeof part?.text==='string')this.chunks.push(part.text);
    if(event.type!=='step_finish'||!part)return;
    if(typeof part.id!=='string'||!part.id){this.incomplete=true;return;}
    if(this.steps.has(part.id))return;
    this.steps.add(part.id);
    const t=part.tokens;
    const counts=[t?.input,t?.output,t?.reasoning??0,t?.cache?.read??0,t?.cache?.write??0];
    const total=Number.isSafeInteger(t?.total)&&t.total>0?t.total:
      counts.every(n=>Number.isSafeInteger(n)&&n>=0)?counts.reduce((a,b)=>a+b,0):0;
    // Some adapters emit all zeroes when their provider omits usage.
    if(!total||!Number.isSafeInteger(this.tokens+total))this.incomplete=true;
    else this.tokens+=total;
  }

  get text(){return this.chunks.join('\n');}
  get usage(){
    const total=this.claudeTokens??(this.incomplete||!this.steps.size?null:this.tokens);
    return total===null?undefined:{total_tokens:total};
  }
}
