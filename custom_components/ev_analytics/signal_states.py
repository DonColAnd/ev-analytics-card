"""Normalize explicitly selected vehicle signals without external HA helpers."""
from math import isfinite

UNKNOWN = {"", "unknown", "unavailable", "none", "null"}
SIGNAL_DEFAULTS = {
    "ignition": ({"on", "ready", "run", "running", "ignition_on", "engine_running", "start"},
                 {"off", "not_ready", "stopped", "ignition_off", "engine_off", "accessory", "acc"}),
    "phone": ({"on", "connected"}, {"off", "disconnected", "not_connected"}),
    "charging": ({"on", "charging", "chargingac", "charging_ac", "chargingdc", "charging_dc", "in_progress"},
                 {"off", "not_ready", "ready", "not_charging", "notcharging", "completed",
                  "complete", "charge_complete", "charged", "paused", "stopped", "disconnected", "waiting", "fault", "error"}),
    "plug": ({"on", "connected", "plugged", "plugged_in", "charging", "chargingac", "charging_ac", "chargingdc", "charging_dc"},
             {"off", "disconnected", "unplugged", "not_connected", "not_plugged"}),
}
SIGNAL_KEYS = tuple(SIGNAL_DEFAULTS)


def state_values(text):
    return {value.strip().casefold() for value in (text or "").split(",") if value.strip()}


def mapping_valid(active, inactive):
    a, b = state_values(active), state_values(inactive)
    return not (a & b or (a | b) & UNKNOWN) and bool(a) == bool(b)


def normalize(key, value, active=None, inactive=None):
    """Unknown is distinct from inactive. Custom mappings override presets."""
    if not isinstance(value, str) or (value := value.strip().casefold()) in UNKNOWN:
        return None
    if key not in SIGNAL_DEFAULTS:
        return True if value == "on" else False if value == "off" else None
    if active or inactive:
        if not mapping_valid(active, inactive):
            return None
        a, b = state_values(active), state_values(inactive)
    else:
        a, b = SIGNAL_DEFAULTS[key]
    return True if value in a else False if value in b else None


def charging_status(status, plug, ignition, power, unit, *, use_power=False):
    """The selected vehicle's power is a fallback, not proof from a shared EVSE.
    A known disconnected plug or active ignition vetoes charging for enum inputs.
    A known inactive status wins over a possibly stale positive power sample.
    """
    if not use_power:
        return status
    if plug is False or ignition is True:
        return False
    if status is not None:
        return status
    if plug is not True:
        return None
    try:
        watts = float(power) * {"W": 1, "kW": 1000, "MW": 1000000}[unit]
    except (ValueError, TypeError, KeyError):
        return None
    return True if isfinite(watts) and 100 < watts <= 1000000 else None
