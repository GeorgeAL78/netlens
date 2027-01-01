<div align="center">

<img src="assets/icon.png" width="140" alt="NetLens logo">

# NetLens

**A dashboard for UniFi networks**

[![Latest release](https://img.shields.io/github/v/release/GeorgeAL78/netlens?label=latest%20release)](https://github.com/GeorgeAL78/netlens/releases)
[![UniFi Network](https://img.shields.io/badge/UniFi%20Network-9%20to%2011-006fff?logo=ubiquiti)](#requirements)
[![Unraid](https://img.shields.io/badge/Unraid-Community%20Apps-orange)](https://ca.unraid.net/apps?q=netlens)

[![Docker pulls](https://img.shields.io/docker/pulls/gjergjk/netlens?logo=docker)](https://hub.docker.com/r/gjergjk/netlens)
[![Docker stars](https://img.shields.io/docker/stars/gjergjk/netlens?logo=docker)](https://hub.docker.com/r/gjergjk/netlens)
[![Image size](https://img.shields.io/docker/image-size/gjergjk/netlens/latest?logo=docker&label=image%20size)](https://hub.docker.com/r/gjergjk/netlens/tags)

[![Build](https://img.shields.io/github/actions/workflow/status/GeorgeAL78/netlens/docker-publish.yml?label=build&logo=github)](https://github.com/GeorgeAL78/netlens/actions)
[![Release date](https://img.shields.io/github/release-date/GeorgeAL78/netlens)](https://github.com/GeorgeAL78/netlens/releases)
[![Last commit](https://img.shields.io/github/last-commit/GeorgeAL78/netlens)](https://github.com/GeorgeAL78/netlens/commits/main)
[![Open issues](https://img.shields.io/github/issues/GeorgeAL78/netlens)](https://github.com/GeorgeAL78/netlens/issues)

[![License](https://img.shields.io/badge/license-AGPL--3.0-orange)](LICENSE)
[![Top language](https://img.shields.io/github/languages/top/GeorgeAL78/netlens)](https://github.com/GeorgeAL78/netlens)
[![Code size](https://img.shields.io/github/languages/code-size/GeorgeAL78/netlens)](https://github.com/GeorgeAL78/netlens)
[![Repo size](https://img.shields.io/github/repo-size/GeorgeAL78/netlens)](https://github.com/GeorgeAL78/netlens)

</div>

Self-hosted, it shows **who used how much, of what, and when**,
how good each device's **Wi-Fi** is, how your **access points, switches and gateway** are doing,
and what your firewall and intrusion prevention **blocked** — and it keeps that history,
which UniFi itself deletes after a day or a week.

> Not affiliated with, endorsed by, or sponsored by Ubiquiti Inc. UniFi is a trademark of Ubiquiti Inc.

## Screenshots

| | |
| --- | --- |
| ![Overview — findings and the internet line](assets/screenshots/home.png) | ![Day — every device by hour](assets/screenshots/day.png) |
| **Overview** — what was checked, and findings in plain language | **Activity › Timeline** — every device by hour |
| ![Usage — apps, categories and top apps](assets/screenshots/usage.png) | ![Device — traffic, places and events](assets/screenshots/device.png) |
| **Activity › Apps** — top apps, search by app, category or device | **Device** — in tabs: what stands out, its day by hour, top apps and the latest events |
| ![Network — live map with front panels and cables](assets/screenshots/network.png) | ![Protection — blocks and intrusions with filters](assets/screenshots/security.png) |
| **Network › Map** — the front of each gateway and switch with every port, cables coloured by speed, and one network or Wi-Fi name to follow; click a switch for each port's traffic and dropped packets | **Protection** — every block as one incident, with filters; ads and trackers on their own tab |
| ![Wi-Fi — radios and channel suggestions](assets/screenshots/wifi.png) | ![Nearby networks — the ones sharing your channels](assets/screenshots/wifi-nearby.png) |
| **Network › Wi-Fi** — each radio's channel, load and interference; channel suggestions from UniFi's RF scans | **Network › Wi-Fi › Nearby** — of the hundreds of networks around, the loud ones on your channels |
| ![Internet — availability, outages, latency and busiest moments](assets/screenshots/internet.png) | ![Devices — new devices, maker and where they connect](assets/screenshots/devices.png) |
| **Network › Internet** — availability, outages, latency per test target, the busiest moments against your line | **Devices** — what needs you, then every device grouped by where it connects, with its type, signal or speed and today's use |
| ![Live — the line, busiest devices and every port](assets/screenshots/live.png) | ![Sites — every site each device connected to, by category](assets/screenshots/sites.png) |
| **Network › Live** — the last hour of the line, then live every few seconds; who is connected, the busiest devices and every port with their own graphs | **Activity › Sites** — every site each device connected to, filtered by category |
| ![Alerts — messages, weekly report and daily limits](assets/screenshots/alerts.png) | ![Firewall rules — your rules in plain words](assets/screenshots/firewall.png) |
| **Alerts** — messages to your phone or inbox, the weekly report, and daily limits per app and device | **Protection › Firewall rules** — your UniFi firewall rules in plain words, in order, with how often each blocked something; what the zones do when no rule matches |
| ![Networks — who can reach what, data per network, addresses and VPNs](assets/screenshots/networks.png) | ![Check-up — what is set up well and what isn't](assets/screenshots/checkup.png) |
| **Network › Networks** — who can reach what, data per network and Wi-Fi name, addresses, and VPNs with who is connected and who may connect | **Protection › Check-up** — what is set up well in UniFi and what isn't, in plain words |
| ![Speed test — how fast the Wi-Fi is in each room](assets/screenshots/speed.png) | ![Open ports — what is open to the internet and who uses it](assets/screenshots/ports.png) |
| **Network › Speed test** — how fast the Wi-Fi is in each room, from your phone to NetLens | **Protection › Firewall rules › Open ports** — every port open to the internet, who opened it, and its use |

<sub>Screenshots use a made-up demo network, not real data.</sub>

## Features

- **Overview** — what happened, in plain language, one card per device in three groups: what needs
  you, what is worth knowing, and history. After a Wi-Fi channel, width or transmit power changes, or a radio is turned on or off, it shows whether
  that helped, before and after. It says when a phone keeps bouncing between two access points,
  and whether another access point would really be better. It covers the day's big transfers, devices on weak
  Wi-Fi or slow wired links, failed Wi-Fi joins, blocked intrusions and firewall hits, new
  devices, equipment problems, a changed public IP — each linking to the details. Right now:
  provider, public IP, % up and how much of the line is in use.
- **Activity › Timeline** — every device as a row, the day's hours as columns: when each device was busy, when it
  roamed or reconnected, when something was blocked. Click any square and its hour
  opens beside it: top apps, every roam, every block and what stopped it, every failed Wi-Fi join. Click a mark in
  the legend to see only that.
- **Network** — the internet line, then a card per gateway, switch and access point, from the
  gateway outward: the front of each switch and gateway with every port, lit by link speed, the devices on each port, Wi-Fi devices by band
  with their signal, problems counted on each card, and a cable from port to port, coloured by speed: click a port to pick its cable out.
  Follow one or more networks (VLANs) or Wi-Fi names and only its devices, ports and cables stay lit. Virtual machines and containers fold under
  the server that runs them; a device the switch lost track of stays at its last known port (↺).
  Pick any time in the last 90 days to see the network as it was then; **History** shows
  internet speed, latency, devices online and every restart or change. Click the internet line
  for its public-IP history, an access point for its radios, a switch for its ports. Every card
  shows firmware (UniFi OS for the gateway) and flags an available update or an end-of-life
  model; the panel adds the model, address, Wi-Fi experience and PoE budget. Switch and gateway
  ports show what went through them in the last 15 minutes and, in the history, per period with
  the peak rate: local traffic included (a NAS, a media server), which UniFi's per-app counters
  never see, how much of its speed each port's busiest 5 minutes used, and how many packets
  each port dropped (with flow control on or off).
- **Network › Wi-Fi** — each access point's radios: channel, width, power, how busy the channel
  is and how much of that is other networks (on Network 11 also how often frames are sent again
  and the Wi-Fi experience). Nearby networks, sifted: of the hundreds your access points hear,
  only the ones loud enough to share a channel you use; the rest stay searchable. Channel
  suggestions from UniFi's nightly RF scans of every channel, which NetLens keeps over time. A
  Devices tab: every Wi-Fi device's signal, band, roams (and how many went straight back) and failed joins, and devices stuck on
  2.4 GHz that have used 5 or 6 GHz in the last 90 days.
- **Network › Live** — the internet line over the last hour, then live every few seconds while the page is open; a strip with latency, the gateway's processor and memory, and devices online; who is connected per access point, band and Wi-Fi name (click for the devices); the busiest devices and every port, each with its own graph (click one to draw it over the line). A small live graph on Overview and beside the Network map opens it. UniFi is read for it only while someone is watching.
- **Network › Internet** — availability and every outage, latency to UniFi's test targets, the
  busiest download and upload against your line's speed (each 5 minutes' peak on Network 11),
  public-address history, and speed tests: run one on the gateway with a button, and see earlier ones.
- **Network › Speed test** — how fast the Wi-Fi is where you stand: open it on your phone, name the room and
  start. Kept with the access point, band and signal, so rooms can be compared. Nothing goes over the internet.
  Works behind a reverse proxy too; the device of a saved test can be corrected.
- **Links near their limit** — Overview says when a device's busiest 5 minutes used 80% or more
  of its link (a TV on a 100 Mbps port playing a 4K film, for example); its page has a
  graph of how full its cable was, for how long, over a day, a week or a month.
- **Moves between ports and networks** — when a device moves to another port, or its port puts it
  on another network (VLAN), Overview says so and its page lists every port and network it was
  on. A port starts over when a different device takes it; a device's own record follows it.
- **Equipment over time** — Overview's Network tab lists restarts, times offline and firmware
  updates in the period; a gateway restart that made the access points look offline is one note.
- **Device** — one device in tabs. **Summary**: today's data, signal or link speed, a short list of
  what stands out (weak signal, slow link, failed joins, DNS timeouts, being removed from Wi-Fi),
  its day by hour, top apps and the latest events. **Apps and events**: every app (and where
  unidentified traffic went), sessions and events, CSV export. **Connection**: Wi-Fi joins, Wi-Fi
  problems, Wi-Fi history (every connect, roam and disconnect, with band, signal and why it left)
  or every port and network a wired device used, and the server a VM runs on. **Online history**, with
  the hours of the week it is usually home.
  Pin it to the sidebar, rename it, set its type, block / unblock.
- **Devices** — every device UniFi knows. Tiles on top show what needs you (new devices, failing
  Wi-Fi joins, weak signal, blocked, no name) and filter the list. Each device shows its type
  (from UniFi's own fingerprint, or set by you), model (only when UniFi is sure of it) or maker, where it is (access point and
  signal, or switch port and speed) and what it did today (data and top app). Online devices are
  grouped by where they connect, by type or by network; offline devices sit at the bottom, most
  recently seen first; VMs and containers fold under the server they run on. Filter by online,
  offline, Wi-Fi, wired or pinned, sort by name, data today, last seen or newest. One menu per
  device: rename (saved in UniFi), set type, pin, check on the network, apps, sites, block /
  unblock; select several to do it at once. Offline devices are checked on the network every 5
  minutes (ping, then common ports, with a MAC check), so a device that is on but not using the
  internet still shows as there. Failed Wi-Fi joins (couldn't log in, no IP address, DNS
  failed…) are kept 90 days with the usual cause.
- **Wi-Fi problems from the access points' own log** (optional, needs syslog) — why a device left
  the Wi-Fi (on its own, or removed by the access point and why, with its signal), how often its
  DNS lookups timed out, the anomalies the access point flags for it, and band steering (how often
  the access point asked it to move to a better one, and whether it did), kept 90 days. Overview
  says when a device's lookups keep timing out, when it keeps refusing to move, and when the
  gateway keeps failing to reach part of itself.
- **Cable link drops from the switch's own log** (optional, needs syslog) — each time a wired
  device's link went down and the speed it came back at, read as going to sleep, waking up, standby
  or back at full speed; Overview flags a port that keeps dropping for no such reason. UniFi's own
  traffic-based guesses of what a device is show in its type.
- **Activity › Sites** — every site each device connected to over the last 90 days, with a filter per
  category (social, gaming, school, ads and tracking, AI, adult…), search, and the times of
  each connection. Taken from UniFi's connection records, not a DNS log (UniFi has none). When a
  browser's secure DNS hides the name, NetLens names the address if it is a watched site's own,
  from its hourly encrypted lookups; on a network many sites share (Cloudflare, Bunny CDN…) it
  names the network and says so. Settings › Address names (off by default) can also look up the
  server's own name and who registered the address, through rdap.net and encrypted DNS.
- **Settings › Activity log** — what NetLens does by itself: updates, corrections to past days with
  their progress, address lookups. The container's log has a time on every line, and the log files
  keep at most 100 KB each.
- **Alerts › Messages** — NetLens tells you when something happens, through ntfy, Telegram, Pushover,
  email or a webhook (Home Assistant): the internet down or back, UniFi equipment offline, an unknown
  device, a daily limit, a serious blocked attack, a VPN connection, a VPN tunnel that drops, or a device you choose coming or
  leaving. One message per problem, quiet
  hours, and a **weekly report** in a few lines. Off until you set it up.
- **Network › Networks** — who can reach what: for each network, the other networks and the internet
  it can reach by your firewall rules, and its DNS servers. Data per network (VLAN) and per Wi-Fi name, every device's address and
  whether it is reserved, automatic or set on the device, how full each address range is. **VPNs** of
  every kind (server, client, site-to-site, SD-WAN, Teleport): who is connected, since when, and the
  data down and up, kept 90 days, and who may connect with when each was last seen.
- **Protection › Check-up** — what is set up well and what isn't: Wi-Fi security, UPnP, intrusion
  prevention, open ports, firewall rules that never apply, traffic that leaves its VPN when it drops, backups, storage, firmware, two devices on one address. Advice only.
- **Settings › UniFi statistics** — every statistic your UniFi version offers, the ones NetLens uses, and what
  a UniFi update added or took away (Network 11).
- **Alerts › Limits** — daily limits on time in use or data for an app or category on a device, e.g.
  YouTube on the kids' tablet over 2 hours. Flagged on Overview; watch only.
- **Protection** — every block as one incident: intrusions (IPS signature, both ends, traffic)
  and devices stopped by your firewall rules or app blocks, with the rule's name, merged with
  UniFi's log entry; filters by type, device, site and rule; investigate an outside address,
  look it up on AbuseIPDB, VirusTotal or Shodan, or mark it as expected so it stops counting;
  ads and trackers on their own tab. In pages of 50 or 100.
- **Protection › Firewall rules › Open ports** — your port forwards and the ports devices opened by themselves
  (UPnP), each with its connections from the internet, data and last use. Rules cancelled by one above them are marked.
- **Protection › Firewall rules** — UniFi's zone-based firewall rules read hourly and written out
  in plain words ("Block the Kids network → the apps YouTube, FaceTime", schedules, ports, known
  DNS services by name), in the order UniFi checks them, with each rule's blocks in the last 7
  days; what the zones do when no rule matches; UniFi's built-in rules explained. Also the rest of
  the Policy Engine: Objects, speed rules (QoS), content filters, local DNS records, port forwards,
  traffic routes, older traffic rules, NAT and switch ACLs. Threat protection: intrusion
  prevention, your Content Filtering rules (what each blocks, for which network, safe search) and
  ad blocking. Read only.
- **Activity › Apps** — apps, categories and devices for a day, an hour or up to 90 days; one search box
  for an app, category or device, and the top apps one click away. **Every number on
  a screen comes from one source and adds up**; a built-in audit (`npm run audit`) checks every
  day × device × app combination.
- **Local-network traffic** (a media server, a NAS) shown separately — UniFi's counters only
  cover internet traffic.
- **Missing data is marked, never shown as a quiet hour**, and filled from UniFi's daily
  per-device totals where those still exist (on Network 11, from its new statistics engine).
- **Survives UniFi starting over**: Network 11 clears UniFi's statistics when it is installed;
  NetLens keeps its own history and today's traffic carries on from what it had.
- **History export / import**, an optional syslog listener for ad-block counts and the access
  points' Wi-Fi problems.
- **Works on a phone** — a bottom bar with every page, and a Back button in the top bar that
  steps back through what you opened, or up a level when you came straight to a page.
- **API and AI access** — an MCP endpoint (`/mcp`) so Claude or another assistant can ask about
  your network and make safe changes, and the same operations as a REST API described at
  `/api/openapi.json`. See [API and AI access](#api-and-ai-access).

## Why it runs all the time

UniFi keeps fine-grained data only briefly. On the console this was built against:

| Data | Kept by UniFi |
| --- | --- |
| 5-minute usage | 24 hours |
| Hourly usage per app | 7 days |
| Connection records (flows) | a count cap — 500,000 on a UCG Fiber with storage, ≈ 4 days on a busy network |
| Daily per-device totals, System Log | 90 days |
| Wi-Fi signal, equipment health | only "right now" |

NetLens samples the console every 5 minutes (Settings › Updates changes it) and keeps its own copy (usage and connection records 90 days, events and
Wi-Fi/equipment samples 90 days, daily totals a year), so history survives. Every hour it checks the last 7
days against a second count UniFi keeps, and Overview says so if the two disagree. It also remembers which
fields each UniFi version sends (names only, never your data) and warns you if an update drops one it uses.

## Requirements

- A **UniFi OS console** (UDM, UDM Pro/SE, UCG Ultra/Max/Fiber, UDR, Cloud Key Gen2+). Built and
  tested on a UCG Fiber running UniFi Network 10.6 and 11.1.
- A **local API key**: UniFi Network → Integrations → *Create API Key* (on older versions under Settings → Control Plane).
  It is shown only once — copy it then.
- Docker (Unraid, Synology, any Linux host). The container must be able to reach the console.

## Install

### Unraid

Search **NetLens** in Community Applications, or add the template from
[`unraid/netlens.xml`](unraid/netlens.xml). Start it and open the web UI.

### Docker

```bash
docker run -d --name netlens --restart unless-stopped \
  -p 3780:3780 \
  -v /path/to/netlens-data:/data \
  gjergjk/netlens:latest
```

Then open `http://<host>:3780`. Images: `gjergjk/netlens` (Docker Hub) and
`ghcr.io/georgeal78/netlens`, for amd64 and arm64.

### Docker Compose

See [`docker-compose.yml`](docker-compose.yml).

## First start

Open the web UI. A short setup asks for:

- your **UniFi console** address and the **API key**,
- the **site** (normally `default`) and your **timezone**,
- a **login password** — recommended, because the dashboard can block devices (leave both
  fields empty to run without one).

It checks the connection before finishing. Everything can be changed later in **Settings** (the
icon top right), including the password; **Log out** is there too. All data lives in `/data`.

**Forgot the password?** Start the container once with `NETLENS_RESET_PASSWORD=1`, set a new
password in the browser, then remove the variable.

### Backup, restore and moving history

**Settings → History**: *Export history* downloads one file with everything saved — usage,
connection records, network events, Wi-Fi and equipment samples. *Import history…* merges such
a file into this installation: days it does not have are added, a day it has is replaced only
by a fuller copy, and events and samples are added where missing. Use it to move to a new
server, to restore a backup, or to bring in history from another installation. Settings, the
API key and the password are never in the file. Days older than the 90 days of usage history
are skipped.

### Optional environment variables

For scripted installs these seed empty settings on the very first start; after that the
web UI is in charge: `UNIFI_HOST`, `UNIFI_API_KEY`, `UNIFI_SITE`, `UNIFI_SITE_ID`, `TZ`,
`SIEM_PORT`, `UI_PASSWORD`. `UNIFI_PORT` (default `3780`) is the port inside the container.

### Syslog (optional)

Network events come from UniFi's System Log automatically. Syslog adds ad-block hits, the access
points' own Wi-Fi problems (why a device left, DNS timeouts, anomalies, band steering), the
switches' link drops and the gateway's own errors and device guesses. The
container listens on port `5514` (TCP and UDP) by default: publish that port and point UniFi at
this server (Settings → CyberSecure → Activity Logging (Syslog) → SIEM Server). For the Wi-Fi
problems and link drops, also tick **Gateway**, **Access Points** and **Switches** under Contents ›
Devices. Clear the port in Settings to turn
the listener off. Lines NetLens does not use yet are kept briefly in memory, never saved, at
`/api/siem/unparsed`.

## API and AI access

NetLens offers 44 operations (34 that read, 10 that make safe changes) in two forms, built from
one list so they always match:

- **MCP** at `http://<host>:3780/mcp` (Streamable HTTP, JSON answers). In Claude, add a custom
  connector with that address; in Claude Code,
  `claude mcp add --transport http netlens http://<host>:3780/mcp --header "Authorization: Bearer <key>"`.
- **REST**, described at `http://<host>:3780/api/openapi.json` (OpenAPI 3.1).

Reading covers every page: Overview findings, usage by device and app, sites, devices and
presence, the network map now or at any time in the last 90 days, equipment history, Wi-Fi,
Protection, alerts and each device's Wi-Fi problems. The safe changes are: rename a device, set
its type, pin it to the sidebar, set which device a VM runs on, check a device on the network,
add / switch / delete a usage alert, hide or show an Overview finding, and refresh from UniFi. Nothing through this route can block a device, change
settings, the password or the key, import or export history, or stop NetLens.

With a login password, every call needs an access key: **Settings › API & AI** makes one,
*Read only* or *Read and safe changes*, sent as `Authorization: Bearer <key>`. Without a
password the API is open to anyone on your LAN, like the dashboard.

## Security

- **The login password is required** on first start: the dashboard can block devices.
- It is meant for your LAN. Do not expose it to the internet; use a VPN to reach it remotely.
- **Access key (optional)**: Settings › API & AI makes a key for scripts and assistants, sent as
  `Authorization: Bearer <key>`. A read-only key reads the JSON behind every page; a full key
  also makes the safe changes listed above. Neither can block devices, change settings or
  export history. Stored as a hash, shown once. `/mcp` refuses requests from other web pages.
- The API key never leaves the server: the UI only learns whether one is stored.
- Passwords are stored as scrypt hashes; sessions are signed cookies; five wrong passwords lock
  that address out for five minutes. Plain HTTP — fine on a home LAN, not across untrusted networks.

## Development

```bash
npm install
npm run dev        # API on :3780, UI with hot reload on :5173
npm run build      # production UI into dist/
npm start          # server + built UI on :3780
npm run audit      # every screen must add up (needs a running server)
```

Node 24+. Data goes to `./database` unless `UNIFI_DATABASE_DIR` is set.

## Credits

- Wi-Fi presence definitions (dwell time, favourite AP, presence pattern) follow
  [unifi-toolkit](https://github.com/Crosstalk-Solutions/unifi-toolkit)'s Wi-Fi Stalker (MIT);
  the choice of client and equipment metrics was inspired by
  [Unpoller](https://github.com/unpoller/unpoller) (MIT). Ideas, not code.
- [Public Suffix List](https://publicsuffix.org) (MPL-2.0).
- IP address data powered by [IPinfo](https://ipinfo.io), licensed CC BY-SA 4.0.
- Device makers from the [IEEE's public listings](https://standards-oui.ieee.org).

See [NOTICE](NOTICE).

## Changelog

See [CHANGELOG.md](CHANGELOG.md). NetLens is developed quickly, so only the last six
versions are kept: the newest and the five before it. Older releases, images and
commits are deleted at each release.

## License

[AGPL-3.0](LICENSE): free to use, change and share, for businesses too. If you pass NetLens on, or
let others use a version you changed over a network, you must offer them its source code under the
same licence. Versions up to 2.48.0 were published under the GPL-3.0.

### Commercial licence

To build NetLens into a product or service without publishing your source code, you need a paid
licence. [Open an issue](https://github.com/GeorgeAL78/netlens/issues/new?title=Commercial%20licence)
titled "Commercial licence" to ask for one; issues are public, so leave out anything confidential.

Code from others is accepted on the terms in [CONTRIBUTING.md](CONTRIBUTING.md).
