import {WorkCodex} from './work-codex.js';
import {WorkStore} from './work-store.js';

export class WorkDispatch {
  private runtime=new WorkCodex();
  private pending?:Promise<void>;
  private closed=false;
  constructor(readonly store:WorkStore){store.recover()}
  poll(){
    if(this.closed||this.pending)return;
    const cmd=this.store.claim();
    if(!cmd)return;
    this.pending=this.send(cmd).catch(()=>console.error('Work delivery not confirmed')).finally(()=>{this.pending=undefined});
  }
  private async send(cmd:Record<string,unknown>){
    const store=this.store,id=String(cmd.task);
    try{
      if(cmd.action==='start'){
        await this.runtime.start({id,cwd:String(cmd.cwd),title:String(cmd.title),thread_id:cmd.thread_id?String(cmd.thread_id):null},ev=>{
          try{store.event(id,ev)}catch{console.error('Work event could not be recorded')}
        });
      }else if(cmd.action==='steer')await this.runtime.steer(id,String(cmd.text));
      else await this.runtime.stop(id);
      store.finish(cmd,true);
    }catch{
      store.finish(cmd,false);
      store.event(id,{text:'Codex delivery unconfirmed. Check the session before retrying.'});
    }
  }
  async close(){
    this.closed=true;
    await this.runtime.close();
    await this.pending;
  }
}
