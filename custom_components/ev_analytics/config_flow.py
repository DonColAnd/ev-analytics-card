"""Guided setup and reconfiguration."""
from homeassistant import config_entries
from homeassistant.helpers import selector
import voluptuous as vol
from .const import (
    CAPACITY, CHARGING, DOMAIN, EVCC_CHARGING, EVCC_CONNECTED, EVCC_VALUE, EVCC_VEHICLE,
    FACTORY_RANGE, FALLBACK, IGNITION, ODOMETER, PHONE, PLUG, SOC, OUTDOOR_TEMP, RANGE_LEARNING, LOCATION,
    EVCC_GRID_TOTAL, EVCC_SESSION_COST, EVCC_SESSION_RATE, HOME_PRICE, OTHER_PRICE, DRIVING_PRICE, CHARGE_EFFICIENCY, HOME_PRICE_ENTITY, OTHER_PRICE_ENTITY, OPENING_PRICE,
)
from .const import VEHICLE_TYPE, BATTERY_EV, PLUG_IN_HYBRID, HYBRID, HYBRID_FIELDS
from .signal_states import mapping_valid
from .dashboard import DASHBOARD_FIELDS, uploaded_image_url, valid_local_image
from .polling import polling_target, interval_targets, _number_in_source_unit, _supports
from .sync_polling import valid_sync_action
from .sync_policy import (POLL_ACTIONS, POLL_LOCAL_ACTION, POLL_REMOTE_ACTION, POLL_FRESHNESS,
    POLL_REMOTE_DELAY, POLL_REMOTE_BUDGET, POLL_REMOTE_COOLDOWN, POLL_ACTION_CONFIRM)
from .polling_policy import (
    POLL_ENABLED, POLL_EXCLUSIVE, POLL_FAST, POLL_GPS, POLL_IDLE, POLL_LOCK,
    POLL_LOCK_STATE, POLL_MODE, POLL_PHONES, POLL_SSID, POLL_TAIL, POLL_TELEMETRY,
    POLL_LAYOUT, POLL_SINGLE, POLL_UNLOCKED,
)


def entity(*domains):
    return selector.EntitySelector(selector.EntitySelectorConfig(domain=list(domains)))

def entity_multiple(*domains):
    return selector.EntitySelector(selector.EntitySelectorConfig(domain=list(domains), multiple=True))


def select(*options):
    return selector.SelectSelector(selector.SelectSelectorConfig(
        options=[selector.SelectOptionDict(value=value, label=label) for value, label in options],
        mode=selector.SelectSelectorMode.DROPDOWN,
    ))


def numeric(low, high, step, unit):
    return selector.NumberSelector(selector.NumberSelectorConfig(
        min=low, max=high, step=step, mode=selector.NumberSelectorMode.BOX, unit_of_measurement=unit
    ))


CORE = {
    vol.Required("name", default="My EV"): selector.TextSelector(),
    vol.Required(ODOMETER): entity("sensor"),
    vol.Optional(SOC): entity("sensor"),
    vol.Required(VEHICLE_TYPE, default=BATTERY_EV): select((BATTERY_EV, "Battery electric (BEV)"),
        (PLUG_IN_HYBRID, "Plug-in hybrid (PHEV)"), (HYBRID, "Hybrid without a plug (HEV)")),
    vol.Required(IGNITION): entity("binary_sensor", "input_boolean", "sensor", "select", "input_select"),
    vol.Optional("ignition_active_states"): selector.TextSelector(),
    vol.Optional("ignition_inactive_states"): selector.TextSelector(),
}
OPTIONAL = {
    vol.Optional(CHARGING): entity("binary_sensor", "input_boolean", "sensor", "select", "input_select"),
    vol.Optional("charging_active_states"): selector.TextSelector(),
    vol.Optional("charging_inactive_states"): selector.TextSelector(),
    vol.Optional(PHONE): entity("binary_sensor", "input_boolean", "sensor", "select", "input_select"),
    vol.Optional("phone_active_states"): selector.TextSelector(),
    vol.Optional("phone_inactive_states"): selector.TextSelector(),
    vol.Optional(PLUG): entity("binary_sensor", "input_boolean", "sensor", "select", "input_select"),
    vol.Optional("plug_active_states"): selector.TextSelector(),
    vol.Optional("plug_inactive_states"): selector.TextSelector(),
    vol.Optional(FACTORY_RANGE): entity("sensor"),
    vol.Optional(OUTDOOR_TEMP): entity("sensor"),
    vol.Optional(LOCATION): entity("device_tracker", "sensor", "person"),
    vol.Optional(EVCC_CHARGING): entity("binary_sensor"),
    vol.Optional(EVCC_CONNECTED): entity("binary_sensor"),
    vol.Optional(EVCC_VEHICLE): entity("select", "sensor", "input_select"),
    vol.Optional(EVCC_VALUE): selector.TextSelector(),
    vol.Optional(EVCC_GRID_TOTAL): entity("sensor"),
    vol.Optional(EVCC_SESSION_COST): entity("sensor"),
    vol.Optional(EVCC_SESSION_RATE): entity("sensor"),
    vol.Required(POLL_MODE, default="off"): select(("off", "Off"), ("preview", "Preview only (no vehicle calls)"), ("control", "Control polling")),
    vol.Required(POLL_LAYOUT, default="byd"): select(("byd", "BYD: separate telemetry and GPS"), ("single", "Single polling interval"),
        (POLL_ACTIONS, "Button / Script based polling (push-first)")),
}
CALIBRATION = {
    vol.Required(CAPACITY, default=74.8): numeric(1, 200, 0.1, "kWh"),
    vol.Required(FALLBACK, default=304): numeric(150, 500, 1, "km"),
    vol.Required(RANGE_LEARNING, default=True): selector.BooleanSelector(),
    vol.Optional(HOME_PRICE): numeric(0, 10, .001, "currency/kWh"),
    vol.Optional(HOME_PRICE_ENTITY): entity("sensor","input_number","number"),
    vol.Optional(OTHER_PRICE): numeric(0, 10, .001, "currency/kWh"),
    vol.Optional(OTHER_PRICE_ENTITY): entity("sensor","input_number","number"),
    vol.Optional(OPENING_PRICE): numeric(0, 10, .001, "currency/stored kWh"),
    vol.Optional(DRIVING_PRICE): numeric(0, 10, .001, "currency/kWh"),
    vol.Required(CHARGE_EFFICIENCY, default=90): numeric(50, 100, 1, "%"),
}
POLLING = {
    vol.Optional(POLL_PHONES): entity_multiple("sensor"),
    vol.Optional(POLL_SSID): selector.TextSelector(),
    vol.Optional(POLL_LOCK): entity("binary_sensor", "lock"),
    vol.Required(POLL_LOCK_STATE, default="auto"): select(
        ("auto", "Automatic (lock entity or lock device class)"),
        ("off", "Locked when the binary sensor is off"),
        ("on", "Locked when the binary sensor is on"),
    ),
    vol.Required(POLL_FAST, default=60): numeric(60, 900, 1, "s"),
    vol.Required(POLL_IDLE, default=14400): numeric(900, 86400, 1, "s"),
    vol.Required(POLL_TAIL, default=300): numeric(0, 300, 1, "s"),
    vol.Optional(POLL_UNLOCKED): numeric(60, 86400, 1, "s"),
}



def vehicle_image():
    return selector.MediaSelector(selector.MediaSelectorConfig(accept=["image/*"], image_upload=True))

DASHBOARD = {
    vol.Optional("image_upload"): vehicle_image(),
    vol.Optional("interior_image_upload"): vehicle_image(),
    vol.Optional("image"): selector.TextSelector(),
    vol.Optional("interior_image"): selector.TextSelector(),
    **{vol.Optional(key): entity(*domains) for key, domains in DASHBOARD_FIELDS.items()},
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

    def _mode(self):
        return self._draft.get(VEHICLE_TYPE, BATTERY_EV)

    def _optional_schema(self):
        schema = dict(OPTIONAL)
        if self._mode() != BATTERY_EV:
            schema.pop(FACTORY_RANGE, None)
            schema.update({vol.Optional(k): entity("sensor") for k in HYBRID_FIELDS})
        if self._mode() == HYBRID:
            for k in (CHARGING, PLUG, "charging_active_states", "charging_inactive_states", "plug_active_states", "plug_inactive_states", EVCC_CHARGING, EVCC_CONNECTED, EVCC_VEHICLE, EVCC_VALUE,
                      EVCC_GRID_TOTAL, EVCC_SESSION_COST, EVCC_SESSION_RATE):
                schema.pop(k, None)
        return schema

    def _calibration_schema(self):
        if self._mode() == BATTERY_EV:
            return CALIBRATION
        return {vol.Optional(CAPACITY): numeric(1, 200, .1, "kWh"), **{k: v for k,v in CALIBRATION.items()
                if str(k) not in (CAPACITY, FALLBACK, RANGE_LEARNING, OPENING_PRICE, DRIVING_PRICE)}}

    def _after_optional(self):
        return self.async_step_dashboard() if self._mode() == HYBRID else self.async_step_calibration()

    async def async_step_user(self, user_input=None):
        step = "reconfigure" if self.source == "reconfigure" else "user"
        if user_input is None:
            return self._form(step, CORE)
        if not user_input["name"].strip():
            return self._form(step, CORE, {"name": "required"}, user_input)
        if not mapping_valid(user_input.get("ignition_active_states"), user_input.get("ignition_inactive_states")):
            return self._form(step, CORE, {"ignition_active_states": "invalid_signal_states"}, user_input)
        kind = user_input.get(VEHICLE_TYPE, BATTERY_EV)
        if kind == BATTERY_EV and not user_input.get(SOC):
            return self._form(step, CORE, {SOC: "required"}, user_input)
        if user_input[ODOMETER] == user_input.get(SOC):
            return self._form(step, CORE, {"soc": "different_entities"}, user_input)
        if any(e.data.get(ODOMETER) == user_input[ODOMETER] and
               (self.source != "reconfigure" or e.entry_id != self._existing.entry_id)
               for e in self._async_current_entries()):
            return self._form(step, CORE, {ODOMETER: "duplicate"}, user_input)
        self._draft = {**user_input, VEHICLE_TYPE:kind, "name": user_input["name"].strip()}
        return await self.async_step_optional()

    async def async_step_optional(self, user_input=None):
        schema = self._optional_schema()
        if user_input is None:
            return self._form("optional", schema)
        data = {k: v for k, v in user_input.items() if isinstance(v, str) and v.strip()}
        for signal in (CHARGING, PHONE, PLUG):
            a, b = f"{signal}_active_states", f"{signal}_inactive_states"
            if a in data or b in data:
                if not data.get(signal) or not mapping_valid(data.get(a), data.get(b)):
                    return self._form("optional", schema, {a: "invalid_signal_states"}, user_input)
        if self._mode() != BATTERY_EV:
            if data.get("electric_range") and data.get("electric_range")==data.get("fuel_range"):
                return self._form("optional", schema, {"fuel_range":"different_entities"}, user_input)
        for field in (EVCC_GRID_TOTAL, EVCC_SESSION_COST, EVCC_SESSION_RATE):
            if field in data and not (data.get(EVCC_VEHICLE) and data.get(EVCC_VALUE) and data.get(EVCC_CHARGING)):
                return self._form("optional", schema, {field: "meter_identity"}, user_input)
        if bool(data.get(EVCC_VEHICLE)) != bool(data.get(EVCC_VALUE)):
            return self._form("optional", schema, {"base": "evcc_vehicle_pair"}, user_input)
        if (EVCC_CONNECTED in data or EVCC_VEHICLE in data) and EVCC_CHARGING not in data:
            return self._form("optional", schema, {EVCC_CHARGING: "required"}, user_input)
        if EVCC_CHARGING in data and EVCC_VEHICLE not in data and CHARGING not in data:
            return self._form("optional", schema, {"base": "evcc_car_identity"}, user_input)
        self._draft.update(data)
        if data.get(POLL_MODE) in POLL_ENABLED:
            self._draft.setdefault(POLL_LAYOUT, "byd")
            return await self.async_step_polling()
        self._draft[POLL_MODE] = "off"
        return await self._after_optional()

    async def async_step_sync_polling(self, user_input=None):
        controlling = self._draft[POLL_MODE] == "control"
        schema = {
            vol.Optional(POLL_LOCAL_ACTION): entity("button", "script"),
            vol.Optional(POLL_REMOTE_ACTION): entity("button", "script"),
            vol.Optional(POLL_FRESHNESS): entity("sensor"),
            vol.Optional(POLL_PHONES): entity_multiple("sensor"),
            vol.Optional(POLL_SSID): selector.TextSelector(),
            vol.Required(POLL_FAST, default=60): numeric(60, 900, 1, "s"),
            vol.Required(POLL_REMOTE_DELAY, default=120): numeric(60, 300, 1, "s"),
            vol.Required(POLL_REMOTE_COOLDOWN, default=1800): numeric(900, 86400, 1, "s"),
            vol.Required(POLL_REMOTE_BUDGET, default=8): numeric(1, 24, 1, "requests/24h"),
        }
        if controlling:
            schema[vol.Required(POLL_ACTION_CONFIRM, default=False)] = selector.BooleanSelector()
        if user_input is None:
            return self._form("sync_polling", schema)
        chosen = dict(user_input)
        chosen[POLL_SSID] = chosen.get(POLL_SSID, "").strip()
        chosen[POLL_PHONES] = list(dict.fromkeys(chosen.get(POLL_PHONES, [])))
        if bool(chosen[POLL_SSID]) != bool(chosen[POLL_PHONES]):
            return self._form("sync_polling", schema, {"base": "wifi_pair"}, user_input)
        local, remote = chosen.get(POLL_LOCAL_ACTION), chosen.get(POLL_REMOTE_ACTION)
        if not (local or remote):
            return self._form("sync_polling", schema, {"base": "sync_action_required"}, user_input)
        if local and local == remote:
            return self._form("sync_polling", schema, {POLL_REMOTE_ACTION: "different_sync_actions"}, user_input)
        if remote and not chosen.get(POLL_FRESHNESS):
            return self._form("sync_polling", schema, {POLL_FRESHNESS: "sync_timestamp_required"}, user_input)
        for key in (POLL_FAST, POLL_REMOTE_DELAY, POLL_REMOTE_COOLDOWN, POLL_REMOTE_BUDGET):
            if int(chosen[key]) != chosen[key]:
                return self._form("sync_polling", schema, {key: "whole_seconds"}, user_input)
        if controlling and not chosen.pop(POLL_ACTION_CONFIRM, False):
            return self._form("sync_polling", schema, {POLL_ACTION_CONFIRM: "confirm_sync_only"}, user_input)
        merged = {**self._draft, **chosen}
        for key in (POLL_LOCAL_ACTION, POLL_REMOTE_ACTION):
            if chosen.get(key) and not valid_sync_action(self.hass, merged, key):
                return self._form("sync_polling", schema, {key: "invalid_sync_action"}, user_input)
        targets = {v for v in (local, remote) if v}
        if controlling and any(
            e.data.get(POLL_MODE) == "control"
            and targets.intersection({e.data.get(POLL_LOCAL_ACTION), e.data.get(POLL_REMOTE_ACTION)})
            and (self.source != "reconfigure" or e.entry_id != self._existing.entry_id)
            for e in self._async_current_entries()
        ):
            return self._form("sync_polling", schema, {"base": "duplicate_sync_actions"}, user_input)
        self._draft.update(chosen)
        return await self._after_optional()

    async def async_step_polling(self, user_input=None):
        if self._draft[POLL_LAYOUT] == POLL_ACTIONS:
            return await self.async_step_sync_polling(user_input)
        controlling = self._draft[POLL_MODE] == "control"
        layout = self._draft[POLL_LAYOUT]
        if layout == "byd":
            schema = {vol.Required(POLL_TELEMETRY): entity("number"), vol.Required(POLL_GPS): entity("number"), **POLLING}
        else:
            schema = {vol.Required(POLL_SINGLE): entity("number"), **POLLING}
        if controlling:
            schema[vol.Required(POLL_EXCLUSIVE, default=False)] = selector.BooleanSelector()
        if user_input is None:
            return self._form("polling", schema)
        chosen = dict(user_input)
        chosen[POLL_SSID] = chosen.get(POLL_SSID, "").strip()
        chosen[POLL_PHONES] = list(dict.fromkeys(chosen.get(POLL_PHONES, [])))
        if bool(chosen[POLL_SSID]) != bool(chosen[POLL_PHONES]):
            missing = POLL_SSID if chosen[POLL_PHONES] else POLL_PHONES
            return self._form("polling", schema, {missing: "wifi_pair"}, user_input)
        if layout == "byd" and chosen[POLL_TELEMETRY] == chosen[POLL_GPS]:
            return self._form("polling", schema, {POLL_GPS: "different_entities"}, user_input)
        if any(int(chosen[k]) != chosen[k] for k in (POLL_FAST, POLL_IDLE, POLL_TAIL, POLL_UNLOCKED) if k in chosen):
            return self._form("polling", schema, {"base": "whole_seconds"}, user_input)
        if chosen[POLL_IDLE] <= chosen[POLL_FAST]:
            return self._form("polling", schema, {POLL_IDLE: "idle_not_slower"}, user_input)
        if POLL_UNLOCKED in chosen and not chosen[POLL_FAST] <= chosen[POLL_UNLOCKED] < chosen[POLL_IDLE]:
            return self._form("polling",schema,{POLL_UNLOCKED:"unlocked_interval"},user_input)
        if controlling and not chosen.pop(POLL_EXCLUSIVE, False):
            return self._form("polling", schema, {POLL_EXCLUSIVE: "disable_old_polling"}, user_input)
        merged = {**self._draft, **chosen}
        targets = set(interval_targets(merged))
        if controlling and any(
            e.data.get(POLL_MODE) == "control" and targets.intersection(interval_targets(e.data)) and (self.source != "reconfigure" or e.entry_id != self._existing.entry_id)
            for e in self._async_current_entries()
        ):
            return self._form("polling", schema, {"base": "duplicate_polling_controls"}, user_input)
        if not polling_target(self.hass, merged):
            return self._form("polling", schema, {"base": "invalid_byd_device" if layout == "byd" else "invalid_single_device"}, user_input)
        for field in ((POLL_TELEMETRY,POLL_GPS) if layout == "byd" else (POLL_SINGLE,)):
            state = self.hass.states.get(chosen[field])
            if state is not None and state.state not in ("unknown", "unavailable"):
                keys=[POLL_FAST,POLL_IDLE]
                if chosen.get(POLL_LOCK) and POLL_UNLOCKED in chosen and field!=POLL_GPS:
                    keys.append(POLL_UNLOCKED)
                for key in keys:
                    value = _number_in_source_unit(state, chosen[key])
                    if value is None or not _supports(state, value):
                        return self._form("polling", schema, {key: "unsupported_interval"}, user_input)
        self._draft.update(chosen)
        return await self._after_optional()


    async def async_step_calibration(self, user_input=None):
        if user_input is None:
            return self._form("calibration", self._calibration_schema())
        self._draft.update(user_input)
        return await self.async_step_dashboard()

    async def async_step_dashboard(self, user_input=None):
        schema = {k:v for k,v in DASHBOARD.items() if not (self._mode() == HYBRID and
                  (str(k).startswith("evcc_") or str(k).startswith("charge_")))}
        if user_input is None:
            return self._form("dashboard", schema)
        data = {}
        for key in ("image_upload", "interior_image_upload"):
            value = user_input.get(key)
            if value and not uploaded_image_url(value):
                return self._form("dashboard", schema, {key: "invalid_uploaded_image"}, user_input)
            if value:
                # The media selector expects a mapping on reconfigure. Keep the
                # native ID and type, never persist frontend metadata.
                data[key] = {"media_content_id": value["media_content_id"],
                             "media_content_type": value.get("media_content_type", "image/jpeg")}
        for key in ("image", "interior_image"):
            value = user_input.get(key, "").strip()
            if value and not valid_local_image(value):
                return self._form("dashboard", schema, {key: "invalid_local_image"}, user_input)
            if value:
                data[key] = value
        for key in DASHBOARD_FIELDS:
            if key.startswith("evcc_") and user_input.get(key) and not (self._draft.get(EVCC_VEHICLE) and self._draft.get(EVCC_VALUE)):
                return self._form("dashboard", schema, {key:"meter_identity"}, user_input)
        data.update({key: value for key in DASHBOARD_FIELDS
                     if isinstance(value := user_input.get(key), str) and value})
        data = {**self._draft, **data}
        if self.source == "reconfigure":
            return self.async_update_reload_and_abort(
                self._existing, title=data["name"], data=data
            )
        return self.async_create_entry(title=data["name"], data=data)
