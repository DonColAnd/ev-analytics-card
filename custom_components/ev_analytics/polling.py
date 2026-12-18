"""Optional, limited controller for the BYD telemetry integration."""
import asyncio
from dataclasses import replace
from datetime import timedelta
import logging
from math import isfinite
from time import monotonic

from homeassistant.core import callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.event import (
    async_call_later, async_track_state_change_event, async_track_time_interval,
)

from .const import CHARGING, EVCC_CHARGING, EVCC_VALUE, EVCC_VEHICLE, IGNITION
from .polling_policy import (
    BYD_PLATFORM, POLL_FAST, POLL_GPS, POLL_IDLE, POLL_LOCK, POLL_LOCK_STATE,
    POLL_MODE, POLL_PHONES, POLL_SSID, POLL_TAIL, POLL_TELEMETRY, PollingPolicy,
    POLL_LAYOUT, POLL_SINGLE, POLL_UNLOCKED,
    locked_state, wifi_connected,
)

_LOGGER = logging.getLogger(__name__)
_FETCH_SPACING = 10
_WRITE_SPACING = 35
_COMMAND_TIMEOUT = 15


@callback
def byd_device_id(hass, config):
    """Verify that both interval controls and ignition refer to the same BYD device."""
    registry = er.async_get(hass)
    entries = [registry.async_get(config.get(k, "")) for k in (IGNITION, POLL_TELEMETRY, POLL_GPS)]
    if not all(
        e and e.platform == BYD_PLATFORM and e.device_id and not e.disabled
        for e in entries
    ):
        return None
    ids = {e.device_id for e in entries}
    return next(iter(ids)) if len(ids) == 1 else None


@callback
def polling_target(hass, config):
    """Match a generic Number entity to the vehicle when both have a registered device."""
    if config.get(POLL_LAYOUT, "byd") == "byd":
        return byd_device_id(hass, config)
    registry = er.async_get(hass)
    number = registry.async_get(config.get(POLL_SINGLE, ""))
    ignition = registry.async_get(config.get(IGNITION, ""))
    if number is None or number.domain != "number" or number.disabled:
        return None
    if ignition and ignition.device_id and number.device_id and ignition.device_id != number.device_id:
        return None
    return number.entity_id


def interval_targets(config):
    keys = (POLL_SINGLE,) if config.get(POLL_LAYOUT, "byd") == "single" else (POLL_TELEMETRY, POLL_GPS)
    return tuple(config[k] for k in keys if config.get(k))


def _number_in_source_unit(state, seconds):
    if state is None:
        return None
    unit = state.attributes.get("unit_of_measurement")
    factor = {None: 1, "s": 1, "min": 60, "h": 3600}.get(unit)
    return seconds / factor if factor else None


def _value(state):
    try:
        value = float(state.state)
        return value if isfinite(value) else None
    except (ValueError, TypeError, AttributeError):
        return None


def _supports(state, value):
    if state is None or _value(state) is None:
        return False
    try:
        lo = float(state.attributes["min"])
        hi = float(state.attributes["max"])
        step = float(state.attributes.get("step", 1))
        if not (isfinite(lo) and isfinite(hi) and isfinite(step) and step > 0 and lo <= value <= hi):
            return False
        steps = (value - lo) / step
        return abs(steps - round(steps)) < 1e-6
    except (KeyError, ValueError, TypeError, OverflowError):
        return False


class PollingController:
    def __init__(self, runtime):
        self.runtime, self.hass = runtime, runtime.hass
        self.data = runtime.data
        self.mode = self.data[POLL_MODE]
        self.split = self.data.get(POLL_LAYOUT, "byd") == "byd"
        self.policy = PollingPolicy(
            int(self.data[POLL_FAST]), int(self.data[POLL_IDLE]), int(self.data[POLL_TAIL]),
            unlocked=int(self.data[POLL_UNLOCKED]) if self.data.get(POLL_UNLOCKED) is not None else None,
            lock_configured=bool(self.data.get(POLL_LOCK))
        )
        self.closed = False
        self.plan = None
        self._profile = None
        self._runner = None
        self._work = False
        self._pending_fetch = set()
        self._fetch_at = {}
        self._write_at = {}
        self._original = {}
        self._written = {}
        self._unsubs = []
        self._deadline = None
        self._cancel_timer = None

    def phone(self):
        def read(entity):
            s = self.hass.states.get(entity)
            return s.state if s else None
        return wifi_connected([read(x) for x in self.data.get(POLL_PHONES, ())], self.data.get(POLL_SSID))

    @callback
    def start(self):
        keys = (IGNITION, CHARGING, EVCC_CHARGING, EVCC_VEHICLE, POLL_LOCK)
        watched = {self.data[k] for k in keys if self.data.get(k)}
        watched.update(interval_targets(self.data))
        watched.update(self.data.get(POLL_PHONES, ()))
        self._unsubs = [
            async_track_state_change_event(self.hass, watched, self.reconcile),
            async_track_time_interval(self.hass, self.reconcile, timedelta(seconds=30)),
        ]
        self.reconcile()

    @callback
    def _timer(self, _now):
        self._cancel_timer = None
        self._deadline = None
        self.reconcile()

    def _charging(self):
        if self.runtime.switch(CHARGING) is True:
            return True
        evcc_vehicle = self.runtime.state(EVCC_VEHICLE)
        return bool(self.runtime.switch(EVCC_CHARGING) is True and evcc_vehicle
                    and evcc_vehicle.state == self.data.get(EVCC_VALUE))

    def _targets(self):
        keys = (POLL_TELEMETRY, POLL_GPS) if self.split else (POLL_SINGLE,)
        return {self.data[k]: _number_in_source_unit(
            self.hass.states.get(self.data[k]),
            self.plan.gps if k == POLL_GPS else self.plan.telemetry,
        ) for k in keys}

    @callback
    def reconcile(self, _event=None):
        if self.closed:
            return
        lock = self.runtime.state(POLL_LOCK)
        locked = locked_state(lock.state, lock.domain, lock.attributes.get("device_class"),
                              self.data.get(POLL_LOCK_STATE, "auto")) if lock is not None else None
        now = monotonic()
        wifi = self.phone()
        plan = self.plan = self.policy.observe(now, wifi, self.runtime.switch(IGNITION),
                                                locked, self._charging())
        if plan.profile=="awaiting_lock":
            # Existing configs may not expose the new default interval as a
            # valid Number step. Fall back to the supported fast telemetry
            # interval, rather than leaving a stale four-hour setting.
            entity=self.data[POLL_TELEMETRY if self.split else POLL_SINGLE]
            state=self.hass.states.get(entity)
            target=_number_in_source_unit(state,plan.telemetry)
            fallback=_number_in_source_unit(state,self.policy.fast)
            if target is not None and fallback is not None and not _supports(state,target) and _supports(state,fallback):
                plan=self.plan=replace(plan,profile="awaiting_lock_fast_fallback",telemetry=self.policy.fast)
        if plan.tail_until != self._deadline:
            if self._cancel_timer:
                self._cancel_timer()
            self._deadline = plan.tail_until
            self._cancel_timer = (async_call_later(self.hass, max(0, self._deadline - monotonic()), self._timer)
                                  if self._deadline is not None else None)
        targets = self._targets()
        device = polling_target(self.hass, self.data)
        ready = bool(device and all(v is not None and _supports(self.hass.states.get(k), v) for k,v in targets.items()))
        name = f"{self.mode}_{plan.profile}" if ready else f"{self.mode}_waiting_for_source"
        self._profile = (name, plan.telemetry, plan.gps if self.split else None, wifi, locked)
        self.runtime.refresh()

        if self.mode != "control" or not ready:
            return
        if self.split and plan.fetch_telemetry:
            self._pending_fetch.add("fetch_realtime")
        if self.split and plan.fetch_gps:
            self._pending_fetch.add("fetch_gps")
        changed = any(
            _value(self.hass.states.get(entity)) != value
            and self._should_write(entity, value, now)
            for entity, value in targets.items()
        )
        if changed or self._pending_fetch:
            self._work = True
            if self._runner is None or self._runner.done():
                self._runner = self.runtime.entry.async_create_background_task(
                    self.hass, self._apply(), f"EV Analytics BYD polling {self.runtime.entry.entry_id}",
                    eager_start=False,
                )

    def diagnostics(self):
        if self._profile is None:
            return {}
        mode, telemetry, gps, wifi, locked = self._profile
        return {"polling_profile": mode, "poll_target_telemetry": telemetry,
                "poll_target_gps": gps, "poll_phone_connected": wifi, "poll_lock_confirmed":locked}

    def _should_write(self, entity, target, now):
        attempt = self._write_at.get(entity)
        return attempt is None or attempt[0] != target or now - attempt[1] >= _WRITE_SPACING

    async def _command(self, domain, service, *, target=None, data=None):
        if not self.hass.services.has_service(domain, service):
            return False
        try:
            async with asyncio.timeout(_COMMAND_TIMEOUT):
                await self.hass.services.async_call(domain, service, data or {},
                                                    blocking=True, target=target)
            return True
        except (HomeAssistantError, TimeoutError) as err:
            _LOGGER.debug("BYD polling action %s.%s did not complete: %s", domain, service, type(err).__name__)
            return False

    async def _apply(self):
        try:
            while self._work and not self.closed:
                self._work = False
                pending, self._pending_fetch = self._pending_fetch, set()
                device = polling_target(self.hass, self.data)
                if not device:
                    continue
                for entity, target in self._targets().items():
                    if self.closed:
                        return
                    state = self.hass.states.get(entity)
                    last = _value(state)
                    now = monotonic()
                    if target is None or last == target or not _supports(state, target) or not self._should_write(entity, target, now):
                        continue
                    self._write_at[entity] = target, now
                    self._original.setdefault(entity, last)
                    if await self._command("number", "set_value", target={"entity_id": entity}, data={"value": target}):
                        self._written[entity] = target
                for service in ("fetch_realtime", "fetch_gps"):
                    if self.closed:
                        return
                    now = monotonic()
                    if service in pending and now - self._fetch_at.get(service, -1e9) >= _FETCH_SPACING:
                        self._fetch_at[service] = now
                        await self._command(BYD_PLATFORM, service, data={"device_id": device})
        finally:
            self._runner = None

    async def stop(self):
        self.closed = True
        for unsub in self._unsubs:
            unsub()
        if self._cancel_timer:
            self._cancel_timer()
        if self._runner is not None:
            task = self._runner
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        if not self.hass.is_running or not polling_target(self.hass, self.data):
            return
        for entity, target in self._written.items():
            state = self.hass.states.get(entity)
            previous = self._original.get(entity)
            if previous is not None and previous != target and _value(state) == target and _supports(state, previous):
                await self._command("number", "set_value", target={"entity_id": entity}, data={"value": previous})
