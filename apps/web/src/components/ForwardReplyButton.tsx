import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { BotSummary, MessageDto } from '@chives/server/protocol';
import { forwardBotReply } from '../api/client';
import { conversationHash } from '../utils/routes';
import { botPortraitUrl } from './BotPortraitPicker';

const actionLabel = '问其他Bot';

export function ForwardReplyButton({message, bots}: {message: MessageDto; bots: readonly BotSummary[]}) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const inFlight = useRef(false);
  const targets = bots.filter(bot => bot.id !== message.botId && bot.hired !== false);
  useEffect(() => {
    if (!open) return;
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, [open]);

  async function forward(target: BotSummary) {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(target.id);
    setError('');
    try {
      await forwardBotReply(target.id, message.id);
      if (dialog.current?.open) {
        setOpen(false);
        window.location.hash = conversationHash(target.id);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '转发失败，请重试。');
    } finally {
      inFlight.current = false;
      setSending(null);
    }
  }

  return <>
    <button type="button" title="转发给其他 Bot 评议" aria-haspopup="dialog" onClick={() => { setError(''); setOpen(true); }}>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
        <path d="m9 2 5 4.5L9 11V8c-3 0-5.5 1.25-7 4.5C2.25 7.5 4.25 5 9 5z"/>
      </svg>{actionLabel}
    </button>
    {open && createPortal(<dialog ref={dialog} className="forward-reply" aria-label={actionLabel} onCancel={() => setOpen(false)}>
      <header><h2>{actionLabel}</h2><button type="button" aria-label="关闭" onClick={() => setOpen(false)}>×</button></header>
      <p>选择一个 Bot，立即评议这条回复。</p>
      {targets.map(target => <button type="button" key={target.id} className="forward-reply__target"
        disabled={sending !== null} onClick={() => void forward(target)}>
        <img src={botPortraitUrl(target.portraitId ?? 'man-01')} alt="" width="28" height="35" />
        {target.name}{sending === target.id && <small role="status">正在转发…</small>}
      </button>)}
      {!targets.length && <p>暂无其他在岗 Bot。</p>}
      {error && <p role="alert">{error}</p>}
    </dialog>, document.body)}
  </>;
}
