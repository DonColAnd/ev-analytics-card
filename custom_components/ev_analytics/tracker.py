"""Pure, persisted EV trip and range logic."""
from dataclasses import dataclass, fields
from math import isfinite

RANGE_MIN = 150.0
RANGE_MAX = 500.0
DIST_MIN = 20.0
SOC_MIN = 5.0
STOP_DELAY = 300.0


def valid(value, low=0.0, high=None):
    return (
        isinstance(value, (int, float)) and not isinstance(value, bool)
        and isfinite(value) and value >= low and (high is None or value <= high)
    )


@dataclass
class Tracker:
    fallback_km: float = 304.0
    capacity_kwh: float = 74.8
    last_soc: float | None = None
    ref_km: float | None = None
    ref_soc: float | None = None
    pending_soc: float | None = None
    full_range: float | None = None
    trip_start_km: float | None = None
    trip_start_soc: float | None = None
    trip_start_at: float | None = None
    off_since: float | None = None
    correction_start: float | None = None
    last_trip_km: float | None = None
    last_trip_kwh: float | None = None
    last_trip_seconds: float | None = None
    known_trip_energy_kwh: float | None = None
    charge_seen: bool = False
    cable_seen: bool = False
    charged_in_trip: bool = False

    @classmethod
    def from_store(cls, data, fallback_km, capacity_kwh):
        keys = {f.name for f in fields(cls)} - {"fallback_km", "capacity_kwh"}
        obj = cls(**{k: v for k, v in (data or {}).items() if k in keys},
                  fallback_km=fallback_km, capacity_kwh=capacity_kwh)
        if not valid(obj.full_range, RANGE_MIN, RANGE_MAX):
            obj.full_range = None
        return obj

    def mark_charge(self, km, soc):
        self.ref_km, self.ref_soc, self.pending_soc = km, soc, None

    def observe(self, *, now, km, soc, ignition, phone=None, charging=None,
                wall_charging=None, wall_connected=None, plug=None,
                wall_for_vehicle=False):
        if not valid(km):
            km = None
        if not valid(soc, 0, 100):
            soc = None
        if km is not None and self.ref_km is None:
            self.ref_km = km
        if soc is not None:
            if self.last_soc is not None and soc > self.last_soc:
                self.pending_soc = soc
                if self.trip_start_at is not None:
                    self.charged_in_trip = True
            self.last_soc = soc
        if km is not None and self.pending_soc is not None:
            self.mark_charge(km, self.pending_soc)

        # EVCC can pause for PV without ending a charge cycle.
        if wall_charging is True and (wall_for_vehicle or charging is True):
            self.charge_seen = True
        if self.charge_seen and (wall_connected is True or plug is True):
            self.cable_seen = True
        unplugged = wall_connected is False or (wall_connected is None and plug is False)
        if self.charge_seen and self.cable_seen and wall_charging is False and unplugged and km is not None:
            self.mark_charge(km, soc)
            self.charge_seen = self.cable_seen = False

        active_signal = ignition is True or phone is True
        stopped_signal = ignition is False and phone is not True
        # A configured but unavailable phone source is neutral, never sufficient to start.
        in_charge = charging is True or (wall_charging is True and wall_for_vehicle)
        if in_charge and self.trip_start_at is not None:
            self.charged_in_trip = True
        if self.trip_start_at is None and active_signal and not in_charge and km is not None:
            self.trip_start_km, self.trip_start_soc, self.trip_start_at = km, soc, now
            self.correction_start = self.off_since = None
            self.charged_in_trip = False
        elif self.trip_start_at is not None:
            if not stopped_signal:
                self.off_since = None
            elif self.off_since is None:
                self.off_since = now
            if (self.off_since is not None and now - self.off_since >= STOP_DELAY
                    and km is not None and km >= self.trip_start_km):
                self.last_trip_km = km - self.trip_start_km
                self.last_trip_seconds = max(0, self.off_since - self.trip_start_at)
                self.correction_start = self.trip_start_km
                self.last_trip_kwh = None
                if (not self.charged_in_trip and self.last_trip_km > 0 and soc is not None
                        and self.trip_start_soc is not None and self.trip_start_soc > soc):
                    self.last_trip_kwh = (self.trip_start_soc - soc) * self.capacity_kwh / 100
                    self.known_trip_energy_kwh = (self.known_trip_energy_kwh or 0) + self.last_trip_kwh
                self.trip_start_km = self.trip_start_soc = self.trip_start_at = self.off_since = None
        elif stopped_signal and km is not None and self.correction_start is not None:
            self.last_trip_km = max(self.last_trip_km or 0, km - self.correction_start)

        if (km is not None and soc is not None and self.ref_km is not None
                and self.ref_soc is not None and not in_charge):
            delta_soc, delta_km = self.ref_soc - soc, km - self.ref_km
            if delta_soc >= SOC_MIN and delta_km >= DIST_MIN:
                candidate = 100 * delta_km / delta_soc
                if RANGE_MIN <= candidate <= RANGE_MAX:
                    self.full_range = round(candidate, 1)
        return self.outputs(km, soc)

    def outputs(self, km, soc):
        rate = self.full_range if self.full_range is not None else self.fallback_km
        return {
            "range": round(rate * soc / 100) if valid(soc, 0, 100) and valid(km) else None,
            "since_charge": round(max(km - self.ref_km, 0), 1) if valid(km) and self.ref_km is not None else None,
            "trip_distance": round(self.last_trip_km, 1) if self.last_trip_km is not None else None,
            "trip_energy": round(self.last_trip_kwh, 3) if self.last_trip_kwh is not None else None,
            "trip_duration": round(self.last_trip_seconds / 60, 1) if self.last_trip_seconds is not None else None,
            "driving_energy": round(self.known_trip_energy_kwh, 3) if self.known_trip_energy_kwh is not None else None,
            "trip_active": self.trip_start_at is not None,
        }
