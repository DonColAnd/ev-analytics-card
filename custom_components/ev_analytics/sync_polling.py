"""Optional action-based sync. No periodic parked vehicle wake-ups."""
import asyncio
from datetime import datetime, timedelta, timezone
import logging
from time import time

from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.event import async_track_state_change_event, async_track_time_interval
from homeassistant.helpers.storage import Store

from .const import DOMAIN, IGNITION, CHARGING, EVCC_CHARGING, EVCC_VEHICLE, EVCC_VALUE, PHONE
from .polling_policy import POLL_MODE, POLL_FAST, POLL_PHONES, POLL_SSID, wifi_connected
from .sync_policy import (
    POLL_LOCAL_ACTION, POLL_REMOTE_ACTION, POLL_FRESHNESS, POLL_REMOTE_DELAY,
    POLL_REMOTE_BUDGET, POLL_REMOTE_COOLDOWN, RemoteBudget, SyncPolicy, source_timestamp,
    STOP_TIMESTAMP_TOLERANCE,
)

_LOGGER = logging.getLogger(__name__)


def valid_sync_action(hass, config, key):
    """Allow only explicitly chosen buttons or scripts; do not cross vehicle devices."""
    entity = config.get(key)
    if not entity or entity.split(".", 1)[0] not in {"button", "script"}:
        return False
    registry = er.async_get(hass)
    action = registry.async_get(entity)
    ignition = registry.async_get(config.get(IGNITION, ""))
    if action and action.disabled:
        return False
    if entity.startswith("button."):
        if not action or action.domain != "button":
            return False
        if ignition and ignition.device_id and action.device_id and ignition.device_id != action.device_id:
            return False
    # Script actions may be deliberately vehicle-specific wrappers without a device.
    return bool(action or hass.states.get(entity))


class SyncPollingController:
    def __init__(self, runtime):
        self.runtime, self.hass = runtime, runtime.hass
        self.data = runtime.data
        self.mode = self.data[POLL_MODE]
        self.policy = SyncPolicy(self.data.get(POLL_FAST, 60), self.data.get(POLL_REMOTE_DELAY, 120))
        self.budget = None
        self.store = Store(self.hass, 1, f"{DOMAIN}.{runtime.entry.entry_id}.sync_budget")
        self.closed = False
        self._runner = None
        self._unsubs = []
        self._diagnostics = {"polling_profile": f"{self.mode}_parked_push"}

    async def prepare(self):
        # If persisted budget cannot be read, disable remote sync rather than
        # assuming that no previous attempts occurred.
        if self.data.get(POLL_REMOTE_ACTION):
            try:
                saved = await self.store.async_load()
                if saved is not None and (not isinstance(saved, dict) or "attempts" not in saved):
                    raise ValueError("Invalid sync budget store")
                self.budget = RemoteBudget(None if saved is None else saved["attempts"],
                                           self.data.get(POLL_REMOTE_BUDGET, 8),
                                           self.data.get(POLL_REMOTE_COOLDOWN, 1800))
            except (HomeAssistantError, OSError, ValueError, TypeError):
                _LOGGER.warning("EV Analytics remote sync disabled: cannot read its attempt budget")

    def phone(self):
        values = [self.hass.states.get(x) for x in self.data.get(POLL_PHONES, ())]
        wifi = wifi_connected([x.state if x else None for x in values], self.data.get(POLL_SSID))
        phone = self.runtime.switch(PHONE)
        if wifi is True or phone is True:
            return True
        return False if wifi is False or phone is False else None

    def charging(self):
        charge = self.runtime.switch(CHARGING)
        if charge is True:
            return True
        evcc_vehicle = self.runtime.state(EVCC_VEHICLE)
        evcc = self.runtime.switch(EVCC_CHARGING)
        if evcc is True and evcc_vehicle and evcc_vehicle.state == self.data.get(EVCC_VALUE):
            return True
        if self.data.get(CHARGING) and charge is None:
            return None
        if self.data.get(EVCC_CHARGING) and evcc is None:
            return None
        if evcc is True and self.data.get(EVCC_VEHICLE) and (not evcc_vehicle or evcc_vehicle.state in {"unknown", "unavailable"}):
            return None
        return False

    def _available(self, key):
        if not valid_sync_action(self.hass, self.data, key):
            return False
        state = self.runtime.state(key)
        return bool(state and state.state != "unavailable"
                    and (state.domain != "script" or state.state == "off"))

    def _plan(self, now):
        freshness_state = self.runtime.state(POLL_FRESHNESS)
        freshness = source_timestamp(freshness_state.state, now) if freshness_state else None
        plan = self.policy.observe(
            now, ignition=self.runtime.switch(IGNITION), wifi=self.phone(), charging=self.charging(),
            freshness=freshness, local=self._available(POLL_LOCAL_ACTION),
            remote=self._available(POLL_REMOTE_ACTION),
            remote_allowed=self.budget is not None and self.budget.eligible(now),
            freshness_configured=bool(self.data.get(POLL_FRESHNESS)),
        )
        self._diagnostics = {
            "polling_profile": f"{self.mode}_{plan.profile}",
            "poll_target_telemetry": self.policy.local_interval if plan.profile == "active" and self.data.get(POLL_LOCAL_ACTION) else None,
            "poll_target_gps": None,
            "poll_phone_connected": self.phone(),
            "poll_sync_action": plan.action,
            "poll_vehicle_data_age": round(now - freshness) if freshness is not None else None,
            "poll_vehicle_timestamp_configured": bool(self.data.get(POLL_FRESHNESS)),
            "poll_vehicle_timestamp": datetime.fromtimestamp(freshness, timezone.utc).isoformat() if freshness is not None else None,
            "poll_remote_remaining": self.budget.remaining(now) if self.budget else None,
            "poll_remote_cooldown": self.budget.cooldown if self.budget else None,
        }
        return plan

    @callback
    def start(self):
        keys = (IGNITION, PHONE, CHARGING, EVCC_CHARGING, EVCC_VEHICLE, POLL_LOCAL_ACTION,
                POLL_REMOTE_ACTION, POLL_FRESHNESS)
        watched = {self.data[k] for k in keys if self.data.get(k)}
        watched.update(self.data.get(POLL_PHONES, ()))
        self._unsubs = [
            async_track_state_change_event(self.hass, watched, self.reconcile),
            async_track_time_interval(self.hass, self.reconcile, timedelta(seconds=30)),
        ]
        self.reconcile()

    @callback
    def reconcile(self, _event=None):
        if self.closed:
            return
        plan = self._plan(time())
        self.runtime.refresh()
        if self.mode == "control" and plan.action and (self._runner is None or self._runner.done()):
            self._runner = self.runtime.entry.async_create_background_task(
                self.hass, self._apply(), f"EV Analytics sync {self.runtime.entry.entry_id}",
                eager_start=False,
            )

    def diagnostics(self):
        return self._diagnostics

    async def _apply(self):
        try:
            if self.closed:
                return
            now = time()
            action = self._plan(now).action
            if not action or self.mode != "control":
                return
            key = POLL_LOCAL_ACTION if action == "local" else POLL_REMOTE_ACTION
            if not self._available(key):
                return
            stop_at = self.policy.stop_at
            self.policy.attempted(action, now)
            if action == "remote":
                if self.budget is None or not self.budget.reserve(now):
                    return
                try:
                    # Count even timeout/failed requests: the car may already
                    # have been woken. A failed disk write must never wake it.
                    await self.store.async_save({"attempts": self.budget.attempts})
                except (HomeAssistantError, OSError, ValueError, TypeError):
                    self.budget = None
                    _LOGGER.warning("EV Analytics skipped remote sync: budget could not be saved")
                    return
                # A drive/charge may start while saving the budget. Recheck
                # the live inputs; the reserved slot is intentionally spent.
                current = self.runtime.state(POLL_FRESHNESS)
                stamp = source_timestamp(current.state, time()) if current else None
                if (self.closed or self.runtime.switch(IGNITION) is not False
                        or self.phone() is True or self.charging() is not False
                        or stamp is None or stop_at is None or stamp >= stop_at - STOP_TIMESTAMP_TOLERANCE):
                    return
            if self.closed or not self._available(key):
                return
            domain = self.data[key].split(".", 1)[0]
            service = "press" if domain == "button" else "turn_on"
            if self.hass.services.has_service(domain, service):
                async with asyncio.timeout(30):
                    await self.hass.services.async_call(
                        domain, service, {}, target={"entity_id": self.data[key]}, blocking=True,
                    )
        except (HomeAssistantError, TimeoutError) as err:
            _LOGGER.debug("EV Analytics sync action did not complete: %s", type(err).__name__)
        finally:
            self._runner = None
            if not self.closed:
                self._plan(time())
                self.runtime.refresh()

    async def stop(self):
        self.closed = True
        for unsub in self._unsubs:
            unsub()
        if self._runner:
            task = self._runner
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
