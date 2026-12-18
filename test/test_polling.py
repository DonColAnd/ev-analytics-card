import importlib.util
from pathlib import Path
import sys
import unittest

path = Path(__file__).parents[1] / "custom_components/ev_analytics/polling_policy.py"
spec = importlib.util.spec_from_file_location("ev_polling_policy_under_test", path)
policy = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = policy
spec.loader.exec_module(policy)


class PollingTests(unittest.TestCase):
    def setUp(self):
        self.p = policy.PollingPolicy()

    def sample(self, t, wifi=False, ignition=False, locked=False, charging=False):
        return self.p.observe(t, wifi, ignition, locked, charging)

    def test_idle_uses_four_hours_even_when_vehicle_unavailable(self):
        for ignition in (False, None):
            plan = self.sample(0, None, ignition, None, None)
            self.assertEqual((plan.telemetry, plan.gps, plan.profile), (14400,14400,"idle"))
            self.assertFalse(plan.fetch_telemetry)

    def test_aggregate_phone_connections(self):
        plan = self.sample(0, policy.wifi_connected(["Other car", "MY-CAR"], "MY-CAR"))
        self.assertEqual((plan.profile, plan.telemetry, plan.gps), ("active",60,60))
        self.assertTrue(plan.fetch_telemetry and plan.fetch_gps)
        plan = self.sample(10, policy.wifi_connected(["MY-CAR", "MY-CAR"], "MY-CAR"))
        self.assertFalse(plan.fetch_telemetry or plan.fetch_gps)
        plan = self.sample(20, policy.wifi_connected(["MY-CAR", "unavailable"], "MY-CAR"))
        self.assertEqual(plan.profile,"active")
        self.assertFalse(plan.fetch_telemetry or plan.fetch_gps)

    def test_last_phone_disconnect_and_lock(self):
        self.sample(0, True)
        plan = self.sample(20)
        self.assertEqual((plan.profile,plan.tail_until),("parking_grace",320))
        self.assertTrue(plan.fetch_telemetry and plan.fetch_gps)
        plan = self.sample(62, locked=True)
        self.assertEqual((plan.profile,plan.tail_until),("idle",None))

    def test_timeout_and_reconnect(self):
        self.sample(0, True)
        self.sample(1)
        self.assertEqual(self.sample(300).gps,60)
        self.assertEqual(self.sample(301).gps,14400)
        self.sample(350, True)
        self.sample(400)
        self.assertIsNone(self.sample(401, True).tail_until)

    def test_car_on_overrides_lock(self):
        self.sample(0, True)
        self.sample(12)
        plan = self.sample(36, ignition=True, locked=True)
        self.assertEqual(plan.profile,"active")
        self.assertEqual(plan.gps,60)

    def test_charging_only_fetches_telemetry(self):
        plan = self.sample(0, charging=True)
        self.assertEqual((plan.telemetry,plan.gps,plan.profile),(60,14400,"charging"))
        self.assertTrue(plan.fetch_telemetry)
        self.assertFalse(plan.fetch_gps)
        self.assertFalse(self.sample(1, charging=True).fetch_telemetry)
        self.assertEqual(self.sample(2).telemetry,14400)

    def test_unknown_wifi_does_not_trigger_a_fetch(self):
        self.sample(0, True)
        plan=self.sample(12,policy.wifi_connected([None, "unavailable"], "MY-CAR"))
        self.assertFalse(plan.fetch_telemetry)
        self.assertIsNone(plan.tail_until)

    def test_unlocked_after_grace_never_enters_four_hour_idle(self):
        p=policy.PollingPolicy(lock_configured=True)
        self.assertEqual(p.observe(0,True,True,False,False).profile,"active")
        self.assertEqual(p.observe(10,False,False,False,False).profile,"parking_grace")
        self.assertEqual(p.observe(309,False,False,False,False).telemetry,60)
        plan=p.observe(310,False,False,False,False)
        self.assertEqual((plan.profile,plan.telemetry,plan.gps),("awaiting_lock",300,14400))
        self.assertTrue(plan.fetch_telemetry);self.assertFalse(plan.fetch_gps)
        plan=p.observe(1000,False,False,False,False)
        self.assertEqual(plan.telemetry,300);self.assertFalse(plan.fetch_telemetry)
        plan=p.observe(1001,False,False,True,False)
        self.assertEqual((plan.profile,plan.telemetry,plan.gps),("idle",14400,14400))

    def test_unknown_lock_does_not_count_as_locked(self):
        p=policy.PollingPolicy(lock_configured=True)
        self.assertEqual(p.observe(0,None,False,None,False).telemetry,300)
        self.assertEqual(p.observe(1,None,False,True,False).telemetry,14400)
        self.assertEqual(p.observe(2,None,False,None,False).telemetry,300)

    def test_ignition_only_parking_and_charging_override(self):
        p=policy.PollingPolicy(lock_configured=True,unlocked=600)
        p.observe(0,None,True,False,False)
        self.assertEqual(p.observe(10,None,False,False,False).profile,"parking_grace")
        self.assertEqual(p.observe(310,None,False,False,False).telemetry,600)
        plan=p.observe(320,None,False,False,True)
        self.assertEqual((plan.profile,plan.telemetry,plan.gps),("charging",60,14400))
        self.assertEqual(p.observe(330,None,False,False,False).profile,"awaiting_lock")
        self.assertEqual(p.observe(340,None,True,False,False).telemetry,60)

    def test_disconnect_while_ignition_on_starts_grace_only_after_stop(self):
        p=policy.PollingPolicy(lock_configured=True)
        p.observe(0,True,True,False,False)
        self.assertEqual(p.observe(10,False,True,False,False).profile,"active")
        self.assertEqual(p.observe(500,False,False,False,False).tail_until,800)
        self.assertEqual(p.observe(801,False,False,False,False).profile,"awaiting_lock")

    def test_without_lock_sensor_preserves_old_timeout(self):
        p=policy.PollingPolicy(lock_configured=False)
        p.observe(0,True,True,None,False)
        p.observe(10,False,False,None,False)
        self.assertEqual(p.observe(310,False,False,None,False).telemetry,14400)

    def test_unlocked_interval_respects_custom_fast_and_idle(self):
        p=policy.PollingPolicy(fast=600,idle=7200,lock_configured=True)
        self.assertEqual(p.observe(0,False,False,False,False).telemetry,600)
        p=policy.PollingPolicy(fast=120,idle=7200,unlocked=900,lock_configured=True)
        self.assertEqual(p.observe(0,False,False,False,False).telemetry,900)

    def test_lock_sensor_polarity_is_not_guessed(self):
        self.assertTrue(policy.locked_state("off","binary_sensor","lock","auto"))
        self.assertFalse(policy.locked_state("on","binary_sensor","lock","auto"))
        self.assertIsNone(policy.locked_state("off","binary_sensor",None,"auto"))
        self.assertTrue(policy.locked_state("on","binary_sensor",None,"on"))
        self.assertTrue(policy.locked_state("locked","lock",None,"auto"))
        self.assertIsNone(policy.locked_state("locking","lock",None,"auto"))
