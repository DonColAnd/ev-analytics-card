"""Estimated weighted-average cost of usable battery energy.

No invoice or per-electron tracing: charge costs are attributed to the usable
SOC gain; unpriced energy remains unknown. Only explicit historical corrections
replay retained events. New tariffs never reprice earlier events.
"""
from copy import deepcopy
from math import isfinite

MAX_EVENTS = 1024
EPS = 1e-7


def number(value, low=None, high=None):
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and isfinite(value) and (low is None or value >= low)
            and (high is None or value <= high))


def battery_energy(soc, capacity):
    return soc * capacity / 100 if number(soc, 0, 100) and number(capacity, 1, 200) else None


def new_ledger(now, soc, capacity, currency, opening_rate=None):
    energy = battery_energy(soc, capacity)
    if energy is None:
        return {}
    known = energy if number(opening_rate, 0, 100) else 0.0
    state = {"energy": energy, "known": known,
             "value": known * opening_rate if known else 0.0,
             "costed_km": 0.0, "total_km": 0.0, "trip_cost_total": 0.0,
             "unallocated_cost": 0.0, "last_trip": None, "last_charge": None}
    return {"version":1,"started":now,"currency":currency,
            "opening_rate":opening_rate if known else None,
            "checkpoint":state, "events":[], "state":deepcopy(state),"compacted":0}


def reconcile(state, target):
    """Unexplained loss reduces the mix, unexplained gain is unpriced."""
    if target is None:
        return
    energy = state["energy"]
    if target < energy and energy > EPS:
        fraction = max(0.0, target / energy)
        state["unallocated_cost"] += state["value"] * (1-fraction)
        state["known"] *= fraction
        state["value"] *= fraction
    state["energy"] = target
    state["known"] = min(target, max(0.0, state["known"]))
    if state["known"] < EPS:
        state["known"] = state["value"] = 0.0


def charge_value(record):
    """Return full-session cost, source. Never mistake a partial meter for a bill."""
    if not number(record.get("stored_kwh"), EPS):
        return None, "no_usable_soc_gain"
    if record.get("source") == "evcc" and number(record.get("evcc_reported_cost")):
        return record["evcc_reported_cost"], "evcc_session"
    if record.get("price_source") == "manual" and number(record.get("estimated_cost")):
        return record["estimated_cost"], "manual_tariff"
    if record.get("source") == "evcc" and number(record.get("evcc_reported_rate")) and number(record.get("estimated_grid_kwh"), EPS):
        return record["evcc_reported_rate"] * record["estimated_grid_kwh"], "evcc_rate_estimate"
    if record.get("tariff_method") == "unpriced":
        return None, "unknown_tariff"
    if number(record.get("tariff_cost")):
        return record["tariff_cost"], "observed_tariff_estimate"
    if number(record.get("estimated_cost")):
        return record["estimated_cost"], "configured_tariff_estimate"
    return None, "unknown_tariff"


def apply_event(state, event, currency):
    before, after = event.get("before"), event.get("after")
    reconcile(state, before)
    if event["kind"] == "charge":
        amount = event.get("energy")
        cost = event.get("cost") if event.get("currency") == currency else None
        if number(amount, EPS):
            state["energy"] += amount
            if number(cost):
                state["known"] += amount
                state["value"] += cost
        reconcile(state, after)
        state["last_charge"] = {"record_id":event["id"], "cost":cost if number(cost) else None,
                                "source":event["source"] if event.get("currency")==currency else "currency_mismatch",
                                "energy":amount}
        return state["last_charge"]
    km, energy = event.get("km"), event.get("energy")
    km = km if number(km, 0) else 0.0
    state["total_km"] += km
    # Capture the price of the known mix BEFORE consuming this trip. Even a
    # whole-percent SOC sensor with no observed drop has a historical price
    # basis. This metadata never allocates modelled energy to the ledger.
    mix_rate = state["value"] / state["known"] if state["known"] > EPS else None
    mix_coverage = state["known"] / state["energy"] if state["energy"] > EPS else None
    coverage, cost, known_cost = None, None, None
    if number(energy, EPS) and state["energy"] > EPS:
        # If telemetry claims more driving energy than was accounted for, the
        # excess is explicitly unpriced, never valued at the known average.
        portion = min(energy, state["energy"])
        frac = portion / state["energy"]
        known_amount = state["known"] * frac
        coverage = min(1.0, max(0.0, known_amount / energy))
        known_cost = state["value"] * frac
        state["energy"] -= portion
        state["known"] *= (1-frac)
        state["value"] *= (1-frac)
        if coverage >= 1-EPS:
            cost = known_cost
            state["costed_km"] += km
            state["trip_cost_total"] += cost
    reconcile(state, after)
    result = {"record_id":event["id"],"cost":cost,"known_cost":known_cost,
              "coverage":coverage,"km":km,"energy":energy,
              "mix_rate":mix_rate,"mix_coverage":mix_coverage,
              "cost_per_km":cost/km if cost is not None and km>0 else None}
    state["last_trip"] = result
    return result


def replay(ledger):
    state = deepcopy(ledger["checkpoint"])
    for event in ledger["events"]:
        event["result"] = apply_event(state,event,ledger["currency"])
    ledger["state"] = state


def post(ledger, event):
    if not ledger or not number(event.get("start")) or event["start"] < ledger["started"]:
        return False
    if any((e["kind"],e["id"])==(event["kind"],event["id"]) for e in ledger["events"]):
        return False
    ledger["events"].append(event)
    # Checkpoint old events to keep storage bounded without changing old totals.
    while len(ledger["events"]) > MAX_EVENTS:
        oldest = ledger["events"].pop(0)
        apply_event(ledger["checkpoint"],oldest,ledger["currency"])
        ledger["compacted"]=ledger.get("compacted",0)+1
    replay(ledger)
    return True


def exact_gain(record, capacity):
    before=battery_energy(record.get("start_soc"),capacity)
    after=battery_energy(record.get("end_soc"),capacity)
    return after-before if before is not None and after is not None and after>before else None

def post_charge(ledger, record, capacity):
    cost, source = charge_value(record)
    return post(ledger, {"kind":"charge","id":record["record_id"],"start":record["start_exact"] if "start_exact" in record else record["start"],
                         "before":battery_energy(record.get("start_soc"),capacity),
                         "after":battery_energy(record.get("end_soc"),capacity),
                         "energy":exact_gain(record,capacity),"cost":cost,"source":source,
                         "currency":record.get("currency")})


def post_trip(ledger, record_id, start, start_soc, end_soc, capacity, km, energy):
    return post(ledger, {"kind":"trip","id":record_id,"start":start,
                         "before":battery_energy(start_soc,capacity),
                         "after":battery_energy(end_soc,capacity),"km":km,"energy":energy})


def preview_trip(ledger, start, start_soc, end_soc, capacity, km, energy):
    """Preview allocation with the same rules as posting, without mutating the ledger."""
    if not ledger or not number(start) or start < ledger["started"] or not number(km, EPS):
        return None
    if not number(energy, EPS) and not (number(start_soc,0,100) and start_soc == end_soc):
        return None
    return apply_event(deepcopy(ledger["state"]), {"kind":"trip","id":None,
        "before":battery_energy(start_soc,capacity), "after":battery_energy(end_soc,capacity),
        "km":km,"energy":energy}, ledger["currency"])


def update_trip_distance(ledger, record_id, km):
    if not ledger or not number(km,0):
        return
    for event in reversed(ledger["events"]):
        if event["kind"]=="trip" and event["id"]==record_id and event["km"]!=km:
            event["km"]=km
            replay(ledger)
            return


def correct_charge(ledger, record):
    """Explicit historic correction replays only the retained event chain."""
    if not ledger:
        return
    for event in ledger["events"]:
        if event["kind"]=="charge" and event["id"]==record["record_id"]:
            event["cost"],event["source"]=charge_value(record)
            replay(ledger)
            return
    if record.get("start_exact",record.get("start",0)) >= ledger["started"]:
        raise ValueError("This charge is outside the retained cost ledger; earlier trip allocations cannot safely be changed.")


def set_opening_rate(ledger, price, currency):
    if not ledger or not number(price,0,10) or currency!=ledger["currency"]:
        raise ValueError("The opening price or currency is invalid.")
    if ledger.get("compacted",0):
        raise ValueError("The opening cost is outside the retained history and cannot be changed safely.")
    initial=ledger["checkpoint"]
    initial["known"]=initial["energy"]
    initial["value"]=initial["energy"]*price
    ledger["opening_rate"]=price
    replay(ledger)


def trip_results(ledger):
    return {e["id"]:e["result"] for e in ledger.get("events",[]) if e["kind"]=="trip"}


def estimate_trip_cost(allocation, energy, km, price, efficiency, price_currency, ledger_currency, price_source=None):
    """Display-only fallback. Never posts to the cost ledger or counts as fully priced.
    Prefer a contemporaneous/manual trip tariff, then extrapolate the known
    portion of the battery mix AT THIS TRIP (never the current tariff).
    """
    a = allocation or {}
    coverage = a.get("coverage")
    if number(a.get("cost")) and number(coverage,1-EPS,1+EPS):
        return {}
    if not number(energy,EPS) or not number(km,EPS):
        return {}
    basis, cost, currency = None, None, None
    if number(price,0,10) and number(efficiency,.5,1) and isinstance(price_currency,str) and price_currency:
        cost=energy/efficiency*price
        basis="manual_tariff" if price_source=="manual" else "replacement_tariff"
        currency=price_currency
    elif number(coverage,EPS,1) and number(a.get("known_cost")) and isinstance(ledger_currency,str) and ledger_currency:
        cost=a["known_cost"]/coverage
        basis="partial_mix"
        currency=ledger_currency
    if cost is None:
        return {}
    return {"estimated_trip_cost":round(cost,2),"estimated_trip_cost_per_100km":round(100*cost/km,2),
            "estimated_trip_currency":currency,"estimated_trip_cost_basis":basis,
            "estimated_trip_price_coverage":round(coverage*100,1) if number(coverage,0,1) else None}


def estimate_model_trip_cost(allocation, model, km, price, efficiency, price_currency, ledger_currency, price_source=None):
    """Display-only cost for a coarse-SOC trip without measured energy.

    Use a saved tariff or the known mix AT THE TRIP, never today's mix. The
    effective stored-energy rate already includes charging losses. Unknown
    portions may be extrapolated only as an explicitly labelled estimate.
    """
    if not model or not number(model.get("estimated_consumption"), EPS) or not number(km, EPS):
        return {}
    energy = model["estimated_consumption"] * km / 100
    a = allocation or {}
    known_mix = number(a.get("mix_rate")) and number(a.get("mix_coverage"),EPS,1+EPS) and isinstance(ledger_currency,str) and ledger_currency
    if known_mix and a["mix_coverage"] >= 1-EPS:
        rate, currency, basis = a["mix_rate"], ledger_currency, "modelled_mix"
    elif number(price,0,10) and number(efficiency,.5,1) and isinstance(price_currency,str) and price_currency:
        rate, currency, basis = price/efficiency, price_currency, "manual_tariff" if price_source=="manual" else "replacement_tariff"
    elif known_mix:
        rate, currency, basis = a["mix_rate"], ledger_currency, "partial_mix"
    else:
        return {}
    coverage = a.get("mix_coverage")
    return {"estimated_trip_cost":round(energy*rate,2),
            "estimated_trip_cost_per_100km":round(model["estimated_consumption"]*rate,2),
            "estimated_trip_currency":currency,"estimated_trip_cost_basis":basis,
            "estimated_trip_price_coverage":round(100*coverage,1) if number(coverage,0,1+EPS) else None}


def summary(ledger, soc=None, capacity=None, active_charge=None):
    """Preview current charge/drive balance without posting it twice."""
    if not ledger:
        return {}
    state=deepcopy(ledger["state"])
    if active_charge and active_charge.get("start_exact",active_charge.get("start",0))>=ledger["started"]:
        cost,source=charge_value(active_charge)
        charge_capacity=active_charge.get("capacity_kwh",capacity)
        apply_event(state,{"kind":"charge","id":active_charge["record_id"],"before":battery_energy(active_charge.get("start_soc"),charge_capacity),
                           "after":battery_energy(active_charge.get("end_soc"),charge_capacity),"energy":exact_gain(active_charge,charge_capacity),
                           "cost":cost,"source":source,"currency":active_charge.get("currency")},ledger["currency"])
    reconcile(state,battery_energy(soc,capacity))
    trip,charge=state["last_trip"] or {},state["last_charge"] or {}
    energy,known,value=state["energy"],state["known"],state["value"]
    coverage=known/energy if energy>EPS else None
    complete=coverage is not None and coverage>=1-EPS
    costed_km,total_km=state["costed_km"],state["total_km"]
    r=lambda n,d=2:round(n,d) if number(n) else None
    return {
        "ledger_currency":ledger["currency"], "ledger_since":ledger["started"],
        "ledger_battery_kwh":r(energy,3), "ledger_battery_value":r(value) if complete else (0.0 if energy<=EPS else None),
        "ledger_known_value":r(value), "ledger_price_coverage":r(coverage*100,1) if coverage is not None else None,
        "ledger_price_per_kwh":r(value/energy,4) if complete else None,
        "ledger_last_trip_cost":r(trip.get("cost")), "ledger_last_trip_id":trip.get("record_id"),
        "ledger_last_trip_cost_per_km":r(trip.get("cost_per_km"),4),
        "ledger_last_trip_cost_per_100km":r(trip["cost_per_km"]*100) if number(trip.get("cost_per_km")) else None,
        "ledger_last_trip_coverage":r(trip["coverage"]*100,1) if number(trip.get("coverage")) else None,
        "ledger_avg_cost_per_100km":r(state["trip_cost_total"]/costed_km*100) if costed_km>EPS else None,
        "ledger_avg_cost_per_km":r(state["trip_cost_total"]/costed_km,4) if costed_km>EPS else None,
        "ledger_total_cost":r(state["trip_cost_total"]) if costed_km>EPS else None,
        "ledger_costed_distance":r(costed_km,1), "ledger_total_distance":r(total_km,1),
        "ledger_trip_coverage":r(100*costed_km/total_km,1) if total_km>EPS else None,
        "ledger_last_charge_cost":r(charge.get("cost")), "ledger_last_charge_source":charge.get("source"),
        "ledger_unallocated_cost":r(state["unallocated_cost"]),
    }
