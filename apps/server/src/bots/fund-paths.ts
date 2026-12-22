import { lstatSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';

/** Local ids are filename components and never contain a publisher suffix. */
export function isLocalFundId(id: string): boolean {
  return id.length <= 32 && /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*_fund(?:[2-9]|[1-9][0-9]+)?$/.test(id);
}

export function fundBotPaths(installationRoot: string, id: string) {
  if (!isAbsolute(installationRoot) || !isLocalFundId(id)) {
    throw new Error('基金 Bot 的安装目录或本地 ID 无效');
  }
  const root = join(installationRoot, 'bots', id);
  return {
    root,
    identity: join(root, 'identity.json'),
    manifest: join(root, 'bot.yaml'),
    strategy: join(root, 'strategy'),
    profile: join(root, 'profile'),
    fund: join(root, 'fund'),
    workspace: join(root, 'workspace'),
    versions: join(root, 'versions'),
  };
}

export function availableFundId(sourceId: string, isOccupied: (id: string) => boolean): string {
  if (!isLocalFundId(sourceId)) throw new Error('来源基金 Bot 的本地 ID 无效');
  if (!isOccupied(sourceId)) return sourceId;
  const stem = sourceId.replace(/_fund\d*$/, '');
  for (let number = 2; number <= Number.MAX_SAFE_INTEGER; number++) {
    const suffix = '_fund' + number;
    const candidate = stem.slice(0, 32 - suffix.length).replace(/_$/, '') + suffix;
    if (!isOccupied(candidate)) return candidate;
  }
  throw new Error('没有可用的基金 Bot 本地 ID');
}

export function fundInstallationRoot(dataDir: string): string {
  return basename(dataDir) === 'user-data' ? dirname(dataDir) : dataDir;
}

export function installedFundDirectory(dataDir: string, id: string): string | undefined {
  if (!isLocalFundId(id)) return undefined;
  const paths=fundBotPaths(fundInstallationRoot(dataDir),id);
  if (!lstatSync(paths.identity,{throwIfNoEntry:false})) return undefined;
  if (!lstatSync(dirname(paths.root))?.isDirectory() || !lstatSync(paths.root)?.isDirectory() ||
      !lstatSync(paths.identity).isFile()) {
    throw Error('基金 Bot 的实例目录或身份文件无效');
  }
  return paths.root;
}

export function fundLocalDirectory(dataDir: string,id: string,section:'workspace'|'profile'|'skills'|'memory'): string|undefined {
  const installed=installedFundDirectory(dataDir,id);
  if (!installed) return undefined;
  const path=join(installed,section);
  const stat=lstatSync(path,{throwIfNoEntry:false});
  if (stat && !stat.isDirectory()) throw Error('基金 Bot 使用的本地目录必须是实体目录');
  return path;
}
