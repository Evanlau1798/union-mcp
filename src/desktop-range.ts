import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import * as z from 'zod/v4';
import { type DesktopRef } from './desktop-observation.js';

type Range = { native_value: number; minimum: number; maximum: number };
const execute = promisify(execFile);
const range = z.object({ native_value: z.number().finite(), minimum: z.number().finite(), maximum: z.number().finite() })
  .refine(row => row.minimum <= row.native_value && row.native_value <= row.maximum);
const probe = String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName WindowsBase
$root=[Windows.Automation.AutomationElement]::FromHandle([IntPtr]$config.hwnd)
if($root.Current.ProcessId -ne $config.pid){throw 'Window owner changed'}
$role=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::Slider)
$name=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,$config.name)
$items=$root.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.AndCondition]::new($role,$name))
$matches=@($items | Where-Object {
  $b=$_.Current.BoundingRectangle
  [Math]::Abs($b.X-$config.bounds.x) -le 2 -and [Math]::Abs($b.Y-$config.bounds.y) -le 2 -and
  [Math]::Abs($b.Width-$config.bounds.width) -le 2 -and [Math]::Abs($b.Height-$config.bounds.height) -le 2
})
if($matches.Count -ne 1){throw 'Slider identity is ambiguous or changed'}
$item=$matches[0]
if($item.Current.ProcessId -ne $config.pid -or !$item.Current.IsEnabled -or $item.Current.IsPassword){throw 'Slider is unavailable'}
[object]$pattern=$null
if(!$item.TryGetCurrentPattern([Windows.Automation.RangeValuePattern]::Pattern,[ref]$pattern)){throw 'No native range'}
$r=([Windows.Automation.RangeValuePattern]$pattern).Current
if($r.IsReadOnly -or $root.Current.ProcessId -ne $config.pid){throw 'Slider owner or range changed'}
[pscustomobject]@{native_value=$r.Value;minimum=$r.Minimum;maximum=$r.Maximum}|ConvertTo-Json -Compress
`;
export const rangeReader = {
  async read(window: { id: string; pid: number }, element: DesktopRef, signal?: AbortSignal): Promise<Range | undefined> {
    const hwnd = Number(/^w-(\d+)$/.exec(window.id)?.[1]);
    if (process.platform !== 'win32' || !Number.isSafeInteger(hwnd) || hwnd <= 0 ||
      element.role?.toLowerCase() !== 'slider' || !element.name || !element.bounds) return undefined;
    const config = Buffer.from(JSON.stringify({ hwnd, pid: window.pid, name: element.name, bounds: element.bounds }), 'utf8').toString('base64');
    const script = "$config=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + config + "'))|ConvertFrom-Json\n" + probe;
    const executable = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    try {
      const { stdout } = await execute(executable, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
        { windowsHide: true, timeout: 3000, maxBuffer: 65536, signal, encoding: 'utf8' });
      return range.parse(JSON.parse(stdout.trim()));
    } catch { return undefined; }
  },
};
