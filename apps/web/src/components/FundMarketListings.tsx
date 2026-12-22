import {useEffect,useState} from 'react';
import {desk} from './deskApi';

type Offer={offerId:string;pricingVersion:string;releaseId:string;name:string;summary:string;amount:number;
  performanceRef?:string;source:{id:string;publisherId:string;release:string}};
type Catalog={status:'available'|'offline'|'unconfigured';offers:Offer[];asOf:string|null};

export function FundMarketListings({onEnter}:{onEnter:(id:string)=>void}){
  const [catalog,setCatalog]=useState<Catalog>();
  const [selected,setSelected]=useState<Offer>();
  const [name,setName]=useState('');
  const [working,setWorking]=useState(false);
  const [message,setMessage]=useState('');
  useEffect(()=>{
    let active=true;
    void desk<Catalog>('fund-market').then(result=>{if(active)setCatalog(result);})
      .catch(()=>{if(active)setCatalog({status:'offline',offers:[],asOf:null});});
    return ()=>{active=false;};
  },[]);

  async function purchase(offer:Offer){
    if(working||catalog?.status!=='available')return;
    setWorking(true);setMessage('');
    try{
      const key='chives.fund-market.purchase/'+offer.offerId+'/'+offer.pricingVersion+'/'+offer.releaseId;
      const requestId=localStorage.getItem(key)??crypto.randomUUID();
      localStorage.setItem(key,requestId);
      const result=await desk<{id:string}>('fund-market','POST',{
        requestId,offerId:offer.offerId,pricingVersion:offer.pricingVersion,...(name.trim()?{name:name.trim()}:{}),
      });
      localStorage.removeItem(key);
      setSelected(undefined);
      onEnter(result.id);
    }catch(error){setMessage(error instanceof Error?error.message:'领取失败，请重试原订单。');}
    finally{setWorking(false);}
  }

  if(!catalog?.status)return null;
  if(catalog.status==='unconfigured')return <p role="status">远程 Bot 市场尚未接入。</p>;
  if(!catalog.offers.length)return null;
  return <section aria-label="市场作品">
    {catalog.status==="offline"&&catalog.asOf&&<small>缓存更新于 {catalog.asOf}</small>}
    <div className="strategy-market__grid">
      {catalog.offers.map(offer=><article className="strategy-market__card" key={offer.offerId}>
        <h3>{offer.name}</h3>
        <p>{offer.source.id}@{offer.source.publisherId} · {offer.source.release}</p>
        <p>{offer.summary}</p>
        <p>{offer.amount?offer.amount+' 韭菜币':'免费'}</p>
        <button type="button" disabled={catalog.status!=='available'||working} onClick={()=>{
          setSelected(offer);setName('');setMessage('');
        }}>{offer.amount?'查看报价':'领取 Bot'}</button>
      </article>)}
    </div>
    {selected&&<form aria-label="确认领取" onSubmit={event=>{event.preventDefault();void purchase(selected);}}>
      <p>{selected.name} · {selected.amount} 韭菜币</p>
      <label>本地名称（重名时填写 3～10 个汉字）
        <input value={name} pattern="\p{Script=Han}{3,10}" title="请填写 3～10 个汉字" onChange={event=>setName(event.target.value)} disabled={working}/>
      </label>
      <button type="submit" disabled={working}>{working?'正在交付…':'确认领取'}</button>
      <button type="button" disabled={working} onClick={()=>setSelected(undefined)}>取消</button>
      {message&&<p role="alert">{message}</p>}
    </form>}
  </section>;
}
