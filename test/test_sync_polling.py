"""Tests for the push-first policy and HA action boundary (no real car calls)."""
import asyncio
from datetime import datetime, timezone
import importlib.util
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import patch

ROOT = Path(__file__).parents[1] / "custom_components" / "ev_analytics"
PKG = "ev_sync_testpkg"
package = types.ModuleType(PKG)
package.__path__ = [str(ROOT)]
sys.modules[PKG] = package


def load(name):
    spec = importlib.util.spec_from_file_location(f"{PKG}.{name}", ROOT / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


policy = load("sync_policy")
const = load("const")
poll = load("polling_policy")


class PolicyTest(unittest.TestCase):
    def setUp(self):
        self.p = policy.SyncPolicy()
        self.t = 100000

    def observe(self, offset, ignition=False, wifi=False, charging=False, fresh=None,
                local=True, remote=True, allowed=True, timestamp=True):
        return self.p.observe(self.t + offset, ignition=ignition, wifi=wifi, charging=charging,
                              freshness=None if fresh is None else self.t + fresh,
                              local=local, remote=remote, remote_allowed=allowed,
                              freshness_configured=timestamp)

    def test_idle_on_start_never_requests(self):
        self.assertIsNone(self.observe(0, fresh=-3600).action)
        self.assertIsNone(self.observe(14400, fresh=-3600).action)

    def test_driving_local_only_when_stale_and_spaced(self):
        self.assertIsNone(self.observe(0, ignition=True, fresh=0).action)
        self.assertEqual(self.observe(60, ignition=True, fresh=0).action, "local")
        self.p.attempted("local", self.t+60)
        self.assertIsNone(self.observe(119, ignition=True, fresh=0).action)
        self.assertEqual(self.observe(120, ignition=True, fresh=0).action, "local")

    def test_unmapped_timestamp_local_periodic_when_active(self):
        self.assertEqual(self.observe(0, ignition=True, timestamp=False).action, "local")
        self.p.attempted("local", self.t)
        self.assertIsNone(self.observe(59, ignition=True, timestamp=False).action)

    def test_remote_stale_after_observed_stop_once(self):
        self.observe(0, ignition=True, fresh=0)
        self.assertEqual(self.observe(100, fresh=80).action, "local")
        self.p.attempted("local", self.t+100)
        self.assertIsNone(self.observe(219, fresh=80).action)
        self.assertEqual(self.observe(220, fresh=80).action, "remote")
        self.p.attempted("remote", self.t+220)
        self.assertIsNone(self.observe(240, fresh=80).action)
        self.assertIsNone(self.observe(14400, fresh=80).action)

    def test_push_cancels_remote(self):
        self.observe(0, ignition=True, fresh=0)
        self.observe(100, fresh=80, local=False)
        self.assertEqual(self.observe(130, fresh=120, local=False).profile,"parked_fresh")
        self.assertIsNone(self.observe(230, fresh=120, local=False).action)

    def test_fresh_vehicle_timestamp_just_before_observed_stop(self):
        self.observe(0, ignition=True, fresh=0)
        self.assertEqual(self.observe(100, fresh=93, local=False).profile,"parked_fresh")
        self.assertIsNone(self.observe(220, fresh=93, local=False).action)

    def test_unavailable_freshness_never_wakes(self):
        self.observe(0, ignition=True)
        self.observe(100, local=False)
        self.assertIsNone(self.observe(220, local=False).action)

    def test_unknown_ignition_during_stop_cancels(self):
        self.observe(0, ignition=True)
        self.observe(100, fresh=0)
        self.observe(110, ignition=None, fresh=0)
        self.assertIsNone(self.observe(220, fresh=0).action)

    def test_charging_blocks_remote_and_cancels_pending(self):
        self.observe(0, ignition=True)
        self.observe(100, fresh=0)
        self.assertIsNone(self.observe(220, charging=True, fresh=0).action)
        self.assertIsNone(self.observe(240, charging=False, fresh=0).action)

    def test_unknown_charging_blocks_wake(self):
        self.observe(0, ignition=True)
        self.observe(100, charging=None, fresh=0)
        self.assertIsNone(self.observe(220, fresh=0).action)

    def test_new_drive_cancels_pending_remote(self):
        self.observe(0, ignition=True)
        self.observe(100, fresh=0, local=False)
        self.assertIsNone(self.observe(220, ignition=True, fresh=0, local=False).action)
        self.assertEqual(self.observe(240, fresh=0, local=False).profile, "parking_grace")
        self.assertIsNone(self.observe(339, fresh=0, local=False).action)

    def test_remote_budget_block_does_not_retry_later(self):
        self.observe(0, ignition=True)
        self.observe(100, fresh=0, local=False)
        self.assertEqual(self.observe(220, fresh=0, local=False, allowed=False).profile,
                         "remote_budget_blocked")
        self.assertIsNone(self.observe(230, fresh=0, local=False, allowed=True).action)

    def test_late_timer_does_not_wake_hours_later(self):
        self.observe(0, ignition=True)
        self.observe(100, fresh=0, local=False)
        self.assertIsNone(self.observe(14400, fresh=0, local=False).action)

    def test_phone_active_prevents_park_transition(self):
        self.observe(0, ignition=True, wifi=True)
        self.assertEqual(self.observe(100, wifi=True, fresh=80).profile, "active")
        self.assertEqual(self.observe(200, fresh=80, local=False).profile, "parking_grace")
        self.assertIsNone(self.observe(319, fresh=80, local=False).action)
        self.assertEqual(self.observe(320, fresh=80, local=False).action, "remote")

    def test_timestamp_requires_aware_valid_past_value(self):
        now=100000
        stamp=datetime.fromtimestamp(now-5, timezone.utc).isoformat()
        self.assertEqual(policy.source_timestamp(stamp, now),now-5)
        for bad in (None,"unknown","unavailable","1970-01-02T03:00:00", "2030-01-01T00:00:00+00:00", "100"):
            self.assertIsNone(policy.source_timestamp(bad, now))


class BudgetTest(unittest.TestCase):
    def test_persisted_history_and_rolling_cap(self):
        b=policy.RemoteBudget(limit=2,cooldown=900)
        t=100000
        self.assertTrue(b.reserve(t))
        self.assertFalse(b.reserve(t+899))
        restored=policy.RemoteBudget(b.attempts,limit=2,cooldown=900)
        self.assertTrue(restored.reserve(t+900))
        self.assertFalse(restored.reserve(t+1800))
        self.assertTrue(restored.reserve(t+86400))

    def test_cooldown_floor_and_limit_ceiling(self):
        b=policy.RemoteBudget(limit=100,cooldown=1)
        self.assertEqual((b.limit,b.cooldown),(24,900))

    def test_bad_store_and_clock_rollback(self):
        for bad in (["bad"], [float("nan")], [True], {"attempts":[]}):
            with self.assertRaises(ValueError):
                policy.RemoteBudget(bad)
        b=policy.RemoteBudget([100000],limit=8)
        self.assertFalse(b.eligible(99999))


# Stub only the HA interfaces used by the sync controller.
class State:
    def __init__(self, entity, value):
        self.entity_id, self.state = entity,value
        self.domain = entity.split(".")[0]


class Store:
    def __init__(self, hass, version, key):
        self.hass = hass
    async def async_load(self):
        return self.hass.saved
    async def async_save(self, data):
        self.hass.log.append("save")
        if self.hass.fail_save:
            raise OSError("test storage failure")
        self.hass.saved = data
        if self.hass.fresh_during_save:
            self.hass.states["sensor.vehicle_time"].state = datetime.fromtimestamp(100220,timezone.utc).isoformat()


class API:
    def __init__(self,hass):
        self.hass=hass
    def has_service(self, domain, name):
        return True
    async def async_call(self,domain,name,data,*,target,blocking):
        self.hass.log.append((domain,name,target["entity_id"]))


def mod(name, **kwargs):
    m=types.ModuleType(name)
    m.__dict__.update(kwargs)
    return m


class HAError(Exception):
    pass


def get_registry(hass):
    return types.SimpleNamespace(async_get=lambda entity: types.SimpleNamespace(
        domain=entity.split(".")[0], disabled=False, device_id="same") if entity else None)


with patch.dict(sys.modules, {
    "homeassistant": mod("homeassistant"),
    "homeassistant.core": mod("homeassistant.core",callback=lambda f:f),
    "homeassistant.exceptions": mod("homeassistant.exceptions",HomeAssistantError=HAError),
    "homeassistant.helpers": mod("homeassistant.helpers",entity_registry=types.SimpleNamespace(async_get=get_registry)),
    "homeassistant.helpers.event": mod("homeassistant.helpers.event",
        async_track_state_change_event=lambda *a:lambda:None,
        async_track_time_interval=lambda *a:lambda:None),
    "homeassistant.helpers.storage": mod("homeassistant.helpers.storage",Store=Store),
}):
    controller=load("sync_polling")


class FakeRuntime:
    def __init__(self, mode="control"):
        self.data={poll.POLL_MODE:mode,const.IGNITION:"binary_sensor.ready",
                   policy.POLL_REMOTE_ACTION:"button.remote",
                   policy.POLL_FRESHNESS:"sensor.vehicle_time"}
        self.hass=types.SimpleNamespace(saved=None,log=[],fail_save=False,fresh_during_save=False)
        self.hass.states={"binary_sensor.ready":State("binary_sensor.ready","on"),
                          "sensor.vehicle_time":State("sensor.vehicle_time",datetime.fromtimestamp(99990,timezone.utc).isoformat()),
                          "button.remote":State("button.remote","unknown")}
        self.hass.services=API(self.hass)
        self.entry=types.SimpleNamespace(entry_id="test",async_create_background_task=lambda *a,**k:asyncio.create_task(a[1]))
    def state(self,key):
        return self.hass.states.get(self.data.get(key))
    def switch(self,key):
        state=self.state(key)
        return state.state=="on" if state and state.state in ("on","off") else None
    def refresh(self):
        pass


class ControllerTest(unittest.IsolatedAsyncioTestCase):
    async def prepare(self, mode="control"):
        runtime=FakeRuntime(mode)
        c=controller.SyncPollingController(runtime)
        await c.prepare()
        c._plan(100000)
        runtime.hass.states["binary_sensor.ready"].state="off"
        c._plan(100100)
        return c,runtime

    async def test_remote_persists_before_button_press(self):
        c,r=await self.prepare()
        with patch.object(controller,"time",return_value=100220):
            await c._apply()
        self.assertEqual(r.hass.log,["save",("button","press","button.remote")])
        self.assertEqual(r.hass.saved["attempts"],[100220])

    async def test_save_failure_never_presses(self):
        c,r=await self.prepare()
        r.hass.fail_save=True
        with patch.object(controller,"time",return_value=100220):
            await c._apply()
        self.assertEqual(r.hass.log,["save"])
        self.assertIsNone(c.budget)

    async def test_new_data_during_budget_save_cancels_press(self):
        c,r=await self.prepare()
        r.hass.fresh_during_save=True
        with patch.object(controller,"time",return_value=100220):
            await c._apply()
        self.assertEqual(r.hass.log,["save"])

    async def test_preview_never_calls(self):
        c,r=await self.prepare("preview")
        with patch.object(controller,"time",return_value=100220):
            c.reconcile()
            await c._apply()
        self.assertEqual(r.hass.log,[])

    async def test_script_local_called_only_active(self):
        r=FakeRuntime()
        r.data.pop(policy.POLL_REMOTE_ACTION)
        r.data.pop(policy.POLL_FRESHNESS)
        r.data[policy.POLL_LOCAL_ACTION]="script.local_sync"
        r.hass.states["script.local_sync"]=State("script.local_sync","off")
        c=controller.SyncPollingController(r)
        await c.prepare()
        with patch.object(controller,"time",return_value=100000):
            await c._apply()
        self.assertEqual(r.hass.log,[("script","turn_on","script.local_sync")])

    async def test_reload_uses_budget_history(self):
        r=FakeRuntime()
        r.hass.saved={"attempts":[100190]}
        c=controller.SyncPollingController(r)
        await c.prepare()
        self.assertFalse(c.budget.eligible(100220))
        self.assertEqual(c.budget.remaining(100220),7)


if __name__ == "__main__":
    unittest.main()
