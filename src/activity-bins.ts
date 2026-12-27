export type Bin={from:number;to:number;starts:number;carry:number};

const steps=[1,2,5,10,15,20,30,60,120,180,300,600,900,1200,1800,3600,7200,10800,14400,21600,43200,86400];

// A live interval includes its last millisecond. Round at the per-column
// level so the double-width prefetch selects exactly the same resolution.
export function binWidth(span:number,parts:number){
  const target=Math.round(span/parts);
  if(target<1000)return Math.ceil(span/parts);
  const step=steps.find(s=>s*1000>=target);
  return step?step*1000:Math.ceil(target/86400000)*86400000;
}

// UTC timestamps anchor the grid independently of query time and viewport.
// Only the two edges may be partial. Count them against the exact same
// half-open intervals used when drilling down to the underlying requests.
export function activityBins(from:number,to:number,width:number){
  const origin=from-from%width;
  const bins:Bin[]=Array.from({length:Math.ceil((to-origin)/width)},(_,i)=>({
    from:Math.max(from,origin+i*width),to:Math.min(to,origin+(i+1)*width),starts:0,carry:0,
  }));
  const carry=new Int32Array(bins.length+1);
  return {
    add(start:number,end:number){
      if(start>=to||start<from&&end<=from)return;
      const index=start<from?-1:Math.floor((start-origin)/width);
      if(index>=0)bins[index].starts++;
      const first=index+1,stop=Math.min(bins.length,Math.ceil((end-origin)/width));
      if(first<stop){carry[first]++;carry[stop]--;}
    },
    result(){
      let active=0;
      bins.forEach((b,i)=>{b.carry=active+=carry[i];});
      return bins;
    },
  };
}
