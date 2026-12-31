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
    EVCC_GRID_TOTAL, EVCC_SESSION_COST, EVCC_SESSION_RATE, HOME_PRICE, OTHER_PRICE, DRIVING_PRICE, CHARGE_EFFICIENCY, HOME_PRICE_ENTITY, OTHER_PRICE_ENTITY, OPENING_PRICE,
)
from .const import VEHICLE_TYPE, BATTERY_EV, PLUG_IN_HYBRID, HYBRID, HYBRID_FIELDS
from .signal_states import normalize, charging_status, SIGNAL_KEYS
from .tracker import Tracker, valid, reported_fuel_percent, display_trip_metrics
from . import cost_ledger
from .range_learning import RangeLearner, outside_celsius, prior_consumption_reference
from .polling import PollingController
from .polling_policy import POLL_ENABLED, POLL_MODE, POLL_LAYOUT
from .sync_polling import SyncPollingController
from .sync_policy import POLL_ACTIONS, POLL_FRESHNESS

PLATFORMS = [Platform.BINARY_SENSOR, Platform.SENSOR]
CARD_URL = "/ev_analytics/ev-analytics-card.js"
EVCC_PV_SHARE = "evcc_pv_share"


class Runtime:
    def __init__(self, hass, entry, store, tracker, learner, mode_archive=None):
        self.hass = hass
        self.entry = entry
        self.data = entry.data
        self.store = store
        self.tracker = tracker
        self.learner = learner
        self.mode_archive = mode_archive or {}
        self.vehicle_type = entry.data.get(VEHICLE_TYPE, BATTERY_EV)
        self.electric_only = self.vehicle_type == BATTERY_EV
        self.learn = self.electric_only and entry.data.get(RANGE_LEARNING, True)
        if not self.learn:
            self.learner.reset_training_window()
        self.values = {}
        self.poller = None
        if self.data.get(POLL_MODE) in POLL_ENABLED:
            self.poller = (SyncPollingController(self) if self.data.get(POLL_LAYOUT) == POLL_ACTIONS
                           else PollingController(self))
        self.signal = f"{DOMAIN}_update_{entry.entry_id}"

    def state(self, name):
        entity = self.data.get(name)
        return self.hass.states.get(entity) if entity else None

    def switch(self, name):
        state = self.state(name)
        result = normalize(name, state.state if state else None,
                           self.data.get(f"{name}_active_states"),
                           self.data.get(f"{name}_inactive_states"))
        if name == CHARGING and self.data.get(CHARGING, "").split(".")[0] in ("sensor", "select", "input_select", ""):
            power = self.state("charge_power")
            result = charging_status(result, self.switch(PLUG), self.switch(IGNITION),
                                     power.state if power else None,
                                     power.attributes.get("unit_of_measurement") if power else None,
                                     use_power=True)
        return result

    def normalized_signals(self):
        # Expose integration-owned, read-only binary entities for native enum
        # inputs or a charge-power fallback. Existing binary mappings stay intact.
        keys = [key for key in SIGNAL_KEYS if self.data.get(key) and
                (self.data[key].split(".")[0] not in ("binary_sensor", "input_boolean")
                 or self.data.get(f"{key}_active_states") or self.data.get(f"{key}_inactive_states"))]
        if self.vehicle_type != HYBRID and not self.data.get(CHARGING) and self.data.get("charge_power") and self.data.get(PLUG):
            keys.append(CHARGING)
        return keys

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

    def hybrid_reading(self, key):
        state = self.state(key)
        if not state:
            return None
        try:
            value = float(state.state)
        except (ValueError,TypeError):
            return None
        unit = state.attributes.get("unit_of_measurement")
        if key in ("electric_range", "fuel_range"):
            factor = {"km": 1.0, "mi": 1.609344, "m": .001}.get(unit)
            return round(value * factor, 2) if factor is not None and valid(value) else None
        if key == "fuel_level":
            return reported_fuel_percent(value, unit)
        # Do not silently use volume, fuel flow, or economy in mpg as L/100 km.
        return value if unit in ("L/100 km", "l/100 km", "L/100km", "l/100km") and valid(value) else None

    def grid_total(self):
        state = self.state(EVCC_GRID_TOTAL)
        if state is None:
            return None
        try:
            value = float(state.state)
        except (ValueError, TypeError):
            return None
        factor = {"Wh": .001, "kWh": 1.0, "MWh": 1000.0}.get(state.attributes.get("unit_of_measurement"))
        if factor is None or not valid(value):
            return None
        return value * factor

    def evcc_money(self, name, rate=False):
        state = self.state(name)
        if state is None:
            return None, None
        currency = self.hass.config.currency
        symbol = {"EUR":"€","USD":"$","GBP":"£"}.get(currency)
        units = {currency} | ({symbol} if symbol else set())
        if rate:
            units = {f"{unit}/kWh" for unit in units}
        if state.attributes.get("unit_of_measurement") not in units:
            return None,None
        try:
            value = float(state.state)
        except (ValueError,TypeError):
            return None,None
        return (value,state.last_updated.timestamp()) if valid(value,-1000000,1000000) else (None,None)

    def tariff_price(self, entity_key, fixed_key):
        if not self.data.get(entity_key):
            return self.data.get(fixed_key)
        state=self.state(entity_key)
        if state is None:
            return None
        currency=self.hass.config.currency
        symbol={"EUR":"€","USD":"$","GBP":"£"}.get(currency)
        units={currency+"/kWh"} | ({symbol+"/kWh"} if symbol else set())
        unit=state.attributes.get("unit_of_measurement")
        if unit not in units and not (unit is None and state.entity_id.split(".")[0] in ("input_number","number")):
            return None
        try:
            value=float(state.state)
        except (ValueError,TypeError):
            return None
        return value if valid(value,-10,10) else None

    def snapshot(self):
        return {"vehicle_type": self.vehicle_type, "mode_archive": self.mode_archive, "source_odometer": self.data[ODOMETER], "source_soc": self.data.get(SOC),
                "source_ignition": self.data[IGNITION], "data": asdict(self.tracker),
                "temperature_source": self.data.get(OUTDOOR_TEMP), "learning": asdict(self.learner),
                "grid_source": self.data.get(EVCC_GRID_TOTAL), "cost_source": self.data.get(EVCC_SESSION_COST), "rate_source": self.data.get(EVCC_SESSION_RATE), "pv_source": self.data.get(EVCC_PV_SHARE), "wall_identity": [self.data.get(EVCC_VEHICLE), self.data.get(EVCC_VALUE)]}

    @callback
    def refresh(self, _event=None):
        km, soc = self.number(ODOMETER), self.number(SOC)
        vehicle = self.state(EVCC_VEHICLE)
        wall_for_vehicle = (vehicle.state == self.data.get(EVCC_VALUE) if vehicle and vehicle.state.lower() not in ("unknown","unavailable","","none","null","no vehicle") else None)
        before = asdict(self.tracker)
        before_learning = asdict(self.learner)
        now = dt_util.utcnow().timestamp()
        if self.electric_only:
            self.learner.observe_soc_resolution(soc)
        temp_state = self.state(OUTDOOR_TEMP)
        temperature = outside_celsius(temp_state.state, temp_state.attributes.get("unit_of_measurement")) if temp_state else None
        charging = self.switch(CHARGING)
        wall_charging = self.switch(EVCC_CHARGING)
        session_cost,cost_at = self.evcc_money(EVCC_SESSION_COST)
        session_rate,rate_at = self.evcc_money(EVCC_SESSION_RATE,rate=True)
        pv_state = self.state(EVCC_PV_SHARE)
        pv_share = None
        if pv_state and pv_state.attributes.get("unit_of_measurement") in (None, "", "%"):
            try:
                raw_pv_share = float(pv_state.state)
                if valid(raw_pv_share, 0, 100):
                    pv_share = raw_pv_share
            except (ValueError, TypeError):
                pass
        values = self.tracker.observe(
            now=now, km=km, soc=soc if self.vehicle_type!=HYBRID else None, ignition=self.switch(IGNITION),
            phone=self.switch(PHONE) is True or (self.poller is not None and self.poller.phone() is True),
            charging=charging,
            wall_charging=wall_charging, wall_connected=self.switch(EVCC_CONNECTED),
            plug=self.switch(PLUG), wall_for_vehicle=wall_for_vehicle,
            grid_total=self.grid_total(), home_price=self.tariff_price(HOME_PRICE_ENTITY,HOME_PRICE),
            other_price=self.tariff_price(OTHER_PRICE_ENTITY,OTHER_PRICE), driving_price=self.data.get(DRIVING_PRICE),
            opening_rate=self.data.get(OPENING_PRICE),
            efficiency=self.data.get(CHARGE_EFFICIENCY,90)/100,
            currency=self.hass.config.currency, session_cost=session_cost, session_rate=session_rate, cost_at=cost_at, rate_at=rate_at,
            pv_share=pv_share, pv_at=pv_state.last_updated.timestamp() if pv_share is not None else None,
            electric_only=self.electric_only, plug_in=self.vehicle_type!=HYBRID,
            delayed_action_telemetry=(self.data.get(POLL_LAYOUT)==POLL_ACTIONS
                                      and bool(self.data.get(POLL_FRESHNESS))
                                      and self.poller is not None),
        )
        self.learner.observe(before, self.tracker, now, km, soc, temperature,
                             charging is True or (wall_charging is True and wall_for_vehicle), self.learn)
        reference = self.tracker.full_range
        aggregate = None
        coarse = self.electric_only and self.learner.coarse_soc
        if coarse:
            # Previously cached since-charge values may be based on only five
            # whole-percent steps. Requalify from raw anchors instead.
            reference = self.learner.qualified_charge_range(km,soc,self.tracker.ref_km,self.tracker.ref_soc)
            if self.learn:
                aggregate=self.learner.aggregate_range(now,self.tracker.capacity_kwh)
        estimate, basis, matching = self.learner.estimate(temperature, aggregate or reference or self.tracker.fallback_km) if self.learn else (None, None, 0)
        full_range = estimate or reference or aggregate or self.tracker.fallback_km
        if not basis and coarse and reference is None and aggregate is not None:
            basis="coarse_aggregate"
        if values["range"] is not None and (estimate is not None or coarse):
            values["range"] = round(full_range * soc / 100)
        odo_state, soc_state = self.state(ODOMETER), self.state(SOC)
        allocations=cost_ledger.trip_results(self.tracker.ledger)
        trips=[]
        for trip in self.learner.trips:
            a=allocations.get(trip.get("record_id"))
            rough=cost_ledger.estimate_trip_cost(a,trip.get("kwh"),trip.get("km"),trip.get("price_per_kwh"),trip.get("efficiency"),trip.get("currency"),self.tracker.ledger.get("currency"),trip.get("price_source")) if self.electric_only else {}
            drop=(trip["start_soc"]-trip["end_soc"] if valid(trip.get("start_soc"),0,100)
                  and valid(trip.get("end_soc"),0,100) else None)
            comparison=self.learner.trip_display_estimate(drop,trip.get("km"),trip.get("end"),self.tracker.capacity_kwh,trip.get("record_id")) if self.electric_only else {}
            if self.electric_only and not valid(trip.get("kwh"), .000001) and not rough:
                rough=cost_ledger.estimate_model_trip_cost(a,comparison,trip.get("km"),trip.get("price_per_kwh"),trip.get("efficiency"),trip.get("currency"),self.tracker.ledger.get("currency"),trip.get("price_source"))
            trips.append({**trip, **rough, **comparison, **({"allocated_cost":round(a["cost"],2) if a["cost"] is not None else None,
                                      "allocated_cost_per_km":round(a["cost_per_km"],4) if a["cost_per_km"] is not None else None,
                                      "allocated_coverage":round(a["coverage"]*100,1) if a["coverage"] is not None else None,
                                      "allocated_currency":self.tracker.ledger["currency"]} if a else {})})
        display=values.get("display_trip")
        if display and display.get("phase")=="complete":
            latest=next((trip for trip in trips if trip.get("record_id")==self.tracker.last_trip_id),None)
            if latest:
                display.update({k:v for k,v in latest.items() if k.startswith("estimated_trip_")})
        if display and self.electric_only:
            completed=display.get("phase")=="complete"
            cutoff=self.tracker.last_trip_end if completed else self.tracker.trip_start_at
            endpoint=self.tracker.trip_stop_soc if self.tracker.off_since is not None else soc
            drop=self.tracker.last_trip_soc_drop if completed else (
                self.tracker.trip_start_soc-endpoint if not self.tracker.charged_in_trip
                and valid(self.tracker.trip_start_soc,0,100) and valid(endpoint,0,100) else None)
            comparison=self.learner.trip_display_estimate(drop,display.get("km"),cutoff,self.tracker.capacity_kwh,self.tracker.last_trip_id if completed else None)
            display.update(comparison)
            if not valid(display.get("kwh"), .000001) and not cost_ledger.number(display.get("estimated_trip_cost_per_100km")):
                if completed:
                    allocation=allocations.get(self.tracker.last_trip_id)
                    price,eff,currency=self.tracker.last_trip_price,self.tracker.last_trip_efficiency,self.tracker.last_trip_currency
                else:
                    allocation=cost_ledger.preview_trip(self.tracker.ledger,self.tracker.trip_start_at,self.tracker.trip_start_soc,endpoint,self.tracker.capacity_kwh,display.get("km"),None)
                    price,eff,currency=self.data.get(DRIVING_PRICE),self.data.get(CHARGE_EFFICIENCY,90)/100,self.hass.config.currency
                display.update(cost_ledger.estimate_model_trip_cost(allocation,comparison,display.get("km"),price,eff,currency,self.tracker.ledger.get("currency")))
        avg=prior_consumption_reference(self.learner.trips,now,self.tracker.capacity_kwh,include_zero=coarse,target_km=100,target_drop=self.learner.minimum_training_drop) if self.electric_only else {}
        values.update(average_consumption=avg.get("reference_consumption"), average_consumption_km=avg.get("reference_km"), average_consumption_trips=avg.get("reference_trips"))
        values.update(display_trip_metrics(display, self.electric_only))
        # Reuse the ledger tariff priority, without altering persisted records.
        values["charges"] = [{**r, "analytics_cost": cost_ledger.charge_value(r)[0]} for r in values["charges"]]
        values.update(trip_history=len(trips), trips=trips,
                      odometer_updated=odo_state.last_updated.isoformat() if odo_state and km is not None else None,
                      soc_updated=soc_state.last_updated.isoformat() if soc_state and soc is not None else None,
                      vehicle=self.vehicle_type, soc=soc, odometer=km, factory_range=self.number(FACTORY_RANGE),
                      full_range=full_range, expected_consumption=round(100*self.tracker.capacity_kwh/full_range,2) if self.electric_only else None, uses_fallback=estimate is None and reference is None and aggregate is None,
                      range_basis=basis or ("since_charge" if reference else "starting_value"),
                      soc_resolution=self.learner.soc_resolution if self.electric_only else None,
                      last_charge_full_range=reference, learned_ranges=len(self.learner.training_samples),
                      comparable_temperature_samples=matching, outside_temperature_c=temperature,
                      charge_reference_km=self.tracker.ref_km, charge_reference_soc=self.tracker.ref_soc)
        if not self.electric_only:
            values.update({key:self.hybrid_reading(key) for key in HYBRID_FIELDS})
            for key in ("range","full_range","expected_consumption","range_basis","driving_energy",
                        "trip_consumption","trip_cost","trip_energy"):
                values[key] = None
        values.update({f"signal_{key}": self.switch(key) for key in self.normalized_signals()})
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
        StaticPathConfig(CARD_URL, str(Path(__file__).parent / "ev-analytics-card.js"), False),
        StaticPathConfig("/ev_analytics/studio-card.js", str(Path(__file__).parent / "studio-card.js"), False),
        StaticPathConfig("/ev_analytics/studio-details.js", str(Path(__file__).parent / "studio-details.js"), False),
        StaticPathConfig("/ev_analytics/wallbox-card.js", str(Path(__file__).parent / "wallbox-card.js"), False),
        StaticPathConfig("/ev_analytics/marker-editor.js", str(Path(__file__).parent / "marker-editor.js"), False)
    ])
    add_extra_js_url(hass, f"{CARD_URL}?v=0.8.2-alpha.27")

    async def mark_charge(call):
        runtimes = hass.data[DOMAIN]
        selected = call.data.get("entry_id")
        if selected is None and len(runtimes) == 1:
            runtime = next(iter(runtimes.values()))
        else:
            runtime = runtimes.get(selected)
        if runtime is None:
            raise HomeAssistantError("Select the EV Analytics config entry.")
        if not runtime.electric_only:
            raise HomeAssistantError("Manual range references are only available for battery EVs.")
        km, soc = call.data["odometer_km"], call.data["battery_percent"]
        if not valid(km) or not valid(soc, 0, 100):
            raise HomeAssistantError("Use a non-negative odometer and a battery percentage between 0 and 100.")
        current = runtime.number(ODOMETER)
        if current is not None and km > current:
            raise HomeAssistantError("The charge odometer can't exceed the current odometer.")
        latest_soc = runtime.number(SOC)
        runtime.tracker.last_soc = latest_soc if latest_soc is not None else soc
        runtime.tracker.mark_charge(km, soc, dt_util.utcnow().timestamp())
        runtime.refresh()
        await runtime.store.async_save(runtime.snapshot())

    hass.services.async_register(DOMAIN, "mark_charge", mark_charge, schema=vol.Schema({
        vol.Optional("entry_id"): str,
        vol.Required("odometer_km"): vol.All(vol.Coerce(float), vol.Range(min=0)),
        vol.Required("battery_percent"): vol.All(vol.Coerce(float), vol.Range(min=0, max=100)),
    }))
    async def set_record_price(call):
        runtime = hass.data[DOMAIN].get(call.data["entry_id"])
        if runtime is None:
            raise HomeAssistantError("Select an EV Analytics vehicle.")
        price, record_id = call.data["price_per_kwh"], call.data["record_id"]
        if not valid(record_id,1) or int(record_id)!=record_id:
            raise HomeAssistantError("Select an exact saved record timestamp.")
        record_id=int(record_id)
        if not valid(price,0,10):
            raise HomeAssistantError("Enter a non-negative electricity price up to 10 per kWh.")
        currency = hass.config.currency
        try:
            if call.data["record_type"] == "charge":
                runtime.tracker.set_charge_price(record_id,price,currency)
            else:
                record = runtime.learner.set_trip_price(record_id,price,
                    runtime.data.get(CHARGE_EFFICIENCY,90)/100,currency)
                if runtime.tracker.last_trip_id == record_id:
                    runtime.tracker.last_trip_cost = record["cost"]
                    runtime.tracker.last_trip_price = price
                    runtime.tracker.last_trip_currency = record["currency"]
        except ValueError as err:
            raise HomeAssistantError(str(err)) from err
        runtime.refresh()
        await runtime.store.async_save(runtime.snapshot())

    hass.services.async_register(DOMAIN,"set_record_price",set_record_price,schema=vol.Schema({
        vol.Required("entry_id"):str,
        vol.Required("record_type"):vol.In(("charge","trip")),
        vol.Required("record_id"):vol.All(vol.Coerce(float),vol.Range(min=1)),
        vol.Required("price_per_kwh"):vol.All(vol.Coerce(float),vol.Range(min=0,max=10)),
    }))
    async def merge_evcc_charge(call):
        runtime=hass.data[DOMAIN].get(call.data["entry_id"])
        if runtime is None:
            raise HomeAssistantError("Select an EV Analytics vehicle.")
        older,newer=call.data["older_record_id"],call.data["newer_record_id"]
        if not call.data["confirmed_same_session"] or not all(valid(x,1) and int(x)==x for x in (older,newer)):
            raise HomeAssistantError("Confirm that both exact records are one physical charging session.")
        try:
            runtime.tracker.merge_recent_evcc_charge(int(older),int(newer),call.data.get("verified_grid_kwh"))
        except ValueError as err:
            raise HomeAssistantError(str(err)) from err
        await runtime.store.async_save(runtime.snapshot())
        runtime.refresh()
        await runtime.store.async_save(runtime.snapshot())

    hass.services.async_register(DOMAIN,"merge_evcc_charge",merge_evcc_charge,schema=vol.Schema({
        vol.Required("entry_id"):str,
        vol.Required("older_record_id"):vol.All(vol.Coerce(float),vol.Range(min=1)),
        vol.Required("newer_record_id"):vol.All(vol.Coerce(float),vol.Range(min=1)),
        vol.Required("confirmed_same_session"):bool,
        vol.Optional("verified_grid_kwh"):vol.All(vol.Coerce(float),vol.Range(min=0.1,max=400)),
    }))

    async def set_opening_price(call):
        runtime=hass.data[DOMAIN].get(call.data["entry_id"])
        if runtime is None:
            raise HomeAssistantError("Select an EV Analytics vehicle.")
        try:
            cost_ledger.set_opening_rate(runtime.tracker.ledger,call.data["price_per_kwh"],hass.config.currency)
        except ValueError as err:
            raise HomeAssistantError(str(err)) from err
        runtime.refresh()
        await runtime.store.async_save(runtime.snapshot())

    hass.services.async_register(DOMAIN,"set_opening_price",set_opening_price,schema=vol.Schema({
        vol.Required("entry_id"):str,
        vol.Required("price_per_kwh"):vol.All(vol.Coerce(float),vol.Range(min=0,max=10)),
    }))
    return True


async def async_setup_entry(hass, entry):
    store = Store(hass, 1, f"{DOMAIN}.{entry.entry_id}")
    saved = await store.async_load() or {}
    kind = entry.data.get(VEHICLE_TYPE, BATTERY_EV)
    last_kind = saved.get("vehicle_type", BATTERY_EV)
    mode_archive = saved.pop("mode_archive", {})
    switching = bool(saved) and last_kind != kind
    if switching:
        # Keep the old accounting intact without aggregating across modes.
        if last_kind in (BATTERY_EV, PLUG_IN_HYBRID, HYBRID):
            mode_archive[last_kind] = saved
        saved = mode_archive.pop(kind, {})
    if (saved.get("source_odometer"), saved.get("source_soc")) != (entry.data[ODOMETER], entry.data.get(SOC)):
        saved = {}
    ready_source_changed = bool(saved) and saved.get("source_ignition") != entry.data[IGNITION]
    tracker = Tracker.from_store(saved.get("data"), entry.data.get(FALLBACK,304), entry.data.get(CAPACITY) if kind != BATTERY_EV else entry.data.get(CAPACITY,74.8))
    # A legacy PHEV without configured capacity used a placeholder. Never
    # retroactively calculate from that placeholder for an open session.
    if kind == PLUG_IN_HYBRID and not entry.data.get(CAPACITY) and tracker.charge_session:
        tracker.charge_session.update(capacity=None, tariff_known=False)
    # Measurement source edits must not end a physical charging session.
    # An actual EVCC identity/mode change remains an accounting boundary.
    reconfigured = tracker.reconfigure_charge_sources(
        now=dt_util.utcnow().timestamp(),
        identity_changed=switching or saved.get("wall_identity") != [entry.data.get(EVCC_VEHICLE), entry.data.get(EVCC_VALUE)],
        meter_changed=saved.get("grid_source") != entry.data.get(EVCC_GRID_TOTAL),
        cost_changed=saved.get("cost_source") != entry.data.get(EVCC_SESSION_COST),
        rate_changed=saved.get("rate_source") != entry.data.get(EVCC_SESSION_RATE),
        pv_changed=saved.get("pv_source") != entry.data.get(EVCC_PV_SHARE),
    )
    if switching or ready_source_changed:
        tracker.trip_start_at = tracker.trip_start_km = tracker.trip_start_soc = None
        tracker.off_since = tracker.trip_stop_soc = tracker.correction_start = tracker.correction_until = None
        tracker.park_km = tracker.park_floor_soc = None
    learner = RangeLearner.from_store(saved.get("learning"), saved.get("temperature_source") == entry.data.get(OUTDOOR_TEMP))
    restored_trip = tracker.restore_last_valid_trip(learner.trips)
    runtime = entry.runtime_data = Runtime(hass, entry, store, tracker, learner, mode_archive)
    runtime.refresh()
    if switching or reconfigured or ready_source_changed or restored_trip:
        await store.async_save(runtime.snapshot())
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    hass.data[DOMAIN][entry.entry_id] = runtime
    async_dispatcher_send(hass, runtime.signal)
    entries = {entry.data[k] for k in (*SIGNALS, EVCC_PV_SHARE, "charge_power", *HYBRID_FIELDS) if entry.data.get(k)}
    entry.async_on_unload(async_track_state_change_event(hass, entries, runtime.refresh))
    entry.async_on_unload(async_track_time_interval(hass, runtime.refresh, timedelta(seconds=30)))
    if runtime.poller is not None:
        if isinstance(runtime.poller, SyncPollingController):
            await runtime.poller.prepare()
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
