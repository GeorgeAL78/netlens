### New
- **NetLens now checks itself.** Every hour it compares the last 7 days with a second count UniFi keeps, hour by hour. If they disagree, for example because a UniFi update changed something, Overview tells you under *Needs you* while the days can still be read again.

### Fixed
- **Older days misread on UniFi Network 11 have the right totals again,** for each device and app, back to the update in November. They could be far too high: the hour before midnight was counted in both days.
- **Their afternoons and evenings are no longer drawn in the wrong hour.** UniFi doesn't have those hours one by one any more, so they are hatched, with the traffic of the whole stretch given above the chart. Mornings are right hour by hour. This happens by itself when this version starts; the files as they were are kept for 60 days.
- Daily totals used to spot unusual use no longer creep up at every restart.
