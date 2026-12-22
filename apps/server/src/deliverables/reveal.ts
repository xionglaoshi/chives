import {win32,posix} from 'node:path';

import { execFile as nodeExecFile } from 'node:child_process';

import { AppError } from '../errors.js';

export type ExecFileFn = (
  file: string,
  args: readonly string[],
  callback: (error: Error | null) => void,
) => void;

export interface RevealOptions {
  exec?: ExecFileFn;
  platform?: NodeJS.Platform;
}

const defaultExec: ExecFileFn = (file, args, callback) => {
  nodeExecFile(file, [...args], { timeout: 10_000 }, (error) => callback(error));
};

async function runOpen(
  args: readonly string[],
  options: RevealOptions,
): Promise<void> {
  const platform = options.platform ?? process.platform;
  const target=args.at(-1)!;
  const paths=platform==='win32'?win32:posix;
  if(!paths.isAbsolute(target)||target.includes('\0'))
    throw new AppError(400,'reveal_path','需要本机绝对路径');
  const command=platform==='darwin'?'open':platform==='linux'?'xdg-open':platform==='win32'?'explorer.exe':null;
  if(!command)throw new AppError(501,'reveal_unsupported','当前系统不支持打开文件管理器');
  // On Windows and Linux open the containing directory, never execute the file.
  const argv=platform==='darwin'?args:[args.length===2?paths.dirname(target):target];
  const exec = options.exec ?? defaultExec;
  return new Promise<void>((resolve, reject) => {
    exec(command, argv, (error) => {
      if (error === null) resolve();
      else reject(new AppError(500, 'reveal_failed', '无法打开文件管理器，请检查本机桌面和目录权限。'));
    });
  });
}

/** Locate an item in its containing directory. */
export function revealInFinder(absolutePath: string, options: RevealOptions = {}): Promise<void> {
  return runOpen(['-R', absolutePath], options);
}

/** Open a directory itself. */
export function openInFinder(absolutePath: string, options: RevealOptions = {}): Promise<void> {
  return runOpen([absolutePath], options);
}
