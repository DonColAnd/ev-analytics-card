import importlib.util
from dataclasses import asdict
from pathlib import Path
import sys
from types import ModuleType
import unittest

path = Path(__file__).parents[1] / "custom_components/ev_analytics/tracker.py"
package=ModuleType("ev_tracker_test_package")
package.__path__=[str(path.parent)]
sys.modules[package.__name__]=package
spec = importlib.util.spec_from_file_location(package.__name__+".tracker", path)
tracker = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = tracker
spec.loader.exec_module(tracker)
Tracker = tracker.Tracker


class TrackerTests(unittest.TestCase):
    def setUp(self):
        self.t = Tracker()

    def sample(self, now, km=700, soc=80, ignition=False, **extra):
        return self.t.observe(now=now, km=km, soc=soc, ignition=ignition, **extra)

    def test_reported_fuel_level_preserves_over_nominal_values(self):
        self.assertEqual(tracker.reported_fuel_percent(104,"%"),104)
        self.assertEqual(tracker.reported_fuel_percent(0,"%"),0)
        self.assertIsNone(tracker.reported_fuel_percent(-1,"%"))
        self.assertIsNone(tracker.reported_fuel_percent(float("nan"),"%"))
        self.assertIsNone(tracker.reported_fuel_percent(104,"L"))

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
        self.sample(0, 736, 60)
        result = self.sample(1, 736, 63)
        self.assertEqual((self.t.ref_km, self.t.ref_soc), (736,63))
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

    def test_live_trip_preview_matches_posted_allocation_without_double_booking(self):
        self.sample(0,700,80,False,opening_rate=.4)
        self.sample(1,700,80,True)
        live=self.sample(61,720,76,True)["display_trip"]
        self.assertEqual(live["phase"],"active")
        self.assertEqual(live["km"],20)
        self.assertEqual(live["consumption"],14.96)
        self.assertEqual(live["cost_per_100km"],5.98)
        self.assertEqual(self.t.ledger["events"],[])
        self.assertEqual(self.t.ledger["state"]["total_km"],0)
        frozen=self.sample(121,720,76,False)["display_trip"]
        self.assertEqual(frozen["phase"],"finishing")
        self.assertEqual(frozen["min"],2)
        self.assertEqual(self.sample(300,720,76,False)["display_trip"]["min"],2)
        complete=self.sample(421,720,76,False)["display_trip"]
        self.assertEqual(complete["phase"],"complete")
        self.assertEqual(complete["cost_per_100km"],live["cost_per_100km"])
        self.assertEqual(len([e for e in self.t.ledger["events"] if e["kind"]=="trip"]),1)
        self.assertEqual(self.t.ledger["state"]["total_km"],20)

    def test_current_trip_unknown_price_soc_and_mixed_hybrid_stay_unknown(self):
        self.sample(1,700,80,True)
        display=self.sample(31,710,79,True)["display_trip"]
        self.assertIsNone(display["allocated_cost"])
        self.assertIsNone(display["cost_per_100km"])
        self.assertIsNotNone(display["consumption"])
        missing=self.sample(61,711,None,True)["display_trip"]
        self.assertIsNone(missing["consumption"])
        self.assertIsNone(missing["allocated_cost"])
        self.t=Tracker()
        self.sample(1,700,80,True,electric_only=False)
        mixed=self.sample(31,710,70,True,electric_only=False)["display_trip"]
        self.assertEqual(mixed["km"],10)
        self.assertEqual(mixed["phase"],"active")
        self.assertIsNone(mixed["consumption"])
        self.assertIsNone(mixed["cost_per_100km"])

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
        self.t.mark_charge(700,80)
        self.sample(0, 731, 70)
        self.sample(10, 731, 70, wall_charging=True, wall_connected=True, wall_for_vehicle=True)
        self.assertEqual(self.sample(20, 731, 70, wall_charging=False, wall_connected=True,wall_for_vehicle=True)["since_charge"],31)
        self.assertEqual(self.sample(30, 731, 75, wall_charging=False, wall_connected=False)["since_charge"],0)

    def test_evcc_other_car_never_ends_charge_cycle_for_this_car(self):
        self.t.mark_charge(700,80)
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

    def test_regeneration_and_one_percent_parked_jitter_do_not_reset(self):
        self.t.mark_charge(690,90)
        self.sample(0,700,80,True)
        self.sample(10,701,81,True)
        self.sample(20,702,80,False)
        self.sample(321,702,80,False)
        self.sample(340,702,81)
        self.assertEqual(self.t.ref_km,690)
        self.assertEqual(self.t.outputs(702,81)["charge_history"],0)

    def test_parked_cumulative_soc_increments_merge_and_restart(self):
        self.sample(0,700,60)
        self.sample(1,700,61)
        self.assertIsNone(self.t.ref_soc)
        self.sample(2,700,62,other_price=.55)
        self.assertEqual(self.t.ref_soc,62)
        self.t=Tracker.from_store(asdict(self.t),304,74.8)
        out=self.sample(3,700,70,other_price=.55)
        self.assertEqual(out["charge_history"],1)
        self.assertEqual(out["last_charge_stored"],7.48)
        self.assertAlmostEqual(out["last_charge_cost"],4.57,places=2)
        self.sample(4,700,70,True)
        self.assertEqual(len(self.t.charge_history),1)
        self.assertIsNone(self.t.charge_session)
        self.sample(5,710,67,True)
        self.assertEqual(self.t.ref_km,700)

    def test_sparse_wake_same_odo_detects_charge_before_trip_start(self):
        self.sample(0,700,60)
        result=self.sample(14400,700,80,True)
        self.assertEqual(result["since_charge"],0)
        self.assertEqual(self.t.ref_soc,80)
        self.assertEqual(self.t.trip_start_soc,80)
        self.assertEqual(len(self.t.charge_history),1)

    def test_sparse_wake_with_moved_odometer_is_ambiguous(self):
        self.sample(0,700,60)
        self.sample(14400,730,80,True)
        self.assertIsNone(self.t.ref_soc)
        self.assertFalse(self.t.charge_history)

    def test_charge_shortly_after_trip_stop_uses_precharge_soc(self):
        self.sample(0,700,80,True)
        self.sample(10,720,75,False)
        out=self.sample(20,720,77,False)
        self.assertEqual(out["trip_distance"],20)
        self.assertEqual(out["trip_energy"],3.74)
        self.assertEqual(out["since_charge"],0)
        self.assertEqual(self.t.ref_soc,77)

    def test_delayed_odometer_corrects_inferred_charge_reference_once(self):
        self.sample(0,700,80,True)
        self.sample(10,720,75,False)
        self.sample(20,720,78,False)
        result=self.sample(30,725,78,False)
        self.assertEqual(self.t.ref_km,725)
        self.assertEqual(result["since_charge"],0)
        self.assertEqual(result["trip_distance"],25)
        self.assertEqual(result["charge_history"],1)
        self.assertEqual(result["charges"][0]["km"],725)

    def test_explicit_charge_without_soc_gain_does_not_invent_reference(self):
        self.t.mark_charge(690,90)
        self.sample(0,700,80)
        self.sample(10,700,80,wall_charging=True,wall_connected=True,wall_for_vehicle=True)
        self.sample(20,700,80,wall_charging=False,wall_connected=False)
        self.assertEqual(self.t.ref_km,690)
        self.assertEqual(self.t.ref_soc,90)

    def test_evcc_meter_pause_and_late_soc_keeps_one_session(self):
        self.sample(0,700,50)
        self.sample(1,700,50,wall_charging=True,wall_connected=True,wall_for_vehicle=True,grid_total=100,home_price=.3)
        self.sample(2,700,55,wall_charging=False,wall_connected=True,wall_for_vehicle=True,grid_total=104)
        self.sample(3,700,60,wall_charging=True,wall_connected=True,wall_for_vehicle=True,grid_total=109)
        self.sample(4,700,60,wall_charging=False,wall_connected=False,wall_for_vehicle=False,grid_total=109)
        result=self.sample(5,700,61,wall_charging=False,wall_connected=False)
        self.assertEqual(result["charge_history"],1)
        self.assertEqual(result["last_charge_grid"],9)
        self.assertEqual(result["last_charge_stored"],8.228)
        self.assertEqual(result["last_charge_cost"],2.74)
        self.assertEqual(result["last_charge_observed_cost"],2.7)
        self.assertEqual(self.t.ref_soc,61)
        self.assertEqual(result["charges"][0]["source"],"evcc")
        self.sample(6,700,61,True)
        self.assertEqual(len(self.t.charge_history),1)

    def test_reset_meter_and_other_vehicle_never_count_as_own(self):
        self.sample(0,700,60)
        self.sample(1,700,60,wall_charging=True,wall_connected=True,wall_for_vehicle=True,grid_total=100)
        self.sample(2,700,65,wall_charging=True,wall_connected=True,wall_for_vehicle=True,grid_total=2)
        result=self.sample(3,700,70,wall_charging=True,wall_connected=True,wall_for_vehicle=True,grid_total=5)
        self.assertIsNone(result["last_charge_grid"])
        self.sample(4,700,70,wall_charging=True,wall_connected=True,wall_for_vehicle=False,grid_total=50)
        self.assertEqual(len(self.t.charge_history),1)
        self.assertIsNone(self.t.charge_session)

    def test_trip_cost_uses_replacement_price_and_efficiency(self):
        self.sample(0,700,80,True)
        self.sample(60,720,75,False)
        out=self.sample(360,720,75,driving_price=.30,efficiency=.9,currency="EUR")
        self.assertEqual(out["trip_consumption"],18.7)
        self.assertEqual(out["trip_cost"],1.25)
        self.assertEqual(out["trip_cost_currency"],"EUR")
        out=self.sample(700,730,75)
        self.assertEqual(out["trip_distance"],20)  # correction window is bounded

    def test_unknown_tariff_is_not_zero_cost(self):
        self.sample(0,700,60)
        result=self.sample(5,700,70)
        self.assertIsNone(result["last_charge_cost"])
        self.assertIsNone(result["last_charge_grid"])

    def test_hybrid_mixed_trips_never_infer_electric_energy_or_charging_from_soc(self):
        def sample(t,km,soc,on=False,**kw):
            return self.t.observe(now=t,km=km,soc=soc,ignition=on,electric_only=False,**kw)
        sample(100, 700, 40)
        out=sample(101, 700, 55)
        self.assertEqual(out["charge_history"],0)
        sample(102, 700, 56, True)
        sample(150, 730, 45, True)
        sample(180, 730, 44)
        out=sample(490, 730, 44)
        self.assertEqual(out["trip_distance"],30)
        self.assertIsNone(out["trip_energy"])
        self.assertIsNone(out["trip_cost"])
        self.assertFalse(self.t.ledger)
        self.assertIsNone(self.t.full_range)
        sample(500, 730, 45, charging=True)
        out=sample(510, 730, 65, charging=True)
        self.assertEqual(out["charge_history"],1)
        self.assertEqual(out["charges"][-1]["source"],"vehicle")
        self.assertEqual(out["charges"][-1]["start_soc"],45)

    def test_evcc_pv_history_requires_fresh_matched_session_data(self):
        self.sample(100, 700, 60)
        matched = dict(wall_charging=True, wall_connected=True, wall_for_vehicle=True)
        self.sample(101, 700, 60, **matched, pv_share=85, pv_at=90)
        out = self.sample(102, 700, 65, **matched, pv_share=85, pv_at=90)
        self.assertIsNone(out["charges"][-1]["evcc_pv_share"])
        out = self.sample(103, 700, 65, **matched, pv_share=26, pv_at=103)
        self.assertEqual(out["charges"][-1]["evcc_pv_share"], 26)
        out = self.sample(104, 700, 65, wall_charging=False, wall_connected=False,
                          wall_for_vehicle=False, pv_share=0, pv_at=104)
        self.assertEqual(out["charges"][-1]["evcc_pv_share"], 26)
        self.sample(105, 700, 65, True)
        self.assertEqual(self.t.charge_history[-1]["evcc_pv_share"], 26)

    def test_evcc_reported_cost_requires_new_matched_session_update(self):
        self.sample(100,700,60)
        self.sample(101,700,60,wall_charging=True,wall_connected=True,wall_for_vehicle=True,
                    session_cost=9, cost_at=99, session_rate=.3,rate_at=99)
        out=self.sample(102,700,65,wall_charging=True,wall_connected=True,wall_for_vehicle=True,
                        session_cost=9,cost_at=99)
        self.assertIsNone(out["last_charge_evcc_reported_cost"])
        out=self.sample(103,700,65,wall_charging=True,wall_connected=True,wall_for_vehicle=True,
                        session_cost=2.15,cost_at=103,session_rate=.24,rate_at=103)
        self.assertEqual(out["last_charge_evcc_reported_cost"],2.15)
        self.assertEqual(out["last_charge_evcc_reported_rate"],.24)
        out=self.sample(104,700,65,wall_charging=False,wall_connected=False,wall_for_vehicle=False,
                        session_cost=0,cost_at=104)
        self.assertEqual(out["last_charge_evcc_reported_cost"],2.15)
        self.sample(105,700,65,True)
        with self.assertRaises(ValueError):
            self.t.set_charge_price(101000,.50,"EUR")

    def test_manual_external_price_persists_without_changing_charge_reference(self):
        self.sample(100,700,60)
        self.sample(101,700,80)
        self.t.set_charge_price(101000,.59,"EUR")
        out=self.sample(102,700,80)
        self.assertEqual(out["last_charge_cost"],9.81)
        self.assertEqual(out["charges"][0]["price_source"],"manual")
        self.assertEqual(self.t.ref_soc,80)
        self.sample(103,700,80,True)
        self.t.set_charge_price(101000,.50,"EUR")
        self.t=Tracker.from_store(asdict(self.t),304,74.8)
        out=self.t.outputs(700,80)
        self.assertEqual(out["last_charge_cost"],8.31)
        self.assertEqual(out["charge_history"],1)
        self.assertEqual(out["charges"][0]["stored_kwh"],14.96)
        with self.assertRaises(ValueError):
            self.t.set_charge_price(999,.5,"EUR")


if __name__ == "__main__":
    unittest.main()
