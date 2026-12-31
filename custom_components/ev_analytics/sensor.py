"""Expose calculated values as ordinary Home Assistant sensors."""
from homeassistant.components.sensor import SensorDeviceClass, SensorEntity, SensorStateClass
from homeassistant.const import EntityCategory, PERCENTAGE, UnitOfEnergy, UnitOfLength, UnitOfTime
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from .const import DOMAIN, HYBRID
from .dashboard import DASHBOARD_FIELDS, uploaded_image_url, valid_local_image

SENSORS = {
    "vehicle": ("Vehicle profile", None, None, None),
    "soc": ("Battery level", PERCENTAGE, SensorDeviceClass.BATTERY, SensorStateClass.MEASUREMENT),
    "odometer": ("Odometer", UnitOfLength.KILOMETERS, SensorDeviceClass.DISTANCE, SensorStateClass.TOTAL_INCREASING),
    "range": ("Realistic remaining range", UnitOfLength.KILOMETERS, SensorDeviceClass.DISTANCE, SensorStateClass.MEASUREMENT),
    "since_charge": ("Distance since last charge", UnitOfLength.KILOMETERS, SensorDeviceClass.DISTANCE, SensorStateClass.MEASUREMENT),
    "trip_distance": ("Last trip distance", UnitOfLength.KILOMETERS, SensorDeviceClass.DISTANCE, SensorStateClass.MEASUREMENT),
    "trip_energy": ("Last trip energy estimate", UnitOfEnergy.KILO_WATT_HOUR, None, SensorStateClass.MEASUREMENT),
    "trip_history": ("Trip history", None, None, None),
    "display_trip_distance": ("Current or last trip distance", UnitOfLength.KILOMETERS, SensorDeviceClass.DISTANCE, SensorStateClass.MEASUREMENT),
    "display_trip_duration": ("Current or last trip duration", UnitOfTime.MINUTES, SensorDeviceClass.DURATION, SensorStateClass.MEASUREMENT),
    "display_trip_consumption": ("Current or last trip displayed consumption estimate", "kWh/100 km", None, SensorStateClass.MEASUREMENT),
    "display_trip_cost_rate": ("Current or last trip displayed cost per 100 km", None, None, SensorStateClass.MEASUREMENT),
    "average_consumption": ("Recent distance-weighted consumption", "kWh/100 km", None, SensorStateClass.MEASUREMENT),
    "expected_consumption": ("Range-based consumption estimate", "kWh/100 km", None, SensorStateClass.MEASUREMENT),
    "trip_consumption": ("Last trip consumption estimate", "kWh/100 km", None, SensorStateClass.MEASUREMENT),
    "trip_cost": ("Last trip replacement cost estimate", None, None, SensorStateClass.MEASUREMENT),
    "charge_history": ("Charging history", None, None, None),
    "last_charge_stored": ("Last observed charge battery energy estimate", UnitOfEnergy.KILO_WATT_HOUR, None, SensorStateClass.MEASUREMENT),
    "last_charge_grid": ("Last observed charge EVCC grid energy", UnitOfEnergy.KILO_WATT_HOUR, None, SensorStateClass.MEASUREMENT),
    "last_charge_evcc_reported_cost": ("Last reported EVCC session cost", None, None, SensorStateClass.MEASUREMENT),
    "last_charge_evcc_reported_rate": ("Last reported EVCC average price", None, None, SensorStateClass.MEASUREMENT),
    "last_charge_cost": ("Last observed charge cost estimate", None, None, SensorStateClass.MEASUREMENT),
    "last_charge_observed_cost": ("Last observed charge EVCC cost", None, None, SensorStateClass.MEASUREMENT),
    "ledger_battery_kwh": ("Accounted battery energy", "kWh", SensorDeviceClass.ENERGY_STORAGE, SensorStateClass.MEASUREMENT),
    "ledger_battery_value": ("Estimated battery energy value", None, None, SensorStateClass.MEASUREMENT),
    "ledger_known_value": ("Known battery energy value", None, None, SensorStateClass.MEASUREMENT),
    "ledger_price_per_kwh": ("Weighted battery energy price", None, None, SensorStateClass.MEASUREMENT),
    "ledger_price_coverage": ("Battery price coverage", PERCENTAGE, None, SensorStateClass.MEASUREMENT),
    "ledger_last_trip_cost": ("Last trip allocated energy cost", None, None, SensorStateClass.MEASUREMENT),
    "ledger_last_trip_cost_per_km": ("Last trip allocated cost per km", None, None, SensorStateClass.MEASUREMENT),
    "ledger_last_trip_cost_per_100km": ("Last trip allocated cost per 100 km", None, None, SensorStateClass.MEASUREMENT),
    "ledger_last_trip_coverage": ("Last trip price coverage", PERCENTAGE, None, SensorStateClass.MEASUREMENT),
    "ledger_avg_cost_per_km": ("Average allocated cost per km", None, None, SensorStateClass.MEASUREMENT),
    "ledger_avg_cost_per_100km": ("Average allocated cost per 100 km", None, None, SensorStateClass.MEASUREMENT),
    "ledger_total_cost": ("Total allocated driving cost", None, None, SensorStateClass.TOTAL),
    "ledger_costed_distance": ("Fully priced trip distance", "km", SensorDeviceClass.DISTANCE, SensorStateClass.TOTAL),
    "ledger_total_distance": ("Cost ledger trip distance", "km", SensorDeviceClass.DISTANCE, SensorStateClass.TOTAL),
    "ledger_trip_coverage": ("Cost ledger distance coverage", PERCENTAGE, None, SensorStateClass.MEASUREMENT),
    "ledger_last_charge_cost": ("Last charging cost used for allocation", None, None, SensorStateClass.MEASUREMENT),
    "ledger_unallocated_cost": ("Estimated unallocated battery energy cost", None, None, SensorStateClass.TOTAL),
    "trip_duration": ("Last trip duration", UnitOfTime.MINUTES, SensorDeviceClass.DURATION, SensorStateClass.MEASUREMENT),
    "driving_energy": ("Estimated driving energy total", UnitOfEnergy.KILO_WATT_HOUR, SensorDeviceClass.ENERGY, SensorStateClass.TOTAL_INCREASING),
}


HYBRID_SENSORS = {
    "electric_range": ("Reported electric range", UnitOfLength.KILOMETERS, SensorDeviceClass.DISTANCE, SensorStateClass.MEASUREMENT),
    "fuel_range": ("Reported combustion range", UnitOfLength.KILOMETERS, SensorDeviceClass.DISTANCE, SensorStateClass.MEASUREMENT),
    "fuel_level": ("Fuel level", PERCENTAGE, None, SensorStateClass.MEASUREMENT),
    "fuel_consumption": ("Reported fuel consumption", "L/100 km", None, SensorStateClass.MEASUREMENT),
}


async def async_setup_entry(hass, entry, async_add_entities):
    runtime = entry.runtime_data
    values = dict(SENSORS)
    if not runtime.electric_only:
        for key in list(values):
            if key.startswith("ledger_") or key in ("range","expected_consumption","average_consumption","driving_energy","trip_energy","trip_consumption","trip_cost","display_trip_consumption","display_trip_cost_rate"):
                values.pop(key)
            elif runtime.vehicle_type == HYBRID and (key.startswith("last_charge_") or key in ("since_charge","charge_history")):
                values.pop(key)
        values.update(HYBRID_SENSORS)
    if runtime.poller is not None:
        values["polling_profile"] = ("Smart polling profile", None, None, None)
    async_add_entities(EVSensor(runtime, key, description) for key, description in values.items())


class EVSensor(SensorEntity):
    _attr_should_poll = False
    _attr_has_entity_name = True
    _unrecorded_attributes = frozenset({"trips","charges","display_trip"})

    def __init__(self, runtime, key, description):
        self.runtime, self.key = runtime, key
        entry = runtime.entry
        self._attr_unique_id = f"{entry.entry_id}_{key}"
        self._attr_translation_key = key
        (fallback_name, self._attr_native_unit_of_measurement, self._attr_device_class,
         self._attr_state_class) = description
        self._attr_name = fallback_name
        if key == "polling_profile":
            self._attr_entity_category = EntityCategory.DIAGNOSTIC
        self._attr_device_info = DeviceInfo(identifiers={(DOMAIN, entry.entry_id)}, name=entry.title)

    @property
    def native_value(self):
        return self.runtime.values.get(self.key)

    @property
    def native_unit_of_measurement(self):
        if self.key.startswith("ledger_"):
            currency=self.runtime.values.get("ledger_currency") or self.runtime.hass.config.currency
            if self.key.endswith("cost_per_100km"):
                return currency+"/100 km"
            if self.key.endswith("cost_per_km"):
                return currency+"/km"
            if self.key=="ledger_price_per_kwh":
                return currency+"/kWh"
            if self.key in ("ledger_battery_value","ledger_known_value","ledger_last_trip_cost","ledger_total_cost","ledger_last_charge_cost","ledger_unallocated_cost"):
                return currency
        if self.key == "display_trip_cost_rate":
            return (self.runtime.values.get("display_trip_cost_currency") or self.runtime.hass.config.currency)+"/100 km"
        if self.key == "last_charge_evcc_reported_rate":
            return (self.runtime.values.get("last_charge_currency") or self.runtime.hass.config.currency)+"/kWh"
        if self.key in ("trip_cost","last_charge_cost","last_charge_observed_cost","last_charge_evcc_reported_cost"):
            return self.runtime.values.get("trip_cost_currency" if self.key=="trip_cost" else "last_charge_currency") or self.runtime.hass.config.currency
        return self._attr_native_unit_of_measurement

    @property
    def available(self):
        return self.native_value is not None

    @property
    def extra_state_attributes(self):
        attrs = {"ev_analytics_key": self.key, "ev_analytics_vehicle": self.runtime.entry.entry_id}
        v = self.runtime.values
        if self.key in ("soc", "vehicle"):
            if self.runtime.electric_only:
                eid = er.async_get(self.runtime.hass).async_get_entity_id("sensor", DOMAIN, f"{self.runtime.entry.entry_id}_soc")
                if eid:
                    attrs["ev_analytics_vehicle_key"] = eid
            attrs["ev_analytics_vehicle_type"] = self.runtime.vehicle_type
            attrs["ev_analytics_name"] = self.runtime.entry.title
            sources = {"ignition": "ignition", "charging": "charging", "plug": "plug",
                       "lock": "display_lock" if self.runtime.data.get("display_lock") else "poll_lock",
                       "outdoor_temperature": "outdoor_temp", "location": "location"}
            sources.update({key: key for key in DASHBOARD_FIELDS if key != "display_lock" and not key.startswith("evcc_")})
            attrs["ev_analytics_sources"] = {key: self.runtime.data[source]
                for key, source in sources.items() if self.runtime.data.get(source)}
            for key in self.runtime.normalized_signals():
                eid = er.async_get(self.runtime.hass).async_get_entity_id(
                    "binary_sensor", DOMAIN, f"{self.runtime.entry.entry_id}_signal_{key}")
                if eid:
                    attrs["ev_analytics_sources"][key] = eid
            identity = {key: self.runtime.data.get(source) for key,source in {
                "vehicle":"evcc_vehicle","value":"evcc_vehicle_value","charging":"evcc_charging","connected":"evcc_connected",
                "cost":"evcc_session_cost","rate":"evcc_session_rate","power":"evcc_power","energy":"evcc_session_energy",
                "target":"evcc_target","time":"evcc_time","end":"evcc_end","mode":"evcc_mode",
                "pv":"evcc_pv_share","error":"evcc_error","complete":"evcc_complete"}.items() if self.runtime.data.get(source)}
            if identity.get("vehicle") and identity.get("value"):
                attrs["ev_analytics_evcc"] = identity
            images = {}
            for key in ("image", "interior_image"):
                local = self.runtime.data.get(key)
                path = local if valid_local_image(local) else uploaded_image_url(self.runtime.data.get(key + "_upload"))
                if path:
                    images[key] = path
            attrs["ev_analytics_images"] = images
        if self.key == "range":
            for k in ("full_range", "uses_fallback", "factory_range", "charge_reference_km", "charge_reference_soc",
                      "range_basis", "last_charge_full_range", "learned_ranges", "soc_resolution",
                      "comparable_temperature_samples", "outside_temperature_c", "odometer_updated", "soc_updated",
                      "charge_reference_source", "charge_reference_at"):
                attrs[k] = v.get(k)
            attrs["battery_capacity_kwh"] = self.runtime.tracker.capacity_kwh
        if self.key == "average_consumption":
            attrs["reference_km"] = v.get("average_consumption_km")
            attrs["reference_trips"] = v.get("average_consumption_trips")
        if self.key.startswith("display_trip_"):
            display = v.get("display_trip") or {}
            attrs["trip_phase"] = display.get("phase")
            if self.key in ("display_trip_consumption", "display_trip_cost_rate"):
                attrs["model_estimate"] = display.get("estimated_consumption") is not None
                attrs["low_soc_resolution"] = display.get("low_soc_resolution")
                if self.key == "display_trip_cost_rate":
                    attrs["cost_basis"] = display.get("estimated_trip_cost_basis")
                    attrs["price_coverage"] = display.get("estimated_trip_price_coverage")
        if self.key == "trip_history":
            attrs["trips"] = v.get("trips", [])
            attrs["display_trip"] = v.get("display_trip")
        if self.key == "charge_history":
            attrs["charges"] = v.get("charges", [])
        if self.key.startswith("ledger_"):
            attrs["method"]="weighted_average_stored_energy_estimate"
            attrs["ledger_since"]=v.get("ledger_since")
            attrs["currency"]=v.get("ledger_currency")
            if self.key=="ledger_last_charge_cost":
                attrs["cost_source"]=v.get("ledger_last_charge_source")
        if self.key == "polling_profile":
            for k in ("poll_target_telemetry", "poll_target_gps", "poll_phone_connected", "poll_lock_confirmed",
                      "poll_sync_action", "poll_vehicle_data_age", "poll_vehicle_timestamp_configured",
                      "poll_vehicle_timestamp", "poll_remote_remaining", "poll_remote_cooldown"):
                attrs[k] = v.get(k)
        if self.key in ("trip_energy", "driving_energy"):
            attrs["estimate_method"] = "battery_percentage_delta"
        return attrs

    async def async_added_to_hass(self):
        await super().async_added_to_hass()
        self.async_on_remove(async_dispatcher_connect(self.hass, self.runtime.signal, self.async_write_ha_state))
