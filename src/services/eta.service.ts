/** Great-circle distance in kilometres, followed by a documented road-distance factor. */
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * ETA = prep time + distance-based travel time.
 * We use an assumed 25 km/h urban delivery speed against the Haversine distance.
 * This deterministic estimate is not a live maps/traffic quote.
 */
export function estimateEtaMinutes(
  prepMinutes: number,
  restaurantLat: number,
  restaurantLng: number,
  deliveryLat: number,
  deliveryLng: number
): { etaMinutes: number; distanceKm: number; travelMinutes: number } {
  const straightLineKm = haversineKm(restaurantLat, restaurantLng, deliveryLat, deliveryLng);
  const travelMinutes = Math.ceil((straightLineKm / 25) * 60);
  return {
    etaMinutes: prepMinutes + travelMinutes,
    distanceKm: Number(straightLineKm.toFixed(2)),
    travelMinutes
  };
}
