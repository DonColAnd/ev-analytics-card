import importlib.util
from dataclasses import asdict
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest

path = Path(__file__).parents[1] / "custom_components/ev_analytics/range_learning.py"
spec = importlib.util.spec_from_file_location("ev_range_learning_under_test", path)
model = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = model
spec.loader.exec_module(model)


class TestLearning(unittest.TestCase):
    def accept(self, learner, km, drop, temp=None):
        learner.pending={"km":km,"soc":drop,"temp":temp,"until":10}
        learner._accept_pending()

    def test_discarded_stationary_candidate_cannot_duplicate_completed_trip(self):
        m=model.RangeLearner(trips=[{"record_id": 123, "end": 100, "km": 8, "kwh": 1.496}])
        before={"trip_start_at":200, "trip_start_soc":78, "last_trip_id":123}
        current=SimpleNamespace(trip_start_at=None,last_trip_id=123,last_trip_km=8,charged_in_trip=False)
        m.observe(before,current,1000,708,78,10,False)
        self.assertIsNone(m.pending)
        self.assertEqual(len(m.trips),1)
        self.assertEqual(m.bucket_km,0)

    def test_action_correction_keeps_pending_history_during_charging(self):
        m=model.RangeLearner()
        before={"trip_start_at":100,"trip_start_soc":70,"off_since":220,"last_trip_id":None}
        current=SimpleNamespace(trip_start_at=None,last_trip_id=42,last_trip_km=8,charged_in_trip=False,
                                last_trip_soc_drop=None,last_trip_seconds=120,correction_until=1420)
        m.observe(before,current,520,708,70,10,False,False)
        self.assertEqual(m.pending["until"],1420)
        current.last_trip_km=10
        m.observe({"trip_start_at":None},current,1000,710,72,10,True,False)
        self.assertEqual(m.pending["km"],10)
        m.observe({"trip_start_at":None},current,1421,710,72,10,False,False)
        self.assertEqual([(t["km"],t["min"]) for t in m.trips],[(10,2)])

    def test_soc_grid_and_adaptive_short_trip_estimate(self):
        now=1800000000
        # Five raw, whole-percent measurements totaling 50 km and 7.48 kWh.
        m=model.RangeLearner(trips=[{"end":now-60*(6-i),"km":10,"kwh":1.496,
                                    "start_soc":90-2*i,"end_soc":88-2*i} for i in range(5)])
        m.observe_soc_resolution(96)
        m.observe_soc_resolution(95)
        self.assertEqual(m.soc_resolution,1)
        display=m.trip_display_estimate(1,9,now,74.8)
        self.assertTrue(display["low_soc_resolution"])
        self.assertAlmostEqual(display["estimated_consumption"],14.96)
        self.assertAlmostEqual(display["estimated_energy"],1.346,places=3)
        self.assertEqual(m.trip_display_estimate(5,30,now,74.8),{"low_soc_resolution":False})
        m.observe_soc_resolution(94.9)
        self.assertEqual(m.soc_resolution,.1)
        self.assertEqual(m.trip_display_estimate(1,9,now,74.8),{"low_soc_resolution":False})
        restored=model.RangeLearner.from_store(asdict(m))
        self.assertEqual(restored.soc_resolution,.1)

    def test_whole_percent_range_requires_larger_drop(self):
        m=model.RangeLearner()
        m.observe_soc_resolution(90)
        self.accept(m,25,5,5)
        self.assertEqual(m.samples,[])
        self.assertIsNone(m.qualified_charge_range(977,95,947,100))
        self.assertEqual(m.qualified_charge_range(987,90,947,100),400)
        self.assertIsNone(m.qualified_charge_range(987,None,947,100))
        self.accept(m,25,5,5)
        self.assertEqual(m.samples,[{"km":50,"soc":10,"temp":5}])
        # Do not let old lower-confidence samples qualify as learned history.
        m.samples += [{"km":25,"soc":5,"temp":5}]*2
        self.assertIsNone(m.estimate(5,304)[0])
        m.observe_soc_resolution(89.9)
        self.assertIsNotNone(m.estimate(5,304)[0])

    def test_coarse_aggregate_uses_zero_drop_distance_and_raw_energy(self):
        now=1800000000
        trips=[{"end":now-4,"km":10,"kwh":None,"start_soc":98,"end_soc":98},
               {"end":now-3,"km":20,"kwh":2.992,"start_soc":98,"end_soc":94},
               {"end":now-2,"km":20,"kwh":3.74,"start_soc":94,"end_soc":89}]
        m=model.RangeLearner(trips=trips)
        m.observe_soc_resolution(90)
        r=m.trip_display_estimate(1,9,now,74.8)
        self.assertEqual(r["reference_km"],50)
        self.assertAlmostEqual(r["reference_consumption"],13.46,places=2)
        self.assertIsNone(m.aggregate_range(now,74.8)) # 556 km exceeds validated bounds
        self.assertIsNone(trips[0]["kwh"]) # no history rewriting
        m.trips.append({"end":now-1,"km":25,"kwh":5.984,"start_soc":89,"end_soc":81})
        self.assertAlmostEqual(m.aggregate_range(now,74.8),441.2,delta=1)
        # Missing measurements are not interpreted as zero.
        m.trips.append({"end":now-.5,"km":9,"kwh":None})
        self.assertNotIn("estimated_consumption",m.trip_display_estimate(1,9,now,74.8))

    def test_temperature_and_missing(self):
        for v,u in [("unavailable","°C"),("1",""),("nan","°C"),("70","°C"),("unknown","°C")]:
            self.assertIsNone(model.outside_celsius(v,u))
        self.assertEqual(model.outside_celsius("32","°F"),0)
        self.assertEqual(model.outside_celsius("-5","°C"),-5)
        self.assertAlmostEqual(model.outside_celsius(280.15,"K"),7)

    def test_small_trips_combine_without_reusing_distance(self):
        m=model.RangeLearner()
        self.accept(m,10,2,5)
        self.accept(m,10,3,7)
        self.assertEqual(m.samples,[{"km":20,"soc":5,"temp":6}])
        self.assertIsNone(m.estimate(5)[0])
        self.accept(m,30,10,5)
        self.accept(m,30,10,5)
        result,kind,count=m.estimate(None)
        self.assertTrue(300<result<400)
        self.assertEqual((kind,count),("learned",0))
        self.assertEqual(m.bucket_km,0)

    def test_provisional_range_blends_two_samples_and_baseline_in_consumption_space(self):
        m=model.RangeLearner()
        self.accept(m,25,6,6)
        self.assertIsNone(m.estimate(6,304)[0])
        self.accept(m,25,6,6)
        result,basis,n=m.estimate(6,304)
        self.assertEqual(basis,"learning_provisional")
        self.assertEqual(n,0)
        self.assertAlmostEqual(result,100/((2*.24+100/304)/3),places=1)
        self.assertTrue(304<result<417)
        self.accept(m,25,6,6)
        self.assertEqual(m.estimate(6,304)[1],"learned_temperature")

    def test_prior_consumption_reference_uses_earlier_whole_trips_not_current_or_future(self):
        now=1800000000
        trips=[{"record_id":i,"end":now-1000+i*10,"km":10,"kwh":2} for i in range(1,6)]
        current={"record_id":6,"end":now,"km":9,"kwh":.748}
        future={"record_id":7,"end":now+10,"km":50,"kwh":30}
        reference=model.prior_consumption_reference([*trips,current,future],now,74.8,6)
        self.assertEqual(reference,{"reference_consumption":20,"reference_km":50,"reference_trips":5})
        self.assertEqual(model.prior_consumption_reference(trips[:2],now,74.8),{})
        self.assertEqual(model.prior_consumption_reference([{**r,"end":r["end"]-31*86400} for r in trips],now,74.8),{})
        self.assertEqual(model.prior_consumption_reference([*trips,{"end":now-1,"km":10,"kwh":None}],now,74.8),{})
        self.assertEqual(model.prior_consumption_reference([{**r,"kwh":.2} for r in trips],now,74.8),{})

    def test_prior_consumption_reference_weights_distance_not_mean_of_trip_rates(self):
        now=1800000000
        trips=[{"end":now-3,"km":10,"kwh":3},{"end":now-2,"km":20,"kwh":3},{"end":now-1,"km":20,"kwh":4}]
        result=model.prior_consumption_reference(trips,now,74.8)
        self.assertEqual(result["reference_consumption"],20)
        self.assertEqual(result["reference_km"],50)

    def test_implausible_samples_are_excluded(self):
        m=model.RangeLearner()
        self.accept(m,110,5,0)
        self.accept(m,20,20,0)
        self.assertEqual(m.samples,[])
        self.assertEqual(m.bucket_km,0)

    def test_temperature_uses_similar_conditions_not_assumed_derating(self):
        m=model.RangeLearner()
        for _ in range(3):
            self.accept(m,30,12,-5)
            self.accept(m,30,8,20)
        normal,_,_=m.estimate(None)
        cold,mode,count=m.estimate(-4)
        warm,wmode,_=m.estimate(20)
        self.assertEqual(mode,"learned_temperature")
        self.assertEqual(wmode,"learned_temperature")
        self.assertEqual(count,3)
        self.assertLess(cold,normal)
        self.assertLess(normal,warm)
        self.assertEqual(m.estimate(55)[1],"learned")

    def test_persistence_history_limit_and_replace_temperature_source(self):
        m=model.RangeLearner()
        for _ in range(50):
            self.accept(m,30,10,3)
        self.assertEqual(len(m.samples),40)
        same=model.RangeLearner.from_store(asdict(m))
        other=model.RangeLearner.from_store(asdict(m),False)
        self.assertEqual(same.estimate(3)[1],"learned_temperature")
        self.assertEqual(other.estimate(3),(300,"learned",0))
        self.assertEqual(len(other.samples),40)

    def test_late_odometer_correction_applied_once_before_next_trip(self):
        m=model.RangeLearner()
        was_idle={"trip_start_at":None}
        was_driving={"trip_start_at":1,"trip_start_soc":90,"charged_in_trip":False}
        live=SimpleNamespace(trip_start_at=1,last_trip_km=None,charged_in_trip=False)
        stopped=SimpleNamespace(trip_start_at=None,last_trip_km=29,charged_in_trip=False)
        m.observe(was_idle,live,1,100,90,4,False)
        m.observe(was_driving,live,100,125,81,4,False)
        m.observe(was_driving,stopped,200,129,80,4,False)
        self.assertEqual(m.samples,[])
        stopped.last_trip_km=30
        m.observe(was_idle,stopped,300,130,80,6,False)
        m.observe(was_idle,live,320,130,80,6,False)
        m.observe(was_driving,live,330,132,79,6,False)
        self.assertEqual(m.samples,[{"km":30,"soc":10,"temp":4}])

    def test_do_not_learn_from_trip_with_charge_or_invalid_endpoint(self):
        for soc,charging,charged_earlier in [(74,True,False),(74,False,True),(None,False,False)]:
            m=model.RangeLearner()
            before={"trip_start_at":1,"trip_start_soc":80,"charged_in_trip":charged_earlier}
            stopped=SimpleNamespace(trip_start_at=None,last_trip_km=25,charged_in_trip=False)
            m.observe(before,stopped,250,125,soc,None,charging)
            self.assertIsNotNone(m.pending)
            self.assertIsNone(m.pending['soc'])
            m._accept_pending()
            self.assertIsNone(m.trips[0]['kwh'])
            self.assertFalse(m.samples)

    def test_journal_is_capped_and_independent_of_learning(self):
        m=model.RangeLearner()
        for i in range(50):
            m.pending={"km":30,"soc":10,"temp":6,"until":10,"ended_at":i+1,"kwh":2.5,"minutes":20}
            m._accept_pending(learning=False)
        self.assertEqual(len(m.trips),40)
        self.assertEqual(m.trips[0]["end"],11)
        self.assertEqual(len(m.samples),0)
        restored=model.RangeLearner.from_store(asdict(m))
        self.assertEqual(restored.trips,m.trips)
        self.assertEqual(set(restored.trips[-1]),{"record_id","end","km","min","kwh","temp_c"})

    def test_late_large_correction_does_not_overstate_temperature_coverage(self):
        m=model.RangeLearner()
        m.pending={"km":30,"soc":10,"temp":6,"temp_km":10,"until":10,"ended_at":100,"kwh":2.5,"minutes":20}
        m._accept_pending()
        self.assertIsNone(m.trips[0]["temp_c"])
        self.assertIsNone(m.samples[0]["temp"])

    def test_manual_trip_price_changes_only_selected_record(self):
        m=model.RangeLearner(trips=[{"record_id":100,"end":100,"km":30,"kwh":6.0,"efficiency":.8,"currency":"EUR"},
                                         {"record_id":200,"end":200,"km":20,"kwh":4.0}])
        m.samples=[{"km":30,"soc":8,"temp":4}]
        changed=m.set_trip_price(100,.6,.9,"EUR")
        self.assertEqual(changed["cost"],4.5)
        self.assertEqual(changed["price_source"],"manual")
        self.assertEqual(m.trips[1]["kwh"],4.0)
        self.assertNotIn("cost",m.trips[1])
        self.assertEqual(m.samples,[{"km":30,"soc":8,"temp":4}])
        with self.assertRaises(ValueError): m.set_trip_price(999,.5,.9,"EUR")

    def test_old_duplicate_timestamps_get_distinct_editable_ids(self):
        old={"trips":[{"end":100,"km":10,"kwh":2},{"end":100,"km":20,"kwh":4}]}
        m=model.RangeLearner.from_store(old)
        a,b=[r["record_id"] for r in m.trips]
        self.assertNotEqual(a,b)
        m.set_trip_price(b,.5,.9,"EUR")
        self.assertNotIn("cost",m.trips[0])
        self.assertEqual(m.trips[1]["cost"],2.22)
