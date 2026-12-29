"""Actual isolated Home Assistant config-flow and native raw-signal smoke."""
import asyncio
from pathlib import Path
import tempfile
import shutil
from homeassistant import bootstrap, loader
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import entity_registry as er

DOMAIN = "ev_analytics"
BASE = Path(__file__).resolve().parents[1]

async def main():
    with tempfile.TemporaryDirectory(prefix="ev-native-signals-") as work:
        shutil.copytree(BASE / "custom_components" / DOMAIN,
                        Path(work) / "custom_components" / DOMAIN)
        hass = HomeAssistant(work)
        loader.async_setup(hass)
        try:
            assert await bootstrap.async_from_config_dict(
                {"homeassistant":{"name":"Synthetic PHEV"},
                 "http":{"server_host":"127.0.0.1","server_port":18329},"frontend":{}},hass)
            def put(key,state,unit=None):
                hass.states.async_set(f"sensor.demo_{key}",state,
                    {"unit_of_measurement":unit} if unit else {})
            put("odo","1000","km");put("soc","20","%")
            put("ready","OFF");put("charge","NOT_READY");put("plug","DISCONNECTED");put("power","0","kW")
            flow=hass.config_entries.flow
            fid=(await flow.async_init(DOMAIN,context={"source":"user"}))["flow_id"]
            form=await flow.async_configure(fid,{"name":"Synthetic PHEV","vehicle_type":"phev","odometer":"sensor.demo_odo",
                "soc":"sensor.demo_soc","ignition":"sensor.demo_ready"})
            assert form["step_id"]=="optional",form
            form=await flow.async_configure(fid,{"charging":"sensor.demo_charge","plug":"sensor.demo_plug"})
            assert form["step_id"]=="calibration",form
            form=await flow.async_configure(fid,{})
            assert form["step_id"]=="dashboard",form
            form=await flow.async_configure(fid,{"charge_power":"sensor.demo_power"})
            assert form["type"] is FlowResultType.CREATE_ENTRY,form
            await hass.async_block_till_done()
            entry=form["result"]
            rt=entry.runtime_data
            def entity(domain,key):
                return er.async_get(hass).async_get_entity_id(domain,DOMAIN,f"{entry.entry_id}_{key}")
            async def ready(predicate):
                for _ in range(120):
                    if predicate():
                        await hass.async_block_till_done()
                        return
                    await asyncio.sleep(.025)
                raise AssertionError(rt.values)
            def binary(key):
                return hass.states.get(entity("binary_sensor","signal_"+key)).state
            assert rt.tracker.capacity_kwh is None
            profile=hass.states.get(entity("sensor","vehicle"))
            assert profile.attributes["ev_analytics_sources"]["charging"]==entity("binary_sensor","signal_charging")
            assert not profile.attributes.get("ev_analytics_evcc")
            assert binary("charging")=="off" and binary("plug")=="off" and binary("ignition")=="off"
            put("soc","30","%")
            await ready(lambda:rt.values.get("soc")==30)
            assert rt.values["charge_history"]==0  # PHEV SOC-only gain, not charging
            put("plug","CONNECTED")
            await ready(lambda:binary("plug")=="on")
            assert binary("charging")=="off"
            put("charge","CHARGING")
            await ready(lambda:binary("charging")=="on")
            put("soc","80","%")
            await ready(lambda:rt.values["charge_history"]==1)
            rec=rt.values["charges"][0]
            assert (rec["start_soc"],rec["end_soc"])==(30,80),rec
            assert all(rec[k] is None for k in ("stored_kwh","estimated_grid_kwh","estimated_cost","capacity_kwh")),rec
            put("charge","unavailable");put("power","3.2","kW")
            await ready(lambda:binary("charging")=="on")
            put("plug","DISCONNECTED")
            await ready(lambda:binary("charging")=="off" and binary("plug")=="off")
            put("power","0","kW");put("charge","NOT_READY");put("ready","RUN")
            await ready(lambda:rt.tracker.trip_start_at is not None)
            assert binary("ignition")=="on"
            assert len(rt.tracker.charge_history)==1
            assert await hass.config_entries.async_reload(entry.entry_id)
            await hass.async_block_till_done()
            rt=entry.runtime_data
            assert len(rt.tracker.charge_history)==1
            assert rt.tracker.charge_history[0]["stored_kwh"] is None
            # Reconfigure a ready signal from a helper to a raw sensor without
            # erasing the completed charging history or introducing EVCC.
            put("ready","OFF")
            hass.states.async_set("binary_sensor.demo_ready_helper","off")
            await ready(lambda:binary("ignition")=="off")
            for source in ("binary_sensor.demo_ready_helper","sensor.demo_ready"):
                new_fid=(await flow.async_init(DOMAIN,context={"source":"reconfigure","entry_id":entry.entry_id}))["flow_id"]
                step=await flow.async_configure(new_fid,{"name":"Synthetic PHEV","vehicle_type":"phev","odometer":"sensor.demo_odo",
                    "soc":"sensor.demo_soc","ignition":source})
                assert step["step_id"]=="optional",step
                step=await flow.async_configure(new_fid,{"charging":"sensor.demo_charge","plug":"sensor.demo_plug"})
                assert step["step_id"]=="calibration",step
                step=await flow.async_configure(new_fid,{})
                assert step["step_id"]=="dashboard",step
                step=await flow.async_configure(new_fid,{"charge_power":"sensor.demo_power"})
                assert step["type"] is FlowResultType.ABORT and step["reason"]=="reconfigure_successful",step
                await hass.async_block_till_done()
                rt=entry.runtime_data
                assert len(rt.tracker.charge_history)==1
                assert rt.tracker.charge_history[0]["record_id"]==rec["record_id"]
            print("Actual HA setup, raw Ford-like enums, generated binary sensors, safe PHEV charging, unknown capacity, preserved charge after reload/reconfiguration, and no EVCC mapping verified.")
        finally:
            await hass.async_stop(force=True)

if __name__=="__main__":
    asyncio.run(main())
