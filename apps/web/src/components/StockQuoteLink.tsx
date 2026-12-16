import type { Security } from './securityLabel';
import './StockQuoteLink.css';

export function StockQuoteLink({code,name,inline=false}:Security & {inline?:boolean}) {
  const match = /^(\d{6})(?:\.(SH|SZ|BJ))?$/i.exec(code.trim());
  const number=match?.[1]??'';
  const exchange=match?.[2]?.toLowerCase()??(/^(4|8|920)/.test(number)?'bj':/^[69]/.test(number)?'sh':/^[023]/.test(number)?'sz':'');
  const label = <><strong>{name||code}</strong>{name&&name!==code&&<small>{code}</small>}</>;
  if(!exchange)return <span>{label}</span>;
  const href = `https://quote.eastmoney.com/${exchange === 'bj' ? 'bj/' : exchange}${number}.html`;
  return <a className={'stock-quote-link'+(inline?' stock-quote-link--inline':'')} href={href} target="_blank" rel="noopener noreferrer"
    title="在东方财富查看行情" aria-label={`${name&&name!==code?name+' ':''}${code}，在东方财富查看行情（新标签页）`}>
    {label}
  </a>;
}

export function StockTextLinks({text,names}:{text:string;names?:Readonly<Record<string,string>>|undefined}){
  return <>{text.split(/(?<!\w)(\d{6}\.(?:SH|SZ|BJ))(?!\w)/gi).map((part,index)=>
    index%2===1?<StockQuoteLink key={index} name={names?.[part]??part} code={part} inline/>:part)}</>;
}
