import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFile, link, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { UnionHost } from '../../dist/host.js';

const harnessDirectory = fileURLToPath(new URL('../../harness/', import.meta.url));
const windowA = { id:'w-100',pid:1000,process_instance:'process-100',title:'Duplicate title',app_name:'Fixture.exe',
  bounds:{x:20,y:40,width:96,height:64},is_focused:false,visible:true,minimized:false };
const windowB = { ...windowA,id:'w-101',pid:1001,process_instance:'process-101',is_focused:true };
const exact = row => ({ window_id:row.id, pid:row.pid, process_instance:row.process_instance });
const whitePng = 'iVBORw0KGgoAAAANSUhEUgAAAGAAAABACAYAAADlNHIOAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAACjSURBVHhe7dGhAQAwDICw/v9063fAMInEMktq3sBfBsQMiBkQMyBmQMyAmAExA2IGxAyIGRAzIGZAzICYATEDYgbEDIgZEDMgZkDMgJgBMQNiBsQMiBkQMyBmQMyAmAExA2IGxAyIGRAzIGZAzICYATEDYgbEDIgZEDMgZkDMgJgBMQNiBsQMiBkQMyBmQMyAmAExA2IGxAyIGRAzIGZAzIDYARVepZJ86xJNAAAAAElFTkSuQmCC';

async function fixture(t, {missingSupplementalGuide=false,minimized=false,now}={}) {
  const root=await mkdtemp(path.join(tmpdir(),'union-desktop-'));
  const executable=path.join(root,'agent-desktop.exe');
  const supplemental=path.join(root,'cua-driver.exe');
  const cwd=path.join(root,'project');
  const calls=path.join(root,'native-calls.txt');
  const release=path.join(root,'release-action');
  await Promise.all([copyFile(process.execPath,executable),mkdir(cwd),writeFile(calls,'')]);
  await link(executable,supplemental);
  await writeFile(path.join(root,'mcp'),`
    const fs=require('node:fs');
    const readline=require('node:readline');
    const file=${JSON.stringify(calls)};
    const flags=process.argv.slice(2);
    const cua=flags.includes('--direct');
    const tools=cua ? ['list_windows','get_window_state','set_value','press_key','set_window_frame','bring_to_front'] : ['desktop_version','desktop_skills_get','desktop_list_windows','desktop_list_apps','desktop_snapshot','desktop_screenshot','desktop_set_value','desktop_focus_window','desktop_click'];
    const windows=${JSON.stringify([windowA,{...windowB,minimized}])};
    let snapshots=0;
    fs.appendFileSync(file,JSON.stringify({spawn:flags,pid:process.pid})+'\\n');
    const line=readline.createInterface({input:process.stdin});
    line.on('line',line=>{
      const msg=JSON.parse(line);
      if (msg.id===undefined) return;
      let result;
      const send=payload=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg.id,...payload})+'\\n');
      if(msg.method==='initialize') result={protocolVersion:msg.params.protocolVersion,serverInfo:{name:cua?'cua-driver':'agent-desktop',version:cua?'0.70.7':'1.3.1'},capabilities:{tools:{}},...(cua&&!${missingSupplementalGuide}?{instructions:'# Exact installed supplemental guide'}:{})};
      else if(msg.method==='tools/list') result={tools:tools.map(name=>({name,inputSchema:{type:'object'}}))};
      else if(msg.method==='tools/call') {
        const {name,arguments:args}=msg.params;
        if(!tools.includes(name)) return send({error:{code:-32601,message:'unknown fixture method'}});
        fs.appendFileSync(file,JSON.stringify({name,args})+'\\n');
        const encode=(data,image=false)=>({content:[
          {type:'text',text:JSON.stringify({command:name,data,ok:true,version:'2.6'})},
          ...(image?[{type:'image',mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB1sAAAAASUVORK5CYII='}]:[]),
        ]});
        if(name==='list_windows') result={content:[],structuredContent:{windows:windows.map(row=>({window_id:Number(row.id.slice(2)),pid:row.pid,bounds:row.bounds}))}};
        else if(name==='get_window_state' && args.tree_format!=='both') return send({error:{code:-32602,message:'Structured elements require tree_format:both'}});
        else if(name==='get_window_state') result={
          content:args.include_screenshot?[{type:'image',mimeType:'image/png',data:${JSON.stringify(whitePng)}}]:[],
          structuredContent:{pid:args.pid,window_id:args.window_id,snapshot_id:'cua-fixture',tree_markdown:'Unicode input',elements_complete:true,
            screenshot_width:96,screenshot_height:64,elements:[
              {element_token:'visible-input',label:fs.existsSync(${JSON.stringify(path.join(root,'oversized-label'))})?'X'.repeat(65537):'Unicode input',role:'Slider',value:'58 像素',enabled:true,selected:false,frame:{x:30,y:50,w:28,h:20}},
              {element_token:'outside-window',label:'Outside window',frame:{x:1500,y:850,w:20,h:20}},
            ]},
        };
        else if(name==='set_value') result={content:[],structuredContent:fs.existsSync(${JSON.stringify(path.join(root,'native-receipt.json'))})?JSON.parse(fs.readFileSync(${JSON.stringify(path.join(root,'native-receipt.json'))},'utf8')):{delivery:{mode:'background'},effect:'unverifiable',route:'accessibility'}};
        else if(name==='press_key' || name==='set_window_frame') result={content:[],structuredContent:fs.existsSync(${JSON.stringify(path.join(root,'native-receipt.json'))})?JSON.parse(fs.readFileSync(${JSON.stringify(path.join(root,'native-receipt.json'))},'utf8')):{delivery:{mode:'unknown'},effect:'unverifiable',route:'global_input'}};
        else if(name==='desktop_version') result=encode({version:'1.3.1',os:'windows',target:'x86_64'});
        else if(name==='desktop_skills_get') result=encode({skill:args.name,full:true,content:'# Exact installed '+args.name+'\\n'});
        else if(name==='desktop_list_windows') {
          if(fs.existsSync(${JSON.stringify(path.join(root,'focus-target'))}))for(const row of windows)row.is_focused=row.id==='w-'+fs.readFileSync(${JSON.stringify(path.join(root,'focus-target'))},'utf8');
          result=encode(windows);
          if(fs.existsSync(${JSON.stringify(path.join(root,'rotate-window'))})) windows[1].process_instance='replacement-process';
        }
        else if(name==='desktop_list_apps') result=encode({apps:[{name:'Fixture.exe'}]});
        else if(name==='desktop_snapshot') {
          const snapshot_id='native-'+(++snapshots);
          const window=windows.find(w=>w.id===args.window_id);
          result=encode({window,snapshot_id,complete:true,ref_count:1,tree:{
            role:'edit',name:'Localized edit',ref_id:'@'+snapshot_id+':e1',bounds:window.bounds,available_actions:['SetValue'],
          }});
        } else if(name==='desktop_screenshot') result=encode({width:1,height:1},true);
        else if(name==='desktop_set_value') {
          result=encode({delivered:true});
          if(args.value==='hold desktop action'){
            const timer=setInterval(()=>{
              if(!fs.existsSync(${JSON.stringify(release)})) return;
              clearInterval(timer); send({result});
            },25);
            timer.unref();
            return;
          }
        }
        else if(name==='bring_to_front') {
          if(!fs.existsSync(${JSON.stringify(path.join(root,'focus-noop'))}))fs.writeFileSync(${JSON.stringify(path.join(root,'focus-target'))},String(args.window_id));
          result={content:[],structuredContent:{landed_on_target:true,now_fg_hwnd:'0x'+args.window_id.toString(16),target_hwnd:'0x'+args.window_id.toString(16)}};
        }
        else result=encode({focused:true});
      } else return send({error:{code:-32601,message:'unknown method'}});
      if(msg.method==='initialize' && fs.existsSync(${JSON.stringify(path.join(root,'hold-initialize'))})) {
        const timer=setInterval(()=>{if(!fs.existsSync(${JSON.stringify(release)}))return;clearInterval(timer);send({result});},25);
        timer.unref();return;
      }
      send({result});
    });
  `);
  const sha256=createHash('sha256').update(await readFile(executable)).digest('hex');
  const host=new UnionHost({ harnessDirectory,now,stateDirectory:path.join(root,'state'),desktopProvider:{executable,sha256},
    cuaDesktopProvider:{executable:supplemental,sha256} });
  t.after(async()=>{
    await host.shutdown();
    await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  });
  const opened=await host.call('context',{action:'open',task:'Desktop provider fixture',cwd});
  for(const document of opened.required_documents)await readDoc(host,opened.context_id,document.doc_id);
  return {host, context_id:opened.context_id,calls,release,root};
}

async function readDoc(host,context_id,doc_id) {
  let cursor, text='';
  do {
    const page=await host.call('read',{context_id,source:{kind:'document',doc_id},...(cursor?{cursor}:{})});
    text+=page.text; cursor=page.next_cursor;
  } while(cursor);
  return text;
}

async function bind(f, provider='agent-desktop') {
  for(const id of ['guide:desktop','guide:native-exec','guide:mcp'])await readDoc(f.host,f.context_id,id);
  const {provider_instance_id,doc_ids}=await f.host.call('computer_use',{action:'guide',context_id:f.context_id,provider});
  for(const id of doc_ids)await readDoc(f.host,f.context_id,id);
  return {context_id:f.context_id,provider,provider_instance_id};
}

async function observation(f,base,window,delivery='background') {
  return (await f.host.call('computer_use',{...base,action:'capture',target:exact(window),mode:'ax',delivery})).observation_id;
}

async function waitFor(check) {
  for(let i=0;i<100;i++){if(await check())return; await delay(25);}
  assert.fail('The desktop fixture did not reach the expected phase');
}

function editValue(f,base,observation_id,operation_id,value,delivery='background',signal) {
  return f.host.call('computer_use',{...base,action:'set_value',operation_id,observation_id,element:1,value,delivery},{signal});
}


export {fixture,bind,observation,readDoc,windowA,windowB,exact,waitFor,editValue,whitePng,harnessDirectory};
