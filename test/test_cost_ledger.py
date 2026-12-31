import importlib.util
import sys
import unittest
from dataclasses import asdict
from pathlib import Path
from types import ModuleType

package=ModuleType("ev_cost_test_package")
package.__path__=[str(Path(__file__).parents[1]/"custom_components/ev_analytics")]
sys.modules[package.__name__]=package
from ev_cost_test_package import cost_ledger as l
from ev_cost_test_package.tracker import Tracker


def charge(rid,start,a,b,price=None,source="vehicle",evcc=None,capacity=100,efficiency=1,currency="EUR"):
    energy=(b-a)*capacity/100
    return {"record_id":rid,"start":start,"start_exact":start,"start_soc":a,"end_soc":b,
            "stored_kwh":energy,"estimated_grid_kwh":energy/efficiency,
            "estimated_cost":None if price is None else energy/efficiency*price,
            "source":source,"price_source":"configured" if price is not None else None,
            "currency":currency,"evcc_reported_cost":evcc}


class CostLedgerTests(unittest.TestCase):
    def test_weighted_mix_does_not_reprice_old_trip(self):
        ledger=l.new_ledger(0,30,100,"EUR",.5)
        l.post_charge(ledger,charge(1,1,30,100,.5),100)
        l.post_trip(ledger,11,2,100,40,100,300,60)
        self.assertAlmostEqual(l.trip_results(ledger)[11]["cost"],30)
        l.post_charge(ledger,charge(2,3,40,100,.3),100)
        self.assertEqual(l.summary(ledger,100,100)["ledger_price_per_kwh"],.38)
        l.post_trip(ledger,12,4,100,80,100,100,20)
        self.assertAlmostEqual(l.trip_results(ledger)[12]["cost"],7.6)
        self.assertAlmostEqual(l.trip_results(ledger)[11]["cost"],30)
        self.assertAlmostEqual(l.summary(ledger,80,100)["ledger_avg_cost_per_100km"],9.4)
        self.assertAlmostEqual(l.summary(ledger,80,100)["ledger_battery_value"],30.4)

    def test_evcc_total_preferred_and_losses_included_exactly_once(self):
        ledger=l.new_ledger(0,0,100,"EUR")
        r=charge(1,1,0,80,.5,"evcc",evcc=24,efficiency=.8)
        l.post_charge(ledger,r,100)
        self.assertEqual(l.summary(ledger,80,100)["ledger_price_per_kwh"],.3)
        l.post_trip(ledger,2,2,80,60,100,100,20)
        self.assertEqual(l.summary(ledger,60,100)["ledger_last_trip_cost"],6)
        self.assertEqual(l.summary(ledger,60,100)["ledger_last_charge_source"],"evcc_session")

    def test_unknown_residual_never_reported_as_free(self):
        ledger=l.new_ledger(0,30,100,"EUR")
        l.post_charge(ledger,charge(1,1,30,100,.5),100)
        v=l.summary(ledger,100,100)
        self.assertEqual(v["ledger_price_coverage"],70)
        self.assertIsNone(v["ledger_price_per_kwh"])
        l.post_trip(ledger,2,2,100,40,100,300,60)
        r=l.trip_results(ledger)[2]
        self.assertIsNone(r["cost"]);self.assertAlmostEqual(r["known_cost"],21)
        self.assertIsNone(l.summary(ledger,40,100)["ledger_avg_cost_per_km"])
        l.set_opening_rate(ledger,.5,"EUR")
        self.assertAlmostEqual(l.trip_results(ledger)[2]["cost"],30)

    def test_approximation_uses_saved_tariff_or_historic_partial_mix_without_posting(self):
        ledger=l.new_ledger(0,55,100,"EUR")
        l.post_charge(ledger,charge(1,1,55,100,None,"evcc",18),100)
        l.post_trip(ledger,2,2,100,98,100,10,2)
        r=l.trip_results(ledger)[2]
        price=l.estimate_trip_cost(r,2,10,.36,.9,"EUR","EUR","manual")
        self.assertEqual(price["estimated_trip_cost"],.8)
        self.assertEqual(price["estimated_trip_cost_basis"],"manual_tariff")
        self.assertEqual(price["estimated_trip_cost_per_100km"],8)
        rough=l.estimate_trip_cost(r,2,10,None,None,None,"EUR")
        self.assertEqual(rough["estimated_trip_cost"],.8)
        self.assertEqual(rough["estimated_trip_price_coverage"],45)
        self.assertEqual(rough["estimated_trip_cost_basis"],"partial_mix")
        self.assertIsNone(l.trip_results(ledger)[2]["cost"])
        self.assertIsNone(l.summary(ledger,98,100)["ledger_avg_cost_per_100km"])
        l.post_charge(ledger,charge(3,3,98,100,.9),100)
        self.assertEqual(l.estimate_trip_cost(l.trip_results(ledger)[2],2,10,None,None,None,"EUR"),rough)

    def test_approximation_never_invents_zero_and_actual_wins(self):
        self.assertEqual(l.estimate_trip_cost(None,2,10,None,.9,"EUR","EUR"),{})
        self.assertEqual(l.estimate_trip_cost({"cost":0,"coverage":1},2,10,.36,.9,"EUR","EUR"),{})
        self.assertEqual(l.estimate_trip_cost(None,None,10,.36,.9,"EUR","EUR"),{})
        self.assertEqual(l.estimate_trip_cost(None,2,10,0,.9,"EUR","EUR")["estimated_trip_cost"],0)

    def test_coarse_zero_drop_model_cost_uses_historical_mix_without_posting(self):
        ledger=l.new_ledger(0,55,100,"EUR")
        l.post_charge(ledger,charge(1,1,55,100,None,"evcc",18),100)
        preview=l.preview_trip(ledger,2,100,100,100,2,None)
        model={"estimated_consumption":22.58,"estimated_energy":.452}
        estimated=l.estimate_model_trip_cost(preview,model,2,None,.9,"EUR","EUR")
        self.assertEqual(estimated["estimated_trip_cost_per_100km"],9.03)
        self.assertEqual(estimated["estimated_trip_cost"],.18)
        self.assertEqual(estimated["estimated_trip_price_coverage"],45)
        self.assertEqual(estimated["estimated_trip_cost_basis"],"partial_mix")
        self.assertEqual(len(ledger["events"]),1)
        l.post_trip(ledger,2,2,100,100,100,2,None)
        self.assertEqual(l.estimate_model_trip_cost(l.trip_results(ledger)[2],model,2,None,.9,"EUR","EUR"),estimated)
        self.assertIsNone(l.summary(ledger)["ledger_last_trip_cost"])
        self.assertEqual(l.summary(ledger)["ledger_costed_distance"],0)
        l.post_trip(ledger,3,3,100,50,100,100,50)
        l.post_charge(ledger,charge(4,4,50,100,.9),100)
        self.assertEqual(l.estimate_model_trip_cost(l.trip_results(ledger)[2],model,2,None,.9,"EUR","EUR"),estimated)
        # Legacy events gain metadata on restart, without changing allocations.
        expected=l.summary(ledger)
        for e in ledger["events"]:
            if e["kind"]=="trip":
                e["result"].pop("mix_rate");e["result"].pop("mix_coverage")
        t=Tracker.from_store({"ledger":ledger},304,100)
        self.assertEqual(l.summary(t.ledger),expected)
        self.assertEqual(l.estimate_model_trip_cost(l.trip_results(t.ledger)[2],model,2,None,.9,"EUR","EUR"),estimated)

    def test_model_cost_requires_price_and_preserves_known_full_mix(self):
        model={"estimated_consumption":20}
        self.assertEqual(l.estimate_model_trip_cost(None,model,2,None,.9,"EUR","EUR"),{})
        self.assertEqual(l.estimate_model_trip_cost(None,{},2,.36,.9,"EUR","EUR"),{})
        self.assertEqual(l.estimate_model_trip_cost(None,model,2,.36,.9,"EUR","EUR")["estimated_trip_cost_per_100km"],8)
        ledger=l.new_ledger(0,100,100,"EUR",.3)
        p=l.preview_trip(ledger,1,100,100,100,2,None)
        r=l.estimate_model_trip_cost(p,model,2,.9,.9,"EUR","EUR")
        self.assertEqual(r["estimated_trip_cost_per_100km"],6)
        self.assertEqual(r["estimated_trip_cost_basis"],"modelled_mix")
        self.assertIsNone(l.preview_trip(ledger,1,100,None,100,2,None))

    def test_manual_correction_replays_only_intentional_history(self):
        ledger=l.new_ledger(0,0,100,"EUR")
        r=charge(1,1,0,100,None)
        l.post_charge(ledger,r,100)
        l.post_trip(ledger,2,2,100,40,100,300,60)
        l.post_charge(ledger,charge(3,3,40,100,.3),100)
        l.post_trip(ledger,4,4,100,80,100,100,20)
        self.assertIsNone(l.trip_results(ledger)[4]["cost"])
        corrected={**r,"price_source":"manual","estimated_cost":50,"price_per_kwh":.5}
        l.correct_charge(ledger,corrected)
        self.assertAlmostEqual(l.trip_results(ledger)[2]["cost"],30)
        self.assertAlmostEqual(l.trip_results(ledger)[4]["cost"],7.6)

    def test_zero_and_negative_evcc_cost_not_missing(self):
        for price in (0,-5):
            ledger=l.new_ledger(0,0,100,"EUR")
            l.post_charge(ledger,charge(1,1,0,50,.5,"evcc",price),100)
            l.post_trip(ledger,2,2,50,25,100,100,25)
            self.assertEqual(l.summary(ledger,25,100)["ledger_last_trip_cost"],price/2)

    def test_other_currency_and_unknown_suspicious_gain(self):
        ledger=l.new_ledger(0,50,100,"EUR",.5)
        l.post_charge(ledger,charge(1,1,50,100,.25,currency="USD"),100)
        self.assertEqual(l.summary(ledger,100,100)["ledger_price_coverage"],50)
        self.assertIsNone(l.summary(ledger,100,100)["ledger_battery_value"])
        self.assertEqual(l.summary(ledger,100,100)["ledger_last_charge_source"],"currency_mismatch")

    def test_live_preview_does_not_double_count_storage(self):
        ledger=l.new_ledger(0,40,100,"EUR",.5);r=charge(1,1,40,100,.3)
        for _ in range(3):
            self.assertEqual(l.summary(ledger,100,100,r)["ledger_price_per_kwh"],.38)
        self.assertEqual(ledger["events"],[])
        l.post_charge(ledger,r,100);self.assertEqual(l.summary(ledger,100,100)["ledger_price_per_kwh"],.38)
        self.assertFalse(l.post_charge(ledger,r,100))

    def test_charge_tariff_change_applies_only_to_next_observed_increment(self):
        t=Tracker(capacity_kwh=100)
        t.observe(now=0,km=0,soc=40,ignition=False,opening_rate=.5,efficiency=1,other_price=.5)
        t.observe(now=1,km=0,soc=40,ignition=False,charging=True,efficiency=1,other_price=.5)
        t.observe(now=2,km=0,soc=60,ignition=False,charging=True,efficiency=1,other_price=.5)
        t.observe(now=3,km=0,soc=60,ignition=False,charging=True,efficiency=1,other_price=.3)
        t.observe(now=4,km=0,soc=100,ignition=False,charging=True,efficiency=1,other_price=.3)
        t.observe(now=5,km=0,soc=100,ignition=True,charging=False,efficiency=1,other_price=.3)
        self.assertAlmostEqual(t.charge_history[-1]["tariff_cost"],22)
        self.assertAlmostEqual(l.summary(t.ledger,100,100)["ledger_price_per_kwh"],.42)

    def test_tracker_persists_mix_and_corrected_distance(self):
        t=Tracker(capacity_kwh=100)
        t.observe(now=0,km=0,soc=100,ignition=False,opening_rate=.5,efficiency=1)
        t.observe(now=1,km=0,soc=100,ignition=True,efficiency=1)
        t.observe(now=20,km=20,soc=95,ignition=False,efficiency=1)
        t.observe(now=321,km=20,soc=95,ignition=False,efficiency=1)
        v=t.observe(now=330,km=25,soc=95,ignition=False,efficiency=1)
        self.assertEqual(v["ledger_last_trip_cost"],2.5)
        self.assertEqual(v["ledger_last_trip_cost_per_100km"],10)
        restored=Tracker.from_store(asdict(t),304,100)
        self.assertEqual(restored.outputs(25,95)["ledger_last_trip_cost"],2.5)

    def test_upgrade_does_not_import_cost_without_provenance(self):
        t=Tracker.from_store({"last_soc":80,"charge_history":[charge(1,1,20,80,.3)]},304,100)
        v=t.observe(now=100,km=0,soc=80,ignition=False)
        self.assertEqual(v["ledger_price_coverage"],0)
        self.assertIsNone(v["ledger_price_per_kwh"])
        self.assertEqual(t.ledger["events"],[])

    def test_checkpoint_compaction_preserves_costs(self):
        old=l.MAX_EVENTS
        try:
            l.MAX_EVENTS=2
            ledger=l.new_ledger(0,100,100,"EUR",.5)
            for i in range(1,5):l.post_trip(ledger,i,i,100-10*(i-1),100-10*i,100,100,10)
            v=l.summary(ledger,60,100)
            self.assertEqual(v["ledger_total_cost"],20)
            self.assertEqual(v["ledger_avg_cost_per_100km"],5)
            self.assertEqual(v["ledger_battery_value"],30)
            self.assertEqual(len(ledger["events"]),2)
            with self.assertRaises(ValueError):l.set_opening_rate(ledger,.6,"EUR")
        finally:l.MAX_EVENTS=old
