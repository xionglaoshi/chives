import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveUpload } from '../deliverables/uploads.js';
import { AppError } from '../errors.js';
import type { Store } from '../store/index.js';
import type { MessageRecord } from '../store/types.js';
import { formatShanghaiTime, shanghaiDayKey } from '../time.js';
import type { BotRegistry } from './registry.js';

function questionText(user: MessageRecord): string {
  if (user.content.trim()) return user.content;
  const attachments = user.meta?.attachments;
  const names = Array.isArray(attachments) ? attachments.map(file => file?.name).filter(Boolean) : [];
  return names.length ? '用户仅发送了附件：' + names.join('、') : '该条用户消息没有文字。';
}

function originalQuestion(store: Store, reply: MessageRecord): string {
  if (!reply.taskId) return '未记录对应的用户提问。';
  const task = store.tasks.get(reply.taskId);
  const user = store.messages.listByTask(reply.taskId).reverse().find(message =>
    message.botId === reply.botId && message.seq < reply.seq && message.role === 'user' && message.kind === 'text');
  if (user) return questionText(user);
  if (task?.parentTaskId) {
    const parentQuestion = store.messages.listByTask(task.parentTaskId).reverse().find(message =>
      message.role === 'user' && message.kind === 'text' && message.createdAt <= task.startedAt);
    if (parentQuestion) return questionText(parentQuestion);
  }
  return task?.brief ? '未记录直接提问。本次委派内容：' + task.brief : '未记录对应的用户提问。';
}

export function prepareForwardedReply(store: Store, registry: BotRegistry, repo: string,
  recipient: string, replyId: string, workspace: string, allowContextFile: boolean) {
  const reply = store.messages.get(replyId);
  if (!reply || reply.role !== 'bot' || reply.kind !== 'text' || !reply.content.trim())
    throw new AppError(404, 'reply_not_found', '找不到可转发的 Bot 回复。');
  if (reply.botId === recipient) throw new AppError(400, 'same_bot', '请选择其他 Bot。');
  const date = new Date(reply.createdAt);
  const author = registry.get(reply.botId)?.name ?? reply.botId;
  const history = reply.taskId ? store.messages.listByTask(reply.taskId) : [reply];
  const turns = history.filter(message => message.botId === reply.botId && message.seq <= reply.seq &&
    message.kind === 'text' && (message.role === 'user' || message.role === 'bot'));
  const transcript = () => turns.map(message => {
    const speaker = message.role === 'user' ? '用户' : author;
    const content = message.role === 'user' ? questionText(message) : message.content;
    return '## ' + speaker + ' · ' + message.createdAt + '\n\n' + content;
  }).join('\n\n');
  const attachments = allowContextFile
    ? [saveUpload(workspace, author + '-原会话上下文.md', Buffer.from(transcript()))] : [];
  const slots: Record<string,string> = {
    原岗位: author,
    上下文说明: attachments[0]
      ? '你可以按需调阅原 Bot 在这条回复之前的同一任务对话，充分了解用户的意图、前文假设和讨论背景，再形成自己的判断。原会话记录见工作区附件 ' + attachments[0].path + '。'
      : '用户已关闭附件读取，请根据下方原问题和回复进行评议。',
    目标岗位: registry.get(recipient)?.name ?? recipient,
    回复时间: shanghaiDayKey(date) + ' ' + formatShanghaiTime(date) + '（北京时间）',
    原问题: originalQuestion(store, reply),
    回复原文: reply.content,
  };
  const prompts = JSON.parse(readFileSync(join(repo, 'config', 'ask-ai-prompts.json'), 'utf8'));
  const template: string = prompts['转发问AI'];
  const text = template.replace(/\{\{([^{}]+)\}\}/g, (match, key: string) => slots[key] ?? match);
  return {text, attachments};
}
