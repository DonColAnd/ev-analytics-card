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
            assert result["step_id"]=="dashboard",result
            assert "image_upload" in [str(k) for k in result["data_schema"].schema]
            result = await flow.async_configure(fid,{})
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
            print("HA runtime: four setup screens, config entry, sensor states, live inputs, manual charging reference and reconfiguration verified.")

            # Register synthetic sources under one device. Never connect to a real car.
            from homeassistant.helpers import device_registry as dr, entity_registry as er
            device = dr.async_get(hass).async_get_or_create(
                config_entry_id=entry.entry_id, identifiers={("byd_vehicle", "smoke-test")}
            )
            registry = er.async_get(hass)
            def source(domain, name, state, attrs=None):
                registered = registry.async_get_or_create(
                    domain,"byd_vehicle",name,suggested_object_id=name,device_id=device.id,
                    config_entry=entry,
                )
                hass.states.async_set(registered.entity_id,state,attrs or {})
                return registered.entity_id
            ignition = source("binary_sensor","test_byd_ignition","off")
            lock = source("binary_sensor","test_byd_lock","on",{"device_class":"lock"})
            number_attrs = {"min":60,"max":14400,"step":1,"unit_of_measurement":"s"}
            telemetry = source("number","test_byd_telemetry","14400",number_attrs)
            gps = source("number","test_byd_gps","14400",number_attrs)
            hass.states.async_set("sensor.smoke_phone_ssid","Home")
            calls = []
            async def write_interval(call):
                settings = call.data
                eid = settings["entity_id"]
                calls.append((eid, settings["value"]))
                hass.states.async_set(eid,str(settings["value"]),number_attrs)
            async def refresh_byd(call):
                assert call.data["device_id"] == device.id
                calls.append(call.service)
            hass.services.async_register("number","set_value",write_interval)
            hass.services.async_register("byd_vehicle","fetch_realtime",refresh_byd)
            hass.services.async_register("byd_vehicle","fetch_gps",refresh_byd)
            cfg = {"poll_phones":["sensor.smoke_phone_ssid"],"poll_ssid":"TEST-CAR",
                   "poll_telemetry":telemetry,"poll_gps":gps,"poll_lock":lock}
            async def set_mode(mode):
                result = await flow.async_init(DOMAIN, context={"source":"reconfigure","entry_id":entry.entry_id})
                fid = result["flow_id"]
                result=await flow.async_configure(fid,{"name":"Test EV","odometer":"sensor.smoke_odometer",
                                                        "soc":"sensor.smoke_soc","ignition":ignition})
                result=await flow.async_configure(fid,{"poll_mode":mode})
                assert result["step_id"]=="polling",result
                result=await flow.async_configure(fid,cfg)
                if mode=="control":
                    assert result["step_id"]=="polling" and result["errors"]["poll_exclusive"]=="disable_old_polling",result
                    result=await flow.async_configure(fid,{**cfg,"poll_exclusive":True})
                assert result["step_id"]=="calibration",result
                result=await flow.async_configure(fid,{"capacity":74.8,"fallback":304})
                assert result["step_id"]=="dashboard",result
                result=await flow.async_configure(fid,{})
                assert result["type"] is FlowResultType.ABORT and result["reason"]=="reconfigure_successful",result
                await hass.async_block_till_done()
            async def ready(predicate):
                for _ in range(100):
                    if predicate():
                        return
                    await asyncio.sleep(.02)
                raise AssertionError((values(),calls))
            await set_mode("preview")
            hass.states.async_set("sensor.smoke_phone_ssid","TEST-CAR")
            await ready(lambda: values().get("polling_profile")=="preview_active")
            assert not calls, calls
            hass.states.async_set("sensor.smoke_phone_ssid","Home")
            await ready(lambda: values().get("polling_profile")=="preview_parking_grace")
            from time import monotonic
            current=hass.config_entries.async_get_entry(entry.entry_id).runtime_data
            current.poller.policy.tail_until=monotonic()-1
            current.poller.reconcile()
            await ready(lambda: values().get("polling_profile")=="preview_awaiting_lock")
            assert current.poller.diagnostics()["poll_target_telemetry"]==300
            assert current.poller.diagnostics()["poll_target_gps"]==14400
            hass.states.async_set(lock,"off",{"device_class":"lock"})
            await ready(lambda: values().get("polling_profile")=="preview_idle")
            assert not calls, calls
            await set_mode("control")
            hass.states.async_set("sensor.smoke_phone_ssid","TEST-CAR")
            await ready(lambda: calls == [(telemetry,60),(gps,60),"fetch_realtime","fetch_gps"])
            hass.states.async_set("sensor.smoke_phone_ssid","Home")
            await ready(lambda: values().get("polling_profile")=="control_idle"
                        and (telemetry,14400) in calls and (gps,14400) in calls)
            print("HA runtime: read-only preview, control confirmation, real wizard, synthetic BYD interval writes and refresh calls verified.")

            # Reconfigure with one number in minutes and custom intervals.
            # No Wi-Fi mapping or BYD-only refresh action is needed in this mode.
            generic_attrs={"min":1,"max":480,"step":1,"unit_of_measurement":"min"}
            one=source("number","test_single_interval","240",generic_attrs)
            async def write_generic(call):
                settings=call.data
                eid=settings["entity_id"]
                calls.append((eid,settings["value"]))
                attrs=generic_attrs if eid==one else number_attrs
                hass.states.async_set(eid,str(settings["value"]),attrs)
            hass.services.async_register("number","set_value",write_generic)
            result=await flow.async_init(DOMAIN,context={"source":"reconfigure","entry_id":entry.entry_id})
            fid=result["flow_id"]
            await flow.async_configure(fid,{"name":"Test EV","odometer":"sensor.smoke_odometer",
                                           "soc":"sensor.smoke_soc","ignition":ignition})
            result=await flow.async_configure(fid,{"poll_mode":"control","poll_layout":"single"})
            assert result["step_id"]=="polling",result
            assert "poll_single" in {str(k) for k in result["data_schema"].schema},result
            result=await flow.async_configure(fid,{"poll_single":one,"poll_fast":90,"poll_idle":7200,
                                                  "poll_tail":120,"poll_exclusive":True})
            assert result["errors"]["poll_fast"]=="unsupported_interval",result
            result=await flow.async_configure(fid,{"poll_single":one,"poll_fast":120,"poll_idle":7200,
                                                  "poll_tail":120,"poll_exclusive":True})
            assert result["step_id"]=="calibration",result
            result=await flow.async_configure(fid,{"capacity":74.8,"fallback":304})
            assert result["step_id"]=="dashboard",result
            result=await flow.async_configure(fid,{})
            assert result["reason"]=="reconfigure_successful",result
            await ready(lambda: (one,120) in calls and values().get("polling_profile")=="control_idle")
            calls.clear()
            hass.states.async_set(ignition,"on")
            await ready(lambda: calls==[(one,2)] and values().get("polling_profile")=="control_active")
            hass.states.async_set(ignition,"off")
            await ready(lambda: values().get("polling_profile")=="control_parking_grace")
            assert calls==[(one,2)],calls
            current=hass.config_entries.async_get_entry(entry.entry_id).runtime_data
            current.poller.policy.tail_until=monotonic()-1
            current.poller.reconcile()
            await ready(lambda: calls==[(one,2),(one,120)] and values().get("polling_profile")=="control_idle")
            assert not any(isinstance(c,str) for c in calls)
            print("HA runtime: single interval, minute conversion, custom values, rejected unsupported step and no BYD calls verified.")

            # A local external temperature sensor feeds the range estimator in the actual HA runtime.
            hass.states.async_set("sensor.smoke_outdoor","23",{"unit_of_measurement":"°F"})
            fid=(await flow.async_init(DOMAIN,context={"source":"reconfigure","entry_id":entry.entry_id}))["flow_id"]
            await flow.async_configure(fid,{"name":"Test EV","odometer":"sensor.smoke_odometer",
                                           "soc":"sensor.smoke_soc","ignition":ignition})
            hass.states.async_set("device_tracker.smoke_location","not_home",{"latitude":45,"longitude":10})
            result=await flow.async_configure(fid,{"poll_mode":"off","outdoor_temp":"sensor.smoke_outdoor","location":"device_tracker.smoke_location"})
            assert result["step_id"]=="calibration", result
            result=await flow.async_configure(fid,{"capacity":74.8,"fallback":304,"range_learning":True})
            assert result["step_id"]=="dashboard",result
            # Exercise HA's real native image storage using a generated test PNG.
            from io import BytesIO
            from aiohttp.web_request import FileField
            from multidict import CIMultiDict, CIMultiDictProxy
            from PIL import Image
            picture = BytesIO()
            Image.new("RGB", (16, 16), (20, 50, 80)).save(picture, format="PNG")
            picture.seek(0)
            upload = await hass.data["image_upload"].async_create_item({"file":FileField(
                "file","synthetic.png",picture,"image/png",CIMultiDictProxy(CIMultiDict()))})
            image_id = upload["id"]
            assert (hass.data["image_upload"].image_dir / image_id / "original").is_file()
            result=await flow.async_configure(fid,{"image_upload":{"media_content_id":"media-source://image_upload/"+image_id,"media_content_type":"image/png"},
                "interior_image":"/local/synthetic-top.png","climate_control":"climate.synthetic","front_left_vent":"switch.synthetic_vent","lock_control":"lock.synthetic","windows_open_all":"button.synthetic_window_open","windows_close_all":"button.synthetic_window_close","windows_control":"cover.synthetic_windows"})
            assert result["reason"]=="reconfigure_successful",result
            await hass.async_block_till_done()
            runtime=hass.config_entries.async_get_entry(entry.entry_id).runtime_data
            assert runtime.values["outside_temperature_c"]==-5,runtime.values
            runtime.learner.samples=[{"km":30,"soc":12,"temp":-5},{"km":30,"soc":8,"temp":20}]*3
            runtime.refresh()
            cold=runtime.values["range"]
            assert runtime.values["range_basis"]=="learned_temperature",runtime.values
            assert abs(runtime.values["expected_consumption"]-100*74.8/runtime.values["full_range"])<.01
            hass.states.async_set("sensor.smoke_outdoor","20",{"unit_of_measurement":"°C"})
            await ready(lambda: runtime.values["range"] > cold)
            hass.states.async_set("sensor.smoke_outdoor","unavailable",{"unit_of_measurement":"°C"})
            await ready(lambda: runtime.values["range_basis"]=="learned")
            print("HA runtime: external Fahrenheit/Celsius sensor, temperature adaptation, and missing-temperature fallback verified.")

            # Simulate one completed trip and a late odometer report on the isolated HA instance.
            hass.states.async_set("sensor.smoke_outdoor","4",{"unit_of_measurement":"°C"})
            hass.states.async_set(ignition,"on")
            await ready(lambda: runtime.tracker.trip_start_at is not None)
            hass.states.async_set("sensor.smoke_odometer","764",{"unit_of_measurement":"km"})
            hass.states.async_set("sensor.smoke_soc","68",{"unit_of_measurement":"%"})
            hass.states.async_set(ignition,"off")
            await ready(lambda: runtime.tracker.off_since is not None)
            runtime.tracker.off_since -= 310
            runtime.refresh()
            assert runtime.learner.pending is not None
            hass.states.async_set("sensor.smoke_odometer","767",{"unit_of_measurement":"km"})
            await ready(lambda: runtime.learner.pending["km"]==27)
            runtime.learner.pending["until"] = 0
            runtime.refresh()
            def reports():
                return {s.attributes["ev_analytics_key"]: s for s in hass.states.async_all("sensor")
                        if s.attributes.get("ev_analytics_vehicle")==entry.entry_id}
            await ready(lambda: reports()["trip_history"].state=="1")
            assert reports()["soc"].attributes["ev_analytics_name"] == entry.title
            assert reports()["soc"].attributes["ev_analytics_sources"]["ignition"] == ignition
            assert reports()["soc"].attributes["ev_analytics_sources"]["location"] == "device_tracker.smoke_location"
            assert reports()["soc"].attributes["ev_analytics_sources"]["climate_control"] == "climate.synthetic"
            assert reports()["soc"].attributes["ev_analytics_sources"]["front_left_vent"] == "switch.synthetic_vent"
            assert reports()["soc"].attributes["ev_analytics_sources"]["lock_control"] == "lock.synthetic"
            assert reports()["soc"].attributes["ev_analytics_sources"]["windows_open_all"] == "button.synthetic_window_open"
            assert reports()["soc"].attributes["ev_analytics_sources"]["windows_close_all"] == "button.synthetic_window_close"
            assert reports()["soc"].attributes["ev_analytics_sources"]["windows_control"] == "cover.synthetic_windows"
            assert reports()["soc"].attributes["ev_analytics_images"] == {"image":f"/api/image/serve/{image_id}/original","interior_image":"/local/synthetic-top.png"}
            assert "latitude" not in reports()["soc"].attributes and "longitude" not in reports()["soc"].attributes
            trip=reports()["trip_history"].attributes["trips"][0]
            assert {"end","km","min","kwh","temp_c"} <= set(trip) and trip["km"]==27 and trip["temp_c"]==4,trip
            assert trip["kwh"]>0 and trip["start_soc"]>trip["end_soc"],trip
            assert reports()["range"].attributes["soc_updated"] and reports()["range"].attributes["odometer_updated"]
            await hass.config_entries.async_reload(entry.entry_id)
            await hass.async_block_till_done()
            assert reports()["trip_history"].attributes["trips"][0]["km"]==27
            print("HA runtime: trip log, delayed odometer correction, local persistence across reload, range input timestamps, GPS reference and real native image storage verified.")


            # End-to-end Trip Intelligence: isolated sensor events, exact EVCC
            # identity, tariffs, energy units, and persistence through reload.
            hass.states.async_set("binary_sensor.smoke_evcc_charging","off")
            hass.states.async_set("binary_sensor.smoke_evcc_connected","off")
            hass.states.async_set("sensor.smoke_evcc_vehicle","this-car")
            hass.states.async_set("sensor.smoke_evcc_total","100000",{"unit_of_measurement":"Wh","state_class":"total_increasing"})
            hass.states.async_set("sensor.smoke_evcc_cost","9",{"unit_of_measurement":hass.config.currency})
            hass.states.async_set("sensor.smoke_evcc_rate",".8",{"unit_of_measurement":hass.config.currency+"/kWh"})
            fid=(await flow.async_init(DOMAIN,context={"source":"reconfigure","entry_id":entry.entry_id}))["flow_id"]
            await flow.async_configure(fid,{"name":"Test EV","odometer":"sensor.smoke_odometer",
                                           "soc":"sensor.smoke_soc","ignition":ignition})
            res=await flow.async_configure(fid,{"poll_mode":"off","outdoor_temp":"sensor.smoke_outdoor",
                "evcc_charging":"binary_sensor.smoke_evcc_charging","evcc_connected":"binary_sensor.smoke_evcc_connected",
                "evcc_vehicle":"sensor.smoke_evcc_vehicle","evcc_vehicle_value":"this-car","evcc_grid_total":"sensor.smoke_evcc_total",
                "evcc_session_cost":"sensor.smoke_evcc_cost","evcc_session_rate":"sensor.smoke_evcc_rate"})
            assert res["step_id"]=="calibration",res
            res=await flow.async_configure(fid,{"capacity":74.8,"fallback":304,"range_learning":True,
                                               "home_price":.3,"other_price":.55,"driving_price":.3,"charge_efficiency":90})
            assert res["step_id"]=="dashboard",res
            res=await flow.async_configure(fid,{"evcc_power":"sensor.smoke_evcc_power","evcc_pv_share":"sensor.smoke_evcc_solar","evcc_session_energy":"sensor.smoke_evcc_energy"})
            assert res["reason"]=="reconfigure_successful",res
            await hass.async_block_till_done()
            evcc=reports()["soc"].attributes["ev_analytics_evcc"]
            assert evcc["value"]=="this-car" and evcc["vehicle"]=="sensor.smoke_evcc_vehicle" and evcc["power"]=="sensor.smoke_evcc_power" and evcc["pv"]=="sensor.smoke_evcc_solar"
            assert evcc["cost"]=="sensor.smoke_evcc_cost"
            runtime=hass.config_entries.async_get_entry(entry.entry_id).runtime_data
            hass.states.async_set("sensor.smoke_soc","78",{"unit_of_measurement":"%"})
            await ready(lambda: runtime.values["charge_reference_source"]=="soc_inferred")
            assert runtime.values["last_charge_stored"]==7.48,runtime.values
            assert runtime.values["since_charge"]==0 and runtime.values["charge_history"]==1
            charge_id=runtime.values["charges"][0]["record_id"]
            await hass.services.async_call(DOMAIN,"set_record_price",{"entry_id":entry.entry_id,
                "record_type":"charge","record_id":charge_id,"price_per_kwh":.59},blocking=True)
            assert runtime.values["last_charge_cost"]==4.9 and runtime.values["charges"][0]["price_source"]=="manual"
            hass.states.async_set(ignition,"on")
            await ready(lambda: runtime.tracker.trip_start_at is not None)
            hass.states.async_set("sensor.smoke_odometer","787",{"unit_of_measurement":"km"})
            hass.states.async_set("sensor.smoke_soc","73",{"unit_of_measurement":"%"})
            hass.states.async_set(ignition,"off")
            await ready(lambda: runtime.tracker.off_since is not None)
            runtime.tracker.off_since-=310
            runtime.refresh()
            assert runtime.values["trip_consumption"]==18.7 and runtime.values["trip_cost"]==1.25,runtime.values
            runtime.learner.pending["until"]=0
            runtime.refresh()
            trip_id=runtime.values["trips"][-1]["record_id"]
            await hass.services.async_call(DOMAIN,"set_record_price",{"entry_id":entry.entry_id,
                "record_type":"trip","record_id":trip_id,"price_per_kwh":.59},blocking=True)
            assert runtime.values["trip_cost"]==2.45 and runtime.values["trips"][-1]["price_source"]=="manual"
            hass.states.async_set("binary_sensor.smoke_evcc_connected","on")
            hass.states.async_set("binary_sensor.smoke_evcc_charging","on")
            await ready(lambda: runtime.tracker.charge_session is not None)
            hass.states.async_set("sensor.smoke_evcc_cost","2.20",{"unit_of_measurement":hass.config.currency})
            hass.states.async_set("sensor.smoke_evcc_solar","35",{"unit_of_measurement":"%"})
            hass.states.async_set("sensor.smoke_evcc_rate",".19",{"unit_of_measurement":hass.config.currency+"/kWh"})
            hass.states.async_set("sensor.smoke_evcc_total","112000",{"unit_of_measurement":"Wh","state_class":"total_increasing"})
            hass.states.async_set("sensor.smoke_soc","83",{"unit_of_measurement":"%"})
            await ready(lambda: runtime.values["last_charge_grid"]==12 and runtime.values["charges"][-1]["evcc_pv_share"]==35)
            assert runtime.values["charges"][-1]["analytics_cost"]==2.2,runtime.values["charges"][-1]
            assert runtime.values["charge_reference_source"]=="evcc" and runtime.values["last_charge_stored"]==7.48
            assert runtime.values["last_charge_observed_cost"]==3.6 and runtime.values["last_charge_cost"]==2.49
            assert runtime.values["last_charge_evcc_reported_cost"]==2.2 and runtime.values["last_charge_evcc_reported_rate"]==.19
            hass.states.async_set("binary_sensor.smoke_evcc_charging","off")
            hass.states.async_set("binary_sensor.smoke_evcc_connected","off")
            hass.states.async_set("sensor.smoke_evcc_vehicle","different-car")
            hass.states.async_set("sensor.smoke_evcc_total","130000",{"unit_of_measurement":"Wh","state_class":"total_increasing"})
            await hass.async_block_till_done()
            assert runtime.values["last_charge_grid"]==12
            await hass.config_entries.async_reload(entry.entry_id)
            await hass.async_block_till_done()
            runtime=hass.config_entries.async_get_entry(entry.entry_id).runtime_data
            assert runtime.values["charge_history"]==2 and runtime.values["last_charge_grid"]==12
            assert runtime.values["last_charge_evcc_reported_cost"]==2.2
            assert runtime.values["charges"][0]["price_source"]=="manual" and runtime.values["trips"][-1]["price_source"]=="manual"
            assert not any("latitude" in c or "longitude" in c for c in runtime.values["charges"])
            print("HA runtime: non-EVCC SOC charging, matched EVCC metering and tariff estimates, trip consumption/cost, EVCC reported costs, retrospective price actions and history persistence verified.")

            # Independent cost-ledger vehicle: new tariff applies to only future
            # observed increments, followed by an allocated-cost trip.
            hass.states.async_set("sensor.ledger_odo","1000",{"unit_of_measurement":"km"})
            hass.states.async_set("sensor.ledger_soc","40",{"unit_of_measurement":"%"})
            hass.states.async_set("binary_sensor.ledger_ready","off")
            hass.states.async_set("binary_sensor.ledger_charging","off")
            hass.states.async_set("input_number.ledger_price","0.5",{"unit_of_measurement":hass.config.currency+"/kWh"})
            fid=(await flow.async_init(DOMAIN,context={"source":"user"}))["flow_id"]
            await flow.async_configure(fid,{"name":"Ledger test EV","odometer":"sensor.ledger_odo","soc":"sensor.ledger_soc","ignition":"binary_sensor.ledger_ready"})
            res=await flow.async_configure(fid,{"charging":"binary_sensor.ledger_charging"})
            assert res["step_id"]=="calibration"
            res=await flow.async_configure(fid,{"capacity":100,"fallback":304,"opening_price":.5,"other_price_entity":"input_number.ledger_price","charge_efficiency":100})
            assert res["step_id"]=="dashboard"
            res=await flow.async_configure(fid,{})
            ledger_entry=res["result"]
            await hass.async_block_till_done()
            lr=ledger_entry.runtime_data
            assert lr.values["ledger_price_per_kwh"]==.5,lr.values
            hass.states.async_set("binary_sensor.ledger_charging","on")
            await ready(lambda:lr.tracker.charge_session is not None)
            hass.states.async_set("sensor.ledger_soc","60",{"unit_of_measurement":"%"})
            await ready(lambda:lr.tracker.charge_session["end_soc"]==60)
            hass.states.async_set("input_number.ledger_price","0.3",{"unit_of_measurement":hass.config.currency+"/kWh"})
            await ready(lambda:lr.tracker.charge_session["tariff_rate"]==.3)
            hass.states.async_set("sensor.ledger_soc","100",{"unit_of_measurement":"%"})
            await ready(lambda:lr.values["ledger_price_per_kwh"]==.42)
            hass.states.async_set("binary_sensor.ledger_charging","off")
            hass.states.async_set("binary_sensor.ledger_ready","on")
            await ready(lambda:lr.tracker.trip_start_at is not None)
            hass.states.async_set("sensor.ledger_odo","1100",{"unit_of_measurement":"km"})
            hass.states.async_set("sensor.ledger_soc","80",{"unit_of_measurement":"%"})
            hass.states.async_set("binary_sensor.ledger_ready","off")
            await ready(lambda:lr.tracker.off_since is not None)
            lr.tracker.off_since-=310
            lr.refresh()
            assert lr.values["ledger_last_trip_cost"]==8.4,lr.values
            assert lr.values["ledger_last_trip_cost_per_100km"]==8.4
            lr.learner.pending["until"]=0
            lr.refresh()
            assert lr.values["trips"][-1]["allocated_cost"]==8.4
            await hass.config_entries.async_reload(ledger_entry.entry_id)
            await hass.async_block_till_done()
            lr=hass.config_entries.async_get_entry(ledger_entry.entry_id).runtime_data
            assert lr.values["ledger_last_trip_cost"]==8.4
            print("HA runtime: weighted ledger, live tariff selector and state events, trip values and persistence verified.")

            # Use two distinct explicitly reported hybrid ranges, never a sum.
            hass.states.async_set("sensor.smoke_hybrid_electric","0",{"unit_of_measurement":"km"})
            hass.states.async_set("sensor.smoke_hybrid_fuel","250",{"unit_of_measurement":"mi"})
            hass.states.async_set("sensor.smoke_hybrid_level","51",{"unit_of_measurement":"%"})
            hass.states.async_set("sensor.smoke_hybrid_consumption","5.8",{"unit_of_measurement":"L/100 km"})
            for mode in ("hev","phev"):
                odometer,ready_eid=f"sensor.smoke_odo_{mode}",f"binary_sensor.smoke_ready_{mode}"
                hass.states.async_set(odometer,"1000",{"unit_of_measurement":"km"})
                hass.states.async_set(ready_eid,"off")
                fid=(await flow.async_init(DOMAIN,context={"source":"user"}))["flow_id"]
                step=await flow.async_configure(fid,{"name":mode,"vehicle_type":mode,"odometer":odometer,"ignition":ready_eid})
                assert step["step_id"]=="optional",step
                keys={str(k) for k in step["data_schema"].schema}
                assert ("charging" in keys)==(mode=="phev"),keys
                if mode=="phev":
                    invalid=await flow.async_configure(fid,{"electric_range":"sensor.smoke_hybrid_fuel","fuel_range":"sensor.smoke_hybrid_fuel"})
                    assert invalid["errors"]=={"fuel_range":"different_entities"},invalid
                step=await flow.async_configure(fid,{"electric_range":"sensor.smoke_hybrid_electric","fuel_range":"sensor.smoke_hybrid_fuel",
                    "fuel_level":"sensor.smoke_hybrid_level","fuel_consumption":"sensor.smoke_hybrid_consumption"})
                if mode=="phev":
                    assert step["step_id"]=="calibration",step
                    step=await flow.async_configure(fid,{})
                assert step["step_id"]=="dashboard",step
                result=await flow.async_configure(fid,{})
                assert result["type"] is FlowResultType.CREATE_ENTRY,result
                await hass.async_block_till_done()
                ent=result["result"];rr=ent.runtime_data
                exposed={st.attributes["ev_analytics_key"]:st for st in hass.states.async_all("sensor")
                         if st.attributes.get("ev_analytics_vehicle")==ent.entry_id}
                assert exposed["vehicle"].attributes["ev_analytics_vehicle_type"]==mode,exposed
                assert float(exposed["electric_range"].state)==0 and float(exposed["fuel_range"].state)==402.34,exposed
                assert "range" not in exposed and "ledger_total_cost" not in exposed
                assert ("charge_history" in exposed)==(mode=="phev")
                hass.states.async_set(ready_eid,"on")
                await ready(lambda:rr.tracker.trip_start_at is not None)
                hass.states.async_set(odometer,"1018",{"unit_of_measurement":"km"})
                hass.states.async_set(ready_eid,"off")
                await ready(lambda:rr.tracker.off_since is not None)
                rr.tracker.off_since-=310
                rr.refresh()
                rr.learner.pending["until"]=0
                rr.refresh()
                assert rr.values["trips"][-1]["km"]==18 and rr.values["trips"][-1]["kwh"] is None
            print("HA runtime: HEV and PHEV setup without SOC, separate normalized ranges, optional fuel telemetry and mixed-trip handling verified.")

        finally:
            await hass.async_stop(force=True)


if __name__ == "__main__":
    asyncio.run(main())
