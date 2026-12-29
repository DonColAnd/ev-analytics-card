"""Actual Home Assistant entity/flow smoke test using only synthetic inputs."""
import asyncio
from pathlib import Path
import shutil
import tempfile
from homeassistant import bootstrap, loader
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import entity_registry as er

DOMAIN = "ev_analytics"
BASE = Path(__file__).resolve().parents[1]


async def main():
    with tempfile.TemporaryDirectory(prefix="ev-metrics-smoke-") as work:
        shutil.copytree(BASE / "custom_components" / DOMAIN,
                        Path(work) / "custom_components" / DOMAIN)
        hass = HomeAssistant(work)
        loader.async_setup(hass)
        try:
            assert await bootstrap.async_from_config_dict(
                {"homeassistant": {"name": "Synthetic EV metrics"}, "http": {
                    "server_host": "127.0.0.1", "server_port": 18327}, "frontend": {}}, hass)
            hass.states.async_set("sensor.smoke_odo", "1000", {"unit_of_measurement": "km"})
            hass.states.async_set("sensor.smoke_soc", "80", {"unit_of_measurement": "%"})
            hass.states.async_set("binary_sensor.smoke_ready", "off")
            flow = hass.config_entries.flow
            form = await flow.async_init(DOMAIN, context={"source": "user"})
            fid = form["flow_id"]
            form = await flow.async_configure(fid, {"name":"Synthetic EV","odometer":"sensor.smoke_odo",
                "soc":"sensor.smoke_soc","ignition":"binary_sensor.smoke_ready"})
            assert form["step_id"] == "optional"
            form = await flow.async_configure(fid, {})
            assert form["step_id"] == "calibration"
            form = await flow.async_configure(fid, {"capacity":100,"fallback":304,"opening_price":.3})
            assert form["step_id"] == "dashboard"
            form = await flow.async_configure(fid, {})
            assert form["type"] is FlowResultType.CREATE_ENTRY, form
            await hass.async_block_till_done()
            entry = form["result"]
            rt = entry.runtime_data
            def entity(key):
                return er.async_get(hass).async_get_entity_id("sensor",DOMAIN,f"{entry.entry_id}_{key}")
            keys = ("display_trip_distance","display_trip_duration","display_trip_consumption","display_trip_cost_rate")
            assert all(entity(k) for k in keys)
            assert all(hass.states.get(entity(k)).state=="unavailable" for k in keys)
            async def ready(predicate):
                for _ in range(120):
                    if predicate():
                        await hass.async_block_till_done()
                        return
                    await asyncio.sleep(.025)
                raise AssertionError(rt.values)
            hass.states.async_set("binary_sensor.smoke_ready","on")
            await ready(lambda: rt.tracker.trip_start_at is not None)
            hass.states.async_set("sensor.smoke_odo","1020",{"unit_of_measurement":"km"})
            hass.states.async_set("sensor.smoke_soc","76",{"unit_of_measurement":"%"})
            await ready(lambda: rt.values.get("display_trip_distance")==20 and rt.values.get("display_trip_consumption")==20)
            def value(k):
                return float(hass.states.get(entity(k)).state)
            assert value("display_trip_distance")==20
            assert value("display_trip_consumption")==20
            assert value("display_trip_cost_rate")==6
            assert hass.states.get(entity("display_trip_cost_rate")).attributes["unit_of_measurement"].endswith("/100 km")
            assert hass.states.get(entity("display_trip_distance")).attributes["trip_phase"]=="active"
            hass.states.async_set("binary_sensor.smoke_ready","off")
            await ready(lambda: rt.tracker.off_since is not None)
            rt.tracker.off_since-=310
            rt.refresh()
            await ready(lambda: rt.values["display_trip"]["phase"]=="complete")
            assert value("display_trip_distance")==20 and value("trip_distance")==20
            assert value("display_trip_cost_rate")==6 and value("ledger_last_trip_cost_per_100km")==6
            assert hass.states.get(entity("display_trip_distance")).attributes["trip_phase"]=="complete"
            # Commit the measured trip to the learner log, then reproduce a
            # corrupted zero-distance snapshot saved by the old release.
            rt.learner.pending["until"] = 0
            rt.refresh()
            await hass.async_block_till_done()
            assert len(rt.learner.trips)==1
            trip_id=rt.tracker.last_trip_id
            rt.tracker.last_trip_km=0
            rt.tracker.last_trip_seconds=240
            rt.tracker.last_trip_kwh=rt.tracker.last_trip_soc_drop=rt.tracker.last_trip_cost=None
            rt.tracker.last_trip_id=trip_id+1
            assert await hass.config_entries.async_reload(entry.entry_id)
            await hass.async_block_till_done()
            rt=entry.runtime_data
            assert rt.tracker.last_trip_id==trip_id
            assert value("display_trip_distance")==20 and value("trip_distance")==20
            assert value("display_trip_consumption")==20
            assert value("display_trip_cost_rate")==6
            assert len(rt.learner.trips)==1
            # A restored/transient ready signal without distance must not
            # replace the repaired last trip or duplicate the ledger.
            hass.states.async_set("binary_sensor.smoke_ready","on")
            await ready(lambda: rt.tracker.trip_start_at is not None)
            hass.states.async_set("binary_sensor.smoke_ready","off")
            await ready(lambda: rt.tracker.off_since is not None)
            rt.tracker.off_since-=610
            rt.refresh()
            await ready(lambda: rt.tracker.trip_start_at is None)
            assert value("display_trip_distance")==20 and value("trip_distance")==20
            assert value("display_trip_cost_rate")==6
            assert rt.tracker.last_trip_id==trip_id and len(rt.learner.trips)==1
            assert rt.learner.pending is None
            assert len([e for e in rt.tracker.ledger["events"] if e["kind"]=="trip"])==1
            print("Actual HA config-entry reload restored legacy zero snapshot and rejected stationary phantom trip; entity states, trip history and ledger unchanged.")
        finally:
            await hass.async_stop(force=True)


if __name__ == "__main__":
    asyncio.run(main())
