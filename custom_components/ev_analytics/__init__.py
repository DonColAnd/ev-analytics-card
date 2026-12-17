"""EV Analytics sensors and optional BYD telemetry polling."""
from dataclasses import asdict
from datetime import timedelta
from pathlib import Path
from homeassistant.components.frontend import add_extra_js_url
from homeassistant.components.http import StaticPathConfig
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.event import async_track_state_change_event, async_track_time_interval
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
import voluptuous as vol
from .const import (
    CAPACITY, CHARGING, DOMAIN, EVCC_CHARGING, EVCC_CONNECTED, EVCC_VALUE, EVCC_VEHICLE,
    FACTORY_RANGE, FALLBACK, IGNITION, ODOMETER, PHONE, PLUG, SIGNALS, SOC, OUTDOOR_TEMP, RANGE_LEARNING,
)
from .tracker import Tracker, valid
from .range_learning import RangeLearner, outside_celsius
from .polling import PollingController
from .polling_policy import POLL_ENABLED, POLL_MODE

PLATFORMS = [Platform.SENSOR]
CARD_URL = "/ev_analytics/ev-analytics-card.js"


class Runtime:
    def __init__(self, hass, entry, store, tracker, learner):
        self.hass = hass
        self.entry = entry
        self.data = entry.data
        self.store = store
        self.tracker = tracker
        self.learner = learner
        self.learn = entry.data.get(RANGE_LEARNING, True)
        if not self.learn:
            self.learner.reset_training_window()
        self.values = {}
        self.poller = PollingController(self) if self.data.get(POLL_MODE) in POLL_ENABLED else None
        self.signal = f"{DOMAIN}_update_{entry.entry_id}"

    def state(self, name):
        entity = self.data.get(name)
        return self.hass.states.get(entity) if entity else None

    def switch(self, name):
        state = self.state(name)
        if state and state.state in ("on", "off"):
            return state.state == "on"
        return None

    def number(self, name):
        state = self.state(name)
        if state is None:
            return None
        try:
            n = float(state.state)
        except (ValueError, TypeError):
            return None
        if not valid(n, high=100 if name == SOC else None):
            return None
        if name == SOC:
            return n if state.attributes.get("unit_of_measurement") in (None, "%") else None
        unit = state.attributes.get("unit_of_measurement")
        factor = {None: 1.0, "km": 1.0, "m": .001, "mi": 1.609344}.get(unit)
        return n * factor if factor is not None else None

    def snapshot(self):
        return {"source_odometer": self.data[ODOMETER], "source_soc": self.data[SOC],
                "source_ignition": self.data[IGNITION], "data": asdict(self.tracker),
                "temperature_source": self.data.get(OUTDOOR_TEMP), "learning": asdict(self.learner)}

    @callback
    def refresh(self, _event=None):
        km, soc = self.number(ODOMETER), self.number(SOC)
        vehicle = self.state(EVCC_VEHICLE)
        wall_for_vehicle = bool(vehicle and vehicle.state == self.data.get(EVCC_VALUE))
        before = asdict(self.tracker)
        before_learning = asdict(self.learner)
        now = dt_util.utcnow().timestamp()
        temp_state = self.state(OUTDOOR_TEMP)
        temperature = outside_celsius(temp_state.state, temp_state.attributes.get("unit_of_measurement")) if temp_state else None
        charging = self.switch(CHARGING)
        wall_charging = self.switch(EVCC_CHARGING)
        values = self.tracker.observe(
            now=now, km=km, soc=soc, ignition=self.switch(IGNITION),
            phone=self.switch(PHONE) is True or (self.poller is not None and self.poller.phone() is True),
            charging=charging,
            wall_charging=wall_charging, wall_connected=self.switch(EVCC_CONNECTED),
            plug=self.switch(PLUG), wall_for_vehicle=wall_for_vehicle,
        )
        self.learner.observe(before, self.tracker, now, km, soc, temperature,
                             charging is True or (wall_charging is True and wall_for_vehicle), self.learn)
        estimate, basis, matching = self.learner.estimate(temperature) if self.learn else (None, None, 0)
        reference = self.tracker.full_range
        full_range = estimate or reference or self.tracker.fallback_km
        if values["range"] is not None and estimate is not None:
            values["range"] = round(estimate * soc / 100)
        odo_state, soc_state = self.state(ODOMETER), self.state(SOC)
        values.update(trip_history=len(self.learner.trips), trips=self.learner.trips,
                      odometer_updated=odo_state.last_updated.isoformat() if odo_state and km is not None else None,
                      soc_updated=soc_state.last_updated.isoformat() if soc_state and soc is not None else None,
                      soc=soc, odometer=km, factory_range=self.number(FACTORY_RANGE),
                      full_range=full_range, uses_fallback=estimate is None and reference is None,
                      range_basis=basis or ("since_charge" if reference else "starting_value"),
                      last_charge_full_range=reference, learned_ranges=len(self.learner.samples),
                      comparable_temperature_samples=matching, outside_temperature_c=temperature,
                      charge_reference_km=self.tracker.ref_km, charge_reference_soc=self.tracker.ref_soc)
        if self.poller is not None:
            values.update(self.poller.diagnostics())
        if before != asdict(self.tracker) or before_learning != asdict(self.learner):
            self.store.async_delay_save(self.snapshot, 3)
        if values != self.values:
            self.values = values
            async_dispatcher_send(self.hass, self.signal)


async def async_setup(hass: HomeAssistant, config: dict) -> bool:
    """Register one frontend module and the manual charge action."""
    hass.data[DOMAIN] = {}
    await hass.http.async_register_static_paths([
        StaticPathConfig(CARD_URL, str(Path(__file__).parent / "ev-analytics-card.js"), False)
    ])
    add_extra_js_url(hass, f"{CARD_URL}?v=0.6.0")

    async def mark_charge(call):
        runtimes = hass.data[DOMAIN]
        selected = call.data.get("entry_id")
        if selected is None and len(runtimes) == 1:
            runtime = next(iter(runtimes.values()))
        else:
            runtime = runtimes.get(selected)
        if runtime is None:
            raise HomeAssistantError("Select the EV Analytics config entry.")
        km, soc = call.data["odometer_km"], call.data["battery_percent"]
        if not valid(km) or not valid(soc, 0, 100):
            raise HomeAssistantError("Use a non-negative odometer and a battery percentage between 0 and 100.")
        current = runtime.number(ODOMETER)
        if current is not None and km > current:
            raise HomeAssistantError("The charge odometer can't exceed the current odometer.")
        latest_soc = runtime.number(SOC)
        runtime.tracker.last_soc = latest_soc if latest_soc is not None else soc
        runtime.tracker.mark_charge(km, soc)
        runtime.refresh()
        await runtime.store.async_save(runtime.snapshot())

    hass.services.async_register(DOMAIN, "mark_charge", mark_charge, schema=vol.Schema({
        vol.Optional("entry_id"): str,
        vol.Required("odometer_km"): vol.All(vol.Coerce(float), vol.Range(min=0)),
        vol.Required("battery_percent"): vol.All(vol.Coerce(float), vol.Range(min=0, max=100)),
    }))
    return True


async def async_setup_entry(hass, entry):
    store = Store(hass, 1, f"{DOMAIN}.{entry.entry_id}")
    saved = await store.async_load() or {}
    if (saved.get("source_odometer"), saved.get("source_soc"), saved.get("source_ignition")) != (
        entry.data[ODOMETER], entry.data[SOC], entry.data[IGNITION]
    ):
        saved = {}
    tracker = Tracker.from_store(saved.get("data"), entry.data[FALLBACK], entry.data[CAPACITY])
    learner = RangeLearner.from_store(saved.get("learning"), saved.get("temperature_source") == entry.data.get(OUTDOOR_TEMP))
    runtime = entry.runtime_data = Runtime(hass, entry, store, tracker, learner)
    runtime.refresh()
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    hass.data[DOMAIN][entry.entry_id] = runtime
    entries = {entry.data[k] for k in SIGNALS if entry.data.get(k)}
    entry.async_on_unload(async_track_state_change_event(hass, entries, runtime.refresh))
    entry.async_on_unload(async_track_time_interval(hass, runtime.refresh, timedelta(seconds=30)))
    if runtime.poller is not None:
        runtime.poller.start()
    return True


async def async_unload_entry(hass, entry):
    if not await hass.config_entries.async_unload_platforms(entry, PLATFORMS):
        return False
    runtime = hass.data[DOMAIN].pop(entry.entry_id, None)
    if runtime:
        if runtime.poller is not None:
            await runtime.poller.stop()
        await runtime.store.async_save(runtime.snapshot())
    return True
