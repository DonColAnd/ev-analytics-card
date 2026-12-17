import importlib.util
from dataclasses import asdict
from pathlib import Path
import sys
import unittest

path = Path(__file__).parents[1] / "custom_components/ev_analytics/tracker.py"
spec = importlib.util.spec_from_file_location("ev_tracker_under_test", path)
tracker = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = tracker
spec.loader.exec_module(tracker)
Tracker = tracker.Tracker


class TrackerTests(unittest.TestCase):
    def setUp(self):
        self.t = Tracker()

    def sample(self, now, km=700, soc=80, ignition=False, **extra):
        return self.t.observe(now=now, km=km, soc=soc, ignition=ignition, **extra)

    def test_by_default_range_uses_304_at_100_percent(self):
        self.assertEqual(self.sample(0, soc=100)["range"], 304)
        self.assertIsNone(self.t.full_range)

    def test_range_thresholds_and_actual_calculation(self):
        self.sample(0, soc=90)
        self.sample(1, soc=100)
        self.assertEqual(self.sample(2, 719, 96)["range"], 292)
        self.assertEqual(self.sample(3, 728, 95.1)["range"], 289)
        self.assertEqual(self.sample(10, 728, 90)["range"], 252)
        self.assertEqual(self.t.full_range, 280)

    def test_invalid_candidate_does_not_replace_valid_range(self):
        self.sample(0, soc=90)
        self.sample(1, soc=100)
        self.sample(10, 730, 90)
        self.assertEqual(self.sample(15, 790, 90)["range"], 270)

    def test_soc_rise_away_from_home_shares_reference_and_preserves_trip(self):
        self.t.last_trip_km = 21
        self.sample(0, 715, 60)
        result = self.sample(1, 736, 61)
        self.assertEqual((self.t.ref_km, self.t.ref_soc), (736,61))
        self.assertEqual(result["since_charge"],0)
        self.assertEqual(result["trip_distance"],21)

    def test_soc_rise_while_odometer_offline_is_not_lost(self):
        self.sample(0, 700, 60)
        self.sample(1, None, 80)
        self.assertEqual(self.sample(10, 700, 80)["since_charge"],0)
        self.assertEqual(self.t.ref_soc,80)

    def test_trip_start_end_delayed_odo_and_estimate(self):
        self.sample(0, 715, 80, True)
        self.assertTrue(self.sample(1, 715, 80, False)["trip_active"])
        self.assertTrue(self.sample(299, 735, 75)["trip_active"])
        result = self.sample(301, 735, 75)
        self.assertFalse(result["trip_active"])
        self.assertEqual(result["trip_distance"],20)
        self.assertEqual(result["trip_energy"],3.74)
        self.assertEqual(self.sample(310, 736, 75)["trip_distance"],21)
        self.assertEqual(self.sample(311, 737, 75, True)["trip_distance"],21)
        self.assertEqual(self.t.known_trip_energy_kwh,3.74)

    def test_phone_optional_cannot_force_end_if_ignition_unknown(self):
        self.assertTrue(self.sample(0, ignition=False,phone=True)["trip_active"])
        self.assertTrue(self.sample(500, ignition=None)["trip_active"])

    def test_same_soc_is_not_reported_as_zero_energy(self):
        self.sample(0, 715, 80, True)
        self.sample(60, 725, 80)
        result = self.sample(360, 725, 80)
        self.assertIsNone(result["trip_energy"])
        self.assertIsNone(result["driving_energy"])

    def test_evcc_pv_pause_and_unplug(self):
        self.sample(0, 700, 80)
        self.sample(10, 731, 70, wall_charging=True, wall_connected=True, wall_for_vehicle=True)
        self.assertEqual(self.sample(20, 731, 70, wall_charging=False, wall_connected=True)["since_charge"],31)
        self.assertEqual(self.sample(30, 731, 70, wall_charging=False, wall_connected=False)["since_charge"],0)

    def test_evcc_other_car_never_ends_charge_cycle_for_this_car(self):
        self.sample(0, 700, 80)
        self.sample(10, 731, 70, wall_charging=True, wall_connected=True)
        result = self.sample(30, 731, 70, wall_charging=False, wall_connected=False)
        self.assertEqual(result["since_charge"],31)

    def test_restart_round_trip_and_manual_backfill(self):
        self.sample(0, 700, 80)
        self.t.mark_charge(690, 90)
        self.t = Tracker.from_store(asdict(self.t), 304, 74.8)
        self.assertEqual(self.sample(40,735,75)["since_charge"],45)
        self.assertEqual(self.t.full_range,300)


if __name__ == "__main__":
    unittest.main()
