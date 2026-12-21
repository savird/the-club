// Fixed map points for the delivery maps, as [latitude, longitude].
// The Club is the Onfleet hub's spot (cfs-backend/app/api/driver.py PREMISES_AT). Demo: there is no
// live GPS, so every driver is shown at one fixed spot on S 24th St, about half a mile from the Club.
// The iOS app uses the same two points (cfs-ios/ClubDriver/Config.swift).
export type LatLng = [number, number];

export const CLUB_AT: LatLng = [33.4373, -112.024];
export const DRIVER_AT: LatLng = [33.446, -112.03];

/** What /api/route returns: the member's spot and the road route driver -> Club -> member. */
export type RoutePlan = {
  club: LatLng;
  driver: LatLng;
  dest: LatLng | null;
  toClub: LatLng[]; // driver to the Club (pickup)
  toMember: LatLng[]; // Club to the member's door
};
