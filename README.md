# EV Analytics for Home Assistant

One **custom integration** with three bundled dashboard cards. It reads existing vehicle entities and calculates trips and realistic remaining range inside Home Assistant, even with no dashboard open. Initially modeled on the BYD Atto 3 EVO setup. It does not need your vehicle password, change polling, or control the car.

## Install from Marketplace

In Home Assistant, go to **Settings → Marketplace → Add from link** and enter `DonColAnd/ev-analytics-card`. If asked for a type, choose **Integration**. Install it, then continue with step 2 below. This repository is not in the default Marketplace catalog.

## Manual installation and setup

1. Copy the full `custom_components/ev_analytics` directory to `/config/custom_components/ev_analytics` and restart Home Assistant. For a first check, use a test instance or leave the old automations intact.
2. Go to **Settings → Devices & services → Add integration → EV Analytics**. Follow the three screens:
   - **Vehicle:** choose the **lifetime odometer**, **battery percentage**, and **vehicle on/ready** entities.
   - **Optional signals:** choose BYD charging, cable, the factory range reading, an optional *car-specific* phone signal and/or EVCC. If EVCC also charges another car, select the EVCC vehicle entity and enter the actual state for the EV you are configuring. Leave optional fields blank if you do not have them.
   - **Calibration:** confirm usable battery capacity and the starting estimate at 100%. The BYD defaults are 74.8 kWh and 304 km. Settings can be changed through **Reconfigure** on the integration entry.
3. Refresh the browser. Add **EV Analytics: Vehicle Overview**, **Trip Analytics**, and **Energy Statistics** from the dashboard card picker. A single configured vehicle is picked up automatically if no sensor IDs are entered on the card. With several vehicles, map output sensors explicitly in each card. If an earlier manual dashboard resource was added for v0.1, remove that old resource before reloading so it cannot register stale card types first.

| Card | Shows |
| --- | --- |
| Vehicle Overview | Battery %, realistic remaining range, odometer; optional local image |
| Trip Analytics | Last-trip distance, duration and estimated energy where a usable SoC drop was recorded |
| Energy Statistics | Estimated driving energy per day, week or month from Home Assistant's statistics |

## What the backend does

- A trip starts when the car reports ready/on or an optional car-specific phone flag turns on, except while the car is charging. It ends after at least five minutes off with no active phone flag. A late odometer report can correct trip distance until the next trip begins. Unknown ignition does not end a trip. Separate trips cannot be recovered if the source never reports a start/stop.
- A battery percentage rise takes the current odometer and percentage as the common reference for the distance-since-charge and range sensors; it leaves the last trip alone. At home, optional EVCC recognizes actual charging followed by unplugging, not a PV pause. An increase can include regeneration or sensor rounding; that is the deliberately simple rule in the BYD setup.
- A full-range sample uses `distance ÷ percentage-point drop × 100` after at least **20 km and 5 percentage points** from the reference. Samples outside **150–500 km** are ignored. Current SoC scales the last plausible measurement, or the configured fallback before one exists.
- To seed or correct the reference, use **Developer tools → Actions → EV Analytics: Record a past charge**. Enter the odometer in km and the battery percentage **at the end of that charge**. When only one vehicle is configured, the vehicle field may be left blank.
- Trips and the range reference survive restarts. Historical trips from the old helpers are not imported. For a first setup there's no known charge reference for learning until you record a charge or the integration detects one.
- Energy estimates use the whole-trip drop in battery percentage times usable capacity; precision is limited by the vehicle's SoC steps and reporting lag. A zero or missing drop does **not** count as zero energy. The cumulative sensor only adds trips with a usable estimate, so it will undercount total energy if telemetry misses trips. It is not wallbox energy or a billing meter. Charging Analytics and Battery Health are intentionally not included.

## BYD smart polling with a phone Wi-Fi trigger

Smart polling runs in a **separate Home Assistant automation** for the BYD telemetry source. EV Analytics does not install that automation, change polling intervals, or request GPS. It reads the resulting vehicle entities and can use the same car-specific phone flag as an optional input for trip detection.

1. Use each phone's Home Assistant Companion App Wi-Fi/SSID sensor to check whether it is connected to **this car's Wi-Fi network**. Combine the checks with **OR** into one template binary sensor. The first phone connecting turns the flag on; additional phones do not trigger another refresh. Ordinary Wi-Fi changes outside the car do not count.
2. On the first connection, fetch telemetry and GPS immediately. While any tracked phone is connected or the BYD reports that it is on, poll both every **60 seconds**.
3. When the last phone disconnects, fetch once immediately and keep the **60-second** polling for up to **5 minutes**, or until the BYD reports that it is locked, whichever comes first. The vehicle-on signal can keep polling active independently.
4. When parked and idle, poll both every **4 hours**. If EVCC shows that this BYD is actively charging, keep **telemetry** at **60 seconds** even while parked; charging alone does not speed up GPS polling.

In **EV Analytics → Optional signals → Phone connected to this car**, select the **template binary sensor**, not the raw text-valued SSID sensors. Keep **Vehicle on / ready to drive** mapped as the primary signal, so trips do not depend solely on the phone connecting. Use your own car's SSID and entity IDs.

### Adapting smart polling to other EVs

Use the same pattern if your vehicle integration supports it: switch to frequent updates only when the car is driving or ready to drive, using a reliable vehicle-specific signal such as ignition, movement, or a phone connected to that car's Wi-Fi. When the car is parked, stop polling if possible or check only occasionally. **Every four hours** is the interval in this BYD setup, not a universal recommendation.

The goal is fewer requests and fewer unnecessary wake-ups, which can reduce standby power use on vehicles whose API wakes the car. The effect depends on the vehicle and its API. Prefer event-based telemetry or cached data that does not wake the vehicle when available, and follow the manufacturer's recommendations (for example, [Tesla Fleet API polling guidance](https://developer.tesla.com/docs/fleet-api/getting-started/best-practices#avoid-polling-device-data)).

## Release and development

The existing repo now has the [Marketplace custom integration layout](https://contributors.home-assistant.io/marketplace/guides/integrations/), with a single HACS category **Integration**. The frontend module is included inside the integration; there is no second Marketplace install. Before requesting official catalog inclusion, validate real sensor mapping in Home Assistant, verify the statistics chart, capture a synthetic screenshot, choose a license, and publish a release.

Run `python3 -m unittest discover -s test -p 'test_*.py'` and `npm test` (Node 22+). Tests use synthetic telemetry and mocked frontend APIs; local success does not prove installation on a real HA instance. For a synthetic frontend preview, serve the repo with `python3 -m http.server 8888 --bind 127.0.0.1` and open `http://127.0.0.1:8888/demo/`.
