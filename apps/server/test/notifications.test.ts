import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { EventBus } from '../src/events/index.js';
import { NotificationService, sendSystemNotification } from '../src/notifications/index.js';
import { Store } from '../src/store/index.js';

const cleanups: Array<() => Promise<void>> = [];

async function setup(browserOpen?:()=>boolean) {
  const dataDir = await mkdtemp(join(tmpdir(), 'chives-notify-'));
  const store = Store.open(dataDir);
  const bus = new EventBus();
  const events: string[] = [];
  bus.subscribe((event) => events.push(event.type));
  const calls: Array<{ file: string; args: string[] }> = [];
  const now = new Date('2026-11-17T02:00:00.000Z');
  const service = new NotificationService({
    store,
    bus,
    now: () => now,
    platform: 'darwin',
    ...(browserOpen?{browserOpen}:{}),
    execFile: (file, args, _options, callback) => {
      calls.push({ file, args: [...args] });
      callback(null);
    },
    log: () => undefined,
  });
  const userTask = store.tasks.create({
    botId: 'expert',
    title: '用户任务',
    startedAt: now.toISOString(),
  });
  const proactive = store.tasks.create({
    botId: 'expert',
    title: '盯盘触发',
    startedAt: now.toISOString(),
    origin: 'alert',
  });
  cleanups.push(async () => {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  return { store, bus, events, calls, service, userTask, proactive };
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe('notify_user', () => {
  it('suppresses native desktop commands in test workers without an injected sender',async()=>{
    for(const platform of ['darwin','linux','win32'] as const)
      expect(await sendSystemNotification('test','test',{platform})).toBe(false);
  });

  it('keeps a foreground notice in the timeline without inbox or system delivery', async () => {
    const ctx = await setup();
    const result = ctx.service.notify({
      botId: 'expert',
      taskId: ctx.userTask.id,
      title: '柳工放量',
      body: '现价 8.62，量比 2.1，10:31',
      level: 'important',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.notification.readAt).toBeNull();
    const messages = ctx.store.messages.listByTask(ctx.userTask.id);
    const notice = messages.find((message) => message.kind === 'notice');
    expect(notice?.meta?.['notification']).toBe(true);
    expect(notice?.content).toContain('柳工放量');
    expect(ctx.events).not.toContain('notification.created');
    expect(ctx.calls).toHaveLength(0);
  });

  it('calls osascript with a properly escaped argument array for a proactive task', async () => {
    const ctx = await setup();
    const result = ctx.service.notify({
      botId: 'expert',
      taskId: ctx.proactive.id,
      title: '他说"跌破"',
      body: '路径 C:\\tmp\\x 与 "引号"',
      level: 'urgent',
    });
    expect(result.ok).toBe(true);
    expect(ctx.calls).toHaveLength(1);
    expect(ctx.calls[0]?.file).toBe('osascript');
    const script = ctx.calls[0]?.args[1] ?? '';
    expect(ctx.calls[0]?.args).toEqual(['-e', script]);
    expect(script).toBe(
      'display notification "路径 C:\\\\tmp\\\\x 与 \\"引号\\"" with title "他说\\"跌破\\""',
    );
  });

  it('rate-limits two notifications per task and six per bot per hour', async () => {
    const ctx = await setup();
    const first = ctx.service.notify({
      botId: 'expert',
      taskId: ctx.proactive.id,
      title: 'a',
      body: 'b',
      level: 'info',
    });
    const second = ctx.service.notify({
      botId: 'expert',
      taskId: ctx.proactive.id,
      title: 'a',
      body: 'b',
      level: 'info',
    });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    const third = ctx.service.notify({
      botId: 'expert',
      taskId: ctx.proactive.id,
      title: 'a',
      body: 'b',
      level: 'info',
    });
    expect(third).toMatchObject({ ok: false, code: 'rate_limited' });

    for (let index = 0; index < 4; index += 1) {
      const task = ctx.store.tasks.create({
        botId: 'expert',
        title: `t${index}`,
        startedAt: new Date().toISOString(),
        origin: 'alert',
      });
      expect(
        ctx.service.notify({
          botId: 'expert',
          taskId: task.id,
          title: 'c',
          body: 'd',
          level: 'info',
        }).ok,
      ).toBe(true);
    }
    const otherTask = ctx.store.tasks.create({
      botId: 'expert',
      title: 'later',
      startedAt: new Date().toISOString(),
      origin: 'alert',
    });
    expect(
      ctx.service.notify({
        botId: 'expert',
        taskId: otherTask.id,
        title: 'e',
        body: 'f',
        level: 'info',
      }),
    ).toMatchObject({ ok: false, code: 'rate_limited' });
  });

  it('honours "important and above": info never calls the system notifier', async () => {
    const ctx = await setup();
    ctx.service.notify({
      botId: 'expert',
      taskId: ctx.proactive.id,
      title: '普通消息',
      body: '只进铃铛',
      level: 'info',
    });
    expect(ctx.calls).toHaveLength(0);
    ctx.service.notify({
      botId: 'expert',
      taskId: ctx.proactive.id,
      title: '重要消息',
      body: '可以弹',
      level: 'important',
    });
    expect(ctx.calls).toHaveLength(1);
  });

  it('validates title/body lengths and supports mark read', async () => {
    const ctx = await setup();
    expect(
      ctx.service.notify({
        botId: 'expert',
        taskId: ctx.proactive.id,
        title: 'x'.repeat(41),
        body: 'b',
        level: 'important',
      }),
    ).toMatchObject({ ok: false, code: 'invalid_arguments' });
    expect(
      ctx.service.notify({
        botId: 'expert',
        taskId: ctx.proactive.id,
        title: 't',
        body: 'x'.repeat(301),
        level: 'important',
      }),
    ).toMatchObject({ ok: false, code: 'invalid_arguments' });
    const result = ctx.service.notify({
      botId: 'expert',
      taskId: ctx.proactive.id,
      title: 't',
      body: 'b',
      level: 'info',
    });
    if (!result.ok) throw new Error('expected ok');
    const read = ctx.service.markRead(result.notification.id);
    expect(read?.readAt).not.toBeNull();
    expect(ctx.service.unreadCounts()['expert']).toBeUndefined();
  });
});

it('passes Linux notification text as arguments and surfaces sender errors',async()=>{
  const {sendSystemNotification}=await import('../src/notifications/system.js');
  const received: string[][]=[];
  const ok=await sendSystemNotification('-title','<body>',{platform:'linux',log:()=>{},execFile:(file,args,_options,callback)=>{
    received.push([file,...args]);
    callback(new Error('no desktop notification service'));
  }});
  expect(received).toEqual([['notify-send','--app-name=Chives','--','-title','<body>']]);
  expect(ok).toBe(false);
});

it('keeps Windows notification content separate from PowerShell commands',async()=>{
  const {sendSystemNotification}=await import('../src/notifications/system.js');
  const title='引号 " 与 $env:PATH';
  const body='<>& 中文';
  await expect(sendSystemNotification(title,body,{platform:'win32',execFile:(file,args,options,callback)=>{
    expect(file).toBe('powershell.exe');
    expect(options.windowsHide).toBe(true);
    const decoded=Buffer.from(args[3]!,'base64').toString('utf16le');
    expect(decoded).not.toContain(title);
    const payload=/FromBase64String\('([^']+)'\)/.exec(decoded)?.[1];
    expect(JSON.parse(Buffer.from(payload!,'base64').toString('utf8'))).toEqual({title,body});
    expect(decoded).toContain('CreateTextNode');
    callback(null);
  }})).resolves.toBe(true);
});

it('delivers important inbox notifications to the system when no browser receives them',async()=>{
  let open=false;
  const ctx=await setup(()=>open);
  ctx.service.notifySystem('closed','v1','关闭网页','系统投递');
  expect(ctx.calls).toHaveLength(1);
  expect(ctx.events).toContain('notification.created');
  open=true;
  ctx.service.notifySystem('open','v1','网页已打开','通过网页通知');
  expect(ctx.calls).toHaveLength(1);
  ctx.store.settings.set('proactive',{browserNotify:false});
  ctx.service.notifySystem('disabled','v1','关闭网页通知','系统投递');
  expect(ctx.calls).toHaveLength(2);
});
