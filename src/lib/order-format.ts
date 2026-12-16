import { planningDate } from '../../shared/planning-time';
import type { Order } from '../../shared/types';
import { shortDate, time } from './format';

export const absenceLabels = { vacation: 'Dovolená', sick: 'Nemoc', off_duty: 'Volno' };
export const fleetStates: Record<string, string> = {
  ...absenceLabels,
  service: 'Servis',
  out_of_service: 'Mimo provoz',
  inactive: 'Neaktivní',
};
export const formatMeasure = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 3 });
export const money = new Intl.NumberFormat('cs-CZ', {
  style: 'currency',
  currency: 'CZK',
  maximumFractionDigits: 2,
});
export const orderMoment = (instant: number) => `${shortDate(instant)} ${time(instant)}`;
export const canEditOrder = (order: Order) =>
  order.status === 'waiting' || order.status === 'planned';
export function orderSlot(order: Pick<Order, 'starts_at' | 'ends_at'>, day?: string) {
  const from = planningDate(order.starts_at);
  const to = planningDate(order.ends_at);
  if (day)
    return `${from === day ? time(order.starts_at) : orderMoment(order.starts_at)} – ${to === day ? time(order.ends_at) : orderMoment(order.ends_at)}`;
  return `${orderMoment(order.starts_at)} – ${from === to ? time(order.ends_at) : orderMoment(order.ends_at)}`;
}
