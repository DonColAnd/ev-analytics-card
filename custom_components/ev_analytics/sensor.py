"""Expose calculated values as ordinary Home Assistant sensors."""
from homeassistant.components.sensor import SensorDeviceClass, SensorEntity, SensorStateClass
from homeassistant.const import EntityCategory, PERCENTAGE, UnitOfEnergy, UnitOfLength, UnitOfTime
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from .const import DOMAIN

SENSORS = {
    "soc": ("Battery level", PERCENTAGE, SensorDeviceClass.BATTERY, SensorStateClass.MEASUREMENT),
    "odometer": ("Odometer", UnitOfLength.KILOMETERS, SensorDeviceClass.DISTANCE, SensorStateClass.TOTAL_INCREASING),
    "range": ("Realistic remaining range", UnitOfLength.KILOMETERS, SensorDeviceClass.DISTANCE, SensorStateClass.MEASUREMENT),
    "since_charge": ("Distance since last charge", UnitOfLength.KILOMETERS, SensorDeviceClass.DISTANCE, SensorStateClass.MEASUREMENT),
    "trip_distance": ("Last trip distance", UnitOfLength.KILOMETERS, SensorDeviceClass.DISTANCE, SensorStateClass.MEASUREMENT),
    "trip_energy": ("Last trip energy estimate", UnitOfEnergy.KILO_WATT_HOUR, SensorDeviceClass.ENERGY, None),
    "trip_history": ("Trip history", None, None, None),
    "trip_duration": ("Last trip duration", UnitOfTime.MINUTES, SensorDeviceClass.DURATION, SensorStateClass.MEASUREMENT),
    "driving_energy": ("Estimated driving energy total", UnitOfEnergy.KILO_WATT_HOUR, SensorDeviceClass.ENERGY, SensorStateClass.TOTAL_INCREASING),
}


async def async_setup_entry(hass, entry, async_add_entities):
    runtime = entry.runtime_data
    values = dict(SENSORS)
    if runtime.poller is not None:
        values["polling_profile"] = ("Smart polling profile", None, None, None)
    async_add_entities(EVSensor(runtime, key, description) for key, description in values.items())


class EVSensor(SensorEntity):
    _attr_should_poll = False
    _attr_has_entity_name = True
    _unrecorded_attributes = frozenset({"trips"})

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
    def available(self):
        return self.native_value is not None

    @property
    def extra_state_attributes(self):
        attrs = {"ev_analytics_key": self.key, "ev_analytics_vehicle": self.runtime.entry.entry_id}
        v = self.runtime.values
        if self.key == "range":
            for k in ("full_range", "uses_fallback", "factory_range", "charge_reference_km", "charge_reference_soc",
                      "range_basis", "last_charge_full_range", "learned_ranges",
                      "comparable_temperature_samples", "outside_temperature_c", "odometer_updated", "soc_updated"):
                attrs[k] = v.get(k)
            attrs["battery_capacity_kwh"] = self.runtime.tracker.capacity_kwh
        if self.key == "trip_history":
            attrs["trips"] = v.get("trips", [])
        if self.key == "polling_profile":
            for k in ("poll_target_telemetry", "poll_target_gps", "poll_phone_connected"):
                attrs[k] = v.get(k)
        if self.key in ("trip_energy", "driving_energy"):
            attrs["estimate_method"] = "battery_percentage_delta"
        return attrs

    async def async_added_to_hass(self):
        await super().async_added_to_hass()
        self.async_on_remove(async_dispatcher_connect(self.hass, self.runtime.signal, self.async_write_ha_state))
