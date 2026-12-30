"""Learn a bounded range estimate from non-overlapping driving samples."""
from dataclasses import dataclass, field, fields
from math import gcd, isfinite

MIN_KM = 20
MIN_DROP = 5
MIN_SAMPLES = 3
MAX_SAMPLES = 40
MAX_TRIPS = 40
CORRECTION_WINDOW = 300
TEMP_BAND = 10
MIN_TEMP_KM = 60


def outside_celsius(value, unit):
    """No guessing units and no using an unavailable reading as zero."""
    try:
        n = float(value)
    except (TypeError, ValueError):
        return None
    if not isfinite(n):
        return None
    if unit in ("°F", "F"):
        n = (n - 32) * 5 / 9
    elif unit == "K":
        n -= 273.15
    elif unit not in ("°C", "C"):
        return None
    return n if -60 <= n <= 65 else None


def prior_consumption_reference(trips, cutoff, capacity, excluded_id=None, *, include_zero=False, target_km=50, target_drop=5):
    """Distance-weighted orientation only, from whole earlier recorded trips.
    Default target 50 km, require at least three trips, 30 km and 5 SOC points of
    estimated battery energy. Never substitute this for the actual trip.
    Stop at a missing/invalid observation rather than silently skipping gaps.
    """
    def num(value, low=0):
        return isinstance(value,(int,float)) and not isinstance(value,bool) and isfinite(value) and value>=low
    if not num(cutoff,1) or not num(capacity,1):
        return {}
    prior=sorted((r for r in trips if isinstance(r,dict) and num(r.get("end"),1)
                  and cutoff-30*86400<=r["end"]<cutoff
                  and (excluded_id is None or r.get("record_id")!=excluded_id)),
                 key=lambda r:r["end"],reverse=True)
    km=energy=0.0
    count=0
    for r in prior:
        d,e=r.get("km"),r.get("kwh")
        # A recorded zero-percent drop is a valid coarse observation, not
        # a missing reading. Include its distance, but never invent energy.
        if include_zero and e is None and num(r.get("start_soc")) and r.get("start_soc")==r.get("end_soc"):
            e=0.0
        if not num(d,.1) or not num(e,0 if include_zero else .001) or d>500 or e>capacity:
            break
        # Reject obvious invalid samples, but allow coarse individual values.
        if 100*e/d>150:
            break
        km+=d
        energy+=e
        count+=1
        if km>=target_km and count>=3 and energy>=capacity*target_drop/100:
            break
    if count<3 or km<30 or energy<capacity*.05:
        return {}
    rate=100*energy/km
    if not 3<=rate<=100:
        return {}
    return {"reference_consumption":round(rate,2),"reference_km":round(km,1),"reference_trips":count}



@dataclass
class RangeLearner:
    soc_grid_milli: int | None = None
    samples: list = field(default_factory=list)
    trips: list = field(default_factory=list)
    pending: dict | None = None
    bucket_km: float = 0.0
    bucket_drop: float = 0.0
    bucket_temp_km: float = 0.0
    bucket_temp_sum: float = 0.0
    trip_prev_km: float | None = None
    trip_temp_km: float = 0.0
    trip_temp_sum: float = 0.0

    @classmethod
    def from_store(cls, data, keep_temperature=True):
        obj = cls(**{k: data[k] for k in (f.name for f in fields(cls)) if k in (data or {})})
        used=set()
        for trip in obj.trips:
            rid=trip.get("record_id")
            if not isinstance(rid,int) or rid<=0 or rid in used:
                rid=max(int(trip.get("end",0)*1000),max(used,default=0)+1)
                while rid in used:
                    rid+=1
                trip["record_id"]=rid
            used.add(rid)
        # Reconstruct evidence from pre-upgrade records. A fractional value
        # must immediately defeat the assumption of a whole-percent sensor.
        for trip in obj.trips:
            obj.observe_soc_resolution(trip.get("start_soc"))
            obj.observe_soc_resolution(trip.get("end_soc"))
        if not keep_temperature:
            obj.samples = [{**s, "temp": None} for s in obj.samples]
            if obj.pending is not None:
                obj.pending = {**obj.pending, "temp": None, "temp_km": 0}
            obj.bucket_temp_km = obj.bucket_temp_sum = 0.0
            obj.trip_temp_km = obj.trip_temp_sum = 0.0
        return obj

    def observe_soc_resolution(self, soc):
        """Infer the finest observed percent grid, persisted per SOC source.

        Use milli-percent to avoid binary float artifacts. An integer-only
        stream is provisionally coarse; finer evidence always wins.
        """
        if not isinstance(soc,(float,int)) or isinstance(soc,bool) or not isfinite(soc) or not 0<=soc<=100:
            return
        milli=round(soc*1000)
        self.soc_grid_milli=gcd(self.soc_grid_milli or 1000,milli)

    @property
    def soc_resolution(self):
        return self.soc_grid_milli/1000 if self.soc_grid_milli else None

    @property
    def coarse_soc(self):
        return self.soc_resolution is not None and self.soc_resolution>=.5

    @property
    def minimum_training_drop(self):
        return max(MIN_DROP,10*(self.soc_resolution or 0)) if self.coarse_soc else MIN_DROP

    @property
    def training_samples(self):
        return [s for s in self.samples if s["soc"]>=self.minimum_training_drop] if self.coarse_soc else self.samples

    def uncertain_trip(self, drop, km):
        # Quantization uncertainty is up to one step across both endpoints.
        return (self.coarse_soc and isinstance(drop,(float,int)) and isfinite(drop)
                and drop>=0 and drop < 5*self.soc_resolution
                and isinstance(km,(float,int)) and isfinite(km) and km>0)

    def trip_display_estimate(self, drop, km, cutoff, capacity, excluded_id=None):
        """Presentation only. Earlier data never overwrites the trip ledger."""
        if not self.uncertain_trip(drop,km):
            return {"low_soc_resolution":False}
        ref=prior_consumption_reference(self.trips,cutoff,capacity,excluded_id,include_zero=True)
        return {"low_soc_resolution":True, "soc_resolution":self.soc_resolution,
                **ref, **({"estimated_consumption":ref["reference_consumption"],
                          "estimated_energy":round(km*ref["reference_consumption"]/100,3)}
                         if ref else {})}

    def qualified_charge_range(self, km, soc, ref_km, ref_soc):
        """Requalify a charge reference; old cached estimates can be coarse."""
        def numeric(value,lo=0,hi=float("inf")):
            return isinstance(value,(int,float)) and not isinstance(value,bool) and isfinite(value) and lo<=value<=hi
        if not (numeric(km) and numeric(soc,0,100) and numeric(ref_km) and numeric(ref_soc,0,100)):
            return None
        drop,distance=ref_soc-soc,km-ref_km
        if drop<self.minimum_training_drop or distance<MIN_KM:
            return None
        candidate=100*distance/drop
        return round(candidate,1) if 150<=candidate<=500 else None

    def aggregate_range(self, now, capacity):
        """Provisional distance-weighted reference for coarse SOC only."""
        ref=prior_consumption_reference(self.trips,now,capacity,include_zero=True,target_km=100,target_drop=self.minimum_training_drop)
        rate=ref.get("reference_consumption")
        if rate and 150<=100*capacity/rate<=500:
            return round(100*capacity/rate,1)
        return None

    def reset_training_window(self):
        """Keep trip log and trained history when the range model is turned off."""
        self.bucket_km = self.bucket_drop = self.bucket_temp_km = self.bucket_temp_sum = 0.0

    def _distance_temperature(self, km, temp):
        if km is None:
            return
        if self.trip_prev_km is not None and km > self.trip_prev_km and temp is not None:
            delta = km - self.trip_prev_km
            self.trip_temp_km += delta
            self.trip_temp_sum += temp * delta
        if self.trip_prev_km is None or km > self.trip_prev_km:
            self.trip_prev_km = km

    def observe(self, before, tracker, now, km, soc, temperature, charging, learning=True):
        previous_trip = before.get("trip_start_at") is not None
        active_trip = tracker.trip_start_at is not None
        new_trip = active_trip and (not previous_trip or before.get("trip_start_at") != tracker.trip_start_at)

        if self.pending is not None:
            if not active_trip and not previous_trip and now <= self.pending["until"] and (not charging or self.pending.get("late_odometer")):
                if isinstance(tracker.last_trip_km, (float, int)):
                    self.pending["km"] = max(self.pending["km"], tracker.last_trip_km)
            if new_trip or now >= self.pending["until"] or (charging and not self.pending.get("late_odometer")):
                self._accept_pending(learning)

        if new_trip:
            self.trip_prev_km = km
            self.trip_temp_km = self.trip_temp_sum = 0.0
        if previous_trip:
            self._distance_temperature(km, temperature)
        if previous_trip and not active_trip:
            start_soc = before.get("trip_start_soc")
            # A stationary candidate can be discarded without changing the last
            # trip. Do not copy that old record into pending/learning again.
            new_completion = ("last_trip_id" not in before or
                              getattr(tracker, "last_trip_id", None) != before["last_trip_id"])
            if new_completion and tracker.last_trip_km is not None and tracker.last_trip_km > 0:
                if hasattr(tracker, "last_trip_soc_drop"):
                    drop = tracker.last_trip_soc_drop
                    qualified = drop is not None
                else:
                    qualified = (not before.get("charged_in_trip") and not tracker.charged_in_trip
                                 and not charging and start_soc is not None and soc is not None
                                 and 0 <= soc <= start_soc)
                    drop = start_soc - soc if qualified else None
                temp = None
                if self.trip_temp_km >= 0.75 * tracker.last_trip_km:
                    temp = round(self.trip_temp_sum / self.trip_temp_km, 1)
                duration = getattr(tracker, "last_trip_seconds", None)
                energy = getattr(tracker, "last_trip_kwh", None)
                until = getattr(tracker, "correction_until", None) or now + CORRECTION_WINDOW
                self.pending = {"km": tracker.last_trip_km, "soc": drop,
                                "late_odometer": until > now + CORRECTION_WINDOW,
                                "until": until, "temp": temp,
                                "temp_km": self.trip_temp_km, "train": learning,
                                "ended_at": round(before.get("off_since") or now),
                                "minutes": round(duration / 60, 1) if duration is not None else None,
                                "kwh": round(energy, 3) if energy is not None and qualified else None}
                if qualified and start_soc is not None and drop is not None:
                    self.pending.update(start_soc=start_soc, end_soc=start_soc-drop)
                if getattr(tracker,"last_trip_id",None) is not None:
                    self.pending["record_id"]=tracker.last_trip_id
                if qualified and getattr(tracker, "last_trip_efficiency", None) is not None:
                    self.pending.update(efficiency=tracker.last_trip_efficiency,
                                        price_per_kwh=tracker.last_trip_price,
                                        currency=tracker.last_trip_currency)
                if getattr(tracker, "last_trip_cost", None) is not None and qualified:
                    self.pending.update(cost=round(tracker.last_trip_cost,2), price_source="configured")
            self.trip_prev_km = None
            self.trip_temp_km = self.trip_temp_sum = 0.0

    def _accept_pending(self, learning=True):
        trip, self.pending = self.pending, None
        km, drop, temp = trip["km"], trip["soc"], trip["temp"]
        if not 0 < km:
            return
        if trip.get("temp_km", km) < 0.75 * km:
            temp = None
        if trip.get("ended_at") is not None:
            rid=trip.get("record_id") or max(int(trip["ended_at"]*1000),1)
            used={r.get("record_id") for r in self.trips}
            while rid in used: rid+=1
            record = {"record_id":rid,"end": trip["ended_at"], "km": round(km, 1), "min": trip.get("minutes"),
                      "kwh": trip.get("kwh"), "temp_c": temp}
            for key in ("efficiency","price_per_kwh","currency","cost","price_source","start_soc","end_soc"):
                if trip.get(key) is not None:
                    record[key]=trip[key]
            self.trips = (self.trips + [record])[-MAX_TRIPS:]
        if not (learning and trip.get("train", True) and drop is not None and km <= 500 and 0 <= drop <= 100):
            return
        self.bucket_km += km
        self.bucket_drop += drop
        if temp is not None:
            self.bucket_temp_km += km
            self.bucket_temp_sum += temp * km
        if self.bucket_km < MIN_KM or self.bucket_drop < self.minimum_training_drop:
            if self.bucket_km > 300:
                self.bucket_km = self.bucket_drop = self.bucket_temp_km = self.bucket_temp_sum = 0.0
            return
        rate = 100 * self.bucket_km / self.bucket_drop
        if 150 <= rate <= 500:
            temp = None
            if self.bucket_temp_km >= self.bucket_km * 0.75:
                temp = round(self.bucket_temp_sum / self.bucket_temp_km, 1)
            self.samples = (self.samples + [{"km":round(self.bucket_km,3),
                                           "soc":round(self.bucket_drop,3),
                                           "temp":temp}])[-MAX_SAMPLES:]
        self.bucket_km = self.bucket_drop = self.bucket_temp_km = self.bucket_temp_sum = 0.0

    def set_trip_price(self, record_id, price, fallback_efficiency, currency):
        """Apply a retrospective replacement price to one saved trip only."""
        matches = [trip for trip in self.trips if trip.get("record_id")==record_id]
        if len(matches)!=1 or not isinstance(price,(int,float)) or not isfinite(price) or not 0<=price<=10:
            raise ValueError("Trip record is missing or ambiguous.")
        trip=matches[0]
        energy=trip.get("kwh")
        efficiency=trip.get("efficiency",fallback_efficiency)
        if not isinstance(energy,(int,float)) or not isfinite(energy) or energy<=0 or not .5<=efficiency<=1:
            raise ValueError("The trip has no usable energy estimate.")
        updated={**trip,"price_per_kwh":price,"price_source":"manual","efficiency":efficiency,
                 "currency":trip.get("currency") or currency,"cost":round(energy/efficiency*price,2)}
        self.trips=[updated if t is trip else t for t in self.trips]
        return updated

    def estimate(self, temperature, baseline=None):
        """Return full-range km, method, and count of comparable temperature samples."""
        samples=self.training_samples
        provisional = len(samples) == 2 and isinstance(baseline,(int,float)) and isfinite(baseline) and 150<=baseline<=500
        if len(samples) < MIN_SAMPLES and not provisional:
            return None, None, 0
        weights = [min(s["km"],100) * 0.96**i for i,s in enumerate(reversed(samples))]
        weighted = list(zip(reversed(samples), weights, strict=True))
        global_rate = sum((s["soc"]/s["km"])*w for s,w in weighted) / sum(weights)
        # Two independent >=20 km / >=5-point samples already contain useful
        # evidence, but are not enough for full confidence. Blend rates (not
        # distances) with one prior observation. Never use a single short trip.
        if provisional:
            return round(100 / ((2*global_rate + 100/baseline)/3),1), "learning_provisional", 0
        nearby = []
        if temperature is not None:
            for s,w in weighted:
                if s["temp"] is None:
                    continue
                distance = abs(s["temp"] - temperature)
                if distance < TEMP_BAND:
                    nearby.append((s, w * (1 - distance/TEMP_BAND)))
        if len(nearby) >= MIN_SAMPLES and sum(s["km"] for s,_ in nearby) >= MIN_TEMP_KM:
            local_rate = sum((s["soc"]/s["km"])*w for s,w in nearby) / sum(w for _,w in nearby)
            return round(100/(.7*local_rate + .3*global_rate),1), "learned_temperature", len(nearby)
        return round(100/global_rate,1), "learned", len(nearby)
