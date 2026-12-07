import type { Security } from './securityLabel';
import './StockQuoteLink.css';

export function StockQuoteLink({ code, name }: Security) {
  const match = /^(\d{6})\.(SH|SZ|BJ)$/i.exec(code);
  const label = <><strong>{name}</strong><small>{code}</small></>;
  if (!match) return <span>{label}</span>;
  const exchange = match[2]!.toLowerCase();
  const href = `https://quote.eastmoney.com/${exchange === 'bj' ? 'bj/' : exchange}${match[1]}.html`;
  return <a className="stock-quote-link" href={href} target="_blank" rel="noopener noreferrer"
    title="在东方财富查看行情" aria-label={`${name} ${code}，在东方财富查看行情（新标签页）`}>
    {label}
  </a>;
}
