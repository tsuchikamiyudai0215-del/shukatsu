/*
 * 試しで Edge を開いたあとの片付け。
 *
 * Playwright で Edge を開くと、見えない形でも、閉じたあとの Alt+Tab に白い札が残る。持ち主はエクスプローラーで、
 * 外から1枚ずつは消せない。残っていたら、エクスプローラーを再起動してまとめて消す。残っていなければ何もしない。
 *
 *   node win/test/tidy.mjs        片付ける（sync.mjs は、終わるときに自分で呼ぶ）
 *   node win/test/tidy.mjs 数      数えるだけ
 *
 * 再起動すると、開いていたフォルダーの窓が閉じるので、同じ場所を開き直す。
 * ファイルのコピーや移動の最中は、途中で切れてしまうので再起動しない。
 */
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/* 札は、ふつうの窓の数え方（EnumWindows）には出てこない。種類の名前を指定すると数えられる */
const COUNT = `
$ProgressPreference = 'SilentlyContinue'
Add-Type 'using System; using System.Runtime.InteropServices; public class Win32 { [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr p, IntPtr a, string c, string t); }'
function Measure-Kind($kind) {
  $n = 0; $h = [IntPtr]::Zero
  while ($n -lt 9999) {
    $h = [Win32]::FindWindowEx([IntPtr]::Zero, $h, $kind, [NullString]::Value)
    if ($h -eq [IntPtr]::Zero) { break }
    $n++
  }
  $n
}
$left = Measure-Kind 'Windows.Internal.Shell.TabProxyWindow'
$busy = Measure-Kind 'OperationStatusWindow'
`;

const RESTART = `
if ($left -gt 0 -and $busy -eq 0) {
  $open = @((New-Object -ComObject Shell.Application).Windows() | Where-Object { $_.FullName -like '*\\explorer.exe' } | ForEach-Object {
    # 「ホーム」や「PC」には URL が無いので、場所の番号（::{…}）で覚える
    if ($_.LocationURL) { $_.LocationURL } else { $p = $_.Document.Folder.Self.Path; if ($p -like '::*') { "shell:$p" } else { $p } } } | Where-Object { $_ })
  $me = (Get-Process -Id $PID).SessionId
  Get-Process explorer | Where-Object { $_.SessionId -eq $me } | Stop-Process -Force
  # ふつうは Windows が自分で立ち上げ直す。先にこちらで開くと、タスクバーの無いフォルダーの窓だけになることがある
  $up = $false
  foreach ($i in 1..40) { Start-Sleep -Milliseconds 250; if ((Measure-Kind 'Shell_TrayWnd') -gt 0) { $up = $true; break } }
  if (-not $up) { Start-Process explorer.exe; foreach ($i in 1..40) { Start-Sleep -Milliseconds 250; if ((Measure-Kind 'Shell_TrayWnd') -gt 0) { $up = $true; break } } }
  if ($up) { Start-Sleep -Seconds 2; foreach ($u in $open) { Start-Process explorer.exe -ArgumentList ('"' + $u + '"') } }
  $after = Measure-Kind 'Windows.Internal.Shell.TabProxyWindow'
}
`;

/* 文字コードで化けないよう、台本は UTF-16 の Base64 で渡し、返事は英数字だけにする */
function ask(script) {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(script + '\n"$left,$busy,$after,$up,$($open.Count)"', 'utf16le').toString('base64')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60000 });
  const [left, busy, after, up, folders] = out.trim().split(/\r?\n/).pop().split(',');
  return { left: +left, busy: +busy, after: +after, up: up === 'True', folders: +folders };
}

/* 片付けて、どうなったかを1行で返す。片付けに失敗しても、試しの結果までは変えない */
export function tidy() {
  if (process.platform !== 'win32') return '';
  try {
    const r = ask(COUNT + RESTART);
    if (!r.left) return 'Alt+Tab の白い札は残っていない';
    if (r.busy) return `Alt+Tab の白い札が ${r.left} 個残っている。ファイルのコピー中なので、エクスプローラーは再起動しなかった（あとで node win/test/tidy.mjs）`;
    if (!r.up) return 'エクスプローラーが立ち上がらない。Ctrl+Shift+Esc の「新しいタスクを実行」で explorer を開く';
    return `エクスプローラーを再起動した（Alt+Tab の白い札 ${r.left} 個 → ${r.after} 個、開き直したフォルダー ${r.folders} 個）`;
  } catch (e) { return 'Alt+Tab の白い札を片付けられなかった：' + e.message.split('\n')[0]; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(process.argv[2] === '数' ? `Alt+Tab の白い札 ${ask(COUNT).left} 個` : tidy());
}
