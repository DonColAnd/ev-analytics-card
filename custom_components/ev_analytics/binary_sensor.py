"""Integration-owned signal adapters (never call vehicle services)."""
from homeassistant.components.binary_sensor import BinarySensorEntity, BinarySensorDeviceClass
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from .const import DOMAIN


async def async_setup_entry(hass, entry, async_add_entities):
    runtime = entry.runtime_data
    async_add_entities(VehicleSignal(runtime, key) for key in runtime.normalized_signals())


class VehicleSignal(BinarySensorEntity):
    _attr_should_poll = False
    _attr_has_entity_name = True

    def __init__(self, runtime, key):
        self.runtime, self.key = runtime, key
        self._attr_unique_id = f"{runtime.entry.entry_id}_signal_{key}"
        self._attr_name = {"ignition": "Vehicle ready", "phone": "Vehicle phone connected",
                           "charging": "Vehicle charging", "plug": "Vehicle charging cable"}[key]
        self._attr_device_class = {"charging": BinarySensorDeviceClass.BATTERY_CHARGING,
                                   "plug": BinarySensorDeviceClass.PLUG,
                                   "phone": BinarySensorDeviceClass.CONNECTIVITY}.get(key)
        self._attr_device_info = DeviceInfo(identifiers={(DOMAIN,runtime.entry.entry_id)},name=runtime.entry.title)

    @property
    def available(self):
        return self.runtime.values.get(f"signal_{self.key}") is not None

    @property
    def is_on(self):
        return self.runtime.values.get(f"signal_{self.key}")

    @property
    def extra_state_attributes(self):
        return {"source_entity": self.runtime.data.get(self.key),
                "power_source_entity": self.runtime.data.get("charge_power") if self.key == "charging" else None}

    async def async_added_to_hass(self):
        await super().async_added_to_hass()
        self.async_on_remove(async_dispatcher_connect(self.hass, self.runtime.signal, self.async_write_ha_state))
