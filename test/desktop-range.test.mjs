import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {once} from 'node:events';
import {rangeReader} from '../dist/desktop-range.js';

test('real Windows RangeValue reads reject wrong owners, moved or ambiguous controls, abort and stalled UIA', {skip:process.platform!=='win32'},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'union-range-'));
  let child,closed=Promise.resolve();
  t.after(async()=>{try{child?.kill();await closed;}finally{await rm(root,{recursive:true,force:true,maxRetries:5});}});
  const state=path.join(root,'state.json'),freeze=path.join(root,'freeze'),frozen=path.join(root,'frozen');
  const exe=path.join(root,'NativeRange.exe');
  const source=String.raw`
using System;using System.IO;using System.Windows;using System.Windows.Controls;using System.Windows.Automation;using System.Windows.Threading;using System.Windows.Interop;using System.Windows.Media;using System.Diagnostics;using System.Globalization;
class Fixture {
 static Slider Slider(string name,int top){var s=new Slider{Minimum=0,Maximum=90,Value=37,Width=200,Height=30};AutomationProperties.SetName(s,name);Canvas.SetLeft(s,20);Canvas.SetTop(s,top);return s;}
 static string N(double n){return n.ToString(CultureInfo.InvariantCulture);}
 static string Rect(FrameworkElement control){var p=control.PointToScreen(new Point(0,0));return "\"x\":"+N(p.X)+",\"y\":"+N(p.Y)+",\"width\":"+N(control.ActualWidth)+",\"height\":"+N(control.ActualHeight);}
 [STAThread]static void Main(string[] args){try{
  RenderOptions.ProcessRenderMode=RenderMode.SoftwareOnly;
  var app=new Application();var f=new Window{Title="Union isolated native range regression",Width=300,Height=180,Left=20,Top=20,ShowActivated=false,ShowInTaskbar=false};
  var canvas=new Canvas();f.Content=canvas;
  var unique=Slider("Native range",20);var ambiguous=Slider("Ambiguous range",80);var duplicate=Slider("Ambiguous range",80);
  canvas.Children.Add(unique);canvas.Children.Add(ambiguous);canvas.Children.Add(duplicate);
  f.Loaded+=delegate{var row="{\"hwnd\":"+new WindowInteropHelper(f).Handle.ToInt64()+",\"pid\":"+Process.GetCurrentProcess().Id+",\"bounds\":{"+Rect(unique)+"},\"ambiguous\":{"+Rect(ambiguous)+"}}";
   File.WriteAllText(args[0]+".tmp",row,new System.Text.UTF8Encoding(false));File.Move(args[0]+".tmp",args[0]);};
  var timer=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(50)};timer.Tick+=delegate{if(File.Exists(args[1])){File.WriteAllText(args[2],"ready");while(true)System.Threading.Thread.Sleep(1000);}};
  timer.Start();app.Run(f);
 }catch(Exception error){Console.Error.WriteLine(error.ToString());Environment.Exit(1);}}
}
`;
  const encoded=Buffer.from(JSON.stringify({source,exe}),'utf8').toString('base64');
  const script="$ErrorActionPreference='Stop';$c=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('"+encoded+"'))|ConvertFrom-Json;Add-Type -AssemblyName PresentationFramework;Add-Type -AssemblyName UIAutomationTypes;$refs=@('System','System.Xaml',[Windows.Window].Assembly.Location,[Windows.Media.Visual].Assembly.Location,[Windows.DependencyObject].Assembly.Location,[Windows.Automation.ControlType].Assembly.Location);Add-Type -TypeDefinition $c.source -ReferencedAssemblies $refs -OutputAssembly $c.exe -OutputType WindowsApplication";
  await promisify(execFile)(path.join(process.env.SystemRoot??'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{windowsHide:true,timeout:15000});
  child=spawn(exe,[state,freeze,frozen],{windowsHide:false,stdio:['ignore','ignore','pipe']});
  let diagnostics='';child.stderr.setEncoding('utf8');child.stderr.on('data',chunk=>{diagnostics=(diagnostics+chunk).slice(-4096);});
  closed=once(child,'close').catch(()=>{});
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
