import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { listStrategySkills, type StrategySkill } from '../api/client';
import './StrategyPicker.css';

const normalize = (value: string) => value.normalize('NFKC').toLocaleLowerCase().trim();

export function matchesStrategy(skill: StrategySkill, query: string) {
  const fields = [skill.title, skill.boardTitle, skill.description, skill.id].map(normalize);
  return normalize(query).split(/\s+/).every(word => fields.some(field => {
    let position = 0;
    for (const letter of word) {
      const index = field.indexOf(letter, position);
      if (index < 0) return false;
      position = index + letter.length;
    }
    return true;
  }));
}

export function StrategyPicker({selected, onChange}: {selected: string[]; onChange: (ids: string[]) => void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [catalog, setCatalog] = useState<StrategySkill[] | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!open) return;
    const modal = dialog.current;
    modal?.showModal();
    const controller = new AbortController();
    setError(false);
    listStrategySkills(controller.signal).then(setCatalog).catch(() => {
      if (!controller.signal.aborted) setError(true);
    });
    return () => { controller.abort(); modal?.close(); };
  }, [open, attempt]);
  const visible = catalog?.filter(skill => matchesStrategy(skill, query));
  return <>
    <button type="button" className="strategy-trigger" data-active={!!selected.length}
      aria-haspopup="dialog" aria-expanded={open} aria-label={'策略，已选 ' + selected.length + ' 项'}
      onClick={() => { setQuery(''); setOpen(true); }}>策略{selected.length > 0 && <b>{selected.length}</b>}</button>
    {open && createPortal(<dialog ref={dialog} className="strategy-picker" aria-label="分析策略"
      onCancel={() => setOpen(false)} onClick={event => { if (event.target === dialog.current) {
        const rect = dialog.current.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) setOpen(false);
      } }}>
      <header><div><h2>分析策略</h2><p>为当前 Bot 选择策略，可多选</p></div>
        <button type="button" className="strategy-close" aria-label="关闭分析策略" onClick={() => setOpen(false)}>×</button>
      </header>
      <div className="strategy-list">
        {error ? <p role="alert">策略读取失败。<button type="button" onClick={() => setAttempt(value => value + 1)}>重试</button></p>
          : !visible ? <p role="status">正在读取本地策略…</p>
          : !visible.length ? <p role="status">{catalog?.length ? '没有匹配的策略' : '暂无本地策略'}</p>
          : visible.map(skill => {
            const active = selected.includes(skill.id);
            return <button type="button" key={skill.id} className="strategy-option" aria-pressed={active}
              onClick={() => onChange(active ? selected.filter(id => id !== skill.id) : [...selected, skill.id])}>
              <span className="strategy-source">{skill.boardTitle}</span>
              <strong>{skill.title}</strong><span>{skill.description}</span>
              <i className="strategy-check" aria-hidden="true">{active ? '✓' : '+'}</i>
            </button>;
          })}
      </div>
      <footer><input type="search" aria-label="搜索策略" placeholder="搜索策略、榜单或关键词" autoFocus
        value={query} onChange={event => setQuery(event.target.value)}/>
        <span aria-live="polite">已选 {selected.length}</span>
        {selected.length > 0 && <button type="button" className="strategy-clear" onClick={() => onChange([])}>清空</button>}<button type="button" onClick={() => setOpen(false)}>完成</button>
      </footer>
    </dialog>, document.body)}
  </>;
}
