### New
- **Overview is one card per device, in three groups:** *Needs you*, *Worth knowing* and *Just history* (folded). Click a line for its details. Devices with the same problem share a card.
- **"Did it help?"** Change a Wi-Fi channel width in UniFi and, from two days later, Overview compares your devices before and after: how often the signal was very weak, and how often they moved between access points.
- **Unnamed devices are called after their maker,** such as "Tuya Smart device a1:b2", from a registry built into NetLens (updated in this version; nothing is looked up online). New devices also say what they probably are, for example a container on your server.

### Faster
- The 7, 30 and 90-day pages you use are kept ready after each update.

### Fixed
- **On UniFi Network 11, afternoons went missing from every finished day.** Traffic from about 1 PM to 7 PM, and part of the evening, was drawn in the wrong hour, and those hours showed as no data. Network 11 changed how it answers time ranges; NetLens now reads it correctly.
- **On UniFi Network 11, a day's total could include the last hour of the day before.** After a busy evening, "today" could start tens of GB too high.
- **On UniFi Network 11, today's chart squeezed each hour into one 5-minute bar.** Every 5 minutes now shows its own traffic, which also makes session times and bursts right.
- **The last 7 days repair themselves** when this version starts, which can take several minutes. UniFi doesn't keep older days hour by hour, so those stay as they were. Update soon: each day you wait, one more day can't be repaired.
- **A sleeping PC is no longer reported as "dropped to 10 Mbps while in use".**
- **Blocked connections name the outside address,** and who it belongs to, instead of showing your device attacking itself.
- **Blocked connections name the device** when UniFi gives only its address.
- A big transfer over several days says which day it was, instead of "in one long stretch".
- The note about missing hours no longer says "this day" when you're looking at several days.
- A tab left open during an update no longer fails to open other pages; it loads the new version by itself.
