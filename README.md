# EV Analytics for Home Assistant

One **custom integration** with four bundled dashboard cards. It reads existing vehicle entities and calculates trips and realistic remaining range inside Home Assistant, even with no dashboard open. Initially modeled on the BYD Atto 3 EVO setup. It does not need your vehicle password. Optional Smart Polling can adjust the telemetry schedule; the integration does not control driving, charging, or locks.

## Install from Marketplace

In Home Assistant, go to **Settings → Marketplace → Add from link** and enter `DonColAnd/ev-analytics-card`. If asked for a type, choose **Integration**. Install it, then continue with step 2 below. This repository is not in the default Marketplace catalog.

## Manual installation and setup

1. Copy the full `custom_components/ev_analytics` directory to `/config/custom_components/ev_analytics` and restart Home Assistant. For a first check, use a test instance or leave the old automations intact.
2. Go to **Settings → Devices & services → Add integration → EV Analytics**. Follow the setup screens:
   - **Vehicle:** choose the **lifetime odometer**, **battery percentage**, and **vehicle on/ready** entities.
   - **Optional signals:** choose BYD charging, cable, the factory range reading, an optional *car-specific* phone signal and/or EVCC. If EVCC also charges another car, select the EVCC vehicle entity and enter the actual state for the EV you are configuring. Leave optional fields blank if you do not have them. Smart Polling is off by default; enabling Preview or Control adds a dedicated polling setup screen.
   - **Calibration:** confirm usable battery capacity and the starting estimate at 100%. The BYD defaults are 74.8 kWh and 304 km. Settings can be changed through **Reconfigure** on the integration entry.
   - **Vehicle dashboard (optional):** upload an exterior and top-view image from your device (or use existing /local/ paths). Map additional vehicle/status/control entities for Vehicle Ultra. Skip everything you do not have.
3. Refresh the browser. Add **EV Analytics: Vehicle Overview**, **Trip Analytics**, and **Energy Statistics** from the dashboard card picker. For an all-in-one swipeable dashboard, add **EV Analytics: Vehicle Ultra** instead. A single configured vehicle is picked up automatically if no sensor IDs are entered on the original cards. With several vehicles, map output sensors explicitly in the original cards; Vehicle Ultra includes a vehicle switcher. If an earlier manual dashboard resource was added for v0.1, remove that old resource before reloading so it cannot register stale card types first.

| Card | Shows |
| --- | --- |
| Vehicle Overview | Battery %, realistic remaining range, odometer; optional local image |
| Trip Analytics | Last-trip distance, duration and estimated energy where a usable SoC drop was recorded |
| Energy Statistics | Estimated driving energy per day, week or month from Home Assistant's statistics |
| Vehicle Ultra | Multi-vehicle overview, interior, insights, charging and location with built-in swipe navigation |


### Vehicle Ultra (swipeable garage)

**EV Analytics: Vehicle Ultra** is a fourth, optional dashboard card. Add it from the card picker, or use `type: custom:ev-vehicle-ultra`. It automatically discovers all configured EV Analytics vehicles and displays a vehicle switcher when there is more than one. Swipe horizontally, use the five tabs, or the page dots/arrows:

- **Overview:** live configured vehicle status, exterior photo, battery bar, realistic range, odometer, distance since charging and an expandable range explanation.
- **Interior:** optional top-view photo with live overlays for door/window status, hood, trunk and cabin temperature. Without a photo, the mapped entities appear as readable tiles. Tap an overlay or tile to open the corresponding native Home Assistant entity detail or control dialog. The card does not directly operate any car function.
- **Insights:** the existing Trip Analytics and Energy Statistics cards, including their expandable trip log and temperature comparison, scoped to the currently selected vehicle.
- **Charging:** battery, range, cable/charging status and optional power, charging target, remaining time and outdoor temperature.
- **Location:** the native [Home Assistant map card](https://www.home-assistant.io/dashboards/map/) displaying only the selected vehicle's reported GPS position. It follows the theme and supports zoom/pan; use tabs/dots while interacting with the map. No extra polling and no history trail is requested. The map uses Home Assistant's usual map provider.

The card does not call car services. Interactive markers open Home Assistant's standard more-info dialog; only the dashboard user can choose the controls it offers. There is no dependency on Simple Swipe Card or Vehicle Ultra Card. Missing or unavailable readings display a dash. The exterior fallback is a generic illustration, not a manufacturer-specific car image.

The integration's English **Optional signals** screen lets you select a vehicle location entity (a device tracker or sensor with numeric latitude and longitude attributes). In **Vehicle dashboard (optional)**, upload your own exterior/side and overhead images through Home Assistant's native image-upload fields, or enter existing /local/ image paths. You can also select your own door, window, lighting, climate, seat, charging and other status/control entities. These defaults are per vehicle, so they also work with the automatic multi-car switcher. For one configured vehicle, the card editor can override these settings, and has its own native upload controls. The configured ignition, cable, charging and optional polling lock and outdoor-temperature sources are prefilled from EV Analytics. If a car shares a wallbox, map only **car-specific** charging values (not an unfiltered EVCC load point). Use Home Assistant's local `/config/www/` directory for your own pictures, referenced as `/local/...`. Uploaded photos are stored and served by Home Assistant's native image-upload integration; EV Analytics stores only their references. The card does not upload images to a third party. As with other HA uploaded images, use trusted images and be aware of who can access your Home Assistant dashboard and its image URLs.

For several vehicles, configure their images and entities individually through the integration wizard. Use the YAML editor for additional per-car overrides or custom marker positions. Key each entry with its **EV Analytics Battery level** sensor (not the raw manufacturer battery sensor). Top-level image and entity overrides are only applied when exactly one vehicle is selected; this prevents a Ford from accidentally displaying BYD status. To pin a single car, use `vehicle: sensor.<your_ev_analytics_battery_level>`.

```yaml
type: custom:ev-vehicle-ultra
vehicles:
  sensor.example_byd_battery_level:
    name: BYD Atto 3
    image: /local/byd/exterior.webp
    interior_image: /local/byd/interior.webp
    location: device_tracker.example_byd_position
    lock: binary_sensor.example_byd_lock
    climate_control: climate.example_byd_cabin
    front_left: binary_sensor.example_byd_front_left_door
    front_right: binary_sensor.example_byd_front_right_door
    cabin_temperature: sensor.example_byd_cabin_temperature
    charge_power: sensor.example_byd_charge_power
    markers:
      - entity: binary_sensor.example_byd_headlights
        control: switch.example_byd_headlight_control
        label: Lights
        x: 50
        y: 18
  sensor.example_ford_battery_level:
    name: Ford Kuga
    image: /local/ford/exterior.webp
    interior_image: /local/ford/interior.webp
```

All example entity IDs are placeholders. Marker coordinates are percentages from the image's left and top (5–95). Extra markers supplement the built-in positions. Optional `control` maps a separate entity to the more-info dialog while `entity` supplies the displayed state. A marker never calls an entity service directly. The available status fields are `lock`, `doors`, `ignition`, `plug`, `charging`, `charge_power`, `charge_target`, `charge_time`, `cabin_temperature`, `outdoor_temperature`, `location`, `headlights`, `climate_control`, `front_left_seat`, `front_right_seat`, `rear_left_seat`, `rear_right_seat`, `front_left`, `front_right`, `rear_left`, `rear_right`, `hood`, `trunk`. The current state is shown using Home Assistant's state formatting where available; raw generic binary sensors may show On/Off instead of Locked/Unlocked or Open/Closed. The card does not provide a complete charging-session analytics backend.

## What the backend does

- A trip starts when the car reports ready/on or an optional car-specific phone flag turns on, except while the car is charging. It ends after at least five minutes off with no active phone flag. A late odometer report can correct trip distance until the next trip begins. Unknown ignition does not end a trip. Separate trips cannot be recovered if the source never reports a start/stop.
- A battery percentage rise takes the current odometer and percentage as the common reference for the distance-since-charge and range sensors; it leaves the last trip alone. At home, optional EVCC recognizes actual charging followed by unplugging, not a PV pause. An increase can include regeneration or sensor rounding; that is the deliberately simple rule in the BYD setup.
- A full-range sample uses `distance ÷ percentage-point drop × 100` after at least **20 km and 5 percentage points** from the reference. Samples outside **150–500 km** are ignored. Current SoC scales the last plausible measurement, or the configured fallback before one exists.
- To seed or correct the reference, use **Developer tools → Actions → EV Analytics: Record a past charge**. Enter the odometer in km and the battery percentage **at the end of that charge**. When only one vehicle is configured, the vehicle field may be left blank.
- Trips and the range reference survive restarts. Historical trips from the old helpers are not imported. For a first setup there's no known charge reference for learning until you record a charge or the integration detects one.
- Energy estimates use the whole-trip drop in battery percentage times usable capacity; precision is limited by the vehicle's SoC steps and reporting lag. A zero or missing drop does **not** count as zero energy. The cumulative sensor only adds trips with a usable estimate, so it will undercount total energy if telemetry misses trips. It is not wallbox energy or a billing meter. Charging Analytics and Battery Health are intentionally not included.

### Expandable card details

- **Vehicle Overview → Why this range?** shows the estimate's source, equivalent full-battery range, applicable sample counts, outdoor temperature, and the vehicle-reported range if configured. The timestamps are when the battery and odometer states last changed in Home Assistant. They are not guaranteed vehicle transmission timestamps.
- **Trip Analytics → Trip log** shows up to 12 recent completed trips with end time, distance, duration, outdoor temperature and estimated consumption, when available. Up to 40 trips are kept in the integration's local store, with **no GPS data or route history**. The optional Location tab reads the already-existing tracker for display only. The trip list is excluded from long-term Recorder attributes. The log allows a short window for late odometer data; existing trips from before the update are not backfilled.
- **Energy Statistics → Cold vs warm trips** compares total estimated kWh divided by total distance within the same distance band. It requires at least three cold trips (≤5 °C) and three warm trips (≥15 °C) in that band, with valid temperature and estimated energy. The comparison does not account for speed, exact route or driving style.

With one automatically mapped vehicle, the details use its sensors automatically. If you've assigned card entities manually, select the EV Analytics range sensor for the first panel and its **Trip history** sensor in the other two cards.

### Range learning and outdoor temperature

The fallback uses driving since the last recognised charge: **full-charge range = 100 × kilometres driven ÷ battery percentage points spent**. Multiply that figure by the current battery percentage divided by 100. For example, 60 km using 20 points implies 300 km at full charge, or 120 km at 40%. A new sample requires at least 20 km and 5 points, and the implied full range must be 150–500 km. Until it has a valid sample, EV Analytics keeps the last plausible estimate or uses the configured starting value (304 km for the BYD defaults).

With **Learn from completed trips** enabled, the integration collects non-overlapping driving samples. It can combine short completed trips until the same distance and battery-drop thresholds are met. Early late-odometer corrections are included for up to five minutes after trip processing, or until the next trip begins. The estimate uses the last 40 valid samples, weights recent samples more, and starts using them after the first three qualifying samples. It does not import historical trips or use wallbox energy and does not send anything to a cloud training service.

Choose an optional **Outdoor temperature** entity (for example a shaded local weather sensor) under **Optional signals**. EV Analytics records a distance-weighted temperature for the drive when enough readings are available and compares the current temperature to past samples within 10 °C. With at least three comparable samples covering 60 km, it blends nearby-temperature results with the overall learned consumption. Otherwise it uses the overall learned estimate or the original fallback. A missing temperature never becomes 0 °C. A stationary sensor at home represents your home area, not necessarily the weather along a long trip. This is a practical estimate, not a guarantee of how far the vehicle will drive.

## BYD smart polling with a phone Wi-Fi trigger

Smart Polling is optional and disabled by default. **BYD Vehicle** uses separate telemetry and GPS controls; integrations with a single writable interval can use the single-interval mode below. It adjusts only the two selected BYD polling intervals and requests telemetry/GPS refreshes; it does not send lock, unlock, charging, or driving commands.

### Set up built-in polling without YAML

1. Open **Settings → Devices & services → EV Analytics → Reconfigure** (or add the integration). Under **Optional signals → Smart Polling**, select **Preview** first and choose **BYD: separate telemetry and GPS**. No BYD calls or settings changes are made in Preview.
2. Select your phones' **raw Wi-Fi/SSID sensors**, enter the **exact car Wi-Fi name**, and select **Telemetry polling interval** and **GPS polling interval** from the same BYD device as **Vehicle on / ready to drive**. Add the vehicle lock sensor if available. Automatic polarity treats a standard Home Assistant lock entity's `locked` state or a binary lock sensor's `off` state as locked. Choose explicit polarity for a generic binary sensor.
3. Check EV Analytics' **Smart polling profile** diagnostic sensor and its interval attributes during a drive and after parking. For the built-in phone signal, leave **Phone connected to this car** blank unless you also want a separate, car-specific binary signal. Your selected raw SSID sensors are combined automatically.
4. When preview matches what you expect, **disable your previous polling automation**, then select **Control** and confirm that no other automation controls those same intervals. To revert, select **Off**, check the BYD intervals, and re-enable the old automation. On a normal reload/removal, EV Analytics attempts to restore interval values it changed, but does not overwrite values another controller changed in the meantime.

### Polling behavior

| Vehicle state | Telemetry | GPS |
| --- | --- | --- |
| Vehicle on or at least one tracked phone connected to the BYD Wi-Fi | 60 seconds | 60 seconds |
| Last phone disconnected, until the car locks or 5 minutes elapse | 60 seconds | 60 seconds |
| Parked and actively charging (BYD signal or EVCC matched to this BYD) | 60 seconds | 4 hours |
| Parked and idle | 4 hours | 4 hours |

The first phone to join and the last phone to leave trigger an immediate telemetry and GPS refresh in Control mode; active charging starts with a telemetry refresh only. Connecting a second phone does not trigger an extra refresh. If a number entity or BYD device is unavailable or invalid, the controller waits rather than writing to another vehicle. Intervals and the parking grace duration are configurable within the BYD source's supported range. The old external automation is still an option if built-in polling is off.

### Single-interval sources (Ford or other EVs)

Select **Single polling interval** if your vehicle integration exposes one writable **Number** entity for polling. Map that entity in the wizard; EV Analytics changes only that interval, not a separate GPS interval, and does not call any BYD-specific refresh actions. The standard values are identical: **60 seconds active, 14,400 seconds idle, 300 seconds maximum parking grace**. You can override each within the source's supported range. The wizard uses seconds; the controller also supports source numbers expressed in minutes or hours.

The phone Wi-Fi signal is optional: for a vehicle without a suitable SSID sensor, leave both Wi-Fi fields blank and use vehicle readiness. Ford support is conditional on the integration exposing the writable polling number. Some Ford integrations push telemetry instead, for example [this FordPass integration](https://github.com/marq24/ha-fordpass); in that case, keep Smart Polling off and use the incoming states as-is.

### Adapting smart polling to other EVs

Use the same pattern if your vehicle integration supports it: switch to frequent updates only when the car is driving or ready to drive, using a reliable vehicle-specific signal such as ignition, movement, or a phone connected to that car's Wi-Fi. When the car is parked, stop polling if possible or check only occasionally. **Every four hours** is the interval in this BYD setup, not a universal recommendation.

The goal is fewer requests and fewer unnecessary wake-ups, which can reduce standby power use on vehicles whose API wakes the car. The effect depends on the vehicle and its API. Prefer event-based telemetry or cached data that does not wake the vehicle when available, and follow the manufacturer's recommendations (for example, [Tesla Fleet API polling guidance](https://developer.tesla.com/docs/fleet-api/getting-started/best-practices#avoid-polling-device-data)).

## Release and development

The existing repo now has the [Marketplace custom integration layout](https://contributors.home-assistant.io/marketplace/guides/integrations/), with a single HACS category **Integration**. The frontend module is included inside the integration; there is no second Marketplace install. Before requesting official catalog inclusion, validate real sensor mapping in Home Assistant, verify the statistics chart, capture a synthetic screenshot, choose a license, and publish a release.

Run `python3 -m unittest discover -s test -p 'test_*.py'` and `npm test` (Node 22+). Tests use synthetic telemetry and mocked frontend APIs; local success does not prove installation on a real HA instance. For a synthetic frontend preview, serve the repo with `python3 -m http.server 8888 --bind 127.0.0.1` and open `http://127.0.0.1:8888/demo/`.
