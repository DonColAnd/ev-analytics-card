# EV Analytics Cards for Home Assistant

One dashboard package, three cards. Built initially around a BYD Atto 3 EVO setup, with configurable entities for other EVs. This is a **Marketplace/HACS Dashboard** package, not a Core integration: it reads existing Home Assistant entities, runs in the browser, and never needs BYD credentials.

| Card | Shows |
| --- | --- |
| Vehicle Overview | Battery %, estimated range, odometer, optional local vehicle image |
| Trip Analytics | Last-trip distance, energy, efficiency, duration and an optional energy-cost estimate |
| Energy Statistics | Energy used for driving, by day, week or month, from Home Assistant's long-term statistics |

Charging Analytics and Battery Health are intentionally not included. The package does not create entities, reconstruct trips, or derive driving energy from charging energy.

## Install for local testing

1. Copy `ev-analytics-card.js` to `/config/www/ev-analytics-card.js` (create the `www` directory if needed).
2. In Home Assistant, go to **Settings → Dashboards → Resources**, add `/local/ev-analytics-card.js` as a **JavaScript module**, then reload the browser. Enable Advanced Mode in your Home Assistant profile if Resources is hidden.
3. In a dashboard, add the cards from the picker or use the example YAML below. The IDs are placeholders. Map them to existing sensors from your BYD data source and trip logger.

```yaml
type: vertical-stack
cards:
  - type: custom:ev-vehicle-overview
    name: BYD Atto 3 EVO
    soc: sensor.byd_battery
    range: sensor.byd_realistic_range
    odometer: sensor.byd_odometer
    # image: /local/byd.webp
  - type: custom:ev-trip-analytics
    distance: sensor.byd_last_trip_distance
    energy: sensor.byd_last_trip_energy
    # consumption: sensor.byd_last_trip_consumption
    # duration: sensor.byd_last_trip_duration
    price_per_kwh: 0.30
    currency: EUR
  - type: custom:ev-energy-statistics
    driving_energy_total: sensor.byd_driving_energy_total
    period: day
    days_to_show: 14
    # period_energy: sensor.byd_monthly_driving_energy
```

- **Trip** values should all describe the same completed trip. Consumption is calculated from energy and distance only when both units are understood and distance is positive. Estimated cost is trip energy times the configured price, not a bill or a measure of AC charging losses. Omit the price to hide this estimate.
- **Energy** needs a cumulative *driving* energy sensor with unit `Wh`, `kWh`, or `MWh`, valid long-term statistics, and state class `total` or `total_increasing`. Do not use a last-trip value or wallbox total as this entity. If you do not have a suitable cumulative entity yet, leave that card unconfigured. Optional period energy displays the live value of a separate, already aggregated sensor.
- Missing readings appear as a dash; zero is a valid reading. Range is displayed from your chosen sensor. The cards are read-only and use Home Assistant's own theme.

## Marketplace / HACS release checklist

- Keep the repository name `ev-analytics-card` so it matches the root JavaScript file.
- Test the installation and visual editor on an actual Home Assistant instance and check all three cards with real sensors.
- Add a screenshot with synthetic data, choose a license, and make the repository public when ready. Create a GitHub release. Try adding it in HACS as a custom repository, category **Dashboard**, before requesting catalog inclusion.
- Packaging follows the [Home Assistant Marketplace dashboard guide](https://contributors.home-assistant.io/marketplace/guides/dashboard/) and [HACS Dashboard requirements](https://hacs.dev/docs/publish/plugin/). It is not currently listed.

## Development

Run `npm test` (Node.js 22+; no npm dependencies) for contract, unit conversion and mocked rendering tests. These do not replace testing inside Home Assistant. For a synthetic preview, serve the repository with `python3 -m http.server 8888 --bind 127.0.0.1` and open `http://127.0.0.1:8888/demo/`.
