import {Children,cloneElement,createContext,isValidElement,memo,useContext,type ReactElement} from 'react';
import ReactMarkdown,{type Components,defaultUrlTransform} from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkCjkFriendly from 'remark-cjk-friendly';
import './Markdown.css';
import './MarkdownDocument.css';

type NodeText={value?:string;children?:NodeText[]};
function plain(node:NodeText):string {
  return node.value??node.children?.map(plain).join('')??'';
}

// A diagram is derived only from the ordered steps in this revision's table.
function Steps({labels}:{labels:string[]}){
  return <ol className="sd-flow" aria-label="案例步骤">
    {labels.map((label,i)=><li key={i}>
      <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true">
        <circle cx="16" cy="16" r="15" fill="currentColor"/>
        <text x="16" y="21" textAnchor="middle" fontSize="14" fill="var(--color-bg,white)">{i+1}</text>
      </svg>
      <strong>{label}</strong>
      {i<labels.length-1&&<svg width="24" height="16" viewBox="0 0 24 16" aria-hidden="true">
        <path d="M1 8H22M16 2L22 8L16 14" fill="none" stroke="currentColor" strokeWidth="1.5"/>
      </svg>}
    </li>)}
  </ol>;
}

const ColumnLabels=createContext<string[]>([]);
const components:Components={
  tr: function TableRow({children,node}){
    const columns=useContext(ColumnLabels);
    if(node?.children.some(cell=>cell.type==='element'&&cell.tagName==='td')){
      let index=0;
      return <tr>{Children.map(children,cell=>isValidElement(cell)?cloneElement(cell as ReactElement<{'data-column'?:string}>,{'data-column':columns[index++]??''}):cell)}</tr>;
    }
    return <tr>{children}</tr>;
  },
  table({node,children}){
    const rows=node?.children.filter(child=>child.type==='element').flatMap(group=>
      group.children.filter(row=>row.type==='element').map(row=>
        row.children.filter(cell=>cell.type==='element').map(cell=>plain(cell).trim())))??[];
    const labels=rows[0]?.[0]==='步骤'?rows.slice(1).map(row=>row[0]??''):[];
    return <>
      {labels.length>1&&labels.every(Boolean)&&<Steps labels={labels}/>}
      <ColumnLabels.Provider value={rows[0]??[]}>
        <div className="sd-table md-table-wrap" data-stack={rows[0]?.every(Boolean)||undefined}><table>{children}</table></div>
      </ColumnLabels.Provider>
    </>;
  },
  p({node,children}){
    const first=node?.children[0];
    const lead=first?.type==='element'&&first.tagName==='strong'?plain(first).replace(/[。：:]+$/,''):'';
    const stage=['观察','买入','退出'].indexOf(lead);
    return <p className={stage>=0?'sd-stage sd-stage-'+stage:undefined}>{children}</p>;
  },
  a:({href,children})=>href&&/^https?:\/\//i.test(href)?<a href={href} target="_blank" rel="noopener noreferrer">{children}</a>:<span>{children}</span>,
  img:({src,alt})=>src?<img src={src} alt={alt??''} loading="lazy"/>:<span>{alt||'未提供图片'}</span>,
  pre({node,children}){
    const code=node?.children[0];
    if(code?.type==='element'&&code.tagName==='code'&&String(code.properties.className).includes('language-svg')){
      const svg=plain(code).trim();
      if(/^<svg[\s>]/i.test(svg)&&/<\/svg>$/i.test(svg))
        return <figure><img alt={svg.match(/<title>([^<>]{1,512})<\/title>/u)?.[1]||'文档示意图'} src={'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg)}/></figure>;
    }
    return <pre className="md-pre">{children}</pre>;
  }
};

// All read-only Markdown views use this parser. Callers may resolve local links
// and attachments, but repository documents cannot fetch arbitrary images.
type Props={
  children:string;
  mode?:'document'|'conversation';
  renderers?:Components;
};
const plugins=[remarkGfm,remarkCjkFriendly];
export const MarkdownDocument=memo(function MarkdownDocument({children,mode='document',renderers}:Props){
  return <div className={mode==='conversation'?'markdown':'markdown markdown-document'}>
    <ReactMarkdown skipHtml remarkPlugins={plugins} components={{...components,...renderers}}
      urlTransform={(url,key)=>{
        if(key==='src'&&/^data:image\/(?:svg\+xml|png|jpeg|webp);base64,/i.test(url))return url;
        if(key==='src'&&!renderers?.img)return '';
        return defaultUrlTransform(url);
      }}>{children}</ReactMarkdown>
  </div>;
});
