import type {IncomingMessage,ServerResponse} from 'node:http';
import {Worker} from 'node:worker_threads';
import {activitySchema,type ActivityResult,type ActivityInput} from './activity-query.js';
import type {TelemetryStore} from './telemetry-store.js';
import type {WorkStore} from './work-store.js';
import {requestBots} from './dashboard-requests.js';
import {readJsonBody,sendJson} from './dashboard-http.js';

type Job={filter:ActivityInput;threshold:number;finish:(data?:ActivityResult)=>void};

// Only one read transaction scans this database at a time. Bound the queue,
// waiting time and worker lifetime. Never run history searches on the MCP loop.
class Reader {
  worker?:Worker;
  stopping=false;
  idle?:NodeJS.Timeout;
  queue:Job[]=[];
  running?:Job;
  constructor(readonly file:string){}
  run(filter:ActivityInput,threshold:number,res:ServerResponse){
    if(this.queue.length>=3||res.destroyed)return;
    return new Promise<ActivityResult|undefined>(resolve=>{
      const cancel=()=>this.cancel(job);
      const timer=setTimeout(cancel,7000);
      const job:Job={filter,threshold,finish:data=>{
        clearTimeout(timer);
        res.off('close',cancel);
        resolve(data);
      }};
      res.once('close',cancel);
      this.queue.push(job);
      this.next();
    });
  }
  private cancel(job:Job){
    const index=this.queue.indexOf(job);
    if(index!==-1)this.queue.splice(index,1);
    else if(job===this.running){
      this.running=undefined;
      this.stop();
    }else return;
    job.finish();
    this.next();
  }
  private stop(){
    const old=this.worker;
    this.worker=undefined;
    if(!old)return;
    this.stopping=true;
    const resume=()=>{this.stopping=false;this.next();};
    void old.terminate().then(resume,resume);
  }
  private next(){
    if(this.running||this.stopping)return;
    clearTimeout(this.idle);
    const job=this.queue.shift();
    if(!job){
      this.idle=setTimeout(()=>this.stop(),20000).unref();
      return;
    }
    this.running=job;
    try{
      if(!this.worker){
        const worker=this.worker=new Worker(new URL('./activity-worker.js',import.meta.url),{
          workerData:this.file,execArgv:['--no-warnings'],env:{},resourceLimits:{maxOldGenerationSizeMb:128},
        });
        const failed=()=>{
          if(this.worker!==worker)return;
          this.stop();
          this.running?.finish();
          this.running=undefined;
          this.next();
        };
        worker.on('error',failed).on('exit',failed).on('message',(data:ActivityResult|null)=>{
          if(this.worker!==worker)return;
          this.running?.finish(data??undefined);
          this.running=undefined;
          this.next();
        });
        worker.unref();
      }
      this.worker.postMessage({filter:job.filter,threshold:job.threshold});
    }catch{this.cancel(job);}
  }
}

const readers=new WeakMap<TelemetryStore,Reader>();
export async function serveActivity(req:IncomingMessage,res:ServerResponse,store:TelemetryStore,work:WorkStore|undefined,valid:()=>boolean){
  const input=activitySchema.parse(await readJsonBody(req));
  const reader=readers.get(store)??new Reader(store.dbPath);
  readers.set(store,reader);
  const result=await reader.run(input,store.media.policy().slow_ms,res);
  if(res.destroyed)return;
  if(!valid())return sendJson(res,401,{code:'UNAUTHORIZED'});
  if(!result)return sendJson(res,503,{code:'ACTIVITY_BUSY'});
  const bots=work&&requestBots(work.db,[...result.requests,...result.events]);
  sendJson(res,200,{...result,bots});
}
