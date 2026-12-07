# MeroTrak

Meropenem stewardship tracker: pharmacists record each meropenem request and whether a culture sample was sent; the microbiology laboratory confirms sample receipt; stewardship staff review statistics and reports.

Live app: https://basracliniciansapps.github.io/MeroTrak/ (served from `main`).

## Features
- Sign-in screen for everyone; one administrator creates users and chooses what each can access.
- Request form: patient, physician (managed list), ward, date, culture-sample status and reason when not sent.
- Duplicate-request warning (same patient within a configurable number of days).
- Register with search and multi-select filters; requests editable or deletable by their author for 24 hours.
- Laboratory worklist (oldest first) with confirmed status updates that record who and when.
- Statistics: month / year / custom period, ward, status and physician filters, comparison with the previous period, KPI cards, trend, compliance, laboratory outcomes, reasons not sent, ward and physician volumes, service-gap timing, response time and pending-age charts, each with a data table and on-screen definitions.
- Print layout and CSV export with a date-range picker.
- English, left-to-right interface. Arabic appears only in patient and physician names, which must be written in Arabic letters.
- Installable PWA. All libraries, fonts and icons are bundled in `vendor/`; the service worker caches the app shell for offline opening.

## Access model
| Permission | Grants |
|---|---|
| `orders` | Submit requests, view the register |
| `lab` | Laboratory worklist and status updates |
| `stats` | Statistics |
| `adminStats` | Physician-level statistics |
| `export` | CSV export |
| `wards` | Manage wards, physicians and preferences |
| `archive` | Archive records |

Administrators have every permission and manage users in Settings. Permissions are enforced in the interface and again in `firestore.rules`.

## First-time setup
1. Firebase Console > Authentication: enable Email/Password and create one user (the administrator).
2. Firestore: create the document `roles/<administrator UID>` (collection name is lowercase) with `role: "admin"`, `name`, `active: true`.
3. Publish `firestore.rules` (Firestore > Rules > Publish).
4. Open the app, sign in, and create other users from Settings.

## Data model
- `meropenem_orders/{id}`: `patientName`, `doctorName`, `ward`, `orderDate` (YYYY-MM-DD), `status` (`pending`, `confirmed`, `rejected`, `failed_draw`, `failed_culture`, `not_sent`; legacy `doctor_refused` is read as `not_sent`), `sampleTiming` (`before`, `after`, `unknown`), `notSentReason`, `notSentDetails`, `isDeleted`, `isArchived`, `createdAt`, `submitterUid`, `labBy`, `labAt`, `updatedAt`.
- `roles/{uid}`: `role` (`admin` or `user`), `perms`, `name`, `username`, `active`.
- `settings/lab_config`: `wards`, `physicians`, `dupDays`.

Stored values are never renamed. Legacy values (Arabic ward names, service-gap labels) are mapped to English only for display in `js/legacy.js`.

## Development
- `js/analytics.js` holds the pure statistics logic; run `node tests/unit.test.mjs`.
- `python3 tests/e2e.py` runs a headless-browser smoke test against an in-memory Firebase stub (needs Playwright and Chrome).
- Bump `VERSION` in `sw.js` on each release so devices refresh their cache.
- Known limits: the administrator cannot reset another user's password or delete their sign-in account from the app (this needs a Cloud Function); deleting a user removes access, and deactivating is the recommended alternative.
