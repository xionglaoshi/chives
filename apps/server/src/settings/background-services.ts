import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import type { ProcessHealth } from '../api/protocol.js';

/** A supervised scheduling process with cache and storage operations in the core. */
export class BackgroundService {
  state: ProcessHealth = 'not_started';
  detail = '';
  private child: ChildProcess | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pending: Promise<void> | undefined;
  private started = false;
  busySince = 0;
  private requestedAt=0;

  /** Ask the timer to advance its next tick. A pending operation remains single-flight. */
  wake() {
    if(!this.started||this.busySince||!this.child?.connected)return;
    if(this.requestedAt&&Date.now()-this.requestedAt>15_000){
      // Only the timer child is disposable. No account work is performed there.
      this.child.kill('SIGKILL');
      return;
    }
    this.requestedAt ||= Date.now();
    this.child.send('wake',()=>{});
  }

  constructor(
    private readonly root: string,
    private readonly name: string,
    private readonly interval: number | (() => number),
    private readonly work: () => Promise<void>,
  ) {}

  start(delay = 0): void {
    if (this.started) return;
    this.started = true;
    this.launch(delay);
  }

  private launch(delay: number): void {
    const child = spawn(process.execPath, [
      join(this.root, 'scripts/background-service.cjs'), this.name, String(this.nextInterval()), String(delay),
    ], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true });
    this.child = child;
    this.requestedAt=0;
    child.on('message', message => {
      if (this.child !== child || !this.started) return;
      if (message === 'ready' && this.state === 'not_started') this.state = 'running';
      if (message !== 'tick') return;
      this.requestedAt=0;
      const previous = this.pending;
      this.pending = Promise.resolve(previous).then(async () => {
        if (this.child !== child || !this.started) return;
        try {
          this.busySince=Date.now()/1000;
          try{await this.work();}finally{this.busySince=0;}
          if (this.child === child) {
            this.state = 'running';
            this.detail = '';
          }
        } catch (error) {
          if (this.child === child) {
            this.state = 'error';
            this.detail = error instanceof Error ? error.message : String(error);
          }
        }
        if (child.connected) child.send({complete:true, delay:this.nextInterval()}, () => {});
      });
    });
    child.once('error', error => { this.detail = error.message; });
    child.once('close', (code, signal) => {
      if (this.child !== child) return;
      this.child = undefined;
      if (!this.started) return;
      this.state = 'error';
      this.detail = `服务进程退出（${signal ?? code ?? '未知'}），正在等待重启。`;
      this.timer = setTimeout(() => this.launch(0), 5_000);
      this.timer.unref();
    });
  }

  private nextInterval():number {
    return typeof this.interval==='number'?this.interval:this.interval();
  }

  async stop(): Promise<void> {
    this.started = false;
    clearTimeout(this.timer);
    const child = this.child;
    this.child = undefined;
    if (child?.connected) child.disconnect();
    child?.kill();
    await this.pending;
    this.state = 'not_started';
  }
}
