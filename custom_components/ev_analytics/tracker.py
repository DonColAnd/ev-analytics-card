"""Pure, persisted EV trip, charge and range logic."""
from dataclasses import dataclass, field, fields
from copy import deepcopy
from math import isfinite
from . import cost_ledger as ledger

RANGE_MIN = 150.0
RANGE_MAX = 500.0
DIST_MIN = 20.0
SOC_MIN = 5.0
STOP_DELAY = 300.0
CORRECTION_WINDOW = 300.0
ACTION_CORRECTION_WINDOW = 900.0
PARK_TOLERANCE_KM = 0.1
INFERRED_RISE = 2.0
MAX_CHARGES = 40


def valid(value, low=0.0, high=None):
    return (
        isinstance(value, (int, float)) and not isinstance(value, bool)
        and isfinite(value) and value >= low and (high is None or value <= high)
    )

def reported_fuel_percent(value, unit):
    """The vehicle's tank sender can report values over nominal 100% after filling.
    Preserve the reading; only the visual gauge, not the sensor, is capped.
    """
    return value if unit in ("%", None) and valid(value) else None

def display_trip_metrics(display, electric_only):
    """Numeric Recorder states for the overview; never mutate trip or ledger."""
    d = display or {}
    distance = d.get("km")
    duration = d.get("min")
    raw = d.get("consumption")
    model = d.get("estimated_consumption")
    modeled = electric_only and valid(model)
    consumption = model if modeled else raw
    rate = d.get("cost_per_100km")
    currency = d.get("currency")
    if not ledger.number(rate):
        rate, currency = d.get("estimated_trip_cost_per_100km"), d.get("estimated_trip_currency")
    if not (ledger.number(rate) and isinstance(currency, str) and currency):
        rate, currency = None, None
    if modeled and valid(raw) and raw > 0 and valid(distance) and distance > 0 and rate is not None:
        rate = rate * model / raw
    return {
        "display_trip_distance": distance if valid(distance) else None,
        "display_trip_duration": duration if valid(duration) else None,
        "display_trip_consumption": consumption if electric_only and valid(consumption) else None,
        "display_trip_cost_rate": round(rate, 4) if electric_only and rate is not None else None,
        "display_trip_cost_currency": currency if electric_only else None,
    }


@dataclass
class Tracker:
    fallback_km: float = 304.0
    capacity_kwh: float | None = 74.8
    last_soc: float | None = None
    ref_km: float | None = None
    ref_soc: float | None = None
    full_range: float | None = None
    trip_start_km: float | None = None
    trip_start_soc: float | None = None
    trip_start_at: float | None = None
    off_since: float | None = None
    correction_start: float | None = None
    correction_until: float | None = None
    last_trip_km: float | None = None
    last_trip_kwh: float | None = None
    last_trip_seconds: float | None = None
    known_trip_energy_kwh: float | None = None
    charged_in_trip: bool = False
    trip_stop_soc: float | None = None
    last_trip_soc_drop: float | None = None
    last_trip_cost: float | None = None
    last_trip_currency: str | None = None
    last_trip_end: int | None = None
    last_trip_id: int | None = None
    charge_seq: int = 0
    last_trip_efficiency: float | None = None
    last_trip_price: float | None = None
    last_km: float | None = None
    park_km: float | None = None
    park_floor_soc: float | None = None
    charge_session: dict | None = None
    charge_history: list = field(default_factory=list)
    ref_source: str | None = None
    ref_at: float | None = None
    ledger: dict = field(default_factory=dict)
    charge_merge_audit: list = field(default_factory=list)

    @classmethod
    def from_store(cls, data, fallback_km, capacity_kwh):
        keys = {f.name for f in fields(cls)} - {"fallback_km", "capacity_kwh"}
        obj = cls(**{k: v for k, v in (data or {}).items() if k in keys},
                  fallback_km=fallback_km, capacity_kwh=capacity_kwh)
        if not valid(obj.full_range, RANGE_MIN, RANGE_MAX):
            obj.full_range = None
        if obj.ref_soc is not None and not obj.ref_source:
            obj.ref_source = "legacy"
        obj.charge_history = obj.charge_history[-MAX_CHARGES:]
        used = set()
        for record in obj.charge_history + ([obj.charge_session] if obj.charge_session else []):
            rid=record.get("record_id")
            if not isinstance(rid,int) or rid<=0 or rid in used:
                rid=max(int(record.get("start",0)*1000),obj.charge_seq+1)
                while rid in used:
                    rid+=1
                record["record_id"]=rid
            used.add(rid)
            obj.charge_seq=max(obj.charge_seq,rid)
        # Rebuild metadata for historical events on upgrade without changing
        # the recorded SOC, prices, distances or allocation rules.
        if obj.ledger and any(e["kind"] == "trip" and "mix_rate" not in e.get("result", {}) for e in obj.ledger.get("events", [])):
            ledger.replay(obj.ledger)
        return obj

    def restore_last_valid_trip(self, trips):
        """Repair legacy empty last-trip snapshots from this vehicle's own log.

        Only the last-trip pointer is repaired; history, learning and ledger are
        not replayed. A valid (possibly still being corrected) trip wins.
        """
        if valid(self.last_trip_km) and self.last_trip_km > 0:
            return False
        candidates = [r for r in trips if isinstance(r, dict)
                      and valid(r.get("km")) and r["km"] > 0
                      and valid(r.get("end"), 1)
                      and isinstance(r.get("record_id"), int) and r["record_id"] > 0]
        if not candidates and self.last_trip_km is None:
            return False
        r = max(candidates, key=lambda x: (x["end"], x["record_id"])) if candidates else {}
        self.last_trip_id = r.get("record_id")
        self.last_trip_end = r.get("end")
        self.last_trip_km = r.get("km")
        self.last_trip_seconds = r["min"] * 60 if valid(r.get("min")) else None
        self.last_trip_kwh = r["kwh"] if valid(r.get("kwh")) and r["kwh"] > 0 else None
        start, end = r.get("start_soc"), r.get("end_soc")
        self.last_trip_soc_drop = start-end if valid(start, 0, 100) and valid(end, 0, 100) and start >= end else None
        self.last_trip_cost = r["cost"] if ledger.number(r.get("cost")) else None
        self.last_trip_price = r["price_per_kwh"] if valid(r.get("price_per_kwh")) else None
        self.last_trip_efficiency = r["efficiency"] if valid(r.get("efficiency"), .5, 1) else None
        self.last_trip_currency = r["currency"] if isinstance(r.get("currency"), str) else None
        # The correction pointer, if present, belonged to the discarded record.
        self.correction_start = self.correction_until = None
        return True

    def mark_charge(self, km, soc, now=None):
        """User correction, not an observed charging session."""
        self._finish_charge()
        self.ref_km, self.ref_soc = km, soc
        self.ref_source, self.ref_at = "manual", now
        self.park_km, self.park_floor_soc = None, None

    def _record(self, session):
        """Derived accounting, not an EVCC invoice. All costs keep their currency."""
        gain = session["end_soc"] - session["start_soc"] if (
            session["start_soc"] is not None and session["end_soc"] is not None) else None
        stored = gain * session["capacity"] / 100 if gain is not None and gain > 0 and valid(session.get("capacity"),1,200) else None
        meter = session["meter_delta"] if session["meter_good"] and session["meter_delta"] > 0 else None
        estimated_grid = stored / session["efficiency"] if stored is not None and session["efficiency"] else None
        # Observed meter energy can omit the first/last interval; never call it a full bill.
        # The complete-session cost is always an estimate even when meter data exists.
        cost = estimated_grid * session["price"] if estimated_grid is not None and session["price"] is not None else None
        confirmed_soc_gain = (not valid(session.get("capacity"),1,200) and valid(gain,.001)
                              and session["source"] in ("vehicle","evcc"))
        if stored is None and meter is None and session.get("evcc_reported_cost") is None and not confirmed_soc_gain:
            return None
        return {"record_id": session["record_id"], "start": session["start"], "start_exact":session.get("start_exact",session["start"]), "end": session["end"], "km": session["km"],
                "source": session["source"], "status": session["status"],
                "start_soc": session["start_soc"], "end_soc": session["end_soc"],
                "stored_kwh": round(stored, 3) if stored is not None else None,
                "observed_grid_kwh": round(meter, 3) if meter is not None else None,
                "meter_partial": bool(session.get("meter_partial")),
                "merged_record_ids": session.get("merged_record_ids", []),
                "estimated_grid_kwh": round(estimated_grid, 3) if estimated_grid is not None else None,
                "estimated_cost": round(cost, 2) if cost is not None else None,
                "observed_cost": round(meter*session["price"],2) if meter is not None and session["price"] is not None else None,
                "currency": session["currency"], "price_per_kwh": session["price"],
                "price_source": session.get("price_source","configured" if session["price"] is not None else None),
                "efficiency": session["efficiency"], "capacity_kwh":session["capacity"],
                "evcc_reported_cost": session.get("evcc_reported_cost"),
                "evcc_reported_rate": session.get("evcc_reported_rate"),
                "evcc_pv_share": session.get("evcc_pv_share"),
                "tariff_cost":session.get("tariff_cost") if session.get("tariff_known") else None,
                "tariff_method":("observed" if session.get("tariff_known") else "unpriced") if "tariff_known" in session else None}

    def _finish_charge(self):
        if self.charge_session is not None:
            self.charge_session["status"] = "closed"
            record = self._record(self.charge_session)
            if record:
                self.charge_history = (self.charge_history + [record])[-MAX_CHARGES:]
                ledger.post_charge(self.ledger,record,self.charge_session["capacity"])
            self.charge_session = None

    def _open_charge(self, now, km, baseline, source, meter, price, efficiency, currency):
        self.charge_seq=max(round(now*1000),self.charge_seq+1)
        self.charge_session = {"record_id":self.charge_seq,"start": round(now), "end": round(now), "km": km,
            "source": source, "status": "observed", "start_soc": baseline, "end_soc": baseline, "start_exact":now,
            "tariff_soc":baseline,"tariff_rate":price,"tariff_cost":0.0,"tariff_known":valid(self.capacity_kwh,1,200),
            "meter_last": meter if source == "evcc" else None, "meter_good": source == "evcc" and meter is not None,
            "meter_delta": 0.0, "meter_partial":source=="evcc" and meter is None, "capacity": self.capacity_kwh, "efficiency": efficiency,
            "price": price, "currency": currency, "wall_unplugged": False, "plug_unplugged": False,
            "cost_capture_after": now, "price_source": "configured" if price is not None else None}

    def reconfigure_charge_sources(self, *, now, identity_changed=False, meter_changed=False,
                                   cost_changed=False, rate_changed=False, pv_changed=False):
        """Keep the physical plug-in session; only rebase changed measurement sources."""
        active=self.charge_session
        if not active:
            return False
        if identity_changed:
            # A different wallbox/vehicle association is not the same proven session.
            self.park_km,self.park_floor_soc=active["km"],active.get("end_soc")
            self._finish_charge()
            return True
        if meter_changed:
            if not active.get("meter_good"):
                active["meter_delta"]=0.0
            active.update(meter_last=None,meter_good=True,meter_rebase=True,meter_partial=True)
        if cost_changed:
            active.pop("evcc_reported_cost",None)
        if rate_changed:
            active.pop("evcc_reported_rate",None)
        # Capture EVCC's cumulative session price only if the new entity has
        # actually updated since this physical session began, and matches the car.
        if pv_changed:
            active.pop("evcc_pv_share",None)
            active["pv_capture_after"]=now
        return meter_changed or cost_changed or rate_changed or pv_changed

    def merge_recent_evcc_charge(self, older_id, newer_id, verified_grid_kwh=None):
        """Explicit correction of the two newest fragments of ONE physical session.
        Keep SOC endpoints, valid meter intervals and the newest whole-session
        EVCC bill. Never sum overlapping SOC gains or cumulative EVCC prices.
        """
        if older_id==newer_id:
            raise ValueError("Select two different recent EVCC charging records.")
        active=self.charge_session
        live=active is not None
        if live:
            if not self.charge_history or active.get("record_id")!=newer_id or self.charge_history[-1].get("record_id")!=older_id:
                raise ValueError("Only the newest two consecutive EVCC records can be combined.")
            older=self.charge_history[-1]
            newer=self._record(active)
        else:
            if len(self.charge_history)<2 or [r.get("record_id") for r in self.charge_history[-2:]]!=[older_id,newer_id]:
                raise ValueError("Only the newest two consecutive EVCC records can be combined.")
            older,newer=self.charge_history[-2:]
        if not newer or any(r.get("source")!="evcc" for r in (older,newer)):
            raise ValueError("Both records must be EVCC charging sessions.")
        a,b,c,d=(older.get("start_soc"),older.get("end_soc"),newer.get("start_soc"),newer.get("end_soc"))
        if not all(valid(x,0,100) for x in (a,b,c,d)) or not a<=b<=d or not c<=d or not (abs(c-a)<=.1 or abs(c-b)<=1):
            raise ValueError("The SOC endpoints do not support one continuous charge.")
        if not all(valid(r.get("km")) for r in (older,newer)) or abs(older["km"]-newer["km"])>PARK_TOLERANCE_KM:
            raise ValueError("The odometer changed between the records.")
        if not all(valid(x) for x in (older.get("start"),older.get("end"),newer.get("start"),newer.get("end"))) or not older["start"]<=older["end"]<=newer["start"]<=newer["end"] or newer["start"]-older["end"]>1800:
            raise ValueError("Records are not consecutive in time.")
        capacity,efficiency=older.get("capacity_kwh"),older.get("efficiency")
        if not valid(capacity,1,200) or not valid(efficiency,.5,1) or newer.get("capacity_kwh")!=capacity or newer.get("efficiency")!=efficiency or older.get("currency")!=newer.get("currency"):
            raise ValueError("Battery capacity, charging efficiency and currency must match.")
        # The charge pair must be adjacent in the retained ledger. Closed
        # records can have later trips: keep and replay these exact events.
        # A trip between the fragments, a later charge, or compaction remains
        # a hard refusal. No price or energy of a trip is edited.
        new_ledger=deepcopy(self.ledger)
        removed=[]
        suffix=[]
        if new_ledger:
            expected=[older_id] if live else [older_id,newer_id]
            events=new_ledger["events"]
            matches=[i for i in range(len(events)-len(expected)+1)
                     if [(e.get("kind"),e.get("id")) for e in events[i:i+len(expected)]]==[("charge",rid) for rid in expected]]
            if len(matches)!=1:
                raise ValueError("The battery cost ledger has intervening or unavailable entries. Automatic repair is unsafe.")
            index=matches[0]
            cut=index+len(expected)
            suffix=deepcopy(events[cut:])
            if (live and suffix) or any(e.get("kind")!="trip" or not valid(e.get("start")) or e["start"]<newer["end"] for e in suffix):
                raise ValueError("Later ledger events do not form an unambiguous sequence of trips.")
            if any(a["start"]>b["start"] for a,b in zip(suffix,suffix[1:])):
                raise ValueError("Later ledger events are out of chronological order.")
            removed=deepcopy(events[index:cut])
            del events[index:]
            ledger.replay(new_ledger)
        # Sum only disjoint measured meter windows. The SOC range is the union,
        # not the sum, because old reconfiguration reused the original SOC baseline.
        measured=[r["observed_grid_kwh"] for r in (older,newer) if valid(r.get("observed_grid_kwh"))]
        meter_delta=sum(measured)
        contiguous=abs(c-b)<=.1
        tariff_known=contiguous and all(r.get("tariff_method")=="observed" and ledger.number(r.get("tariff_cost")) for r in (older,newer))
        tariff_cost=sum(r["tariff_cost"] for r in (older,newer)) if tariff_known else None
        stored=(d-a)*capacity/100
        grid=stored/efficiency
        if verified_grid_kwh is not None:
            if live or not valid(verified_grid_kwh,0.5*stored,2*stored) or verified_grid_kwh+0.1<meter_delta:
                raise ValueError("A verified full-session grid reading must be for the closed charge and consistent with its energy.")
        merged=deepcopy(newer)
        lineage=list(dict.fromkeys([*older.get("merged_record_ids",[]),older_id,*newer.get("merged_record_ids",[]),newer_id]))
        merged.update(record_id=older_id,start=older["start"],start_exact=older.get("start_exact",older["start"]),
                      start_soc=a,end_soc=d,stored_kwh=round(stored,3) if stored>0 else None,
                      estimated_grid_kwh=round(grid,3) if stored>0 else None,
                      observed_grid_kwh=round(meter_delta,3) if meter_delta>0 else None,
                      observed_cost=None,estimated_cost=round(tariff_cost,2) if tariff_known else None,
                      tariff_method="observed" if tariff_known else "unpriced",tariff_cost=tariff_cost,
                      meter_partial=True,merged_record_ids=lineage)
        if verified_grid_kwh is not None:
            merged["verified_evcc_grid_kwh"]=round(verified_grid_kwh,3)
        resulting_session=None
        if live:
            resulting_session=deepcopy(active)
            resulting_session.update(record_id=older_id,start=merged["start"],start_exact=merged["start_exact"],
                start_soc=a,end_soc=d,tariff_cost=tariff_cost or 0.0,tariff_known=tariff_known,
                tariff_soc=d,meter_good=bool(active.get("meter_good") or meter_delta>0),
                meter_delta=meter_delta,meter_partial=True,merged_record_ids=lineage)
            if not active.get("meter_good") and meter_delta>0:
                resulting_session.update(meter_last=None,meter_rebase=True)
            new_history=self.charge_history[:-1]
        else:
            if new_ledger and not ledger.post_charge(new_ledger,merged,capacity):
                raise ValueError("Could not replace the two ledger events safely.")
            if new_ledger and suffix:
                new_ledger["events"].extend(suffix)
                ledger.replay(new_ledger)
            new_history=self.charge_history[:-2]+[merged]
        audit={"older":deepcopy(older),"newer":deepcopy(newer),"ledger_events":removed}
        if live:
            audit["active_snapshot"]=deepcopy(active)
        # Commit only after every validation and ledger replay succeeded.
        self.ledger=new_ledger
        self.charge_history=new_history
        self.charge_session=resulting_session
        self.charge_merge_audit=(self.charge_merge_audit+[audit])[-10:]
        return merged


    def _accrue_tariff(self, session, soc, rate, currency):
        """Estimate interval charge cost using the price held before the observation.
        An observed SOC jump is not a precise billing meter; EVCC total wins.
        """
        if "tariff_soc" not in session:
            session.update(tariff_soc=session.get("start_soc"),tariff_rate=session.get("price"),
                           tariff_cost=0.0,tariff_known=True)
        last=session["tariff_soc"]
        if soc is not None:
            if last is None:
                session["tariff_soc"]=soc
            elif soc>last:
                previous=session.get("tariff_rate")
                efficiency=session.get("efficiency")
                if not valid(previous,-10,10) or not valid(efficiency,.5,1) or not valid(session.get("capacity"),1,200) or session.get("currency")!=currency:
                    session["tariff_known"]=False
                elif session["tariff_known"]:
                    session["tariff_cost"]+=(soc-last)*session["capacity"]/100/efficiency*previous
                session["tariff_soc"]=soc
        session["tariff_rate"]=rate

    def _observe_charge(self, *, now, km, soc, ignition, phone, charging, wall_charging,
                        wall_connected, plug, wall_for_vehicle, meter, home_price, other_price, efficiency, currency,
                        session_cost=None, session_rate=None, cost_at=None, rate_at=None, pv_share=None, pv_at=None, infer_soc=True):
        explicit_home = wall_charging is True and wall_for_vehicle and wall_connected is not False
        explicit_vehicle = charging is True
        explicit = explicit_home or explicit_vehicle
        parked = ignition is False and (phone is not True or explicit)
        same_place = km is not None and self.park_km is not None and abs(km-self.park_km) <= PARK_TOLERANCE_KM
        active = self.charge_session
        # The first wake-up sample may already say "ready", after a long parked
        # period. Accept its SOC gain only if the odometer still matches the
        # previously observed parking position and no trip has started.
        if (infer_soc and ignition is True and self.trip_start_at is None and same_place and not explicit
                and soc is not None and self.park_floor_soc is not None
                and soc-self.park_floor_soc >= INFERRED_RISE):
            if active is None:
                self._open_charge(now, km, self.park_floor_soc, "soc_inferred", None,
                                  other_price, efficiency, currency)
                active = self.charge_session
            if active["end_soc"] is not None and soc > active["end_soc"]:
                self._accrue_tariff(active,soc,other_price if active["source"]!="evcc" else home_price,currency)
                active["end_soc"], active["end"] = soc, round(now)
                self.ref_km, self.ref_soc = active["km"], soc
                self.ref_source, self.ref_at = active["source"], active["end"]
        # A different car charging at the wallbox cannot extend this car's
        # meter window or turn an inferred non-EVCC charge into a home charge.
        if active is not None and active["source"] == "evcc" and wall_charging is True and wall_for_vehicle is False:
            self._finish_charge()
            active = None
            self.park_km, self.park_floor_soc = km, soc
        elif active is not None and active["source"] == "evcc" and wall_for_vehicle is None and active.get("meter_last") is not None:
            # A temporary missing identity cannot establish whose energy was
            # measured. Retain proven intervals, but do not bridge the gap.
            if not active.get("meter_good"):
                active["meter_delta"]=0.0
            active.update(meter_last=None,meter_good=True,meter_rebase=True,meter_partial=True)
        # An unknown state is not evidence of movement or unplugging.
        late_odo = (active is not None and km is not None and km >= active["km"]
                    and ignition is False and phone is not True and self.correction_until is not None
                    and now <= self.correction_until and self.correction_start is not None
                    and self.trip_start_at is None)
        moved = ignition is True or (km is not None and active is not None
                    and abs(km-active["km"]) > PARK_TOLERANCE_KM
                    and not (explicit and ignition is False) and not late_odo)
        if moved:
            self._finish_charge()
            self.park_km = self.park_floor_soc = None
            active = None
        if not parked:
            if ignition is True or phone is True:
                self.park_km = self.park_floor_soc = None
            return explicit

        # Do not infer charging from a SOC change during a trip's delayed stop.
        # Explicit charging remains sufficient evidence while the car is stopped.
        if self.trip_start_at is not None and self.off_since is None and not explicit:
            return explicit
        if km is None:
            return explicit
        if active is not None and explicit:
            new_connection = (explicit_home and active.get("wall_unplugged")) or (
                explicit_vehicle and plug is True and active.get("plug_unplugged"))
            if new_connection:
                self._finish_charge()
                active = None
                self.park_km, self.park_floor_soc = km, self.last_soc if self.last_soc is not None else soc
                same_place = True
        if active is None:
            if not same_place:
                self.park_km, self.park_floor_soc = km, soc
            elif soc is not None and (self.park_floor_soc is None or soc < self.park_floor_soc):
                self.park_floor_soc = soc
            inferred = (infer_soc and same_place and soc is not None and self.park_floor_soc is not None
                        and soc-self.park_floor_soc >= INFERRED_RISE)
            if explicit or inferred:
                source = "evcc" if explicit_home else "vehicle" if explicit_vehicle else "soc_inferred"
                baseline = self.park_floor_soc if infer_soc else soc
                self._open_charge(now, km, baseline, source, meter,
                                  home_price if source=="evcc" else other_price, efficiency, currency)
                active = self.charge_session
        if active is None:
            return explicit
        if explicit_vehicle and active["source"] == "soc_inferred":
            active["source"] = "vehicle"
        if explicit_home and active["source"] != "evcc":
            # SOC was detected before EVCC reported the car. Meter coverage begins only now.
            active.update(source="evcc", meter_last=meter, meter_good=meter is not None, meter_delta=0.0, meter_partial=True, cost_capture_after=now)
            if active.get("tariff_soc") != active.get("start_soc"):
                active["tariff_known"]=False
            active["tariff_rate"]=home_price
            if active.get("price_source") != "manual":
                active.update(price=home_price, price_source="configured" if home_price is not None else None)
        if active["source"] == "evcc":
            if wall_connected is False:
                active["wall_unplugged"] = True
                active["status"] = "awaiting_late_soc"
            if wall_for_vehicle and (wall_connected is True or wall_charging is True) and wall_connected is not False and not active["wall_unplugged"]:
                # Only capture a genuinely updated EVCC session reading during
                # this matched connection. The previous session's stale cost
                # and a cost reset after unplugging must not be attributed here.
                capture_after = active.get("cost_capture_after", active["start"])
                for key, value, updated in (("evcc_reported_cost",session_cost,cost_at),
                                            ("evcc_reported_rate",session_rate,rate_at)):
                    if currency==active["currency"] and valid(value,-1000000,1000000) and valid(updated,capture_after,now):
                        if not (value==0 and active.get(key) not in (0,None) and wall_charging is not True):
                            active[key] = value
                if valid(pv_share, 0, 100) and valid(pv_at, max(capture_after, active.get("start_exact", active["start"]), active.get("pv_capture_after", 0)), now):
                    # Ignore a zero reset while charging is paused or complete.
                    if wall_charging is True or pv_share != 0:
                        active["evcc_pv_share"] = pv_share
                if valid(meter) and active.get("meter_rebase"):
                    # First observation of a changed cumulative source is only a
                    # baseline. Never subtract readings from different meters.
                    active.update(meter_last=meter,meter_good=True,meter_rebase=False)
                elif valid(meter) and valid(active["meter_last"]) and active["meter_good"]:
                    delta = meter - active["meter_last"]
                    if delta < 0:
                        active["meter_good"] = False
                    else:
                        active["meter_delta"] += delta
                        if delta > 0:
                            active["end"] = round(now)
                    active["meter_last"] = meter
                elif valid(meter) and active.get("meter_last") is None:
                    active.update(meter_last=meter,meter_good=True,meter_partial=True)
                elif meter is None:
                    # Missing samples do not imply zero; a cumulative meter can recover.
                    pass
        if plug is False and not explicit_vehicle and active["source"] == "vehicle":
            active["plug_unplugged"] = True
            active["status"] = "awaiting_late_soc"
        if (explicit and ignition is False or late_odo) and km >= active["km"]:
            # Charging confirms the car is stationary. A delayed odometer can
            # correct the same charging reference, never create another session.
            active["km"] = km
            self.park_km = km
            if active["end_soc"] is not None and active["start_soc"] is not None and active["end_soc"] > active["start_soc"]:
                self.ref_km = km
        self._accrue_tariff(active,soc,home_price if active["source"]=="evcc" else other_price,currency)
        if soc is not None:
            if active["start_soc"] is None:
                active["start_soc"] = active["end_soc"] = soc
            elif active["end_soc"] is None or soc > active["end_soc"]:
                active["end_soc"] = soc
                active["end"] = round(now)
            if active["end_soc"] > active["start_soc"]:
                self.ref_km, self.ref_soc = active["km"], active["end_soc"]
                self.ref_source, self.ref_at = active["source"], active["end"]
        return explicit or active["source"] == "soc_inferred"

    def observe(self, *, now, km, soc, ignition, phone=None, charging=None,
                wall_charging=None, wall_connected=None, plug=None,
                wall_for_vehicle=False, grid_total=None, home_price=None,
                other_price=None, driving_price=None, efficiency=.9, currency="EUR",
                session_cost=None, session_rate=None, cost_at=None, rate_at=None, opening_rate=None,
                pv_share=None, pv_at=None, electric_only=True, plug_in=True,
                delayed_action_telemetry=False):
        if not valid(km):
            km = None
        if not valid(soc, 0, 100):
            soc = None
        if electric_only and not self.ledger and soc is not None:
            self.ledger=ledger.new_ledger(now,soc,self.capacity_kwh,currency,opening_rate)
        meter = grid_total if valid(grid_total) else None
        efficiency = efficiency if valid(efficiency,.5,1) else None
        home_price = home_price if valid(home_price,-10,10) else None
        other_price = other_price if valid(other_price,-10,10) else None
        driving_price = driving_price if valid(driving_price) else None
        explicit = self._observe_charge(now=now, km=km, soc=soc, ignition=ignition, phone=phone,
            charging=charging, wall_charging=wall_charging, wall_connected=wall_connected,
            plug=plug, wall_for_vehicle=wall_for_vehicle, meter=meter, home_price=home_price,
            other_price=other_price, efficiency=efficiency, currency=currency,
            session_cost=session_cost, session_rate=session_rate, cost_at=cost_at, rate_at=rate_at,
            pv_share=pv_share, pv_at=pv_at, infer_soc=electric_only) if plug_in else False

        active_signal = ignition is True or phone is True
        stopped_signal = ignition is False and (phone is not True or explicit)
        correction_window = ACTION_CORRECTION_WINDOW if delayed_action_telemetry else CORRECTION_WINDOW
        # When the push source goes ready again after a confirmed stop, an
        # unresolved zero-distance candidate must not absorb the next drive.
        # A reading received at the new start cannot be assigned reliably.
        if (delayed_action_telemetry and self.trip_start_at is not None
                and self.off_since is not None and now-self.off_since >= STOP_DELAY
                and (active_signal or now-self.off_since > STOP_DELAY+correction_window)
                and self.last_km == self.trip_start_km):
            self.trip_start_km = self.trip_start_soc = self.trip_start_at = self.off_since = self.trip_stop_soc = None
            self.correction_start = self.correction_until = None
            self.charged_in_trip = False
        if self.trip_start_at is None and active_signal and not explicit and km is not None:
            self.trip_start_km, self.trip_start_soc, self.trip_start_at = km, soc, now
            self.correction_start = self.correction_until = self.off_since = None
            self.trip_stop_soc = None
            self.charged_in_trip = False
        elif self.trip_start_at is not None:
            if not stopped_signal:
                self.off_since = self.trip_stop_soc = None
                if explicit:
                    self.charged_in_trip = True
            else:
                if self.off_since is None:
                    self.off_since = now
                    # If charging starts before a stop reading was available,
                    # there is no trustworthy trip endpoint.
                    self.trip_stop_soc = None if explicit else soc
                    if not explicit and km is not None:
                        self.park_km, self.park_floor_soc = km, soc
                elif not explicit and soc is not None:
                    if self.trip_stop_soc is None or soc < self.trip_stop_soc:
                        self.trip_stop_soc = soc
                # A ready/phone pulse can occur during startup with no actual
                # odometer movement. Keep the candidate briefly for late data,
                # but never replace the previous completed trip with 0 km.
                if (explicit or now-self.off_since >= STOP_DELAY) and km is not None and km >= self.trip_start_km:
                    moved = km > self.trip_start_km
                    if not moved and now-self.off_since < STOP_DELAY+correction_window:
                        # Keep a late odometer opportunity even if charging
                        # starts first; never use charging SOC for consumption.
                        if explicit:
                            self.charged_in_trip = True
                    elif not moved:
                        self.trip_start_km = self.trip_start_soc = self.trip_start_at = self.off_since = self.trip_stop_soc = None
                        self.correction_start = self.correction_until = None
                        self.charged_in_trip = False
                        if not explicit:
                            self.park_km, self.park_floor_soc = km, soc
                    else:
                        self.last_trip_km = km-self.trip_start_km
                        self.last_trip_seconds = max(0,self.off_since-self.trip_start_at)
                        self.correction_start = self.trip_start_km
                        self.correction_until = (self.off_since+STOP_DELAY+correction_window
                                                 if delayed_action_telemetry else now+correction_window)
                        self.last_trip_kwh = self.last_trip_soc_drop = self.last_trip_cost = None
                        self.last_trip_end = round(self.off_since)
                        self.last_trip_id=max(round(now*1000),(self.last_trip_id or 0)+1)
                        self.last_trip_efficiency = efficiency
                        self.last_trip_currency = currency
                        self.last_trip_price = driving_price
                        if (electric_only and not self.charged_in_trip and self.last_trip_km > 0 and self.trip_stop_soc is not None
                                and self.trip_start_soc is not None and self.trip_start_soc >= self.trip_stop_soc):
                            self.last_trip_soc_drop = self.trip_start_soc-self.trip_stop_soc
                            if self.last_trip_soc_drop > 0:
                                self.last_trip_kwh = self.last_trip_soc_drop*self.capacity_kwh/100
                                self.known_trip_energy_kwh = (self.known_trip_energy_kwh or 0)+self.last_trip_kwh
                                if driving_price is not None and efficiency:
                                    self.last_trip_cost = self.last_trip_kwh/efficiency*driving_price
                                    self.last_trip_currency = currency
                        if electric_only and self.last_trip_km>0:
                            ledger.post_trip(self.ledger,self.last_trip_id,self.trip_start_at,self.trip_start_soc,
                                             self.trip_stop_soc,self.capacity_kwh,self.last_trip_km,self.last_trip_kwh)
                        self.trip_start_km = self.trip_start_soc = self.trip_start_at = self.off_since = self.trip_stop_soc = None
                        # Parking baseline starts at the completed trip endpoint, not while driving.
                        if not explicit:
                            self.park_km, self.park_floor_soc = km, soc
        elif stopped_signal and km is not None and self.correction_start is not None:
            if self.correction_until is not None and now <= self.correction_until:
                self.last_trip_km = max(self.last_trip_km or 0, km-self.correction_start)
                ledger.update_trip_distance(self.ledger,self.last_trip_id,self.last_trip_km)
            else:
                self.correction_start = self.correction_until = None

        if (electric_only and km is not None and soc is not None and self.ref_km is not None
                and self.ref_soc is not None and not explicit):
            delta_soc, delta_km = self.ref_soc-soc, km-self.ref_km
            if delta_soc >= SOC_MIN and delta_km >= DIST_MIN:
                candidate = 100*delta_km/delta_soc
                if RANGE_MIN <= candidate <= RANGE_MAX:
                    self.full_range = round(candidate,1)
        if soc is not None:
            self.last_soc = soc
        if km is not None:
            self.last_km = km
        return {**self.outputs(km,soc), "display_trip":self.display_trip(now,km,soc,electric_only,driving_price,efficiency,currency)}

    def set_charge_price(self, record_id, price, currency):
        """Edit an inferred/non-EVCC charge estimate, preserving original measurements."""
        matches = [r for r in self.charge_history if r.get("record_id") == record_id]
        session = self.charge_session
        live = session is not None and session.get("record_id") == record_id
        if len(matches) + int(live) != 1 or not valid(price,0,10):
            raise ValueError("Charging record is missing or ambiguous.")
        if live:
            record = self._record(session)
            if not record or record["source"] == "evcc" or record["estimated_grid_kwh"] is None:
                raise ValueError("Only a non-EVCC charge with estimated grid energy can be edited.")
            session.update(price=price, price_source="manual", currency=session.get("currency") or currency)
        else:
            record = matches[0]
            if record["source"]=="evcc" or not valid(record.get("estimated_grid_kwh")):
                raise ValueError("Only a non-EVCC charge with estimated grid energy can be edited.")
            updated={**record,"price_per_kwh":price,"price_source":"manual",
                     "currency":record.get("currency") or currency,
                     "estimated_cost":round(record["estimated_grid_kwh"]*price,2)}
            ledger.correct_charge(self.ledger,updated)
            self.charge_history=[updated if r is record else r for r in self.charge_history]

    def display_trip(self, now, km, soc, electric_only, driving_price=None, efficiency=None, currency=None):
        """One coherent current/last trip view; don't change the persistent history."""
        drop = None
        price_source = None
        current_distance = km-self.trip_start_km if valid(km) and valid(self.trip_start_km) and km>=self.trip_start_km else None
        if self.trip_start_at is not None and (self.off_since is None or (valid(current_distance) and current_distance > 0)):
            phase = "finishing" if self.off_since is not None else "active"
            distance = current_distance
            seconds = max(0,(self.off_since if self.off_since is not None else now)-self.trip_start_at)
            endpoint = self.trip_stop_soc if self.off_since is not None else soc
            energy = None
            if (electric_only and not self.charged_in_trip and valid(distance) and distance>0 and
                    valid(self.trip_start_soc,0,100) and valid(endpoint,0,100) and self.trip_start_soc>endpoint):
                drop=self.trip_start_soc-endpoint
                energy=drop*self.capacity_kwh/100
            allocation=ledger.preview_trip(self.ledger,self.trip_start_at,self.trip_start_soc,endpoint,self.capacity_kwh,distance,energy) if electric_only else None
        elif valid(self.last_trip_km) and self.last_trip_km > 0:
            phase="complete"
            distance,seconds=self.last_trip_km,self.last_trip_seconds
            energy=self.last_trip_kwh if electric_only else None
            drop=self.last_trip_soc_drop if electric_only else None
            driving_price,efficiency,currency=self.last_trip_price,self.last_trip_efficiency,self.last_trip_currency
            allocation=ledger.trip_results(self.ledger).get(self.last_trip_id) if electric_only and self.last_trip_id is not None else None
        else:
            return None
        cost=allocation.get("cost") if allocation else None
        coverage=allocation.get("coverage") if allocation else None
        fully_priced=coverage is not None and coverage>=1-ledger.EPS and ledger.number(cost)
        estimate=ledger.estimate_trip_cost(allocation,energy,distance,driving_price,efficiency,currency,self.ledger.get("currency"),price_source) if electric_only else {}
        return {"phase":phase,"km":round(distance,3) if valid(distance) else None,
                "min":round(seconds/60,1) if valid(seconds) else None,
                "kwh":round(energy,3) if valid(energy) else None,
                "consumption":round(100*energy/distance,2) if valid(energy) and valid(distance) and distance>0 else None,
                "allocated_cost":round(cost,2) if fully_priced else None,
                "cost_per_100km":round(100*cost/distance,2) if fully_priced and valid(distance) and distance>0 else None,
                "currency":self.ledger.get("currency") if fully_priced else None,
                "low_soc_resolution":valid(drop,0,2) and float(drop).is_integer(), **estimate}


    def outputs(self, km, soc):
        rate = self.full_range if self.full_range is not None else self.fallback_km
        history = list(self.charge_history)
        current = self._record(self.charge_session) if self.charge_session else None
        if current:
            history = (history+[current])[-MAX_CHARGES:]
        last = history[-1] if history else {}
        return {
            "range": round(rate*soc/100) if valid(soc,0,100) and valid(km) else None,
            "since_charge": round(km-self.ref_km,1) if valid(km) and self.ref_km is not None and km >= self.ref_km and self.ref_soc is not None else None,
            "trip_distance": round(self.last_trip_km,1) if self.last_trip_km is not None else None,
            "trip_energy": round(self.last_trip_kwh,3) if self.last_trip_kwh is not None else None,
            "trip_consumption": round(100*self.last_trip_kwh/self.last_trip_km,2) if self.last_trip_kwh is not None and self.last_trip_km else None,
            "trip_cost": round(self.last_trip_cost,2) if self.last_trip_cost is not None else None,
            "trip_cost_currency": self.last_trip_currency,
            "trip_duration": round(self.last_trip_seconds/60,1) if self.last_trip_seconds is not None else None,
            "driving_energy": round(self.known_trip_energy_kwh,3) if self.known_trip_energy_kwh is not None else None,
            "trip_active": self.trip_start_at is not None,
            "charge_history": len(history), "charges": history,
            "last_charge_stored": last.get("stored_kwh"), "last_charge_grid": last.get("observed_grid_kwh"),
            "last_charge_evcc_reported_cost": last.get("evcc_reported_cost"),
            "last_charge_evcc_reported_rate": last.get("evcc_reported_rate"),
            "last_charge_cost": last.get("estimated_cost"), "last_charge_observed_cost": last.get("observed_cost"), "last_charge_currency": last.get("currency"),
            "charge_reference_source": self.ref_source, "charge_reference_at": self.ref_at,
            **ledger.summary(self.ledger,soc,self.capacity_kwh,current),
        }
