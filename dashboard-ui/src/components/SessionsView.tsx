import type {OverviewSnapshot} from '@/types';
import {ConnectionFlow} from './ConnectionFlow';
export function SessionsView({snapshot}:{snapshot:OverviewSnapshot}){
 return <div className="h-full overflow-y-auto px-4 pt-[var(--nav-offset)] pb-8 sm:px-6"><div className="mx-auto w-full max-w-[1760px] space-y-5"><h1 className="px-1 text-2xl font-semibold tracking-tight">連線</h1><ConnectionFlow snapshot={snapshot}/></div></div>;
}