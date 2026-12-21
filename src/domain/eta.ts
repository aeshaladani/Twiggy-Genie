/**
 * ETA calculation: preparation time + distance-based travel time.
 * Uses Haversine distance in km -> max(8, ceil(distanceKm * 4)) minutes.
 */

export interface Coordinates {
  lat: number;
  lng: number;
}

const EARTH_RADIUS_KM = 6371;
const MIN_TRAVEL_MIN = 8;
const MINUTES_PER_KM = 4;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineKm(a: Coordinates, b: Coordinates): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function calculateTravelTimeMin(from: Coordinates, to: Coordinates): number {
  const km = haversineKm(from, to);
  return Math.max(MIN_TRAVEL_MIN, Math.ceil(km * MINUTES_PER_KM));
}

export function calculateEtaMin(prepTimeMin: number, from: Coordinates, to: Coordinates): number {
  return Math.max(0, Math.round(prepTimeMin)) + calculateTravelTimeMin(from, to);
}
