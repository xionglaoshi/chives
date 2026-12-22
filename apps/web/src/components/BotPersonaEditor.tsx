import {useEffect, useRef, useState} from 'react';
import type {BotSummary} from '@chives/server/protocol';
import {desk} from './deskApi';
import './CustomBotEditor.css';

type PersonaSettings = {persona: string; revision: string; modified: boolean};

export function BotPersonaEditor({bot, close, saved}: {
  bot: BotSummary;
  close: () => void;
  saved: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [settings, setSettings] = useState<PersonaSettings>();
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const element = dialog.current;
    element?.showModal?.();
    let live = true;
    void desk<PersonaSettings>('bot-persona?botId=' + encodeURIComponent(bot.id))
      .then(value => {
        if (live) {
          setSettings(value);
          setDraft(value.persona);
        }
      })
      .catch(err => { if (live) setError(err.message); });
    return () => { live = false; element?.close?.(); };
  }, [bot.id]);

  async function update(action: 'save' | 'reset') {
    if (!settings || busy) return;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const value = await desk<PersonaSettings>('bot-persona', 'POST', {
        botId: bot.id,
        revision: settings.revision,
        action,
        ...(action === 'save' ? {persona: draft} : {}),
      });
      setSettings(value);
      setDraft(value.persona);
      setNotice(action === 'reset' ? '已还原。' : '已保存。');
      saved();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败，请重试。');
    } finally {
      setBusy(false);
    }
  }

  return <dialog className="custom-editor bot-persona-editor" ref={dialog} aria-labelledby="bot-persona-title"
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <header>
      <h2 id="bot-persona-title">{bot.name} · 个性设定</h2>
      <button type="button" onClick={close} disabled={busy}>关闭</button>
    </header>
    {settings ? <>
      <label>persona.md
        <textarea rows={16} value={draft} onChange={event => setDraft(event.currentTarget.value)}
          maxLength={16000} disabled={busy} spellCheck={false}/>
      </label>
      {bot.custom && <p>还原会恢复创建岗位时的个性设定。</p>}
      <footer>
        <button type="button" disabled={busy || (!settings.modified && draft === settings.persona)}
          onClick={() => void update('reset')}>一键还原出厂设置</button>
        <button type="button" className="primary" disabled={busy || !draft.trim() || draft === settings.persona}
          onClick={() => void update('save')}>保存</button>
      </footer>
    </> : !error && <p role="status">正在读取个性设定…</p>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
  </dialog>;
}
