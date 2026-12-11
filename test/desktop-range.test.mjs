import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {once} from 'node:events';
import {rangeReader} from '../dist/desktop-range.js';

test('real Windows RangeValue reads reject wrong owners, moved or ambiguous controls, abort and stalled UIA', {skip:process.platform!=='win32'},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'union-range-'));
  const state=path.join(root,'state.json'),freeze=path.join(root,'freeze'),frozen=path.join(root,'frozen');
  const encoded=Buffer.from(JSON.stringify({state,freeze,frozen}),'utf8').toString('base64');
  const script=String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$config=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'))|ConvertFrom-Json
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName UIAutomationTypes
$window=[Windows.Window]::new()
$window.Title='Union isolated native range regression'
$window.Width=300;$window.Height=180;$window.Left=20;$window.Top=20
$window.ShowActivated=$false;$window.ShowInTaskbar=$false
$canvas=[Windows.Controls.Canvas]::new();$window.Content=$canvas
function New-Slider($name,$top){
 $s=[Windows.Controls.Slider]::new();$s.Minimum=0;$s.Maximum=90;$s.Value=37;$s.Width=200;$s.Height=30
 [Windows.Automation.AutomationProperties]::SetName($s,$name)
 [Windows.Controls.Canvas]::SetLeft($s,20);[Windows.Controls.Canvas]::SetTop($s,$top)
 [void]$canvas.Children.Add($s);return $s
}
$unique=New-Slider 'Native range' 20
$ambiguous=New-Slider 'Ambiguous range' 80
$duplicate=New-Slider 'Ambiguous range' 80
$window.Add_Loaded({
 $point=$unique.PointToScreen([Windows.Point]::new(0,0))
 $other=$ambiguous.PointToScreen([Windows.Point]::new(0,0))
 $row=@{hwnd=([Windows.Interop.WindowInteropHelper]::new($window)).Handle.ToInt64();pid=$PID
  bounds=@{x=$point.X;y=$point.Y;width=$unique.ActualWidth;height=$unique.ActualHeight}
  ambiguous=@{x=$other.X;y=$other.Y;width=$ambiguous.ActualWidth;height=$ambiguous.ActualHeight}}
 [IO.File]::WriteAllText($config.state,($row|ConvertTo-Json -Depth 4),[Text.UTF8Encoding]::new($false))
})
$timer=[Windows.Threading.DispatcherTimer]::new();$timer.Interval=[TimeSpan]::FromMilliseconds(50)
$timer.Add_Tick({if([IO.File]::Exists($config.freeze)){[IO.File]::WriteAllText($config.frozen,'ready');while($true){[Threading.Thread]::Sleep(1000)}}})
$timer.Start();[void]$window.ShowDialog()
`;
  const child=spawn(path.join(process.env.SystemRoot??'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{windowsHide:true,stdio:['ignore','ignore','pipe']});
  let diagnostics='';child.stderr.setEncoding('utf8');child.stderr.on('data',chunk=>{diagnostics=(diagnostics+chunk).slice(-4096);});
  const closed=once(child,'close').catch(()=>{});
  t.after(async()=>{try{child.kill();await closed;}finally{await rm(root,{recursive:true,force:true,maxRetries:5});}});
  async function ready(file){const deadline=Date.now()+15000;while(Date.now()<deadline){try{return await readFile(file,'utf8');}catch{}if(child.exitCode!==null||child.signalCode!==null)break;await delay(50);}throw Error('Native range fixture did not reach its phase: '+diagnostics);}
  const info=JSON.parse(await ready(state));assert.equal(info.pid,child.pid);
  const window={id:'w-'+info.hwnd,pid:info.pid};
  const element={element:1,ref_id:'native-fixture',role:'Slider',name:'Native range',bounds:info.bounds};
  assert.deepEqual(await rangeReader.read(window,element),{native_value:37,minimum:0,maximum:90});
  assert.equal(await rangeReader.read({...window,pid:info.pid+1},element),undefined);
  assert.equal(await rangeReader.read(window,{...element,bounds:{...info.bounds,x:info.bounds.x+100}}),undefined);
  assert.equal(await rangeReader.read(window,{...element,name:'Ambiguous range',bounds:info.ambiguous}),undefined);
  const abort=new AbortController();abort.abort();assert.equal(await rangeReader.read(window,element,abort.signal),undefined);
  await writeFile(freeze,'freeze owned test UI only');await ready(frozen);
  const start=Date.now();assert.equal(await rangeReader.read(window,element),undefined);assert.ok(Date.now()-start<5000,'RangeValue deadline did not bound stalled UIA');
});
