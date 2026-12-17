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

    def test_lock_sensor_polarity_is_not_guessed(self):
        self.assertTrue(policy.locked_state("off","binary_sensor","lock","auto"))
        self.assertFalse(policy.locked_state("on","binary_sensor","lock","auto"))
        self.assertIsNone(policy.locked_state("off","binary_sensor",None,"auto"))
        self.assertTrue(policy.locked_state("on","binary_sensor",None,"on"))
        self.assertTrue(policy.locked_state("locked","lock",None,"auto"))
        self.assertIsNone(policy.locked_state("locking","lock",None,"auto"))
