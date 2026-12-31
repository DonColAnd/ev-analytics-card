# EV Analytics for Home Assistant

One **custom integration** with five bundled dashboard cards. It reads existing vehicle entities and calculates trips and realistic remaining range inside Home Assistant, even with no dashboard open. Initially modeled on the BYD Atto 3 EVO setup. It does not need your vehicle password. Optional Smart Polling can adjust the telemetry schedule; the integration does not control driving, charging, or locks.

## Install from Marketplace

In Home Assistant, go to **Settings → Marketplace → Add from link** and enter `DonColAnd/ev-analytics-card`. If asked for a type, choose **Integration**. Install it, then continue with step 2 below. This repository is not in the default Marketplace catalog.

### Swipe navigation (alpha v0.8.2-alpha.1)

Studio Dashboard and Vehicle Ultra have their own horizontal swipe gestures. No extra Simple Swipe Card or HACS add-on is required. Add Studio Dashboard directly to the dashboard (not inside a second swipe container). Swipe left/right on the vehicle image or another non-editing part of the central card. Vertical gestures scroll the dashboard; a swipe starting on a control will not activate that control. Use the dots (or Ultra's tabs/arrows) if preferred, and use the native map controls on the Location page.

To test this pre-release, go to **Settings → Devices & services → Marketplace**, open the EV Analytics repository device, enable its **Pre-release** entity if disabled, and turn it on. Refresh the repository information in Marketplace and install the alpha through **Settings → Updates**. Back up your HA configuration first, restart HA and reload the frontend (clear the Companion app frontend cache if the old card remains). The current stable release is unchanged. Disable the pre-release switch after testing; to roll back, reinstall the stable release. Report the card type, device/OS/browser and whether the dots work if swiping still fails.

### Energy cost ledger (v0.8.2-alpha.2 preview)

The second alpha adds a **weighted-average cost of stored battery energy**. It is an estimate, not a financial invoice or battery-current measurement, and does not replace the original replacement-cost sensor. Each vehicle has its own persisted ledger.

- **Home / EVCC:** map EVCC session total cost and (optionally) average rate. The saved matched session total has priority, including EVCC's own PV, feed-in and tariff calculations. If only a session average rate exists it is multiplied by estimated full-session grid energy; partial observed meter energy is not a full bill.
- **Other charging:** enter a fixed per-grid-kWh price or select an optional live price entity (currency/kWh, or an explicitly mapped numeric helper without a unit). New price readings apply prospectively to observed SOC increments. The earlier tariff is retained for earlier observed increments. Without timestamped energy measurements this is an interval estimate; when the price is unavailable the charge is unpriced, never free. Non-EVCC charge prices can still be explicitly corrected in the charge history.
- **Weighted battery cost:** if 40 kWh remaining were valued at 0.50 currency/kWh and 60 kWh are added at 0.30 per **stored** kWh, the new average is (40 × 0.50 + 60 × 0.30)/100 = 0.38/kWh. A charge's cost is divided over its usable SOC energy gain; when grid rates are used, charging efficiency is included once. A subsequent 20 kWh trip costs 7.60; 100 km at that energy use is 7.60/100 km. Old trips retain their earlier allocation when new energy is added. Explicit historic charge edits recalculate retained downstream allocations, not unrelated distance/energy/range learning.
- **Initial residual:** the ledger starts when valid SOC is first observed; existing v0.8.1 trips/charges are not imported as if their chronology were known. Enter an optional initial price per stored kWh if known. If upgrading an existing entry, use the action `ev_analytics.set_opening_price` with that vehicle's entry ID to explicitly correct the opening price. Unpriced residual energy stays unpriced (including unmatched SOC rises); incomplete trips display a dash and coverage, not zero currency. Unexplained losses reduce the mix without being booked as a driven trip. A currency change is not silently converted.
- **Trip statistics:** see allocated trip cost, cost/km, average cost/100 km, current battery price/value and price/distance coverage in Trip Analytics and Studio/Ultra; independent HA sensors also expose total allocated driving cost, priced distance, unallocated energy cost, and per-trip coverage. The distance-weighted average only uses fully priced trips. The legacy replacement-price input remains separate from the allocation ledger.
- The ledger holds up to 1,024 recent events with a checkpoint of earlier totals. Opening-price and charge corrections cannot rewrite events outside the retained horizon. The visible trip and charge logs remain bounded to 40 entries each. Update and restart HA; reconfigure to map optional price entities. Previous charging/route data is not invented.

## Manual installation and setup

1. Copy the full `custom_components/ev_analytics` directory to `/config/custom_components/ev_analytics` and restart Home Assistant. For a first check, use a test instance or leave the old automations intact.
2. Go to **Settings → Devices & services → Add integration → EV Analytics**. Follow the setup screens:
   - **Vehicle:** choose the **lifetime odometer**, **battery percentage**, and **vehicle on/ready** entities.
   - **Optional signals:** choose BYD charging, cable, the factory range reading, an optional *car-specific* phone signal and/or EVCC. If EVCC also charges another car, select the EVCC vehicle entity and enter the actual state for the EV you are configuring. Leave optional fields blank if you do not have them. Smart Polling is off by default; enabling Preview or Control adds a dedicated polling setup screen.
   - **Calibration:** confirm usable battery capacity and the starting estimate at 100%. The BYD defaults are 74.8 kWh and 304 km. Settings can be changed through **Reconfigure** on the integration entry.
   - **Vehicle dashboard (optional):** upload an exterior and top-view image from your device (or use existing /local/ paths). Map additional vehicle/status/control entities for Vehicle Ultra. Skip everything you do not have.
3. Refresh the browser. Add **EV Analytics: Studio Dashboard**, **EV Analytics: Studio Statistics**, or **EV Analytics: Studio Vehicle Controls** from the dashboard card picker. If an earlier manual dashboard resource was added for v0.1, remove that old resource before reloading so it cannot load outdated code.

| Card | Shows |
| --- | --- |
| Studio Dashboard | Swipeable overview and controls, integrated statistics and optional location |
| Studio Statistics | Standalone consumption, trip and charging analysis |
| Studio Vehicle Controls | Standalone top-view vehicle controls |

**Existing dashboards:** The original Vehicle Overview, Trip Analytics, Energy Statistics and Vehicle Ultra no longer appear in the card picker. Their type IDs and configuration remain supported; already placed cards stay where they are and can still be edited.

### Studio Dashboard (v0.8)

Studio is the selected premium design, a new optional card (`type: custom:ev-vehicle-studio`). Existing Vehicle Ultra and the three original cards keep their registered names and configuration. Studio automatically discovers configured vehicles and shows a switcher for multiple entries.

- Two horizontally swipeable **Overview** and **Controls** pages share the same height. A mouse or touch gesture on the image changes page; vertical scrolling is left to the dashboard. The alpha uses a unified gesture detector designed to avoid pointer cancellation, live state replacement and control mis-taps. The overview contains no vehicle command buttons.
- A horizontal battery bar shows actual SOC, a marker for the mapped target, and a CSS-only light sweep/soft glow only while either the vehicle charging entity or the exact matched EVCC charging entity is on. Cable-connected alone stays static blue; completed, error and unknown states are static. A PV mode uses turquoise, ordinary active charging green. Reduced-motion mode disables the animation.
- Active charging information is shown in a reserved space without changing the layout height. Power, energy, remaining time, ETA, target, EVCC reported cost, PV share and mode appear only if mapped; unavailable values are dashes. ETA from a duration is labelled approximate. Vehicle-specific and EVCC loadpoint fields are separate; an unplugged matched EVCC point or another selected vehicle cannot contribute its stale data to an external charge.
- The overhead view uses the selected local/native HA image and individual controls. Mapped entities display their actual state and open Home Assistant's native detail/controls. Lock, windows, trunk, hood and custom markers require explicit confirmation before the dialog opens. Studio never operates the car directly. Unavailable controls are disabled and unconfigured controls are hidden.
- Below the vehicle card: a single **Analysis** card with 7/30/90-day filters and **Consumption**, **Trips**, and **Charging** tabs. The optional location map is integrated into the vehicle card itself, independently of the analytics panel. The original standalone Trip Analytics and Energy Statistics cards remain available separately.
- Edit the card visually for uploads, image scale/vertical offsets, animation speed, accent and SOC/active/PV colors, status visibility, entity assignments and individual marker X/Y positions/visibility plus three optional custom control slots (entity, separate control, icon, label and position). Setup-level image and entity mapping is per vehicle. Use the visual editor to select a vehicle and override its image/entity/marker settings independently; the optional display filter pins the card to one car. Global appearance applies to the whole card. Use Home Assistant theme variables; Studio has English defaults and German labels.

The overview exterior image is displayed without its own tinted background, shadow or frame. Transparent PNGs blend into the card theme; backgrounds baked into uploaded images are preserved.

**EVCC session continuity (v0.8.2-alpha.12):** Changing optional EVCC meter, price or rate entities does not close an active charging session. A new cumulative meter starts with a new baseline; observations before and after the edit are kept as partial meter intervals, not a fictional whole-session measurement. EVCC's latest matching whole-session price is used once. Unknown vehicle identity during a reload is not proof of a different vehicle. An actual changed vehicle/load-point identity remains a hard boundary.

If an earlier version split one physical EVCC charge, expand the newest charge in Studio's Charging view and choose **Merge with previous EVCC record**, then explicitly confirm that both belong to the same physical session. The correction validates adjacency, matching odometer, SOC endpoints, battery capacity, efficiency and currency, and cost-ledger chronology. It refuses to modify non-adjacent or compacted history. The SOC gain is the union of the endpoints, not the sum of overlapping fragments; independently observed meter intervals remain partial, and the latest EVCC total is not added to the earlier one. The underlying data keeps an audit snapshot of both fragments. The HA action `ev_analytics.merge_evcc_charge` accepts exact older/newer record IDs and explicit same-session confirmation.

**Studio trip and hybrid overview (v0.8.2-alpha.11):** A compact KPI row shows the active trip (or last completed trip when parked): distance, estimated average electric use, and allocated cost per 100 km, with total trip cost below it. The live cost is a read-only preview using the same weighted battery-cost allocation; unpriced energy remains unknown, and hybrid trips show distance and duration instead of inferred electric consumption or mixed costs. The integrated Insights tab retains its period filter, charts and history, but no longer repeats the overview KPI row. Plug-in and non-plug-in hybrids display independently reported battery and fuel percentages with their separate electric and combustion ranges; missing readings remain dashes, not zero. If the tank sender reports above nominal capacity (for example 104% after filling), the original number stays visible while the graphic stops at full; battery SOC validation remains 0–100%. Standalone Statistics retains the period KPI summary.

**Studio top view (v0.8.2-alpha.10):** The controls image now fits the available card width with an aspect-ratio-aware size; control targets stay at least 44 px independent of the image scale. Individual window markers use compact icons and expose the full state in the tooltip and accessible label. A light, opaque, low-chroma background is removed only when connected to the image boundary and bright corners indicate a studio background. Private images are processed locally in the browser, never uploaded elsewhere, and original files and marker coordinates are preserved. For an image with intentional light margins or a poor automatic result, enable **Keep original top-view background** per vehicle. Transparent PNGs remain the recommended format.

**Dashboard navigation (v0.8.2-alpha.9):** Pick the vehicle in the first row and **Car**, **Insights**, or **Charging** in the second row. Car retains the overview/top-view swipe and optional map. Insights groups consumption and trips; Charging shows the selected vehicle’s charge history and costs. Switching vehicles keeps the selected section. A non-plug-in hybrid has no charging history. If **Hide integrated analytics card** is enabled, Studio stays on Car and hides the second row; turn it off to use all three sections. The two standalone cards are unaffected.

**Separate Studio cards (v0.8.2-alpha.7):** Add **EV Analytics: Studio Statistics** (`custom:ev-studio-statistics`) or **EV Analytics: Studio Vehicle Controls** (`custom:ev-studio-controls`) independently in the Dashboard card picker. Each can follow the garage switcher or be pinned to one vehicle. For a hybrid without a battery sensor, use its EV Analytics **Vehicle profile** sensor as the pin. Controls keep the top-view image, marker editor and native confirmation dialogs. Existing combined Studio cards behave as before; enable **Hide integrated analytics card** and/or **Hide controls page** if you add those cards separately.

**Hybrids:** In the integration setup or reconfiguration select **Plug-in hybrid (PHEV)** or **Hybrid without a plug (HEV)**. Choose *separate* vehicle-reported electric and combustion range entities (km or mi), and optionally fuel level (%) or reported fuel consumption (L/100 km). Do not use a combined range sensor. Missing ranges are dashes, not guessed or added. The odometer and drive-ready signal still record trips. SOC is optional for hybrids. PHEVs can log charging from an explicit vehicle/EVCC charging signal; map a battery capacity before estimating stored energy from SOC. HEVs have no plug-charging tab. EV-only range learning, SOC-based trip energy and driving cost allocation are not applied to hybrids because the two power sources cannot be separated from odometer and SOC alone. When changing a vehicle’s powertrain setting, the previous mode’s stored statistics are kept separate and restored if that mode is chosen again with the same core entities.

**Analysis (v0.8.2-alpha.6):** The header shows recorded distance, distance-weighted consumption and distance-weighted driving cost per 100 km. It reports price coverage and excludes unpriced trips rather than treating them as free; consumption only uses trips with an energy estimate. Tap a trip bar to inspect its data. The comparison only uses sufficiently populated trips of similar distance and the range explanation can remain hidden. Use **Trips** to expand a drive and inspect allocated cost, or **Charging** to expand a session and correct a non-EVCC tariff. EVCC reported session costs take priority and are not increased for charging losses again. Measured energy, estimated energy and estimated losses are shown separately. New records can include the trip SOC endpoints and a freshly reported, matched EVCC session PV share. Older records cannot be backfilled; the filter uses up to 40 retained trips and 40 charging records, not the Home Assistant recorder. Charging costs and allocated driving costs remain separate.

**Responsive layout:** Studio adapts to its own Home Assistant card width, even in a narrow dashboard column on a wide screen. Smaller layouts use compact spacing, adaptive picture sizes and two-column charging metrics; wider layouts enlarge the vehicle images and controls. The top-view markers stay relative to the actual image, and both swipe pages keep equal height. Manual image scale and offset settings remain available.

**Vehicle selection and independent lock display:** Studio automatically displays rounded vehicle buttons whenever at least two EV Analytics vehicles are configured and the optional vehicle filter is empty. The selected vehicle's image, controls, statistics and location follow the selection. The card keeps the current Overview/Controls page while switching. For each car, enable **Hide locking status on overview (keep top-view lock control)** in the selected-vehicle settings; the lock entity and top-view marker are not affected. The existing **Hide Central locking** marker setting remains independent.

Light markers are icon-only; a momentary Home Assistant button’s last-pressed timestamp is never rendered as an on-car status. Actual light-state entities still highlight when active.

**All windows:** In vehicle setup or in the Studio card's per-vehicle editor, map distinct **Open all windows button** and **Close all windows button** entities for cars such as BYD. A single movable All windows marker opens a choice menu, and the chosen option opens the associated native HA detail (press the actual button in HA). No command is automatically executed. Alternatively map an **All windows control (single cover)** for cars with a combined cover entity; that opens its usual HA controls. The optional Combined window status is independent, and is never inferred from button timestamps.

**Seat comfort controls:** If distinct **Driver/Passenger seat heating** and **Driver/Passenger seat ventilation** entities are configured, Studio shows one marker for that seat. Tap it to choose heating or ventilation; each opens its own native Home Assistant control. A single mapped function still opens directly. The shared marker uses the configured heating marker's position, or a previous ventilation position if heating was added later, and hiding one function retains the other as an independent marker. The editor uses the same layout. No vehicle commands are sent by Studio.

**Visual top-view layout:** Add or edit the Studio Dashboard card using Home Assistant's standard dashboard card editor. In **Selected vehicle: images, entities and markers**, upload any top-view or side-view picture with the native HA image selector (or choose an existing `/local/` path), and map the desired control entities. Choose the car in **Layout vehicle**. Drag the circular markers onto the picture, select a marker and enter its X/Y percentages, or use the arrow keys (Shift = five percentage points). These edits save to the card configuration with HA's normal Save button. The editor never opens more-info dialogs or sends vehicle commands. The precise X/Y fields directly below the picture are the single source for fine adjustments; native entity-form changes do not reset saved coordinates. All original YAML fields are supported. Each vehicle's layout is keyed independently by its EV Analytics battery sensor ID. Existing top-level one-vehicle settings remain supported; per-car overrides take precedence. Switching the layout vehicle does not change the vehicle display filter. If no image is selected or the image is unavailable, the card displays a generic top-view schematic instead.

Marker coordinates now describe the actual fitted image rectangle (including any padding/transparent pixels in the original file), not a fixed 1:2 container. Photos of any aspect ratio retain their proportions; the image and markers scale together. Existing positions on previously letterboxed pictures may need a one-time adjustment in the new visual editor. Images still stay within Home Assistant; no third-party image service is used.

**Setup:** Reconfigure EV Analytics if adding new vehicle/EVCC dashboard entities. For shared loadpoint data map the exact EVCC selected-vehicle entity and value in Optional signals first, then the dedicated EVCC dashboard fields. Map only entities specific to this vehicle in generic vehicle fields. For safety-critical controls select the correct lock/cover/button entity; pressing a marker opens the HA dialog rather than toggling the vehicle.

Cockpit and Flow are retained design studies for later variants; they are not final implemented card modes. The original offline Design Lab contains all three previews. No photo assets from that study are bundled in the public integration.

**Compact battery row (v0.8.2-alpha.6):** Studio shows the battery percentage at the start of the bar below the vehicle, with estimated range alongside it in whole units. The label stays readable when the fill is low; the existing charging colors and charge-limit marker are unchanged. To remove the range explanation completely, turn on **Hide range explanation** in the visual card editor (YAML: `hide_range_explanation: true`). The range calculation and forecast remain unchanged.

### Wallbox Live Studio (v0.8.2-alpha.16)

An independent, responsive fourth card for a shared EVCC charge point. It shows the currently selected EV, its local image, actual session power, SOC, charging limit, energy, cost, solar share and time. The cable and battery shimmer animate only when the EVCC charging binary sensor is on. The **Off / Smart / Fast** controls use native `off / smart / now` options. **Always charge** is separate and available only in Smart mode. Departure planning uses the existing `evcc_intg.set_vehicle_plan` service (exact matched vehicle, future HA-local date/time and target SOC); it never automatically switches modes or changes a charging limit. An existing plan can be removed explicitly. No commands run during rendering or on installation.

Add **EV Analytics: Wallbox Live Studio** in the dashboard card picker. A single modern EVCC loadpoint is discovered automatically; otherwise select its charging-mode entity in the English card setup. Related EVCC entities are inferred from the same loadpoint prefix; all can be manually overridden. Configure exact EVCC vehicle IDs and private vehicle images in the card editor (two vehicles), or add any number via YAML. EV Analytics vehicles with matching EVCC select entity and value are also discovered. Images use native Home Assistant media upload or a local path, never remote URLs. There are no personal entity IDs, pictures, addresses or credentials in the integration.

Example (replace these illustrative IDs and image paths, not real data):

```yaml
type: custom:ev-wallbox-studio
mode_entity: select.evcc_example_charger_mode
charger_label: My EVSE
hide_when_idle: true
vehicles:
  "db:1":
    name: My EV
    image: /local/my-ev.png
  "db:2":
    name: My PHEV
    image: /local/my-phev.png
visibility:
  - condition: or
    conditions:
      - condition: state
        entity: binary_sensor.evcc_example_charger_connected
        state: "on"
      - condition: state
        entity: binary_sensor.evcc_example_charger_charging
        state: "on"
```

With `hide_when_idle: true`, the card hides when disconnected or the known charging target is reached without active charging. Native dashboard visibility also removes the card's slot when not connected. Leave it visible while configuring by unticking the option temporarily. Charging history and energy-flow diagrams are not included. Missing or older session measurements display as unknown; metered EVCC costs are not estimated or re-priced. Device control and planning require the existing HA EVCC integration and its service permissions; no second integration or API credentials are required.

### Vehicle Ultra (swipeable garage)

**EV Analytics: Vehicle Ultra** is a legacy card retained for existing dashboards (`type: custom:ev-vehicle-ultra`). It is no longer listed in the card picker. It automatically discovers all configured EV Analytics vehicles and displays a vehicle switcher when there is more than one. Swipe horizontally, use the five tabs, or the page dots/arrows:

- **Overview:** live configured vehicle status, exterior photo, battery bar, realistic range, odometer and distance since charging. The range explanation is no longer on the overview.
- **Interior:** optional top-view photo with live overlays for door/window status, hood, trunk and cabin temperature. Without a photo, the mapped entities appear as readable tiles. Tap an overlay or tile to open the corresponding native Home Assistant entity detail or control dialog. The card does not directly operate any car function.
- **Insights:** the existing Trip Analytics and Energy Statistics cards, including their expandable trip log, temperature comparison and range explanation, scoped to the currently selected vehicle. The card editor also offers **Hide range explanation** to suppress just that section.
- **Charging:** battery, range, cable/charging status and optional power, charging target, remaining time and outdoor temperature.
- **Location:** the native [Home Assistant map card](https://www.home-assistant.io/dashboards/map/) displaying only the selected vehicle's reported GPS position. It follows the theme and supports zoom/pan; use tabs/dots while interacting with the map. The default history window is 8 hours, adjustable directly on the card (current position only, 1–168 hours). Set `map_history_hours` in the card editor or YAML for a custom default; 0 disables the trail, and per-vehicle YAML values override the global setting. The map uses the existing Home Assistant Recorder history and usual map provider; no additional GPS polling, no duplicate storage, and no inferred points for gaps. Missing Recorder history or sparse GPS updates mean the trail may be incomplete.

The card does not call car services. Interactive markers open Home Assistant's standard more-info dialog; only the dashboard user can choose the controls it offers. There is no dependency on Simple Swipe Card or Vehicle Ultra Card. Missing or unavailable readings display a dash. The exterior fallback is a generic illustration, not a manufacturer-specific car image.

The integration's English **Optional signals** screen lets you select a vehicle location entity (a device tracker, `person` entity or sensor with numeric latitude and longitude attributes). In **Vehicle dashboard (optional)**, upload your own exterior/side and overhead images through Home Assistant's native image-upload fields, or enter existing /local/ image paths. You can also select your own door, window, lighting, climate, seat, charging and other status/control entities. These defaults are per vehicle, so they also work with the automatic multi-car switcher. For one configured vehicle, the card editor can override these settings, and has its own native upload controls. The configured ignition, cable, charging and optional polling lock and outdoor-temperature sources are prefilled from EV Analytics. If a car shares a wallbox, map only **car-specific** charging values (not an unfiltered EVCC load point). Use Home Assistant's local `/config/www/` directory for your own pictures, referenced as `/local/...`. Uploaded photos are stored and served by Home Assistant's native image-upload integration; EV Analytics stores only their references. The card does not upload images to a third party. As with other HA uploaded images, use trusted images and be aware of who can access your Home Assistant dashboard and its image URLs.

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

All example entity IDs are placeholders. Marker coordinates are percentages from the image's left and top (5–95). Extra markers supplement the built-in positions. Optional `control` maps a separate entity to the more-info dialog while `entity` supplies the displayed state. A marker never calls an entity service directly. The available status fields are `lock`, `doors`, `ignition`, `plug`, `charging`, `charge_power`, `charge_target`, `charge_time`, `cabin_temperature`, `outdoor_temperature`, `location`, `headlights`, `climate_control`, `front_left_seat`, `front_right_seat`, `rear_left_seat`, `rear_right_seat`, `front_left`, `front_right`, `rear_left`, `rear_right`, `hood`, `trunk`. The current state is shown using Home Assistant's state formatting where available; raw generic binary sensors may show On/Off instead of Locked/Unlocked or Open/Closed. The charging panel reports observed sessions and estimated costs, not invoices.

## What the backend does

- A trip starts when the car reports ready/on or an optional car-specific phone flag turns on, except while the car is charging. It ends after at least five minutes off with no active phone flag. A late odometer report can correct trip distance until the next trip begins. Unknown ignition does not end a trip. Separate trips cannot be recovered if the source never reports a start/stop.
- Trip Intelligence recognizes matched EVCC charging and inferred stationary SOC increases, maintains a shared charge reference, and separates observed meter energy from SOC-based estimates. It rejects ambiguous rises while driving. See the detailed logic below.
- A full-range sample uses `distance ÷ percentage-point drop × 100` after at least **20 km and 5 percentage points** from the reference. Samples outside **150–500 km** are ignored. Current SoC scales the last plausible measurement, or the configured fallback before one exists.
- To seed or correct the reference, use **Developer tools → Actions → EV Analytics: Record a past charge**. Enter the odometer in km and the battery percentage **at the end of that charge**. When only one vehicle is configured, the vehicle field may be left blank.
- Trips and the range reference survive restarts. Historical trips from the old helpers are not imported. For a first setup there's no known since-charge reference until you record a charge or the integration detects one; the independent trip-based learning model can still learn from qualified trips.
- Energy estimates use the whole-trip drop in battery percentage times usable capacity; precision is limited by the vehicle's SoC steps and reporting lag. A zero or missing drop does **not** count as zero energy. The cumulative sensor only adds trips with a usable estimate, so it will undercount total energy if telemetry misses trips. It is not wallbox energy or a billing meter. Charging Analytics and Battery Health are intentionally not included.


### Trip Intelligence (v0.7)

The charge reference is shared by the realistic range and distance-since-charge sensors. No reference is invented at first installation: seed it with the manual action if you have a known past charge. Older stored references are preserved and labelled as legacy until a new qualified charge is observed.

- **Matched EVCC:** configure the charging and cable signals, the EVCC selected-vehicle entity and the exact vehicle state. A PV pause does not start a new session. If the vehicle's own charging signal confirms charging without an exact EVCC match, the event is labelled **vehicle charging signal**, not home charging.
- **Unobserved charging (e.g. away from home):** a cumulative SOC increase of at least two percentage points at a previously observed stationary odometer is treated as an inferred charge. A first wake-up reading at the same odometer can also capture an overnight charge before a trip begins. Driving regeneration, a single one-point fluctuation and SOC jumps paired with an unexplained odometer change do not establish a new reference. SOC calibration can still look like charging; inferred is deliberately not labelled as proven public charging.
- The highest observed charge SOC and confirmed stationary odometer update a single reference. A delayed odometer during explicitly confirmed charging or the five-minute post-trip correction window may correct that reference without duplicating the charge. Subsequent SOC increases at the same parked episode are merged until movement or a newly observed explicit connection. Unplugging allows late SOC updates without duplicating the charge. If no positive SOC change was observed, a wallbox session alone does not invent an end SOC.
- The last 40 observed charge records are stored locally, including evidence source, odometer, SOC endpoints and energy/cost estimates. No route history is added. A partial observation is not a full charge session invoice.

**Optional meter and tariffs:** Choose a lifetime cumulative EVCC energy sensor with Wh, kWh, or MWh units (not a resetting session meter). A meter delta is only counted while the exact selected vehicle is connected/charging. A counter reset invalidates that session's observed meter value. Start/end timing can miss energy, so this is marked *observed EVCC grid energy*, not total billed energy. Missing readings or rates remain unknown, not zero.

In the calibration screen, you may enter a home EVCC rate, a non-EVCC rate and a separate replacement electricity rate for trips, in the Home Assistant currency per grid kWh. All are optional. Charging efficiency defaults to 90%, configurable from 50–100%; this assumption is used only for electricity/cost estimates, not the range model.

- Battery energy gain = usable capacity × observed SOC increase / 100.
- Estimated grid energy = estimated battery energy gain / assumed charging efficiency.
- Estimated session cost = estimated grid energy × configured rate.
- Cost of observed EVCC energy = observed cumulative meter delta × configured home rate. This can be incomplete.
- Trip consumption = estimated driving energy / measured trip km × 100. Estimated trip replacement cost = estimated driving energy / assumed efficiency × replacement rate. It does not claim to follow the actual purchase cost or mix of electricity already stored in the battery.


**Reported EVCC costs and retrospective entry:** In Optional signals you can also map EVCC's session total cost (`sessionPrice`) and its average session price per kWh (`sessionPricePerKWh`). Both require exact vehicle identity and the correct currency (e.g. EUR or €, EUR/kWh or €/kWh). See the [EVCC state reference](https://docs.evcc.io/de/reference/state/). The integration keeps the latest updated value observed during the matching connection; stale values before the session and resets after unplugging cannot overwrite it. The final accounting value may be missed if EVCC only publishes it after disconnect. These values are shown separately from estimates; reported EVCC cost can reflect dynamic tariffs and solar share.

In Vehicle Ultra → Charging → Charging history, non-EVCC sessions with an estimated grid-energy figure have a manual price input. Enter the applicable price per grid kWh (such as 0.59 EUR/kWh) and click Save price. In Insights → Trip log → Edit trip electricity prices, you can separately set the replacement electricity price for an individual completed trip. This is also possible for existing saved trips with a usable energy estimate. The selected trip uses its recorded efficiency, or the configured efficiency for older records without it. Manual prices are preserved across restarts and do not alter SOC, distance, energy consumption, trip samples or the range estimate. Other trips and charges are not repriced. A trip estimate does not identify which mix of previously purchased energy was used; edit a charge and a trip independently if desired. The service `ev_analytics.set_record_price` offers the same workflow using the unique record ID from the relevant history sensor; no vehicle commands are sent.

Vehicle Ultra → **Charging** displays latest values and an expandable charging history; **Insights** displays trip consumption, replacement cost, trip log and cold/warm comparisons. A trip observed stopping before charging can use its pre-charge SOC endpoint; if that endpoint is missing, energy is not invented. The distance correction window ends after five minutes or at the next trip, preventing later parked odometer updates from indefinitely changing the previous trip. Temperature learning remains based on actual qualified trips, not a fixed winter discount. The range-based predicted consumption sensor reports 100 × usable capacity / estimated full-charge range in kWh/100 km; it is a forecast (including the fallback before learning), not a measured trip. Estimates depend on available telemetry and are not billing data.

### Expandable card details

- **Vehicle Overview → Why this range?** shows the estimate's source, equivalent full-battery range, applicable sample counts, outdoor temperature, and the vehicle-reported range if configured. The standalone Vehicle Overview card also offers **Hide range explanation** in its editor. The timestamps are when the battery and odometer states last changed in Home Assistant. They are not guaranteed vehicle transmission timestamps.
- **Trip Analytics → Trip log** shows up to 12 recent completed trips with end time, distance, duration, outdoor temperature and estimated consumption, when available. Up to 40 trips are kept in the integration's local store, with **no GPS data or route history**. The optional Location map displays the already-existing tracker and Home Assistant Recorder history only. The trip list is excluded from long-term Recorder attributes. The log allows a short window for late odometer data; existing trips from before the update are not backfilled.
- **Energy Statistics → Cold vs warm trips** compares total estimated kWh divided by total distance within the same distance band. It requires at least three cold trips (≤5 °C) and three warm trips (≥15 °C) in that band, with valid temperature and estimated energy. The comparison does not account for speed, exact route or driving style.

With one automatically mapped vehicle, the details use its sensors automatically. If you've assigned card entities manually, select the EV Analytics range sensor for the first panel and its **Trip history** sensor in the other two cards.

### Range learning and outdoor temperature

The fallback uses driving since the last recognised charge: **full-charge range = 100 × kilometres driven ÷ battery percentage points spent**. Multiply that figure by the current battery percentage divided by 100. For example, 60 km using 20 points implies 300 km at full charge, or 120 km at 40%. A new sample requires at least 20 km and 5 points, and the implied full range must be 150–500 km. Until it has a valid sample, EV Analytics keeps the last plausible estimate or uses the configured starting value (304 km for the BYD defaults).

With **Learn from completed trips** enabled, the integration collects non-overlapping driving samples. It can combine short completed trips until the same distance and battery-drop thresholds are met. Early late-odometer corrections are included for up to five minutes after trip processing, or until the next trip begins. The estimate uses the last 40 valid samples, weights recent samples more, and starts using them after the first three qualifying samples. It does not import historical trips or use wallbox energy and does not send anything to a cloud training service.

Choose an optional **Outdoor temperature** entity (for example a shaded local weather sensor) under **Optional signals**. EV Analytics records a distance-weighted temperature for the drive when enough readings are available and compares the current temperature to past samples within 10 °C. With at least three comparable samples covering 60 km, it blends nearby-temperature results with the overall learned consumption. Otherwise it uses the overall learned estimate or the original fallback. A missing temperature never becomes 0 °C. A stationary sensor at home represents your home area, not necessarily the weather along a long trip. This is a practical estimate, not a guarantee of how far the vehicle will drive.

## BYD smart polling with a phone Wi-Fi trigger

Smart Polling is optional and disabled by default. **BYD Vehicle** uses separate telemetry and GPS controls; integrations with a single writable interval can use the single-interval mode below. It adjusts the selected BYD or single polling intervals, or optionally invokes explicitly configured sync-only buttons/scripts; smart polling itself does not send lock, unlock, charging, or driving commands.

### Set up built-in polling without YAML

1. Open **Settings → Devices & services → EV Analytics → Reconfigure** (or add the integration). Under **Optional signals → Smart Polling**, select **Preview** first and choose **BYD: separate telemetry and GPS**. No BYD calls or settings changes are made in Preview.
2. Select your phones' **raw Wi-Fi/SSID sensors**, enter the **exact car Wi-Fi name**, and select **Telemetry polling interval** and **GPS polling interval** from the same BYD device as **Vehicle on / ready to drive**. Add the vehicle lock sensor if available. Automatic polarity treats a standard Home Assistant lock entity's `locked` state or a binary lock sensor's `off` state as locked. Choose explicit polarity for a generic binary sensor.
3. Check EV Analytics' **Smart polling profile** diagnostic sensor and its interval attributes during a drive and after parking. For the built-in phone signal, leave **Phone connected to this car** blank unless you also want a separate, car-specific binary signal. Your selected raw SSID sensors are combined automatically.
4. When preview matches what you expect, **disable your previous polling automation**, then select **Control** and confirm that no other automation controls those same intervals. To revert, select **Off**, check the BYD intervals, and re-enable the old automation. On a normal reload/removal, EV Analytics attempts to restore interval values it changed, but does not overwrite values another controller changed in the meantime.

### Polling behavior

| Vehicle state | Telemetry | GPS |
| --- | --- | --- |
| Vehicle on or at least one tracked phone connected to the BYD Wi-Fi | 60 seconds | 60 seconds |
| Last phone disconnected or vehicle stopped, until the car locks or 5 minutes elapse | 60 seconds | 60 seconds |
| Parked and actively charging (BYD signal or EVCC matched to this BYD) | 60 seconds | 4 hours |
| Parked, not locked or lock status unknown (lock sensor configured) | 5 minutes | 4 hours |
| Parked and confirmed locked (or no lock sensor configured) | 4 hours | 4 hours |

The first phone to join and the last phone to leave trigger an immediate telemetry and GPS refresh in Control mode; active charging and entering the awaiting-lock profile start with a telemetry refresh only. Connecting a second phone does not trigger an extra refresh. If a number entity or BYD device is unavailable or invalid, the controller waits rather than writing to another vehicle. Intervals and the parking grace duration are configurable within the BYD source's supported range. The old external automation is still an option if built-in polling is off.

### Single-interval sources (Ford or other EVs)

Select **Single polling interval** if your vehicle integration exposes one writable **Number** entity for polling. Map that entity in the wizard; EV Analytics changes only that interval, not a separate GPS interval, and does not call any BYD-specific refresh actions. The standard values are identical: **60 seconds active, 300 seconds awaiting lock (if mapped), 14,400 seconds idle, 300 seconds maximum parking grace**. You can override each within the source's supported range. The wizard uses seconds; the controller also supports source numbers expressed in minutes or hours.

The phone Wi-Fi signal is optional: for a vehicle without a suitable SSID sensor, leave both Wi-Fi fields blank and use vehicle readiness. Ford support is conditional on the integration exposing the writable polling number. Some Ford integrations push telemetry instead, for example [this FordPass integration](https://github.com/marq24/ha-fordpass); in that case, keep Smart Polling off and use the incoming states as-is, or choose the optional push-first sync actions below.

### Button / Script based polling (Ford and other push-based sources)

Choose **Button / Script based polling (push-first)** in Smart Polling. This is separate from BYD and the single Number interval controls. Leave Smart Polling Off if your push data are already reliable. Select Preview first; it does not press any button or run any script.

- **Local Sync** (optional): map a non-waking API/cache refresh button or a vehicle-specific sync-only HA script. While driving/ready (or phone connected), it runs at most once per active interval (60 s by default), only when a configured vehicle-data timestamp is stale or unavailable. Without a timestamp it may run at the selected interval while active. At a confirmed stop, it can perform one final local refresh during the short grace period, subject to the same interval.
- **Remote Sync** (optional): map a different button/script that requests fresh data from the vehicle. A **source-provided vehicle-data timestamp sensor** (ISO 8601 with timezone) is required when mapping Remote Sync. Do not select a local poll time or a button press timestamp. After an observed drive ends, the controller waits for push updates (120 seconds by default); only if the timestamp is still known and older than the stop (with a 15-second reporting-lag allowance) can it make one remote attempt. Unknown timestamps, unknown readiness and active/unknown charging signals prevent a wake-up. A new drive or fresh data cancels the pending wake-up. Startup while parked never requests Remote Sync.
- **Parked**: after the short post-drive window, wait for the vehicle's normal push data; no periodic remote or local sync in standby.
- **Remote protection**: rolling 24-hour attempt budget, default 8, maximum 24; cooldown default 30 minutes, minimum 15 minutes. The budget is stored locally before dispatch so reload/restart or a timeout cannot immediately repeat requests. A failed attempt still consumes a slot. The budget covers only this EV Analytics entry, not manual actions or other automations. In [FordPass guidance](https://github.com/marq24/ha-fordpass/issues/278), the maintainer reports a 24/24h limit and warns that Remote Sync can drain the 12V battery. Never map Remote Sync as Local Sync or automate other vehicle commands through these fields.
- **Control**: confirm only sync-only actions are mapped and disable duplicate external automations. The integration uses only button.press or script.turn_on on the selected entity. A script should target only the specified vehicle. Inspect the Smart polling profile diagnostic sensor for intended action, data age and remaining remote budget; no readback can guarantee actual vehicle refresh.

With action-based polling and a configured vehicle timestamp, Studio shows the age of provider-reported vehicle data instead of a local cache refresh. Delayed odometer updates can amend the observed trip for up to 20 minutes from confirmed stop (5 minutes stop confirmation and a 15-minute correction window), only before another drive. If no movement has been received when a new trip starts, the unresolved earlier candidate is not given invented distance or duration. Interval-based BYD polling keeps its existing timing. The timestamp is source-wide and does not guarantee every individual vehicle signal is current.

Ford users may map FordPass's **Poll API** (local refresh) and **Request Update** (remote refresh); available entities depend on the source integration and installed version. FordPass **Last Refresh** is backed by the source updateTime in the current upstream implementation and may be a suitable freshness sensor; verify it reflects vehicle data in your installation. If there is no trustworthy vehicle-data timestamp, keep Remote Sync unconfigured. See [FordPass documentation](https://github.com/marq24/ha-fordpass#services). No automatic charging, lock or ignition actions are part of smart polling. This approach also works for another source with a button or sync-only HA script.

### Adapting smart polling to other EVs

Use the same pattern if your vehicle integration supports it: switch to frequent updates only when the car is driving or ready to drive, using a reliable vehicle-specific signal such as ignition, movement, or a phone connected to that car's Wi-Fi. When the car is parked, stop polling if possible or check only occasionally. **Every four hours** is the interval in this BYD setup, not a universal recommendation. With a configured lock sensor, exhausting the parking grace no longer immediately switches to standby: the default intermediate telemetry interval is five minutes until the vehicle reports locked. GPS remains at standby, and a charging vehicle still gets fast telemetry. A missing/unavailable lock reading is not confirmation of locking. You can set a different optional unlocked interval; it must be supported by the selected telemetry Number. Without a lock entity, the original grace timeout still applies. This mode may wake a car that remains unlocked, so select a suitable interval for your vehicle.

The goal is fewer requests and fewer unnecessary wake-ups, which can reduce standby power use on vehicles whose API wakes the car. The effect depends on the vehicle and its API. Prefer event-based telemetry or cached data that does not wake the vehicle when available, and follow the manufacturer's recommendations (for example, [Tesla Fleet API polling guidance](https://developer.tesla.com/docs/fleet-api/getting-started/best-practices#avoid-polling-device-data)).

## Release and development

The existing repo now has the [Marketplace custom integration layout](https://contributors.home-assistant.io/marketplace/guides/integrations/), with a single HACS category **Integration**. The frontend module is included inside the integration; there is no second Marketplace install. Before requesting official catalog inclusion, validate real sensor mapping in Home Assistant, verify the statistics chart, capture a synthetic screenshot, choose a license, and publish a release.

Run `python3 -m unittest discover -s test -p 'test_*.py'` and `npm test` (Node 22+). Tests use synthetic telemetry and mocked frontend APIs; local success does not prove installation on a real HA instance. For a synthetic frontend preview, serve the repo with `python3 -m http.server 8888 --bind 127.0.0.1` and open `http://127.0.0.1:8888/demo/`.

**Alpha 13:** A verified split EVCC session may be repaired even after subsequent retained trips; the contiguous charge events are replaced and the original trip events replayed in chronological order. A trip between the fragments or a missing ledger event still prevents repair. The optional verified_grid_kwh service parameter records an independently verified completed EVCC session's grid energy separately from partial measurements. Very small SOC changes are marked uncertain, not replaced with invented consumption. Two valid learning samples now provide a provisional range using a baseline-weighted consumption rate; temperature-specific learning still requires three comparable samples.

**Alpha 14:** When a trip lacks a fully priced battery mix, Studio displays an explicitly marked approximation from its saved replacement tariff (manual or configured at the time), or extrapolates the known fraction of the battery mix at that trip. No current price is applied to old trips automatically, no unknown energy is treated as free, and these estimates never change the actual allocation ledger. The statistics card shows a separately labeled approximate average when such values are included.

**Alpha 15:** Short or low-SOC-resolution BEV trips show a separate prior-driving consumption reference. It combines whole completed trips from the preceding 30 days, targeting 50 km, requiring at least 3 trips, 30 km and energy equivalent to five battery percentage points. Future trips and the current trip are excluded. This is a distance-weighted orientation, never replacement trip energy, range training or cost allocation.


### Adaptive SOC resolution (Alpha 18)

EV Analytics learns the finest observed SOC grid per configured battery
sensor (e.g. whole percentages versus tenths). Before fractional readings
are observed, whole-percent values are treated as provisionally coarse.
A subsequent finer reading immediately disables the coarse-grid fallback.
For coarse grids, a trip with fewer than five reported SOC steps has high
relative uncertainty. Where enough earlier trip energy/distance is
available, the overview displays a distance-weighted estimated consumption
instead of the individual raw SOC ratio; the raw ratio remains visible.
Zero-drop trips with known equal endpoints contribute distance to the
reference, not invented energy. Missing endpoints interrupt the reference.
The estimated cost may reuse the price basis from that trip, scaled by the
modeled consumption; raw trip and cost history are not rewritten.

For range learning, coarse grids require at least ten SOC steps (and at
least five percentage points) in an independent training sample. Prior
samples below this threshold are not used in the learned model. A provisional
range pools earlier trips, aiming for 100 km and ten SOC steps, when enough
data is available and the result is in the existing plausible range limits.
The lower confidence estimate is labeled; fine SOC sources keep their
existing behavior. No synthetic observations are used to train the model.
SOC updates after trip finalization cannot reliably be distinguished from
stationary auxiliary load without a vehicle-side observation timestamp;
they are not retroactively charged to a completed trip.


**Alpha 19:** Theme-aware, compact native location map integrated into Studio, with a default 8-hour history and per-vehicle duration selector. The map is independent of analytics visibility and uses only the configured GPS entity. The trip and charging ledgers still do not record location data.

**Alpha 20:** GPS `person` entities are supported in the setup assistant, Studio and Ultra card editors, and YAML. Only the explicitly selected vehicle location entity is used, including its existing Recorder history. For a person assigned to multiple trackers, Home Assistant determines which tracker supplies its position.


**Alpha 22:** Studio and Ultra maps now prefer the selected GPS entity's existing Home Assistant profile picture (including `person` vehicle profiles). The native default marker mode displays the profile picture; explicitly choosing a name or icon suppresses it. Without a picture they keep the native entity icon. Changing or removing a profile picture is handled without touching location history, other people, or vehicle settings.

**Alpha 23:** The Car overview keeps distance, consumption and cost compact, with only duration, total cost and an explicit estimate label where required. Raw SOC, previous-trip reference, tariff/mix coverage and modeled versus raw costs remain in Insights → Trips. Tap a trip KPI to open the corresponding Home Assistant entity history; the new current-or-last-trip numeric sensors record the displayed values from installation onward, including model estimates where applicable. Existing raw trip sensors, stored records and cost ledger are unchanged. Odometer and temperature values also open their existing entity dialogs. The map history selector updates the existing native map in place (with a reserved map footprint for older implementations) rather than removing the card or scrolling the dashboard.

**Alpha 25:** Stationary ignition/phone pulses, including during Home Assistant startup, no longer overwrite the last completed trip. A bounded grace period handles delayed odometer updates; old zero-distance snapshots recover the latest valid trip from the vehicle's saved log without replaying costs or learning.

**Alpha 24:** Tap the battery bar, range, lock/doors/windows/cable status, and supported hybrid fuel bar/range to inspect their corresponding Home Assistant entities. These actions open the native entity dialog only; they never execute a vehicle command. Trip cost in Car shows only the cost per 100 km; total costs remain available in Insights. The KPI labels are aligned at the top.


### Native vehicle signals — no manually created helpers

EV Analytics accepts binary entities **and raw status sensors** for ready/ignition,
charging, cable connection and vehicle-specific phone connection. In the setup
wizard select the original entity from your vehicle integration. Common states
such as FordPass `CHARGING`, `CHARGINGAC`, `NOT_READY`, `CONNECTED` and
`DISCONNECTED` are normalized internally. For other vendors enter both
comma-separated custom active and inactive states if needed; unrecognized or
unavailable states remain unknown. EV Analytics automatically exposes the
normalized status as a read-only binary sensor on the corresponding vehicle.
No separate template sensor or automation is required.

For a Ford Kuga PHEV, select the original vehicle ready, EV charging status,
EV plug status, SOC and odometer entities, and optionally the original vehicle
charging power in **Vehicle dashboard**. If the charging status is unknown,
confirmed connected cable plus genuine vehicle-specific charging power over
100 W can support detection; a known inactive status overrides a potentially
stale power value. Never select shared wallbox power here. A plug alone or a
hybrid's SOC increase alone is not evidence of charging. FordPass-only records
can represent home or public charging; they do not prove location. EVCC
configuration and control are independent.

Select usable battery capacity when known to estimate battery energy from the
SOC gain. If a PHEV's usable capacity is unknown, confirmed charging records with
a positive SOC gain retain the SOC endpoints, while kWh and cost remain unknown.
No fictitious battery capacity or zero-cost record is generated. Existing
binary mappings continue to work; reconfigure to raw entities without
manually creating helpers. Completed histories remain intact when changing the
ready-status source (an incomplete trip is reset).

**Alpha 27:** Short trips with unchanged coarse SOC can display a clearly estimated cost using the same modelled consumption and the historical known battery mix or saved trip tariff. No synthetic energy or cost is posted to the ledger; unpriced amounts remain unknown. The existing distance-since-charge sensor is shown in Studio. Numeric consumption, trip/session amounts, prices, coverage and distance are eligible for Home Assistant long-term statistics; cumulative corrected ledger totals use `total`, odometer and cumulative driving energy retain `total_increasing`. The new recent distance-weighted consumption sensor uses qualifying trips (up to 40, recent 30 days), not a simple average of individual trip percentages. Statistics begin when recording is enabled and do not retroactively recreate missing history.
