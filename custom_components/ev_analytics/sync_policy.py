"""Conservative push-first policy for integrations exposing refresh actions."""
from dataclasses import dataclass
from datetime import datetime
from math import isfinite

POLL_ACTIONS = "actions"
POLL_LOCAL_ACTION = "poll_local_action"
POLL_REMOTE_ACTION = "poll_remote_action"
POLL_FRESHNESS = "poll_freshness"
POLL_REMOTE_DELAY = "poll_remote_delay"
POLL_REMOTE_BUDGET = "poll_remote_budget"
POLL_REMOTE_COOLDOWN = "poll_remote_cooldown"
POLL_ACTION_CONFIRM = "poll_action_confirm"

DAY = 86400
MAX_BUDGET = 24
MIN_COOLDOWN = 900
STOP_TIMESTAMP_TOLERANCE = 15


def source_timestamp(value, now):
    """Only accept a real, timezone-aware vehicle-data timestamp, not HA update time."""
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            return None
        stamp = dt.timestamp()
    except (AttributeError, ValueError, TypeError, OverflowError, OSError):
        return None
    return stamp if 0 < stamp <= now and isfinite(stamp) else None


class RemoteBudget:
    """Rolling 24h attempt budget. Persist attempts before sending, not after."""
    def __init__(self, attempts=None, limit=8, cooldown=1800):
        self.limit = min(MAX_BUDGET, max(1, int(limit)))
        self.cooldown = max(MIN_COOLDOWN, int(cooldown))
        self.attempts = []
        if attempts is not None:
            if not isinstance(attempts, list) or len(attempts) > MAX_BUDGET * 2:
                raise ValueError("Invalid remote budget history")
            if any(type(x) not in (int, float) or not isfinite(x) or x <= 0 for x in attempts):
                raise ValueError("Invalid remote budget timestamp")
            self.attempts = sorted(attempts)

    def remaining(self, now):
        return max(0, self.limit - sum(t > now - DAY for t in self.attempts))

    def eligible(self, now):
        return (self.remaining(now) > 0 and
                (not self.attempts or now - self.attempts[-1] >= self.cooldown))

    def reserve(self, now):
        if not self.eligible(now):
            return False
        self.attempts = [t for t in self.attempts if t > now - DAY] + [now]
        return True


@dataclass(frozen=True)
class SyncPlan:
    profile: str
    action: str | None = None


class SyncPolicy:
    """Observe positive drive evidence, then a confirmed stop; never wake on idle."""
    def __init__(self, local_interval=60, remote_delay=120):
        self.local_interval = max(60, int(local_interval))
        self.remote_delay = max(60, int(remote_delay))
        self.was_driving = False
        self.stop_at = None
        self.stop_local_attempted = False
        self.remote_attempted = False
        self.last_local = None

    def observe(self, now, *, ignition, wifi, charging, freshness,
                local, remote, remote_allowed, freshness_configured=False):
        if ignition is True or wifi is True:
            self.was_driving = True
            self.stop_at = None
            self.stop_local_attempted = False
            self.remote_attempted = False
            # A configured timestamp gates local polling on stale data. Without
            # one, the explicitly selected non-waking local sync is periodic.
            stale = (freshness is None or now - freshness >= self.local_interval
                     if freshness_configured else True)
            due = self.last_local is None or now - self.last_local >= self.local_interval
            return SyncPlan("active", "local" if local and stale and due else None)
        if ignition is not False:
            # Unknown readiness is not proof of parking. Do not retain an
            # already pending wake-up if the source disappears mid-grace.
            self.stop_at = None
            self.was_driving = False
            return SyncPlan("waiting_for_readiness")
        if self.was_driving:
            self.was_driving = False
            self.stop_at = now
            self.stop_local_attempted = False
            self.remote_attempted = False
        if charging is not False:
            self.stop_at = None
            return SyncPlan("charging" if charging is True else "waiting_for_charging")
        if self.stop_at is None:
            return SyncPlan("parked_push")
        if freshness is not None and freshness >= self.stop_at - STOP_TIMESTAMP_TOLERANCE:
            self.stop_at = None
            return SyncPlan("parked_fresh")
        if now - self.stop_at < self.remote_delay:
            # A local refresh can retrieve cached, newly arrived data once;
            # still obey the configured minimum interval between local calls.
            due = self.last_local is None or now - self.last_local >= self.local_interval
            if local and not self.stop_local_attempted and due:
                return SyncPlan("parking_grace", "local")
            return SyncPlan("parking_grace")
        if self.remote_attempted or not remote or freshness is None:
            self.stop_at = None
            return SyncPlan("parked_push")
        if not remote_allowed:
            self.stop_at = None
            return SyncPlan("remote_budget_blocked")
        # Never schedule a delayed wake later than the short post-drive
        # window (e.g. following a stalled integration or wall-clock jump).
        if now - self.stop_at > self.remote_delay + 60:
            self.stop_at = None
            return SyncPlan("parked_push")
        return SyncPlan("parking_stale", "remote")

    def attempted(self, action, now):
        if action == "local":
            self.last_local = now
            if self.stop_at is not None:
                self.stop_local_attempted = True
        elif action == "remote":
            self.remote_attempted = True
            self.stop_at = None
