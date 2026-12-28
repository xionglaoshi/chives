import { existsSync } from 'node:fs';
/** Desktop notification dispatch with plain-text title and body. */

export type ExecFileFn = (
  file: string,
  args: readonly string[],
  options: { timeout: number; windowsHide?: boolean },
  callback: (error: Error | null) => void,
) => void;

/** AppleScript string literal: backslash and double quote are the only escapes. */
export function appleScriptString(value: string): string {
  const singleLine = value.replace(/[\r\n]+/g, ' ');
  return `"${singleLine.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export interface SystemNotifierOptions {
  platform?: NodeJS.Platform;
  execFile?: ExecFileFn;
  log?: (message: string, detail?: unknown) => void;
}

function windowsToast(title:string,body:string):string {
  const payload=Buffer.from(JSON.stringify({title,body}),'utf8').toString('base64');
  const script=`
$ErrorActionPreference = 'Stop'
$data = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${payload}')) | ConvertFrom-Json
[void][Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]
[void][Windows.UI.Notifications.ToastNotification,Windows.UI.Notifications,ContentType=WindowsRuntime]
$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$nodes = $xml.GetElementsByTagName('text')
[void]$nodes.Item(0).AppendChild($xml.CreateTextNode($data.title))
[void]$nodes.Item(1).AppendChild($xml.CreateTextNode($data.body))
$app = Get-StartApps | Where-Object { $_.AppID -match 'Microsoft[.]Windows[.]PowerShell|powershell[.]exe' } | Select-Object -First 1
if (-not $app) { throw 'Windows PowerShell notification identity is not registered' }
$notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app.AppID)
if ($notifier.Setting.ToString() -ne 'Enabled') { throw ('Windows notifications are unavailable: ' + $notifier.Setting) }
$notifier.Show([Windows.UI.Notifications.ToastNotification]::new($xml))
`;
  return Buffer.from(script,'utf16le').toString('base64');
}

/** Resolves when the notifier command completes. */
export function sendSystemNotification(
  title: string,
  body: string,
  options: SystemNotifierOptions = {},
): Promise<boolean> {
  // Temporary databases do not isolate the desktop session. Only injected senders may run in tests.
  if(!options.execFile&&(process.env.VITEST||process.env.NODE_ENV==='test'||process.env.CHIVES_TEST_NO_DESKTOP==='1'))
    return Promise.resolve(false);
  const platform = options.platform ?? process.platform;
  const log = options.log ?? ((message, detail) => console.log(message, detail ?? ''));
  if (!['darwin','win32','linux'].includes(platform)) {
    log('system notification skipped: unsupported platform');
    return Promise.resolve(false);
  }
  const helper = platform!=='darwin'||options.execFile ? undefined :
    ['/opt/homebrew/opt/terminal-notifier/terminal-notifier.app','/usr/local/opt/terminal-notifier/terminal-notifier.app'].find(path=>existsSync(path));
  const script = `display notification ${appleScriptString(body)} with title ${appleScriptString(title)}`;
  const execFile =
    options.execFile ??
    ((file, args, execOptions, callback) => {
      // Loaded lazily so tests never import the real sender on non-macOS.
      void import('node:child_process').then(({ execFile: run }) => {
        run(file, [...args], execOptions, (error) => callback(error));
      });
    });
  return new Promise(resolve => {
    const finish = (error: Error | null) => {
      if (error) log('system notification failed', error);
      resolve(!error);
    };
    try {
      if(platform==='win32'){
        execFile('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',windowsToast(title,body)],
          {timeout:10_000,windowsHide:true},finish);
        return;
      }
      if(platform==='linux'){
        execFile('notify-send',['--app-name=Chives','--',title,body],{timeout:5_000},finish);
        return;
      }
      // LaunchServices starts the app in the GUI session, even if the workbench is a background process.
      if (helper) execFile('/usr/bin/open', ['-W', '-n', '-g', '-a', helper, '--args', '-title', title, '-message', body], { timeout: 10_000 }, finish);
      else execFile('osascript', ['-e', script], { timeout: 5_000 }, finish);
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
    }
  });
}
