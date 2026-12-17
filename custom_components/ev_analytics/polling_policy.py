"""Pure policy for the optional BYD polling controller."""
from dataclasses import dataclass

BYD_PLATFORM = "byd_vehicle"
POLL_FAST = "poll_fast"
POLL_IDLE = "poll_idle"
POLL_TAIL = "poll_tail"
POLL_MODE = "poll_mode"
POLL_LAYOUT = "poll_layout"
POLL_SINGLE = "poll_single"
POLL_PHONES = "poll_phones"
POLL_SSID = "poll_ssid"
POLL_TELEMETRY = "poll_telemetry"
POLL_GPS = "poll_gps"
POLL_LOCK = "poll_lock"
POLL_LOCK_STATE = "poll_lock_state"
POLL_EXCLUSIVE = "poll_exclusive"
POLL_ENABLED = {"preview", "control"}


def wifi_connected(readings, ssid):
    """Treat unavailable phones as unknown, not as connected."""
    known = [str(x).strip() for x in readings if x not in (None, "", "unknown", "unavailable")]
    return (ssid in known) if known else None


def locked_state(state, domain, device_class, preference):
    """Honor Home Assistant's standard binary lock polarity."""
    if domain == "lock":
        if state in {"locked", "unlocked"}:
            return state == "locked"
        return None
    if state not in {"on", "off"}:
        return None
    if preference in {"on", "off"}:
        return state == preference
    if device_class == "lock":
        return state == "off"
    return None


@dataclass(frozen=True)
class Plan:
    profile: str
    telemetry: int
    gps: int
    fetch_telemetry: bool
    fetch_gps: bool
    tail_until: float | None


class PollingPolicy:
    def __init__(self, fast=60, idle=14400, tail=300):
        self.fast = fast
        self.idle = idle
        self.tail = tail
        self.wifi = None
        self.charging = None
        self.tail_until = None

    def observe(self, now, wifi, ignition, locked, charging):
        previous_wifi = self.wifi
        connect = wifi is True and previous_wifi is not True
        disconnect = wifi is False and previous_wifi is True
        charge_start = charging is True and self.charging is not True
        if wifi is not None:
            self.wifi = wifi
        if charging is not None:
            self.charging = charging
        if disconnect and self.tail > 0 and locked is not True:
            self.tail_until = now + self.tail
        if wifi is True or locked is True or (self.tail_until is not None and now >= self.tail_until):
            self.tail_until = None

        if wifi is True or ignition is True:
            profile = "active"
        elif self.tail_until is not None:
            profile = "parking_grace"
        elif charging is True:
            profile = "charging"
        else:
            profile = "idle"
        full = profile in {"active", "parking_grace"}
        return Plan(profile, self.fast if full or charging is True else self.idle,
                    self.fast if full else self.idle, connect or disconnect or charge_start,
                    connect or disconnect, self.tail_until)
