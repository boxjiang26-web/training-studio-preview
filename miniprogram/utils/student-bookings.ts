import { request } from './api';
import type {
  AnalyticsResponse,
  BookingDuration,
  StudentBooking,
  StudentBookingsResponse,
  StudentSynthesisResponse,
} from './types';

export function getStudentSynthesis(
  range: AnalyticsResponse['range'],
  day: string,
): Promise<StudentSynthesisResponse> {
  return request<StudentSynthesisResponse>(
    'synthesis?range=' + encodeURIComponent(range) + '&day=' + encodeURIComponent(day),
  );
}

export function getStudentBookings(day: string): Promise<StudentBookingsResponse> {
  return request<StudentBookingsResponse>('bookings?day=' + encodeURIComponent(day));
}

export function createStudentBooking(payload: {
  day: string;
  startTime: string;
  durationMin: BookingDuration;
  note?: string;
  gymId?: number;
  studentId?: number;
  clientRequestId?: string;
}): Promise<{ booking: StudentBooking }> {
  return request<{ booking: StudentBooking }>('bookings/create', payload);
}

export function updateStudentBooking(payload: {
  id: string;
  rev: number;
  day: string;
  startTime: string;
  durationMin: BookingDuration;
  note?: string;
  gymId?: number;
  studentId?: number;
}): Promise<{ booking: StudentBooking }> {
  return request<{ booking: StudentBooking }>('bookings/update', payload);
}

export function cancelStudentBooking(payload: {
  id: string;
  rev: number;
  gymId?: number;
  studentId?: number;
}): Promise<{ ok: true; id: string }> {
  return request<{ ok: true; id: string }>('bookings/cancel', payload);
}
