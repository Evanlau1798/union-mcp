import { Activity, memo, useEffect, useState, type ReactNode } from 'react';
import { NavigationContext, type useDashboardNavigation } from '@/navigation';

type Props = {
  name: 'overview' | 'traffic' | 'sessions';
  navigation: ReturnType<typeof useDashboardNavigation>;
  children: ReactNode;
};

const visible = ({ name, navigation }: Props) => navigation.entry.visit.tab === name;

// Activity prepares hidden DOM at background priority without running effects.
// Freeze the hidden page's inputs too, so live snapshots don't keep redrawing it.
export const TablePage = memo(function TablePage(props: Props) {
  const { name, navigation, children } = props;
  const home = navigation.homes[name];
  const targeted = visible(props) && navigation.entry.visit !== home;
  const active = visible(props) && !targeted;
  const entry = active ? navigation.entry : { visit: home, index: -1 };
  // Keep the traffic toolbar's canvases after the first visit. Its table and
  // request effects still sleep while hidden, and a shortcut has its own tree.
  const [warm, setWarm] = useState(false);
  useEffect(() => {
    if (active && name === 'traffic') setWarm(true);
  }, [active, name]);
  return <>
    <Activity key={home.id} mode={active || warm ? 'visible' : 'hidden'}>
      <div className="h-full" hidden={!active} data-current={active ? '' : undefined} data-page={name} data-glass-skip={active ? undefined : ''}>
        <NavigationContext.Provider value={{ ...navigation, entry, hidden: !active }}>
          {children}
        </NavigationContext.Provider>
      </div>
    </Activity>
    {/* A shortcut has its own filters. Never replace a paused home table. */}
    {targeted && (
      <div key={navigation.entry.visit.id} className="h-full" data-current="" data-page={name}>
        {children}
      </div>
    )}
  </>;
}, (previous, next) => !visible(previous) && !visible(next) && previous.navigation.homes === next.navigation.homes);
