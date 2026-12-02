export type Destination =
  'overview' | 'users' | 'profile' | 'drivers' | 'vehicles' | 'trailers' | 'assignments' | 'orders' | 'dispatch';
export type Page = Destination | 'not-found';
export const paths: Record<Destination, string> = {
  overview: '/firma',
  users: '/firma/ucty',
  profile: '/firma/profil',
  drivers: '/firma/ridici',
  vehicles: '/firma/tahace',
  trailers: '/firma/navesy',
  assignments: '/firma/prirazovani-techniky',
  orders: '/firma/zakazky',
  dispatch: '/firma/dispecink',
};
export function fleetDetailPath(scope: 'drivers' | 'vehicles' | 'trailers', id: string) {
  return `${paths[scope]}/${encodeURIComponent(id)}`;
}
export function openFleetDetail(scope: 'drivers' | 'vehicles' | 'trailers', id: string) {
  window.history.pushState(null, '', fleetDetailPath(scope, id));
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.scrollTo({ top: 0 });
}
export function pageFromPath(): Page {
  return (
    (Object.keys(paths) as Destination[]).find(
      (k) =>
        paths[k] === window.location.pathname ||
        (['drivers', 'vehicles', 'trailers'].includes(k) &&
          new RegExp(`^${paths[k]}/[^/]+$`).test(window.location.pathname)),
    ) || (window.location.pathname === '/' ? 'overview' : 'not-found')
  );
}
