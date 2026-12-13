import { Activity, memo, type ReactNode, type RefObject } from 'react';
import { NavigationContext, type useDashboardNavigation } from '@/navigation';
import { PagePaint } from './liquid-glass/page-paint';

type Props = {
  name: 'overview' | 'traffic' | 'sessions';
  navigation: ReturnType<typeof useDashboardNavigation>;
  panel: RefObject<HTMLElement | null>;
  children: ReactNode;
};

const visible = ({ name, navigation }: Props) => navigation.entry.visit.tab === name;

// Activity prepares hidden DOM at background priority without running effects.
// Freeze the hidden page's inputs too, so live snapshots don't keep redrawing it.
export const TablePage = memo(function TablePage(props: Props) {
  const { name, navigation, panel, children } = props;
  const home = navigation.homes[name];
  const targeted = visible(props) && navigation.entry.visit !== home;
  const active = visible(props) && !targeted;
  const entry = active ? navigation.entry : { visit: home, index: -1 };
  return <>
    <Activity key={home.id} mode={active ? 'visible' : 'hidden'}>
      <div className="h-full" data-current={active ? '' : undefined} data-page={name} data-glass-skip={active ? undefined : ''}>
        <NavigationContext.Provider value={{ ...navigation, entry }}>
          <PagePaint page={active ? name : ''} panel={panel}>{children}</PagePaint>
        </NavigationContext.Provider>
      </div>
    </Activity>
    {/* A shortcut has its own filters. Never replace a paused home table. */}
    {targeted && (
      <div key={navigation.entry.visit.id} className="h-full" data-current="" data-page={name}>
        <PagePaint page={name} panel={panel}>{children}</PagePaint>
      </div>
    )}
  </>;
}, (previous, next) => !visible(previous) && !visible(next) && previous.navigation.homes === next.navigation.homes);
