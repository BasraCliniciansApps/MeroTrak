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
- `meropenem_orders/{id}`: `patientName`, `doctorName`, `ward`, `orderDate` (YYYY-MM-DD), `status` (`pending`, `confirmed`, `rejected`, `failed_draw`, `failed_culture`, `not_sent`; legacy `doctor_refused` is read as `not_sent`), `sampleTiming` (`before`, `after`, `unknown`), `notSentReason`, `notSentDetails`, `isDeleted`, `isArchived`, `createdAt`, `submitterUid`, `labBy`, `labAt`, `updatedAt`, and optionally `labReason`, `labNote`, `lastNoteAt`.
- `meropenem_orders/{id}/events/{id}`: immutable status history written by the laboratory (`status`, `by`, `byUid`, `at`, `reason`, `note`).
- `meropenem_orders/{id}/comments/{id}`: notes between the laboratory and the requester (`text`, `byUid`, `byName`, `at`).
- `roles/{uid}`: `role` (`admin` or `user`), `perms`, `name`, `username`, `active`.
- `settings/lab_config`: `wards`, `physicians`, `dupDays`, `labWarnH`, `labCritH` (laboratory list colour limits, in hours), `doctorAliases` (map of merged spelling to correct name).

Stored values are never renamed. Legacy values (Arabic ward names, service-gap labels) are mapped to English only for display in `js/legacy.js`.

## Behaviour worth knowing
- **Entry:** after a request is saved the ward, physician and date stay for the next entry; the patient and sample are cleared and the cursor returns to the patient field. Recent patients appear as suggestions, and the repeat button on a card copies its details (never the sample status).
- **Saving:** each submission has a fixed id, so a retry can never create a second record. If the server does not answer within 10 seconds the form shows a waiting note and keeps the data.
- **Sessions:** the app signs out after `IDLE_MINUTES` (60) without interaction; `HIDDEN_MINUTES` (0 = off) can sign out after time in the background (both in `js/config.js`), and clears typed patient data. A deactivated or changed account takes effect immediately. The sign-in screen has a "Keep me signed in on this device" switch (on by default); when it is on, the idle sign-out is not used on that device.
- **Laboratory:** requests are coloured by waiting time (limits in Settings). Rejected and failed samples take a reason from `LAB_REASONS` in `js/config.js`. Every status change writes a history event. Sound and vibration for new requests work only while the app is open; background push would need a server.
- **Laboratory month filter:** under Ward, the Month list (current month and previous 11) shows the waiting or received samples of that month; older months are fetched on demand.
- **Admin delete:** an administrator can delete any request at any time (trash button on every card, including the Laboratory lists, with confirmation). The record is hidden from every list and from the statistics, and `deletedBy` / `deletedAt` are stored. Needs the updated `firestore.rules` (`isAdminDelete`).
- **Physicians:** a new name typed on the request form is added to the list (a similar listed name is offered first). Settings > Review and merge similar names shows each name with its wards and volume; merging stores an alias (`doctorAliases` in `settings/lab_config`) that statistics and CSV use, without changing records, and can be undone.
- **Patient names:** a warning (never a block) appears for an exact repeat, and for the same first two names in the same ward within the duplicate window.
- **Search tab:** all requests, newest first and grouped by day (last 90 days by default; a start date fetches older ones). Filters: ward, status, physician (merged names), culture sample, dates, include archived; search ignores hamza and yaa variants. The Register tab shows only the person's own last five requests.
- **Culture result:** in Laboratory > Received the laboratory (or an administrator) records Growth, No growth or Contaminated on a received sample, with up to three organisms for growth (list in `DEFAULT_ORGANISMS`, `js/config.js`, or `settings/lab_config.organisms`; a typed name is accepted too). The order stores `cultureResult`, `organisms`, `resultBy`, `resultAt`, and a `culture_result` history event is written. Statistics show positivity (growth / growth + no growth, contaminated excluded) by sample timing with a 95% interval, and the organisms isolated by timing. A new organism typed under "Other" is added to the shared list (`settings/lab_config.organisms`) so it is offered next time; this needs the updated `firestore.rules`.
- **Statistics:** "Culture before antibiotics" = before / (before + after + not sent); samples with unknown timing are excluded and reported separately. Receipt rate = received / samples with a result. Rows with fewer than `MIN_N` requests are greyed and show a 95% Wilson interval. The Report button prints a one-page summary without patient names.
- **CSV:** patient names are left out by default (a switch includes them).
- **Statistics library:** Chart.js loads when the Statistics tab is first opened.

## Development
- `js/analytics.js` holds the pure statistics logic; run `node tests/unit.test.mjs`.
- `python3 tests/e2e.py` and `python3 tests/e2e_session.py` run headless-browser tests against an in-memory Firebase stub (need Playwright and Chrome).
- Rules are verified by reading only (the Firestore emulator is not available here). After editing `firestore.rules`, test in Rules Playground before publishing.
- Bump `VERSION` in `sw.js` on each release so devices refresh their cache.
- Known limits: the administrator cannot reset another user's password or delete their sign-in account from the app (this needs a Cloud Function); deleting a user removes access, and deactivating is the recommended alternative.

## Dispensing tab (administrator only)

- Records the meropenem supplied per patient: name (Arabic), sex, age (years, months or days), diagnosis, dose, doses per day, start date, length of stay, vial available (1000 or 500 mg), sensitivity test.
- Quantity: vials per dose = dose / vial size, rounded up (560 mg is 2 x 500 mg or 1 x 1000 mg; 250 mg is one vial of either). Total = vials per dose x doses per day x days counted. 1000 mg vials fill the "1 g" column, 500 mg vials the "500 mg" column.
- Speed: patient and diagnosis suggestions from earlier entries; choosing a known patient fills sex, age, diagnosis, dose, frequency and the next start date; "Save and add next period" keeps the patient; the vial choice is remembered on the device.
- Export: one tap gives the chosen month as `Meropenem_MM-YYYY.xlsx`, built from the laboratory's own workbook layout (`js/xlsx-template.js`, generated by `tests/build-xlsx-template.py`).
- Data lives in `meropenem_supply`; the rules allow only administrators to read, write or delete it. Needs the updated `firestore.rules`.
- Register link: the option "Also send a request to the register" shows physician, ward, request date and the culture sample block. Saving creates the request for the laboratory (under the administrator's name, with a duplicate check and the physician list rules) and stores its id as `orderId` on the dispensing entry, so an entry never raises a second request. Patient suggestions combine the register and earlier dispensing entries; choosing a register patient also fills the last physician and ward.
- The workbook's print header year follows the exported month.
- Dates in this tab are typed with the keyboard, day first: `4 12 26`, `4/12/2026`, `041226` and `04122026` all mean 04/12/2026; `4.12` uses this year and `4` this month. Age accepts a letter suffix: `6m` months, `10d` days. Enter moves to the next field and saves on the last one.
- One row per patient, dose, frequency and vial size in a month: a later period for the same patient and dose adds its days and vials to that row (each period stays editable and deletable). Age is always exported in years, rounded to one decimal (never below 0.1).
- No official request form: a switch on the entry (and on each card, applying to the patient's whole row) marks patients dispensed without the ministry form. "Share patients without the official form" opens WhatsApp with a numbered list for the chosen month: patient name, date of the first dispensing in that month, and ward (from the entry, else the register). Each month starts afresh because the list only reads the chosen month. The entry now stores `ward` and `noForm`; this needs the updated `firestore.rules`.

- Dispensing keyboard: Tab moves between fields only (chips and buttons are skipped); diagnosis suggests from history plus a built-in list on focus; length of stay defaults to 1 day (a Thursday or a holiday adds one more counted day automatically).
- Dispensing: the start date you type stays for the next entries until you change it; "Need Renal Dose Modification" switch (stored per period, shown on the card, not exported).

- Daily dispensing rule: each day is dispensed on its own. Only on the last day of the stay is the next day's dose added: when that day is a Thursday (Friday's dose) or when the following day is a holiday the administrator added (and consecutive holidays).
- English text fields (diagnosis, other organism) understand the Arabic keyboard layout: typing س with the Arabic layout gives s, so suggestions work without switching language.
- A day already dispensed by an earlier period of the same patient (Thursday dispensing Friday's dose) is never counted again when Friday is entered as its own period: Thu 6 vials, Fri 0, so Thu+Fri = 2 days of doses. Overlapping periods are counted once.
- Patient-name search boxes on the Laboratory worklist and the Dispensing entries (besides the Search tab). Dispensing statistics are a collapsed panel under the entries filter: patients, vials, dispensed days, sex, age, renal flag, no-form count, top diagnoses and regimens.

## Offline use
- Firestore runs with a persistent on-device cache (IndexedDB, shared by all tabs; `vendor/firebase.js` was rebuilt from firebase 10.8.0 with `initializeFirestore`, `persistentLocalCache`, `persistentMultipleTabManager`). Reads work without a connection and anything entered offline (requests, laboratory updates, notes, dispensing entries) is stored on the device and sent automatically when the connection returns. The header pill shows Online, Offline or Syncing.
- A device that has signed in once opens at once from its saved access level; the live access document is followed in the background, so a deactivated account is still signed out as soon as the server is reachable. The very first sign-in on a device needs internet.
- The inactivity sign-out waits for the connection when offline (signing out offline would lock the person out).
- A change rejected by the server after being saved offline shows a message and disappears from the lists.
- Dispensing: the pencil-person button on a card edits the patient's own details (name, sex, age with unit, diagnosis, ward) once for every period of that patient in the selected month. Date fields (start date, holiday, register date) can be typed or stepped with the keyboard: Up/Down one day, Shift+Up/Down one week, PageUp/PageDown one month.
- Statistics: every chart has an image button (top right of its card) that saves it as a 4K PNG (3840 px wide, white background, title and legend).
- Statistics image button is a small menu: Chart only, or Chart with table (the table under the chart is drawn into the 4K image).

- Dispensing statistics (collapsed panel, `js/supply-stats.js`): patients, vials, dispensed days, median course, sex, mean age; 12-month consumption by vial size (the last 12 months load when the panel is opened); vials and patients by ward; course length buckets; age groups (neonate to older adult, from the age as entered); compliance (sensitivity test, official form, renal dose modification); prescribed versus dispensed mg with unused mg and advance Friday/holiday doses; vials by weekday; link with the register (requests, received samples, culture results, median request-to-dispense time, patients dispensed without a request); top diagnoses and regimens.

### Dispensing statistics
Admin-only charts in the Statistics tab (month picker): consumption trend, average stay on meropenem per ward, course length, age groups, compliance, prescribed vs dispensed, weekday, register link, diagnoses, regimens. Each chart can be saved as a 4K image.

Dispensing statistics notes: course length counts the whole unbroken course across neighbouring months; days of therapy (DOT) count each patient-day once; median age with IQR; percentages carry a 95% CI and a small-number warning.

Every percentage in the Statistics tables, report and share summary is followed by its 95% Wilson confidence interval.

Charts: click a legend item or a bar/label to hide it (red line); it is also left out of the saved 4K image and its table. Click again to show it.
