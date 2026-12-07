# 💊 MeroTrak - Antimicrobial Stewardship & Meropenem Tracking System

**MeroTrak** is a lightweight, real-time Progressive Web Application (PWA) that bridges the communication gap between hospital pharmacies and the Microbiology Laboratory. It tracks **Meropenem** requests, follows up whether a culture sample was sent (and whether it was sent before or after starting antibiotics), and provides monthly/yearly analytics for Antimicrobial Stewardship Programs (ASP).

---

## 🌟 Key Features

- **Request Entry:** patient name, treating physician, ward, order date, and culture-sample status (sent before / after antibiotics / unknown timing / not sent).
- **Not-Sent Reasons:** physician refusal, missing collection tools (with sample type), culture service unavailable (working hours / after hours / holiday + time), or other.
- **Microbiology Lab Inbox:** lab staff sign in with their own account and mark each sample as received, not received, failed draw, or failed culture. Every update asks for confirmation and records **who** updated it and **when**.
- **Own-Order Editing:** the submitting device can edit or delete its own order within 24 hours, before the lab acts on it.
- **Archiving:** admins can archive displayed records; archived records leave the lists but **stay counted in statistics**.
- **Analytics (Statistics tab):** KPI cards, status/reasons/timing/ward charts (public), plus an admin-only section (physician charts, service-gap timing, missing tools, physician non-compliance table). Printable.
- **CSV Export** and **ward list management** (admin only).
- **Mobile-first PWA** with home-screen installation.

---

## 🔐 Access Control

| Who | How | Can do |
|-----|-----|--------|
| Pharmacist / any device | Automatic anonymous session | Submit orders, view records, edit own order (24h) |
| Staff user | Username + password, role `user` | Only what the admin grants: lab status, admin statistics, export, wards, archiving |
| Admin | Email + password, role `admin` | Everything, plus user management |

Permissions are enforced on the server by `firestore.rules`, not only in the UI.

### First-time setup (Firebase Console, project `merotrak`)

Only **one** Firebase user is needed: the main admin. All other users are created from the app.

1. **Authentication → Sign-in method:** enable **Email/Password** (keep **Anonymous** enabled).
2. **Authentication → Users:** add the admin's email and password. Copy the **UID**.
3. **Firestore → Data:** create collection `roles`; add a document whose ID is the admin UID with `role` = `admin` (and optionally `name`).
4. **Firestore → Rules:** paste the contents of `firestore.rules` and publish.
5. In the app: **Settings → User management** to add users (username + password) and choose exactly which sections each one can access (editable later with the pencil icon). They sign in with the plain username; internally it maps to `username@merotrak.app`.

Notes: a disabled user loses access immediately. Deleting a user removes the role (access) but the sign-in account stays in Firebase Authentication. Users change their own password from the app.

---

## 🛠️ Tech Stack

- **Frontend:** HTML5, CSS3, JavaScript (ES Modules), Bootstrap 5.3 (RTL), Bootstrap Icons, Chart.js
- **Backend:** Google Firebase (Firestore + Authentication)
- **Hosting:** GitHub Pages

---

## 📁 Repository Structure

```text
├── index.html        # Application (orders, lab inbox, statistics, settings)
├── firestore.rules   # Firestore security rules
├── manifest.json     # PWA manifest
├── icon.png          # Application icon
└── README.md         # Documentation
```
