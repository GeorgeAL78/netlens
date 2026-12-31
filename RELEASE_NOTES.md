### Changed
- **Speed test:** each room now opens to show its own tests, where you can change a test's device or delete it. The separate list of all tests is gone, and Delete all is next to Rooms.

### Fixed
- Behind nginx (also Nginx Proxy Manager and SWAG) the download test could come out far too low, because nginx stores fast downloads on disk first by default. NetLens now asks it not to for this test. For uploads, set `proxy_request_buffering off;` in nginx.
