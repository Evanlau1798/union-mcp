import {reserveInbox} from './work-inbox-schema.js';
import { removeAgent, removeChat } from './work-delete.js';
import {routeDiscussion,controlGroup} from './work-discussion.js';
import {attachmentImage,initAttachments,bindAttachments,readAttachment} from './work-attachments.js';
import {canReadFile,initSharing,readChat,linkMessage,allowsDepth,groupBots,findRoom,share,listShares,enqueue,mail} from './work-sharing.js';
import {randomBytes, randomUUID} from 'node:crypto';
import {check,clean,hash,ids,num,str,terminal,type Row} from './work-data.js';
import {wakeInstruction} from './work-mcp-contracts.js';
import {grantHome} from './work-projects.js';
import {WorkDevelopment} from './work-development.js';
import {WorkDelegation} from './work-delegation.js';
import {checkRoomAvatar,setRoomAvatar,validatedAvatar} from './work-room-avatar.js';
import {DashboardMedia} from './dashboard-media.js';
import {checkOwner,type Receiver} from './work-handling.js';
const tokens=()=> 'uw_'+randomBytes(32).toString('hex');
const control=['room_avatar','authorize','pair','task','delegate','steer','stop','codex_start','clear'];
const kinds=['message','tool','plan','file','search','mcp','image','commentary','status','result'];
export class WorkStore extends WorkDevelopment {
  readonly media:DashboardMedia;
  private readonly delegation=new WorkDelegation(this.db);
  constructor(file:string){
    super(file);
    initSharing(this.db);
    initAttachments(this.db);
    this.media=new DashboardMedia(this.db,Date.now,true);
  }
  sendWakeTest(actor:string,room_id:string,text:string){
    this.tx(()=>{
      this.room('user',room_id);
      const {message_id}=this.post('user',room_id,text,'message',null,[actor]);
      check(this.run(`INSERT OR REPLACE INTO work_event_tests(actor,msg,created,expires)
        SELECT ?,id,created_at,created_at+120000 FROM messages WHERE id=? AND sender_id='user' AND text=?`,
        actor,num(message_id),text).changes);
    });
  }
  override deliveryView(actor:string,input:Row,get:boolean,receiver?:Receiver){
    const result=super.deliveryView(actor,input,get,receiver);
    this.delegation.decorate(actor,result.tasks,result.messages);
    return result;
  }
  async call(actor:string,input:Row,signal?:AbortSignal,authorizeHome=false,guard?:()=>void,owner?:string):Promise<Row>{
    this.active(actor);
    const action=str(input.action);
    if(action==='read_attachment')return readAttachment(this.db,actor,str(input.id),num(input.offset??0),num(input.limit??8000),(a,id)=>canReadFile(this.db,a,id));
    if(action==='read_chat')return readChat(this.db,actor,input);
    if(action==='list_shares'){check(actor==='user');return {shares:listShares(this.db,findRoom(this.db,str(input.session_id)))}}
    if(action==='snapshot'||action==='get'){
      this.db.exec('BEGIN');
      try{
        const result=this.deliveryView(actor,input,action==='get');
        if(action!=='get')return result;
        const {me,tasks,...page}=result;
        return page;
      }finally{this.db.exec('COMMIT')}
    }
    if(action==='wait')return this.wait(actor,input,signal);
    if(action==='image'){
      const id=str(input.image_id);
      const image=await this.image(actor,id);
      check(image,'Image expired.');
      return {data:image.data.toString('base64'),mimeType:image.mime};
    }
    const op=str(input.operation_id,512);
    const digest=hash(JSON.stringify(input));
    const image=input.image;
    let block:{mimeType:string,data:string}|undefined;
    if(image!=null){
      check(['send','report','develop'].includes(action)&&typeof image==='string'&&image.length<=2796300);
      const match=/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+=*)$/.exec(image);
      check(match&&Buffer.byteLength(match[2],'base64')<=2097152&&this.media.policy().enabled,'Invalid or disabled image.');
      block={data:match[2],mimeType:match[1]};
    }
    const out:Row=this.tx(()=>{
      guard?.();
      this.active(actor);
      const old=this.get('SELECT * FROM receipts WHERE actor=? AND op=?',actor,op);
      if(old){
        check(old.digest===digest,'Operation ID reused with different input.');
        const value=JSON.parse(String(old.result));
        if(value.room_id)this.room(actor,value.room_id,false);
        // Retries can retrieve the published reply, never a new delivery.
        return action==='send'&&input.reply_wait_ms!==undefined ? {...value,replayed:true} : value;
      }
      if(owner!==undefined||actor!=='user'&&typeof input.reply_to==='number'&&
        this.get('SELECT 1 FROM work_scheduled_mail WHERE msg=?',input.reply_to))checkOwner(this.db,actor,owner,input);
      if(authorizeHome){
        check(actor==='user'&&action==='develop'&&!input.session_id);
        grantHome(this.db,input.cwd);
      }
      let result:Row;
      if(actor!=='user'&&control.includes(action)&&this.ask()){
        if(action==='delegate')this.delegation.target(actor,this.task(actor,str(input.task_id)),input);
        const id=randomUUID();
        check(!block && JSON.stringify(input).length<64000);
        this.run('INSERT INTO approvals VALUES(?,?,?,?,?,?)',id,actor,action,
          clean(action==='room_avatar'?checkRoomAvatar(this.db,actor,input):input.summary||input.title||input.text||input.name||input.task_id||action).slice(0,512),Date.now(),JSON.stringify(input));
        result={pending:true,id};
      }else result=this.change(actor,input,block?randomUUID():null);
      if(block&&action==='develop'){
        this.run("UPDATE commands SET state='attaching' WHERE msg=? AND action='start'",num(result.message_id));
      }
      if(input.attachments!==undefined){
        check(actor==='user'&&!image&&(action==='send'||action==='develop'));
        bindAttachments(this.db,result.message_id,input.attachments);
      }
      const {token,...safe}=result;
      this.run('INSERT INTO receipts VALUES(?,?,?,?)',actor,op,digest,JSON.stringify(safe));
      return result;
    });
    if(block&&out.image_id){
      const id=String(out.image_id);
      if(!this.media.list(id).length){
        try{await this.media.save(id,'input',[block])}
        finally{
          this.tx(()=>{
            if(action!=='develop')return;
            const ready=this.media.list(id).length>0;
            const changed=this.run("UPDATE commands SET state=? WHERE msg=? AND state='attaching'",
              ready?'queued':'cancelled',num(out.message_id)).changes;
            if(changed&&!ready)this.run("UPDATE tasks SET status='failed' WHERE id=?",str(out.task_id));
          });
        }
      }
      check(this.media.list(id).length,'Attachment unavailable.');
    }
    if(action==='send'||action==='ack')mail.emit(this.db.location?.()??'');
    return out;
  }
  async image(actor:string,id:string){
    const msg=this.get('SELECT id FROM messages WHERE image_id=?',id);
    const mid=msg?.id??this.get('SELECT msg FROM work_attachments WHERE id=?',id)?.msg;
    this.active(actor);
    check(mid&&canReadFile(this.db,actor,Number(mid)));
    const data=msg?await this.media.get(id,0):await attachmentImage(this.db,id);
    this.active(actor);
    check(canReadFile(this.db,actor,Number(mid)));
    return data;
  }
  private members(room:string){return this.all('SELECT actor FROM members WHERE room=?',room).map(r=>String(r.actor))}
  private requireIdle(agent:string|null,room:string|null){
    check(!this.get(`SELECT 1 FROM tasks WHERE status IN ('queued','running','waiting')
      AND (? IS NULL OR agent_id=?) AND (? IS NULL OR room_id=?)`,agent,agent,room,room),
      'Stop or transfer active work first.');
  }
  private post(actor:string,room:string,text:string,kind:string,task:string|null,to:string[],reply:number|null=null,image:string|null=null,broadcast=false){
    const members=this.members(room);
    const targets=[...new Set(to)].filter(a=>a!==actor);
    for(const a of targets){check(members.includes(a));this.active(a)}
    const parent=reply?this.get('SELECT * FROM messages WHERE room_id=? AND id=?',room,reply):null;
    if(reply)check(parent&&parent.state!=='cancelled');
    const recipients=broadcast?groupBots(this.db,room).map(a=>String(a.id)).filter(id=>id!==actor):targets;
    const depth=actor==='user'?0:this.nextDepth(room,parent);
    if(kind==='message'&&(broadcast||targets.some(a=>a!=='user')))check(allowsDepth(this.db,depth,room),'Waiting for human input.');
    const id=Number(this.run('INSERT INTO messages(room_id,sender_id,text,kind,task_id,reply_to,mentions,created_at,state,image_id,depth) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      room,actor,clean(text),kind,task,reply,JSON.stringify(targets),Date.now(),'stored',image,depth).lastInsertRowid);
    for(const a of recipients)this.run('INSERT INTO delivery VALUES(?,?,?)',id,a,'stored');
    if(actor==='user'&&['message','plan','steer'].includes(kind))linkMessage(this.db,id);
    enqueue(this.db,id,recipients);
    return {message_id:id,image_id:image};
  }
  public advance(){this.nextTurn(request=>this.change('user',request,null))}
  private change(actor:string,i:Row,image:string|null):Row{
    const extra=this.extension(actor,i,request=>this.change('user',request,null),image);
    if(extra)return extra;
    const user=actor==='user';
    const action=str(i.action);
    const now=Date.now();
    if(action==='room_avatar')return setRoomAvatar(this.db,actor,i);
    if(action==='approve'){
      check(user&&typeof i.allow==='boolean');
      const id=str(i.id),row=this.get('SELECT * FROM approvals WHERE id=?',id);
      check(row);
      const agent=String(row.actor),request=JSON.parse(String(row.input));
      this.run('DELETE FROM approvals WHERE id=?',id);
      if(i.allow)this.active(agent);
      const result=i.allow?this.change(agent,request,null):{denied:true};
      const {token,...safe}=result;
      this.run('UPDATE receipts SET result=? WHERE actor=? AND op=?',JSON.stringify(safe),agent,request.operation_id);
      return result;
    }
    if(action==='authorize'){check(!user&&i.tool&&i.digest);return {authorized:true}}
    if(action==='group_limit'||action==='stop_group'){
      check(user);
      return controlGroup(this.db,this.room(actor,str(i.room_id)),i);
    }
    if(action==='settings'){
      check(user&&typeof i.ask==='boolean');
      this.run('UPDATE config SET ask=?',Number(i.ask));
      return {ask:i.ask};
    }
    if(action==='pair'){
      const id=randomUUID(),token=tokens(),parent=i.parent_id?str(i.parent_id):user?null:actor;
      const task=i.task_id?str(i.task_id):null;
      if(parent)this.active(parent);
      check(user||(parent===actor&&task));
      if(task){
        const t=this.task(actor,task);
        check(!this.delegation.parent(task));
        check((user||t.agent_id===actor)&&!t.native&&!terminal.includes(String(t.status)));
        check(this.room(actor,String(t.room_id)).kind==='group');
        this.run('INSERT INTO members(room,actor) VALUES(?,?)',String(t.room_id),id);
        this.run('UPDATE tasks SET agent_id=? WHERE id=?',id,task);
        this.run(`UPDATE delivery SET actor=? WHERE actor=? AND state='stored'
          AND msg IN (SELECT id FROM messages WHERE task_id=? AND kind IN ('plan','steer','stop'))`,id,String(t.agent_id),task);
      }
      const origin=i.origin===undefined?undefined:str(i.origin,512);
      check(!origin||user&&!task);
      // A label supplied by a token client is not evidence of a platform identity.
      const platform=origin?clean(i.platform||'Agent',64):'Work client';
      this.run('INSERT INTO agents(id,name,platform,parent_id,secret,scope) VALUES(?,?,?,?,?,?)',id,clean(i.name||platform,80),platform,parent,hash(token),task);
      if(origin){
        reserveInbox(this.db,id,origin);
        if(/^muse(\.ai)?$/i.test(platform.trim()))
          this.run('INSERT INTO work_away_choice VALUES(?,1,0)',id);
        return {agent_id:id};
      }
      return {agent_id:id,token};
    }
    if(action==='delete_agent'){
      check(user);
      const id=str(i.agent_id);
      removeAgent(this.db,id);
      return {agent_id:id,deleted:true};
    }
    if(['rotate','archive_agent','profile','rename','wake','wake_report'].includes(action)){
      const id=str(i.agent_id||actor);
      check(id!=='codex'||(user&&action==='profile'));
      check(this.get('SELECT id FROM agents WHERE id=?',id));
      check(user||((action==='rename'||action==='profile'||action==='wake_report')&&id===actor));
      if(action==='rotate'){
        check(!this.get('SELECT 1 FROM work_channel_only WHERE actor=?',id));
        const token=tokens();
        this.run('UPDATE agents SET secret=? WHERE id=?',hash(token),id);
        return {agent_id:id,token};
      }
      if(action==='archive_agent'){
        if(i.archived===true)this.requireIdle(id,null);
        check(typeof i.archived==='boolean'||typeof i.keep==='boolean');
        this.run('UPDATE agents SET archived=coalesce(?,archived),keep=coalesce(?,keep) WHERE id=?',
          typeof i.archived==='boolean'?Number(i.archived):null,typeof i.keep==='boolean'?Number(i.keep):null,id);
      }
      if(action==='profile'){
        check(i.name!==undefined||i.bio!==undefined||i.avatar!==undefined);
        if(i.name!==undefined)this.run('UPDATE agents SET name=? WHERE id=?',clean(i.name,80),id);
        if(i.bio!==undefined||i.avatar!==undefined){
          this.run("INSERT OR IGNORE INTO profiles VALUES(?,'','')",id);
          if(i.bio!==undefined)this.run('UPDATE profiles SET bio=? WHERE id=?',i.bio===''?'':clean(i.bio,500),id);
          if(i.avatar!==undefined)this.run('UPDATE profiles SET avatar=? WHERE id=?',validatedAvatar(i.avatar),id);
        }
      }
      if(action==='rename')this.run('UPDATE agents SET name=? WHERE id=?',clean(i.name,80),id);
      if(action==='wake_report')this.run('UPDATE agents SET wake_status=? WHERE id=?',clean(i.wake_status,120),id);
      if(action==='wake'){
        const at=i.wake_at==null?null:num(i.wake_at,8640000000000000);
        const interval=num(i.interval_min??0,60),until=i.until==null?null:num(i.until,8640000000000000);
        check([0,1,5,15,20,30,60].includes(interval)&&(!interval||at&&until&&until>at),'An interval needs an end time.');
        check(!until||at&&until>at);
        this.run('UPDATE agents SET wake_at=?,interval_min=?,until=?,wake_status=? WHERE id=?',at,interval,until,'pending',id);
        return {instruction:wakeInstruction(at,until,interval)};
      }
      return {agent_id:id};
    }
    const scope=this.get('SELECT scope FROM agents WHERE id=?',actor)?.scope;
    if(!user&&['delegate','task','codex_start'].includes(action)){
      check(!this.get(`SELECT 1 FROM task_children c JOIN tasks t ON t.id=c.child
        WHERE t.agent_id=? AND t.status IN ('queued','running','waiting')`,actor),
        'Delegated agents cannot reassign work while a child task is active.');
    }
    if(action==='delegation'||action==='delegate'){
      const task=str(i.task_id),parent=this.task(actor,task);
      if(action==='delegation'){
        check(user);
        return this.delegation.configure(parent,ids(i.members),num(i.limit??3,3));
      }
      check(!scope);
      const room=this.delegation.target(actor,parent,i);
      const result=this.change(actor,{action:'task',room_id:room,agent_id:i.agent_id,title:i.title},null);
      this.run('INSERT INTO task_children(parent,child) VALUES(?,?)',task,String(result.task_id));
      return {...result,room_id:room};
    }
    if(action==='room'){
      check(!scope);
      const peer=i.peer_id?str(i.peer_id):null;
      const dm=peer?[actor,peer].sort().join(':'):null;
      if(peer){
        check(peer!==actor&&i.avatar===undefined);
        this.active(peer);
        const existing=this.get('SELECT id FROM rooms WHERE dm=?',dm);
        if(existing)return {room_id:existing.id};
      }else check(user);
      const room=randomUUID();
      this.run('INSERT INTO rooms(id,name,kind,dm) VALUES(?,?,?,?)',room,peer?'DM':clean(i.name,100),peer?'dm':'group',dm);
      for(const id of new Set(['user',actor,...(peer?[peer]:ids(i.members??[]))])){
        this.active(id);
        this.run('INSERT INTO members(room,actor) VALUES(?,?)',room,id);
      }
      if(!peer&&i.use_default_limit===true)this.run('INSERT INTO group_limits SELECT ?,max_chain FROM work_preferences WHERE id=1',room);
      if(i.avatar!==undefined)setRoomAvatar(this.db,actor,{room_id:room,avatar:i.avatar});
      return {room_id:room};
    }
    if(action==='share_chat'||action==='revoke_share'){
      check(user);
      const key=str(i.session_id),source=findRoom(this.db,key),target=findRoom(this.db,str(i.target_id));
      if(action==='revoke_share'){this.run('DELETE FROM work_shares WHERE source=? AND target=?',source,target);return {}}
      const room=this.room(actor,target);
      check(!room.archived);
      share(this.db,source,target);
      const task=this.get('SELECT task_id FROM dev_sessions WHERE room_id=?',target)?.task_id;
      return this.post(actor,target,'union://session/'+key,'message',task?String(task):null,
        room.kind==='dm'?this.members(target):[],null,null,room.kind==='group');
    }
    if(action==='clear_history'||action==='delete_chat'){
      check(user);
      const deleting=action==='delete_chat';
      const id=deleting?findRoom(this.db,str(i.session_id)):str(i.room_id);
      if(!deleting)check(this.room(actor,id,false).archived);
      removeChat(this.db,id,deleting);
      return {};
    }
    if(action==='edit_room'){
      check(user);
      const id=str(i.room_id),room=this.room(actor,id,false);
      if(i.archived===false)check(!this.orphanedDM(room),'Direct message recipient removed.');
      if(i.archived===true)this.requireIdle(null,id);
      if(typeof i.pinned==='boolean')this.run(i.pinned?'INSERT OR IGNORE INTO work_pins VALUES(?)':'DELETE FROM work_pins WHERE room=?',id);
      if(i.avatar!==undefined)setRoomAvatar(this.db,actor,i);
      if(i.name)this.run('UPDATE rooms SET name=? WHERE id=?',clean(i.name,100),id);
      if(typeof i.archived==='boolean')this.run('UPDATE rooms SET archived=? WHERE id=?',Number(i.archived),id);
      if(i.members){
        check(room.kind==='group');
        const next=new Set(['user',...ids(i.members)]);
        for(const a of next){
          if(!this.members(id).includes(a))this.active(a);
          this.run('INSERT OR IGNORE INTO members(room,actor) VALUES(?,?)',id,a);
        }
        for(const a of this.members(id))if(!next.has(a)){
          this.requireIdle(a,id);
          this.run('DELETE FROM members WHERE room=? AND actor=?',id,a);
          this.run('DELETE FROM delivery WHERE actor=? AND msg IN (SELECT id FROM messages WHERE room_id=?)',a,id);
        }
      }
      return {room_id:id};
    }
    if(action==='send'||action==='read'){
      const id=str(i.room_id),room=this.room(actor,id,action==='send');
      if(action==='read'){
        const through=num(i.through);
        check(this.get('SELECT id FROM messages WHERE room_id=? AND id=?',id,through));
        this.run('UPDATE members SET seen=max(seen,?) WHERE room=? AND actor=?',through,id,actor);
        this.run(`UPDATE messages SET state='read' WHERE room_id=? AND id<=? AND state='stored'
          AND id IN (SELECT msg FROM delivery WHERE actor=? AND state='stored')`,id,through,actor);
        this.run("UPDATE delivery SET state='read' WHERE actor=? AND state='stored' AND msg IN (SELECT id FROM messages WHERE room_id=? AND id<=? AND kind='message')",actor,id,through);
        return {};
      }
      const task=i.task_id?str(i.task_id):null;
      if(task)check(this.task(actor,task).room_id===id);
      if(i.ack_reply===true){
        check(!user);
        this.acknowledge(actor,num(i.reply_to),'read',true);
      }
      const to=room.kind==='dm'?this.members(id).filter(a=>a!=='user'||room.dm?.toString().split(':').includes('user')):ids(i.mentions??[]);
      const text=clean(i.text||(image?'📷':Array.isArray(i.attachments)&&i.attachments.length?'📎':''));
      return routeDiscussion(this.db,actor,room,i,to,image,(targets,broadcast)=>this.post(actor,id,text,'message',task,targets,i.reply_to?num(i.reply_to):null,image,broadcast));
    }
    if(action==='typing')return this.typing(actor,num(i.message_id),i.active);
    if(action==='ack')return this.acknowledge(actor,num(i.message_id),str(i.state),false,i.reason);
    if(action==='task'||action==='codex_start'){
      const native=action==='codex_start';
      const room=str(i.room_id),agent=native?'codex':str(i.agent_id);
      this.room(actor,room);
      const title=clean(i.title,4096),id=randomUUID(),cwd=i.cwd?str(i.cwd,32767):'';
      if(native){
        check(!scope&&cwd);
        if(i.thread_id)check(!this.get(
          'SELECT 1 FROM tasks t JOIN dev_sessions d ON t.room_id=d.room_id WHERE t.thread_id=? AND t.room_id<>?',
          str(i.thread_id,512),room));
        if(!user&&i.thread_id)check(this.get(
          'SELECT 1 FROM tasks WHERE native AND thread_id=? AND creator_id=? AND room_id=? AND cwd=?',
          str(i.thread_id,512),actor,room,cwd));
        this.run("INSERT OR IGNORE INTO agents(id,name,platform,keep) VALUES('codex','Codex','Local',1)");
        this.run("INSERT OR IGNORE INTO members(room,actor) VALUES(?,'codex')",room);
      }else check(agent!=='codex'&&!scope);
      this.active(agent);
      this.run('INSERT INTO tasks VALUES(?,?,?,?,?,?,?,?,?,?)',id,room,title,agent,actor,cwd,'queued',native&&i.thread_id?str(i.thread_id,512):null,now,Number(native));
      const {message_id}=this.post(actor,room,title,'plan',id,[agent]);
      if(native)this.run('INSERT INTO commands(task,action,msg) VALUES(?,?,?)',id,'start',message_id);
      return {task_id:id,message_id};
    }
    const task=str(i.task_id),t=this.task(actor,task);
    const room=String(t.room_id),agent=String(t.agent_id);
    check(!terminal.includes(String(t.status)));
    if(action==='report'){
      check(actor===agent&&!t.native);
      const kind=str(i.kind??'status');
      check(kinds.includes(kind));
      if(i.status){
        const status=str(i.status);
        check(['running','waiting',...terminal].includes(status));
        this.run('UPDATE tasks SET status=? WHERE id=?',status,task);
        if(terminal.includes(status))this.run('UPDATE agents SET archived=1 WHERE id=? AND scope=? AND NOT keep',actor,task);
      }
      const notify=terminal.includes(String(i.status))?this.delegation.recipient(task):[];
      const result=this.post(actor,room,clean(i.text||(image?'📷':'')),kind,task,notify,null,image);
      if(kind==='tool'&&i.detail)this.run('INSERT INTO tool_details VALUES(?,?)',result.message_id,clean(i.detail));
      return result;
    }
    check(user||actor===t.creator_id);
    if(!user)this.delegation.checkControl(actor,t,action);
    if(action==='clear'){
      const msg=num(i.message_id);
      check(this.run("UPDATE messages SET state='cancelled' WHERE id=? AND task_id=? AND kind='steer' AND state='stored' AND NOT EXISTS(SELECT 1 FROM commands WHERE msg=? AND state!='queued')",msg,task,msg).changes);
      this.run('DELETE FROM delivery WHERE msg=?',msg);
      this.run('DELETE FROM commands WHERE msg=?',msg);
      return {};
    }
    check(action==='steer'||action==='stop');
    if(action==='steer')this.checkSteer(task,user?i:undefined);
    if(action==='stop'){
      const previous=this.delegation.stop(task);
      if(previous)return {message_id:previous,image_id:null};
      for(const child of this.delegation.children(task)){
        if(!this.delegation.stop(String(child.id)))
          this.post(actor,String(child.room_id),'Stop','stop',String(child.id),[String(child.agent_id)]);
      }
    }
    const result=this.post(actor,room,action==='steer'?clean(i.text):'Stop',action,task,[agent]);
    if(t.native&&action==='stop'&&this.get("SELECT 1 FROM commands WHERE task=? AND action='start' AND state IN ('queued','attaching')",task)){
      this.run("UPDATE tasks SET status='stopped' WHERE id=?",task);
      this.run("UPDATE commands SET state='cancelled' WHERE task=? AND state IN ('queued','attaching')",task);
      this.run("UPDATE messages SET state='cancelled' WHERE id IN (SELECT msg FROM commands WHERE task=? AND state='cancelled')",task);
      this.run("UPDATE messages SET state='adopted' WHERE id=?",result.message_id);
      this.run("UPDATE delivery SET state='cancelled' WHERE msg IN (SELECT msg FROM commands WHERE task=? AND state='cancelled')",task);
      this.run("UPDATE delivery SET state='adopted' WHERE msg=?",result.message_id);
      return result;
    }
    if(t.native)this.run('INSERT INTO commands(task,action,msg) VALUES(?,?,?)',task,action,result.message_id);
    return result;
  }

  recover(){
    this.tx(()=>{
      const expired="SELECT id FROM tasks WHERE status='queued' AND id IN (SELECT task FROM dev_access WHERE access='full')";
      const pending="SELECT msg FROM commands WHERE state IN ('queued','attaching') AND task IN ("+expired+")";
      this.run("UPDATE messages SET state='cancelled' WHERE id IN ("+pending+")");
      this.run("DELETE FROM delivery WHERE msg IN ("+pending+")");
      this.run("UPDATE commands SET state='cancelled' WHERE msg IN ("+pending+")");
      this.run("UPDATE tasks SET status='failed' WHERE id IN ("+expired+")");
      this.run("UPDATE tasks SET status='failed' WHERE id IN (SELECT task FROM commands WHERE state='attaching')");
      this.run("UPDATE commands SET state='cancelled' WHERE state='attaching'");
      this.run("UPDATE tasks SET status='unknown' WHERE native AND (status IN ('running','waiting') OR id IN (SELECT task FROM commands WHERE state='dispatching'))");
      this.run("UPDATE commands SET state='unknown' WHERE state='dispatching' OR (state='queued' AND task IN (SELECT id FROM tasks WHERE status='unknown'))");
    });
  }
  claim(){
    const eligible=`FROM commands c JOIN tasks t ON t.id=c.task JOIN messages m ON m.id=c.msg
      WHERE c.state='queued' AND (c.action!='steer' OR t.status!='queued') AND (c.action!='start' OR NOT EXISTS(
        SELECT 1 FROM tasks other WHERE other.id<>t.id AND other.native
          AND other.status IN ('running','waiting') AND other.cwd=t.cwd COLLATE NOCASE))
      ORDER BY c.id LIMIT 1`;
    if(!this.get('SELECT 1 '+eligible))return;
    return this.tx(()=>{
      const cmd=this.get('SELECT c.*,t.title,t.cwd,t.thread_id,t.status,t.room_id,m.text,m.sender_id '+eligible);
      if(!cmd)return;
      try{
        if(cmd.action==='steer')this.checkSteer(String(cmd.task));
        const actor=String(cmd.sender_id);
        this.active(actor);
        this.room(actor,String(cmd.room_id));
        check(!terminal.includes(String(cmd.status)));
      }catch{
        this.run("UPDATE commands SET state='cancelled' WHERE id=?",Number(cmd.id));
        this.run("UPDATE messages SET state='cancelled' WHERE id=?",Number(cmd.msg));
        this.run('DELETE FROM delivery WHERE msg=?',Number(cmd.msg));
        if(cmd.action==='start')this.run("UPDATE tasks SET status='failed' WHERE id=?",String(cmd.task));
        return;
      }
      this.run("UPDATE commands SET state='dispatching' WHERE id=?",Number(cmd.id));
      return cmd;
    });
  }
  finish(cmd:Row,ok:boolean){
    this.tx(()=>{
      this.run('UPDATE commands SET state=? WHERE id=?',ok?'done':'unknown',Number(cmd.id));
      this.run('UPDATE messages SET state=? WHERE id=?',ok?'adopted':'unknown',Number(cmd.msg));
      this.run('UPDATE delivery SET state=? WHERE msg=?',ok?'adopted':'unknown',Number(cmd.msg));
      if(cmd.action==='start')this.run("UPDATE tasks SET status=? WHERE id=? AND status='queued'",ok?'running':'unknown',String(cmd.task));
    });
  }
  event(id:string,event:{text:string;kind?:string;status?:string;thread_id?:string;item_id?:string;phase?:'started'|'delta'|'completed'}){
    this.tx(()=>{
      const t=this.get('SELECT * FROM tasks WHERE id=? AND native',id);
      if(!t||terminal.includes(String(t.status)))return;
      if(event.thread_id)check(!t.thread_id||t.thread_id===event.thread_id);
      this.run('UPDATE tasks SET thread_id=coalesce(?,thread_id),status=coalesce(?,status) WHERE id=?',event.thread_id??null,event.status??null,id);
      if(this.recordItem(id,event))return;
      if(event.text.trim())this.post('codex',String(t.room_id),event.text.slice(0,16000),event.kind||'status',id,[]);
    });
  }
}
