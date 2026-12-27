// CSS pixels and milliseconds. Ignore motion before a pause, a reversal
// or a change in pointer count, so a long drag can still end precisely.
export function releaseSpeed(){
  const samples:{x:number;at:number}[]=[];
  function record(x:number,at:number){
    const last=samples.at(-1);
    if(last?.x===x)return;
    if(last&&at-last.at>110)samples.length=0;
    const prev=samples.at(-2);
    if(prev&&last&&(x-last.x)*(last.x-prev.x)<0)samples.splice(0,samples.length-1);
    samples.push({x,at});
    while(samples.length>2&&samples[0].at<at-100)samples.shift();
  }
  function read(at:number){
    const first=samples[0],last=samples.at(-1);
    if(!last||last===first||at-last.at>=100)return 0;
    const speed=(last.x-first.x)/Math.max(16,last.at-first.at);
    const fade=Math.min(1,(100-(at-last.at))/70);
    return Math.abs(speed*fade)<.12?0:speed*fade;
  }
  return {record,read,clear(){samples.length=0;}};
}

// Integrate exponential friction from the release position, independent of
// frame rate. Bound the throw on small displays and stop below 25 px/s.
export function coast(speed:number,width:number){
  const decay=170;
  const distance=Math.sign(speed)*Math.min(Math.abs(speed)*decay,width*.9,650);
  const duration=decay*Math.log(Math.max(1,Math.abs(distance)/(decay*.025)));
  return (elapsed:number)=>({
    offset:distance*(1-Math.exp(-Math.min(duration,elapsed)/decay)),
    done:elapsed>=duration,
  });
}
