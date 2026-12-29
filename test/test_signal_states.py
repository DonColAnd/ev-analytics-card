"""Native input normalization is explicit and conservative."""
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("signal_states",
    Path(__file__).parents[1] / "custom_components/ev_analytics/signal_states.py")
signals = importlib.util.module_from_spec(spec)
spec.loader.exec_module(signals)


class SignalTests(unittest.TestCase):
    def test_fordpass(self):
        for state in ("CHARGING", "CHARGINGAC", "CHARGING_DC"):
            self.assertIs(signals.normalize("charging", state), True)
        self.assertIs(signals.normalize("charging", "NOT_READY"), False)
        self.assertIs(signals.normalize("plug", "CONNECTED"), True)
        self.assertIs(signals.normalize("plug", "DISCONNECTED"), False)
        self.assertIs(signals.normalize("ignition", "RUN"), True)
        self.assertIs(signals.normalize("ignition", "OFF"), False)

    def test_custom_values_and_unknown(self):
        self.assertTrue(signals.mapping_valid("ACTIVE, Start", "inactive"))
        self.assertFalse(signals.mapping_valid("ACTIVE", "active"))
        self.assertFalse(signals.mapping_valid("unavailable", "idle"))
        self.assertFalse(signals.mapping_valid("Active", ""))
        self.assertTrue(signals.mapping_valid("", ""))
        self.assertIs(signals.normalize("charging", "active", "ACTIVE", "idle"), True)
        self.assertIs(signals.normalize("charging", "IDLE", "ACTIVE", "idle"), False)
        self.assertIsNone(signals.normalize("charging", "CHARGING", "ACTIVE", "idle"))
        for state in ("unknown", "unavailable", "unexpected", "", None):
            self.assertIsNone(signals.normalize("charging", state))

    def test_native_binary_and_evcc_remain_strict(self):
        self.assertIs(signals.normalize("charging", "on"), True)
        self.assertIs(signals.normalize("charging", "off"), False)
        self.assertIsNone(signals.normalize("evcc_charging", "charging"))

    def test_vehicle_power_fallback(self):
        f=signals.charging_status
        self.assertIs(f(None,True,False,"3.2","kW",use_power=True),True)
        self.assertIs(f(None,True,False,"3200","W",use_power=True),True)
        self.assertIsNone(f(None,True,False,"0","kW",use_power=True))
        self.assertIsNone(f(None,None,False,"3.2","kW",use_power=True))
        self.assertIsNone(f(None,True,False,"3.2","kWh",use_power=True))
        self.assertIs(f(False,True,False,"3.2","kW",use_power=True),False)
        self.assertIs(f(True,False,False,"3.2","kW",use_power=True),False)
        self.assertIs(f(True,True,True,"3.2","kW",use_power=True),False)
        self.assertIs(f(True,True,False,"0","kW",use_power=True),True)
