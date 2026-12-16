export type Role = 'dispatcher' | 'driver';
export interface User {
  id: string;
  username: string;
  role: Role;
  active: number;
  employee_id: string | null;
  display_name: string;
  must_change_password: number;
  version: number;
}
export interface Employee {
  id: string;
  code: string;
  first_name: string;
  last_name: string;
  active: number;
}
export interface Vehicle {
  id: string;
  plate: string;
  manufacturer: string;
  model: string;
  capacity_kg: number | null;
  crane: number;
  active: number;
}
export interface Trailer {
  id: string;
  plate: string;
  manufacturer: string;
  model: string;
  active: number;
}
type RigEquipment = Pick<Vehicle, 'id' | 'plate' | 'manufacturer' | 'model'>;
export interface DriverRig {
  vehicle: RigEquipment;
  trailer: RigEquipment | null;
}
export const orderStatuses = [
  'waiting',
  'planned',
  'in_progress',
  'completed',
  'cancelled',
] as const;
export type OrderStatus = (typeof orderStatuses)[number];
export const orderTransitions: Record<OrderStatus, readonly OrderStatus[]> = {
  waiting: ['planned', 'cancelled'],
  planned: ['in_progress', 'waiting', 'cancelled'],
  in_progress: ['completed', 'cancelled'],
  completed: [],
  cancelled: ['waiting'],
};
export const orderMaterials: Record<string, string> = {
  timber: 'Dřevo',
  chips: 'Štěpka',
  other: 'Jiný náklad',
};
export interface Order {
  id: string;
  number: string;
  pickup: string;
  delivery: string;
  starts_at: number;
  ends_at: number;
  status: OrderStatus;
  employee_id: string | null;
  vehicle_id: string | null;
  trailer_id: string | null;
  material: string;
  weight_kg: number | null;
  volume_milli: number | null;
  note: string;
  driver_name: string | null;
  plate: string | null;
  trailer_plate: string | null;
  version: number;
  price_cents?: number | null;
  customer_id: string | null;
  customer_name: string | null;
  requires_crane: number;
  requires_trailer: number;
  approved_capacity_kg: number | null;
  actual_start: number | null;
  actual_end: number | null;
  issues: PlanningIssue[];
}
export interface PlanningIssue {
  field: 'employeeId' | 'vehicleId' | 'trailerId' | 'approvedCapacityKg' | 'plan';
  message: string;
}
export interface OrderHistory {
  old_status: OrderStatus | null;
  new_status: OrderStatus;
  actor_name: string;
  created_at: number;
}
export interface OrderDetail extends Order {
  history: OrderHistory[];
  cancellationReason?: string;
}
export interface OrderList {
  orders: Order[];
  total: number;
  page: number;
  pages: number;
}
export type AbsenceKind = 'vacation' | 'sick' | 'off_duty';
export interface AbsenceOrderConflict {
  id: string;
  number: string;
  pickup: string;
  delivery: string;
  overlapStart: number;
  overlapEnd: number;
}
export interface DispatchAbsence {
  id: string;
  employee_id: string;
  kind: AbsenceKind;
  starts_at: number;
  ends_at: number;
  driver_name: string;
  conflicts: AbsenceOrderConflict[];
}
export interface DispatchDay {
  orders: Order[];
  absences: DispatchAbsence[];
}
export interface OrderOptions {
  customers: { id: string; name: string }[];
  drivers: Pick<Driver, 'id' | 'first_name' | 'last_name' | 'active' | 'status'>[];
  vehicles: Pick<FleetVehicle, 'id' | 'plate' | 'active' | 'status'>[];
  trailers: Pick<FleetTrailer, 'id' | 'plate' | 'active' | 'status'>[];
  assignments: (Assignment & { approved_capacity_kg: number | null })[];
}
export interface Audit {
  id: string;
  actor_name: string | null;
  action: string;
  entity_type: string;
  entity_id: string;
  before_json: string | null;
  after_json: string | null;
  created_at: number;
  correlation_id: string;
}
export interface Bootstrap {
  user: User;
  csrfToken: string;
  demo: boolean;
  employees: Employee[];
  driverRig: DriverRig | null;
  fetchedAt: number;
}

export type DriverStatus = 'available' | 'vacation' | 'sick' | 'off_duty' | 'inactive';
export type EquipmentStatus = 'available' | 'service' | 'out_of_service' | 'inactive';
export type Availability = DriverStatus | EquipmentStatus | 'assigned' | 'busy';
export interface Driver extends Employee {
  phone: string;
  email: string | null;
  status: DriverStatus;
  availability: Availability;
  note: string;
  version: number;
}
export interface FleetVehicle extends Vehicle {
  vin: string | null;
  year: number | null;
  kind: string;
  odometer_km: number | null;
  status: EquipmentStatus;
  availability: Availability;
  note: string;
  version: number;
  photo_count: number;
}
export interface FleetTrailer extends Trailer {
  year: number | null;
  kind: string;
  capacity_kg: number | null;
  status: EquipmentStatus;
  availability: Availability;
  note: string;
  version: number;
}
export interface Assignment {
  id: string;
  employee_id: string | null;
  vehicle_id: string;
  trailer_id: string | null;
  starts_at: number;
  ends_at: number | null;
}
export interface Fleet {
  drivers: Driver[];
  vehicles: FleetVehicle[];
  trailers: FleetTrailer[];
  assignments: Assignment[];
  equipmentReservations: {
    vehicle_id: string | null;
    trailer_id: string | null;
    driver_id: string | null;
  }[];
  fetchedAt: number;
}
