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

    def test_display_metrics_match_overview_and_leave_raw_values_intact(self):
        d = {"phase":"complete","km":8,"min":17,"consumption":18.7,
             "estimated_consumption":20.9,"estimated_trip_cost_per_100km":8.01,
             "estimated_trip_currency":"EUR"}
        result = tracker.display_trip_metrics(d,True)
        self.assertEqual(result["display_trip_distance"],8)
        self.assertEqual(result["display_trip_duration"],17)
        self.assertEqual(result["display_trip_consumption"],20.9)
        self.assertAlmostEqual(result["display_trip_cost_rate"],8.01*20.9/18.7,places=4)
        self.assertEqual(result["display_trip_cost_currency"],"EUR")
        self.assertEqual(d["consumption"],18.7)
        self.assertEqual(d["estimated_trip_cost_per_100km"],8.01)
        self.assertIsNone(tracker.display_trip_metrics(d,False)["display_trip_consumption"])
        self.assertIsNone(tracker.display_trip_metrics(d,False)["display_trip_cost_rate"])
        self.assertIsNone(tracker.display_trip_metrics(None,True)["display_trip_distance"])

    def test_display_metrics_prefer_allocated_price_and_preserve_missing_values(self):
        d={"phase":"active","km":0,"min":0,"cost_per_100km":0,"currency":"EUR",
           "estimated_trip_cost_per_100km":7,"estimated_trip_currency":"EUR"}
        r=tracker.display_trip_metrics(d,True)
        self.assertEqual(r["display_trip_distance"],0)
        self.assertEqual(r["display_trip_cost_rate"],0)
        self.assertIsNone(r["display_trip_consumption"])
        self.assertIsNone(tracker.display_trip_metrics({"km":10,"cost_per_100km":None},True)["display_trip_cost_rate"])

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

    def _record_first_trip(self):
        self.sample(100, 700, 80, True, opening_rate=.4, driving_price=.4)
        self.sample(220, 708, 78, False, driving_price=.4)
        self.sample(520, 708, 78, False, driving_price=.4)
        return self.t.last_trip_id

    def test_restart_ready_pulse_preserves_last_trip_and_costs(self):
        rid = self._record_first_trip()
        previous = self.t.display_trip(530, 708, 78, True)
        before_ledger = self.t.ledger.copy()
        self.t = Tracker.from_store(asdict(self.t), 304, 74.8)
        self.sample(1000, 708, 78, True)
        stopped = self.sample(1240, 708, 78, False)
        self.assertEqual(stopped["display_trip"], previous)
        self.assertEqual(self.sample(1540, 708, 78)["trip_distance"], 8)
        # Another restart during the correction grace period is harmless.
        self.t = Tracker.from_store(asdict(self.t), 304, 74.8)
        result = self.sample(1840, 708, 78)
        self.assertFalse(result["trip_active"])
        self.assertEqual(result["display_trip"], previous)
        self.assertEqual(self.t.last_trip_id, rid)
        self.assertEqual(self.t.ledger, before_ledger)
        self.assertEqual(self.t.known_trip_energy_kwh, 1.496)

    def test_delayed_first_odometer_does_not_discard_real_trip(self):
        old_id = self._record_first_trip()
        self.sample(1000, 708, 78, True)
        self.sample(1240, 708, 76)
        self.assertEqual(self.sample(1540, 708, 76)["display_trip"]["km"], 8)
        result = self.sample(1600, 717, 76)
        self.assertFalse(result["trip_active"])
        self.assertEqual(result["trip_distance"], 9)
        self.assertGreater(self.t.last_trip_id, old_id)
        self.assertEqual(result["trip_energy"], 1.496)

    def test_action_telemetry_delayed_first_odometer_and_bounded_correction(self):
        def read(t, km, ignition=False):
            return self.sample(t, km, 70, ignition, electric_only=False, delayed_action_telemetry=True)
        read(100, 700, True)
        read(220, 700)
        self.assertIsNone(read(900, 700)["trip_distance"])
        restored=Tracker.from_store(asdict(self.t), 304, None)
        self.t=restored
        self.assertEqual(read(950, 710)["trip_distance"],10)
        self.assertEqual(read(1300, 712)["trip_distance"],12)
        self.assertEqual(self.t.last_trip_seconds,120)
        self.assertEqual(read(1421, 715)["trip_distance"],12)

    def test_action_telemetry_new_drive_does_not_absorb_unresolved_stop(self):
        def read(t, km, ignition=False):
            return self.sample(t, km, 70, ignition, electric_only=False, delayed_action_telemetry=True)
        read(100, 700, True)
        read(220, 700)
        read(600, 700)
        read(700, 704, True)
        self.assertEqual(self.t.trip_start_at,700)
        self.assertEqual(self.t.trip_start_km,704)
        read(760, 707)
        result=read(1060, 707)
        self.assertEqual(result["trip_distance"],3)
        self.assertEqual(self.t.last_trip_seconds,60)

    def test_action_telemetry_does_not_attribute_expired_unresolved_trip(self):
        def read(t, km, ignition=False):
            return self.sample(t, km, 70, ignition, electric_only=False, delayed_action_telemetry=True)
        read(100,700,True)
        read(220,700)
        read(900,700)
        self.assertIsNone(read(1421,720)["trip_distance"])
        self.assertIsNone(self.t.trip_start_at)

    def test_empty_hybrid_candidate_not_saved_even_without_history(self):
        self.sample(100, 700, 75, True, electric_only=False)
        self.sample(120, 700, 75, electric_only=False)
        result = self.sample(720, 700, 75, electric_only=False)
        self.assertIsNone(result["display_trip"])
        self.assertIsNone(result["trip_distance"])
        self.assertFalse(result["trip_active"])

    def test_repair_legacy_empty_trip_from_existing_log_only(self):
        self.t.last_trip_km = 0
        self.t.last_trip_seconds = 240
        self.t.last_trip_id = 200000
        self.t.correction_start = 708
        self.t.correction_until = 10000
        rows = [{"record_id": 100000, "end": 100, "km": 7},
                {"record_id": 150000, "end": 150, "km": 8, "min": 17,
                 "kwh": 1.496, "start_soc": 80, "end_soc": 78,
                 "cost": .64, "price_per_kwh": .4, "efficiency": .9, "currency": "EUR"},
                {"record_id": 200000, "end": 200, "km": 0}]
        self.assertTrue(self.t.restore_last_valid_trip(rows))
        self.assertEqual(self.t.last_trip_id, 150000)
        self.assertEqual(self.t.last_trip_seconds, 1020)
        self.assertEqual(self.t.last_trip_soc_drop, 2)
        self.assertEqual(self.t.last_trip_cost, .64)
        self.assertEqual(self.t.last_trip_kwh, 1.496)
        self.assertEqual(self.t.display_trip(300,708,78,True)["km"], 8)
        self.assertIsNone(self.t.correction_start)
        self.assertFalse(self.t.restore_last_valid_trip(rows))
        self.assertFalse(self.t.ledger)
        self.assertIsNone(self.t.known_trip_energy_kwh)
        self.assertEqual(len(rows), 3)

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

    def test_reconfigure_evcc_meter_price_preserves_session_and_baselines(self):
        matched=dict(wall_charging=True,wall_connected=True,wall_for_vehicle=True)
        self.sample(100,700,55)
        self.sample(101,700,55,**matched)
        first=self.t.charge_session["record_id"]
        self.sample(200,700,85,**matched)
        restored=Tracker.from_store(asdict(self.t),304,74.8)
        self.assertTrue(restored.reconfigure_charge_sources(now=201,meter_changed=True,cost_changed=True,rate_changed=True))
        # A current-session total was already measured before the reconfiguration.
        out=restored.observe(now=202,km=700,soc=85,ignition=False,**matched,grid_total=2000,
            session_cost=9.50,cost_at=200,session_rate=.36,rate_at=200)
        self.assertEqual(out["charge_history"],1)
        self.assertEqual(out["charges"][-1]["record_id"],first)
        self.assertEqual(out["charges"][-1]["start_soc"],55)
        self.assertIsNone(out["last_charge_grid"])
        self.assertEqual(out["last_charge_evcc_reported_cost"],9.50)
        self.assertEqual(out["last_charge_evcc_reported_rate"],.36)
        out=restored.observe(now=203,km=700,soc=86,ignition=False,**matched,grid_total=2001.3,
            session_cost=10,cost_at=203)
        self.assertEqual(out["charge_history"],1)
        self.assertAlmostEqual(out["last_charge_stored"],23.188)
        self.assertAlmostEqual(out["last_charge_grid"],1.3)
        self.assertTrue(out["charges"][-1]["meter_partial"])
        restored=Tracker.from_store(asdict(restored),304,74.8)
        self.assertFalse(restored.reconfigure_charge_sources(now=203.5))
        # Another reconfiguration on the same connection cannot add the new meter's lifetime total.
        restored.reconfigure_charge_sources(now=204,meter_changed=True)
        restored.observe(now=205,km=700,soc=86,ignition=False,**matched,grid_total=5)
        out=restored.observe(now=206,km=700,soc=87,ignition=False,**matched,grid_total=6)
        self.assertEqual(out["charge_history"],1)
        self.assertAlmostEqual(out["last_charge_grid"],2.3)
        self.assertEqual(len(restored.ledger["events"]),0)
        restored.observe(now=220,km=700,soc=87,ignition=True,wall_connected=False,wall_charging=False,wall_for_vehicle=True)
        self.assertEqual(len(restored.charge_history),1)
        self.assertEqual(len(restored.ledger["events"]),1)

    def test_temporary_unknown_wall_identity_does_not_close_or_capture_foreign_price(self):
        self.sample(100,700,55,wall_charging=True,wall_connected=True,wall_for_vehicle=True,grid_total=10)
        rid=self.t.charge_session["record_id"]
        self.sample(101,700,60,wall_charging=True,wall_connected=True,wall_for_vehicle=None,grid_total=20,session_cost=99,cost_at=101)
        self.assertEqual(self.t.charge_session["record_id"],rid)
        self.assertIsNone(self.t.charge_session.get("evcc_reported_cost"))
        self.sample(102,700,61,wall_charging=True,wall_connected=True,wall_for_vehicle=True,grid_total=21,session_cost=4,cost_at=102)
        self.assertEqual(self.t.charge_session["record_id"],rid)
        self.assertEqual(self.t.charge_session["evcc_reported_cost"],4)
        self.assertEqual(self.t.charge_session["meter_delta"],0)
        self.assertTrue(self.t.charge_session["meter_partial"])
        self.sample(103,700,61,wall_charging=True,wall_connected=True,wall_for_vehicle=False,grid_total=22)
        self.assertIsNone(self.t.charge_session)
        self.assertEqual(len(self.t.charge_history),1)

    def test_identity_change_closes_old_session_without_reusing_earlier_soc(self):
        matched=dict(wall_charging=True,wall_connected=True,wall_for_vehicle=True)
        self.sample(100,700,55,**matched)
        self.sample(101,700,85,**matched)
        old_id=self.t.charge_session["record_id"]
        self.t.reconfigure_charge_sources(now=102,identity_changed=True)
        self.assertEqual(len(self.t.charge_history),1)
        self.assertEqual(self.t.park_floor_soc,85)
        self.sample(103,700,85,**matched,session_cost=10,cost_at=101)
        self.assertNotEqual(self.t.charge_session["record_id"],old_id)
        self.assertEqual(self.t.charge_session["start_soc"],85)
        self.assertIsNone(self.t.charge_session.get("evcc_reported_cost"))

    def split_evcc_fixture(self, live=True):
        matched=dict(wall_charging=True,wall_connected=True,wall_for_vehicle=True)
        self.sample(100,700,55)
        self.sample(101,700,55,**matched)
        self.sample(200,700,85,**matched)
        self.t._finish_charge()  # simulate the old reload bug
        self.sample(201,700,85,**matched,grid_total=2000,session_cost=9.5,cost_at=201)
        self.sample(202,700,86,**matched,grid_total=2001.3,session_cost=10,cost_at=202)
        older=self.t.charge_history[-1]["record_id"]
        newer=self.t.charge_session["record_id"]
        self.assertEqual(self.t.charge_session["start_soc"],55) # old overlap
        if not live:
            self.t._finish_charge()
        return older,newer

    def test_merge_overlapping_live_fragments_replays_cost_ledger_once(self):
        older,newer=self.split_evcc_fixture()
        self.assertEqual(len(self.t.ledger["events"]),1)
        self.t.merge_recent_evcc_charge(older,newer)
        self.assertEqual(len(self.t.charge_history),0)
        self.assertEqual(len(self.t.ledger["events"]),0)
        out=self.t.outputs(700,86)
        self.assertEqual(out["charge_history"],1)
        self.assertEqual(out["last_charge_evcc_reported_cost"],10)
        self.assertAlmostEqual(out["last_charge_stored"],23.188)
        self.assertAlmostEqual(out["last_charge_grid"],1.3)
        self.assertEqual(out["charges"][0]["merged_record_ids"],[older,newer])
        self.assertEqual(self.t.charge_merge_audit[-1]["older"]["record_id"],older)
        self.t._finish_charge()
        self.assertEqual(len(self.t.ledger["events"]),1)
        self.assertEqual(self.t.ledger["events"][0]["cost"],10)
        self.assertAlmostEqual(self.t.ledger["events"][0]["energy"],23.188)
        self.assertRaises(ValueError,self.t.merge_recent_evcc_charge,older,newer)

    def test_merge_closed_fragments_preserves_whole_session_bill_once(self):
        older,newer=self.split_evcc_fixture(live=False)
        self.assertEqual(len(self.t.ledger["events"]),2)
        r=self.t.merge_recent_evcc_charge(older,newer)
        self.assertEqual(len(self.t.charge_history),1)
        self.assertEqual(r["start_soc"],55)
        self.assertEqual(r["end_soc"],86)
        self.assertEqual(r["evcc_reported_cost"],10)
        self.assertAlmostEqual(r["stored_kwh"],23.188)
        self.assertEqual(len(self.t.ledger["events"]),1)
        self.assertAlmostEqual(self.t.ledger["events"][0]["energy"],23.188)
        self.assertEqual(self.t.ledger["events"][0]["cost"],10)

    def test_merge_rejects_movement_and_intervening_ledger_event_without_mutation(self):
        older,newer=self.split_evcc_fixture(live=False)
        self.t.charge_history[-1]["km"]=701
        prior=asdict(self.t)
        self.assertRaises(ValueError,self.t.merge_recent_evcc_charge,older,newer)
        self.assertEqual(asdict(self.t),prior)
        self.t.charge_history[-1]["km"]=700
        tracker.ledger.post_trip(self.t.ledger,123,200.5,85,84,74.8,5,.748)
        # Intervening trip, even if the data was appended late.
        events=self.t.ledger["events"]
        events.insert(1,events.pop())
        tracker.ledger.replay(self.t.ledger)
        prior=asdict(self.t)
        self.assertRaises(ValueError,self.t.merge_recent_evcc_charge,older,newer)
        self.assertEqual(asdict(self.t),prior)

    def test_merge_after_morning_trip_replays_exact_trip_without_double_billing(self):
        older,newer=self.split_evcc_fixture(live=True)
        matched=dict(wall_charging=True,wall_connected=True,wall_for_vehicle=True)
        self.sample(300,700,100,**matched,grid_total=2013.6,session_cost=14.5,cost_at=300)
        self.sample(301,700,100,wall_connected=False,wall_for_vehicle=True)
        self.sample(400,700,100,True)
        self.sample(500,709,99,False)
        out=self.sample(801,709,99,False)
        self.assertEqual(out["trip_consumption"],8.31)
        self.assertTrue(out["display_trip"]["low_soc_resolution"])
        old_trip={k:v for k,v in self.t.ledger["events"][-1].items() if k!="result"}
        self.assertEqual(old_trip["kind"],"trip")
        r=self.t.merge_recent_evcc_charge(older,newer,verified_grid_kwh=40.2)
        self.assertEqual(len(self.t.charge_history),1)
        self.assertEqual(r["verified_evcc_grid_kwh"],40.2)
        self.assertEqual((r["start_soc"],r["end_soc"]),(55,100))
        self.assertAlmostEqual(r["stored_kwh"],33.66)
        self.assertAlmostEqual(r["evcc_reported_cost"],14.5)
        self.assertAlmostEqual(r["observed_grid_kwh"],13.6)
        self.assertEqual(len(self.t.ledger["events"]),2)
        self.assertEqual({k:v for k,v in self.t.ledger["events"][-1].items() if k!="result"},old_trip)
        self.assertAlmostEqual(self.t.ledger["events"][0]["energy"],33.66)
        self.assertAlmostEqual(self.t.ledger["events"][0]["cost"],14.5)
        self.assertAlmostEqual(self.t.ledger["state"]["energy"],74.8*.99)
        self.assertAlmostEqual(self.t.ledger["state"]["known"],33.66*.99)

    def test_verified_grid_value_is_not_guessed_or_accepted_for_active_session(self):
        older,newer=self.split_evcc_fixture(live=True)
        previous=asdict(self.t)
        self.assertRaises(ValueError,self.t.merge_recent_evcc_charge,older,newer,26)
        self.assertEqual(asdict(self.t),previous)

    def test_merge_refuses_trip_started_before_end_even_when_appended_after(self):
        older,newer=self.split_evcc_fixture(live=False)
        tracker.ledger.post_trip(self.t.ledger,123,201,86,85,74.8,5,.748)
        prior=asdict(self.t)
        self.assertRaises(ValueError,self.t.merge_recent_evcc_charge,older,newer)
        self.assertEqual(asdict(self.t),prior)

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

    def test_phev_without_capacity_keeps_confirmed_soc_gain_without_fabricated_kwh(self):
        self.t=Tracker(capacity_kwh=None)
        def sample(t, soc, **kw):
            return self.t.observe(now=t, km=700, soc=soc, ignition=False,
                                  electric_only=False, other_price=.5, **kw)
        sample(100, 25, charging=False, plug=False)
        out=sample(110, 30, charging=False, plug=False)
        self.assertEqual(out["charge_history"],0)  # no PHEV SOC-only inference
        sample(120, 30, charging=True, plug=True)
        out=sample(220, 70, charging=True, plug=True)
        self.assertEqual(out["charge_history"],1)
        record=out["charges"][0]
        self.assertEqual((record["start_soc"],record["end_soc"]),(30,70))
        for key in ("stored_kwh","estimated_grid_kwh","estimated_cost","tariff_cost","capacity_kwh"):
            self.assertIsNone(record[key])
        sample(230,70,charging=False,plug=False)
        self.t.observe(now=240,km=700,soc=70,ignition=True,electric_only=False,charging=False,plug=False)
        self.assertEqual(len(self.t.charge_history),1)
        self.assertEqual(self.t.charge_history[0]["status"],"closed")
        self.assertFalse(self.t.ledger)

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
