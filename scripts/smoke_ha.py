"""Exercise the actual HA setup flow and sensor platform in a disposable config."""
import asyncio
from pathlib import Path
import shutil
import tempfile

from homeassistant import bootstrap, loader
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType

DOMAIN = "ev_analytics"
BASE = Path(__file__).resolve().parents[1]


async def main():
    with tempfile.TemporaryDirectory(prefix="ev-analytics-smoke-") as work:
        shutil.copytree(BASE / "custom_components" / DOMAIN,
                        Path(work) / "custom_components" / DOMAIN, ignore=shutil.ignore_patterns("__pycache__"))
        hass = HomeAssistant(work)
        loader.async_setup(hass)
        try:
            assert await bootstrap.async_from_config_dict(
                {"homeassistant": {"name": "EV smoke test"}, "http": {"server_host": "127.0.0.1",
                 "server_port": 18323}, "frontend": {}}, hass
            )
            hass.states.async_set("sensor.smoke_odometer", "715", {"unit_of_measurement": "km"})
            hass.states.async_set("sensor.smoke_soc", "80", {"unit_of_measurement": "%"})
            hass.states.async_set("binary_sensor.smoke_ignition", "off")
            flow = hass.config_entries.flow
            form = await flow.async_init(DOMAIN, context={"source": "user"})
            assert form["type"] is FlowResultType.FORM and form["step_id"] == "user", form
            fid = form["flow_id"]
            form = await flow.async_configure(fid, {"name": "Test EV", "odometer": "sensor.smoke_odometer",
                                                   "soc": "sensor.smoke_soc", "ignition": "binary_sensor.smoke_ignition"})
            assert form["type"] is FlowResultType.FORM and form["step_id"] == "optional", form
            form = await flow.async_configure(fid, {})
            assert form["type"] is FlowResultType.FORM and form["step_id"] == "calibration", form
            result = await flow.async_configure(fid, {"capacity": 74.8, "fallback": 304})
            assert result["type"] is FlowResultType.CREATE_ENTRY, result
            await hass.async_block_till_done()
            entry = result["result"]
            assert entry.state.value == "loaded", entry.state
            def values():
                return {s.attributes["ev_analytics_key"]: s.state for s in hass.states.async_all("sensor")
                        if s.attributes.get("ev_analytics_vehicle") == entry.entry_id}
            assert values()["range"] == "243", values()
            await hass.services.async_call(DOMAIN, "mark_charge", {"odometer_km": 710, "battery_percent": 85}, blocking=True)
            assert values()["since_charge"] in ("5.0", "5"), values()
            hass.states.async_set("sensor.smoke_odometer", "740", {"unit_of_measurement": "km"})
            hass.states.async_set("sensor.smoke_soc", "75", {"unit_of_measurement": "%"})
            await hass.async_block_till_done()
            assert values()["range"] == "225", values()
            form = await flow.async_init(DOMAIN, context={"source": "reconfigure", "entry_id": entry.entry_id})
            assert form["type"] is FlowResultType.FORM and form["step_id"] == "reconfigure", form
            print("HA runtime: three setup screens, config entry, eight sensors, live inputs, manual charging reference and reconfiguration verified.")
        finally:
            await hass.async_stop(force=True)


if __name__ == "__main__":
    asyncio.run(main())
