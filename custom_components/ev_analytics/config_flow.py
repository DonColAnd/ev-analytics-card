"""Guided setup and reconfiguration."""
from homeassistant import config_entries
from homeassistant.helpers import selector
import voluptuous as vol
from .const import (
    CAPACITY, CHARGING, DOMAIN, EVCC_CHARGING, EVCC_CONNECTED, EVCC_VALUE, EVCC_VEHICLE,
    FACTORY_RANGE, FALLBACK, IGNITION, ODOMETER, PHONE, PLUG, SOC,
)


def entity(*domains):
    return selector.EntitySelector(selector.EntitySelectorConfig(domain=list(domains)))


def numeric(low, high, step, unit):
    return selector.NumberSelector(selector.NumberSelectorConfig(
        min=low, max=high, step=step, mode=selector.NumberSelectorMode.BOX, unit_of_measurement=unit
    ))


CORE = {
    vol.Required("name", default="My EV"): selector.TextSelector(),
    vol.Required(ODOMETER): entity("sensor"),
    vol.Required(SOC): entity("sensor"),
    vol.Required(IGNITION): entity("binary_sensor", "input_boolean"),
}
OPTIONAL = {
    vol.Optional(CHARGING): entity("binary_sensor", "input_boolean"),
    vol.Optional(PHONE): entity("binary_sensor", "input_boolean"),
    vol.Optional(PLUG): entity("binary_sensor", "input_boolean"),
    vol.Optional(FACTORY_RANGE): entity("sensor"),
    vol.Optional(EVCC_CHARGING): entity("binary_sensor"),
    vol.Optional(EVCC_CONNECTED): entity("binary_sensor"),
    vol.Optional(EVCC_VEHICLE): entity("select", "sensor", "input_select"),
    vol.Optional(EVCC_VALUE): selector.TextSelector(),
}
CALIBRATION = {
    vol.Required(CAPACITY, default=74.8): numeric(1, 200, 0.1, "kWh"),
    vol.Required(FALLBACK, default=304): numeric(150, 500, 1, "km"),
}


class EVAnalyticsConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    VERSION = 1

    def _form(self, step, schema, errors=None, values=None):
        data = self._existing.data if self.source == "reconfigure" else {}
        return self.async_show_form(
            step_id=step,
            data_schema=self.add_suggested_values_to_schema(vol.Schema(schema), values if values is not None else data),
            errors=errors,
        )

    async def async_step_reconfigure(self, user_input=None):
        self._existing = self._get_reconfigure_entry()
        if user_input is None:
            return self._form("reconfigure", CORE)
        return await self.async_step_user(user_input)

    async def async_step_user(self, user_input=None):
        step = "reconfigure" if self.source == "reconfigure" else "user"
        if user_input is None:
            return self._form(step, CORE)
        if not user_input["name"].strip():
            return self._form(step, CORE, {"name": "required"}, user_input)
        if user_input[ODOMETER] == user_input[SOC]:
            return self._form(step, CORE, {"soc": "different_entities"}, user_input)
        if any(e.data.get(ODOMETER) == user_input[ODOMETER] and
               (self.source != "reconfigure" or e.entry_id != self._existing.entry_id)
               for e in self._async_current_entries()):
            return self._form(step, CORE, {ODOMETER: "duplicate"}, user_input)
        self._draft = {**user_input, "name": user_input["name"].strip()}
        return await self.async_step_optional()

    async def async_step_optional(self, user_input=None):
        if user_input is None:
            return self._form("optional", OPTIONAL)
        data = {k: v for k, v in user_input.items() if isinstance(v, str) and v.strip()}
        if bool(data.get(EVCC_VEHICLE)) != bool(data.get(EVCC_VALUE)):
            return self._form("optional", OPTIONAL, {"base": "evcc_vehicle_pair"}, user_input)
        if (EVCC_CONNECTED in data or EVCC_VEHICLE in data) and EVCC_CHARGING not in data:
            return self._form("optional", OPTIONAL, {EVCC_CHARGING: "required"}, user_input)
        if EVCC_CHARGING in data and EVCC_VEHICLE not in data and CHARGING not in data:
            return self._form("optional", OPTIONAL, {"base": "evcc_car_identity"}, user_input)
        self._draft.update(data)
        return await self.async_step_calibration()

    async def async_step_calibration(self, user_input=None):
        if user_input is None:
            return self._form("calibration", CALIBRATION)
        data = {**self._draft, **user_input}
        if self.source == "reconfigure":
            return self.async_update_reload_and_abort(
                self._existing, title=data["name"], data=data
            )
        return self.async_create_entry(title=data["name"], data=data)
