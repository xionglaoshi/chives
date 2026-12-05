import {useEffect, useState, type ReactNode} from 'react';
import {appPath} from '../appPath';
import {Logo} from '../brand/Logo';

type Product = {version: string; history: string[][]};

export function ProductVersion({children, installed}: {children: ReactNode; installed: string}) {
  const [product, setProduct] = useState<Product>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(appPath('/api/settings/product-version'), {signal: controller.signal})
      .then(response => {
        if (!response.ok) throw Error();
        return response.json();
      })
      .then(value => {
        if (!Array.isArray(value.history)) throw Error();
        setProduct(value);
        setFailed(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [installed]);

  return <section className="desk-card desk-update-card" aria-labelledby="chives-update-title">
    <header className="desk-update-heading">
      <span className="desk-update-icon"><Logo size={26} title=""/></span>
      <div>
        <h3 id="chives-update-title">Chives 版本</h3>
        <p>{failed ? '无法读取本机版本' : product ? <>当前版本 <strong>{product.version}</strong></> : '正在读取本机版本…'}</p>
      </div>
    </header>
    {children}
    {product && <details className="desk-update-details">
      <summary>版本历史（{product.history.length}）</summary>
      <ol className="desk-update-history">
        {product.history.map(([version, date, change, evidence]) => <li key={version}>
          <div><strong>{version}</strong><small>{date}</small></div>
          <p>{change}</p>
          <small>{evidence}</small>
        </li>)}
      </ol>
      <p>0.14.0 及以前为追溯编号，部分版本未单独发布。</p>
    </details>}
  </section>;
}
