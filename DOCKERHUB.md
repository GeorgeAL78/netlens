<p align="center"><img src="https://raw.githubusercontent.com/GeorgeAL78/netlens/main/assets/icon.png" width="96" alt="NetLens icon"></p>

# NetLens

**A dashboard for UniFi networks.** Self-hosted, it shows **who used how much, of what, and
when**, how good each device's **Wi-Fi** is, how your **access points, switches and gateway**
are doing, and what your firewall and intrusion prevention **blocked** — and it keeps that
history, which UniFi itself deletes after a day or a week.

> Not affiliated with, endorsed by, or sponsored by Ubiquiti Inc. UniFi is a trademark of Ubiquiti Inc.

Source, issues and full documentation: **https://github.com/GeorgeAL78/netlens**

## Screenshots

| | |
| --- | --- |
| ![Overview — findings and the internet line](https://raw.githubusercontent.com/GeorgeAL78/netlens/main/assets/screenshots/home.png) | ![Day — every device by hour](https://raw.githubusercontent.com/GeorgeAL78/netlens/main/assets/screenshots/day.png) |
| **Overview** — what was checked, and findings in plain language | **Activity › Timeline** — every device by hour |
| ![Usage — apps, categories and top apps](https://raw.githubusercontent.com/GeorgeAL78/netlens/main/assets/screenshots/usage.png) | ![Device — traffic, places and events](https://raw.githubusercontent.com/GeorgeAL78/netlens/main/assets/screenshots/device.png) |
| **Activity › Apps** — top apps, search by app, category or device | **Device** — in tabs: what stands out, its day by hour, top apps and the latest events |
| ![Network — live map with front panels and cables](https://raw.githubusercontent.com/GeorgeAL78/netlens/main/assets/screenshots/network.png) | ![Protection — blocks and intrusions with filters](https://raw.githubusercontent.com/GeorgeAL78/netlens/main/assets/screenshots/security.png) |
| **Network › Map** — the front of each gateway and switch with every port, cables coloured by speed, and one network or Wi-Fi name to follow; click a switch for each port's traffic and dropped packets | **Protection** — every block as one incident, with filters; ads and trackers on their own tab |
| ![Wi-Fi — radios and channel suggestions](https://raw.githubusercontent.com/GeorgeAL78/netlens/main/assets/screenshots/wifi.png) | ![Nearby networks — the ones sharing your channels](https://raw.githubusercontent.com/GeorgeAL78/netlens/main/assets/screenshots/wifi-nearby.png) |
| **Network › Wi-Fi** — each radio's channel, load and interference; channel suggestions from UniFi's RF scans | **Network › Wi-Fi › Nearby** — of the hundreds of networks around, the loud ones on your channels |
| ![Internet — availability, outages, latency and busiest moments](https://raw.githubusercontent.com/GeorgeAL78/netlens/main/assets/screenshots/internet.png) | ![Devices — new devices, maker and where they connect](https://raw.githubusercontent.com/GeorgeAL78/netlens/main/assets/screenshots/devices.png) |
| **Network › Internet** — availability, outages, latency per test target, the busiest moments against your line | **Devices** — what needs you, then every device grouped by where it connects, with its type, signal or speed and today's use |
| ![Live — the line, busiest devices and every port](https://raw.githubusercontent.com/GeorgeAL78/netlens/main/assets/screenshots/live.png) | ![Sites — every site each device connected to, by category](https://raw.githubusercontent.com/GeorgeAL78/netlens/main/assets/screenshots/sites.png) |
| **Network › Live** — the last hour of the line, then live every few seconds; who is connected, the busiest devices and every port with their own graphs | **Activity › Sites** — every site each device connected to, filtered by category |
| ![Alerts — messages, weekly report and daily limits](https://raw.githubusercontent.com/GeorgeAL78/netlens/main/assets/screenshots/alerts.png) | ![Firewall rules — your rules in plain words](https://raw.githubusercontent.com/GeorgeAL78/netlens/main/assets/screenshots/firewall.png) |
| **Alerts** — messages to your phone or inbox, the weekly report, and daily limits per app and device | **Protection › Firewall rules** — your UniFi firewall rules in plain words, in order, with how often each blocked something; what the zones do when no rule matches |
| ![Networks — who can reach what, data per network, addresses and VPNs](https://raw.githubusercontent.com/GeorgeAL78/netlens/main/assets/screenshots/networks.png) | ![Check-up — what is set up well and what isn't](https://raw.githubusercontent.com/GeorgeAL78/netlens/main/assets/screenshots/checkup.png) |
| **Network › Networks** — who can reach what, data per network and Wi-Fi name, addresses, and VPNs with who is connected | **Protection › Check-up** — what is set up well in UniFi and what isn't, in plain words |
| ![Speed test — how fast the Wi-Fi is in each room](https://raw.githubusercontent.com/GeorgeAL78/netlens/main/assets/screenshots/speed.png) | ![Open ports — what is open to the internet and who uses it](https://raw.githubusercontent.com/GeorgeAL78/netlens/main/assets/screenshots/ports.png) |
| **Network › Speed test** — how fast the Wi-Fi is in each room, from your phone to NetLens | **Protection › Firewall rules › Open ports** — every port open to the internet, who opened it, and its use |

<sub>Screenshots use a made-up demo network, not real data.</sub>

## Features

- **Overview** — one card per device in plain language: what needs you, what is worth knowing, and
  history. Big transfers, weak Wi-Fi, slow links, blocked threats, new devices, equipment problems;
  devices bouncing between access points; and whether a Wi-Fi change helped, before and after.
- **Activity › Timeline** — devices × hours: when each device was busy, roamed or got blocked; click an hour to
  see its top apps and everything that happened in it.
- **Network › Map** — a card per gateway, switch and access point, with the front of each switch and gateway, cables coloured by speed from port to port (click a port to pick its cable out), one network or Wi-Fi name to follow, Wi-Fi band and signal, VMs and containers under their host; each port's traffic, busiest 5 minutes and dropped packets; the network at any time in the last 90 days, and its history.
- **Network › Wi-Fi** — each radio's channel, load and interference, channel suggestions from UniFi's RF scans, the nearby networks loud enough to share your channels (sifted from hundreds), and every Wi-Fi device's signal, band, roams and failed joins.
- **Network › Live** — the line over the last hour then live every few seconds, who is connected per access point, band and Wi-Fi name, the gateway's load, the busiest devices and every port with their own graphs; small live graphs on Overview and the Network map.
- **Network › Internet** — availability, every outage, latency per test target, the busiest download and upload against your line, public-address history and speed tests.
- **Network › Speed test** — from your phone to NetLens, per room, with access point, band and signal; nothing goes over the internet.
- **Moves and equipment** — a device moving to another port or network is noted and listed on its page; restarts, outages and firmware updates of your UniFi equipment over any period.
- **Device** — in tabs: a summary of what stands out, its day by hour, apps and events, connection (Wi-Fi joins, Wi-Fi problems, Wi-Fi history with why it left, or every port and network), online history and when it is usually home; pin, rename, set type, block / unblock.
- **Devices** — tiles for what needs you, then every device grouped by where it connects (or type,
  or network): its type from UniFi's fingerprint, model or maker, signal or link speed and today's
  data and top app; VMs and containers under their server; one menu per device (rename, type, pin,
  check, block) and several at once; offline devices checked on the network every 5 minutes.
- **Wi-Fi problems** (with syslog) — why a device left the Wi-Fi, DNS timeouts, the anomalies the
  access points flag and band steering (asked to move, and whether it did), kept 90 days; gateway errors on Overview.
- **Cable link drops** (with syslog) — when a wired device's link went down and the speed it came back at (asleep, woke up, standby, or a loose cable), from the switch's own log.
- **Activity › Sites** — every site each device connected to (90 days), filtered by category; addresses hidden
  by secure DNS named by site or network, with optional lookups for more (off by default).
- **Settings › Activity log** — what NetLens does by itself in the background, with progress; log files keep at most 100 KB each.
- **Alerts › Messages** — ntfy, Telegram, Pushover, email or a webhook when the internet or equipment goes down, an unknown device joins, a device you choose comes or leaves, a limit is passed or a serious attack is blocked; a short weekly report.
- **Network › Networks** — who can reach what by your firewall rules, data per network and Wi-Fi name, addresses, and VPNs of every kind with who is connected and their data.
- **Protection › Check-up** — what is set up well in UniFi and what isn't, in plain words, with firewall rules that never apply and traffic that leaves its VPN when it drops.
- **Protection › Firewall rules › Open ports** — port forwards and ports opened by devices (UPnP), with who uses them.
- **Settings › UniFi statistics** — what your UniFi version offers and what an update changed.
- **Alerts › Limits** — daily limits on time or data for an app on a device, flagged on Overview.
- **Protection** — every block as one incident (intrusions, your firewall rules and app blocks), with filters, look-up links for outside addresses and a list of expected ones that don't count; ads and trackers on their own tab.
- **Protection › Firewall rules** — your UniFi firewall rules in plain words, in order, with each rule's blocks in the last 7 days; what the zones do when no rule matches; Objects, speed rules, content filters, local DNS records, port forwards and the rest of the Policy Engine; threat protection with your Content Filtering rules. Read only.
- **Activity › Apps** — apps, categories and devices for a day, an hour or 90 days, one search box for all
  three; every number adds up.
- Local-network traffic shown separately; missing data marked, never shown as a quiet hour.
- Works on a phone: a bottom bar with every page and a Back button in the top bar.
- **API and AI access**: an MCP endpoint at `/mcp` for Claude and other assistants, and a REST
  API described at `/api/openapi.json`. Read everything; with a full access key also make safe
  changes (rename, set type or pin a device, alerts, refresh). It can never block devices or change settings.

## Requirements

- A **UniFi OS console** (UDM, UDM Pro/SE, UCG Ultra/Max/Fiber, UDR, Cloud Key Gen2+).
- A **local API key**: UniFi Network → Integrations → *Create API Key* (on older versions under Settings → Control Plane).
- The container must be able to reach the console.

## Run

```bash
docker run -d --name netlens --restart unless-stopped \
  -p 3780:3780 \
  -v /path/to/netlens-data:/data \
  gjergjk/netlens:latest
```

Open `http://<host>:3780`. A short setup asks for the console address, the API key, the site,
your timezone and a login password; everything can be changed later in Settings.

**Unraid:** search **NetLens** in Community Applications.

## Tags

| Tag | |
| --- | --- |
| `latest` | newest release |
| `X.Y.Z` | a specific release |
| `beta` | test builds |

Platforms: `linux/amd64`, `linux/arm64`. Also on GHCR: `ghcr.io/georgeal78/netlens`.

## Data

Everything lives in `/data`: settings, history (SQLite) and logs. Keep it on persistent
storage so updates never lose history. **Settings → History** exports everything to one file
and imports such a file — for backups, restores or moving to another server.

| Port | |
| --- | --- |
| `3780/tcp` | web UI |
| `5514/tcp+udp` | syslog listener for ad-block counts and the access points' Wi-Fi problems (on by default; point UniFi's SIEM server here and tick Devices › Gateway, Access Points and Switches) |

Forgot the password? Start once with `NETLENS_RESET_PASSWORD=1`, set a new one in the
browser, then remove the variable.

## Security

Meant for your LAN — do not expose it to the internet; use a VPN to reach it remotely. The
API key never leaves the server. Passwords are stored as scrypt hashes; five wrong attempts
lock that address out for five minutes.

## Versions

NetLens is developed quickly, so only the last six versions are kept here. Use `latest` to stay
up to date; an older version number stops working once it is deleted.

## License

AGPL-3.0 — https://github.com/GeorgeAL78/netlens/blob/main/LICENSE. A paid commercial licence is
available for products that can't publish their source code:
https://github.com/GeorgeAL78/netlens#commercial-licence
