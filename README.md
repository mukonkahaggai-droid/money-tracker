# Money Tracker

A personal and business money tracker in Zambian kwacha (ZMW). It works fully offline and keeps everything on your phone.

## Tech stack

- **Plain HTML, CSS and JavaScript.** No framework and no build step, so the app is small, fast on cheap phones, and easy to change.
- **IndexedDB** (the browser's built-in database) saves every record on the device. Writes that belong together, such as a payment and its split, are saved in one go, so a half-saved split can't happen.
- **Service worker and web manifest (PWA).** The app installs to the home screen and opens with no data bundle.
- **Capacitor (later, optional).** Wraps the same files as an Android APK, the same way Landlord Hub is wrapped.
- PDF export uses a small built-in PDF writer (`js/pdf.js`), so it needs no library or internet.

## Data structure

All money is stored as whole **ngwee** (K1 = 100), so totals never drift. Split percentages are stored as basis points (30% = 3000) and must add up to exactly 10000.

| Store | What it holds |
|---|---|
| `accounts` | Your real money places: Airtel Money wallet, Airtel Money card, MTN MoMo, MTN MoMo card, Zanaco. A **pot** is an account with `parentId` (Zanaco → Savings pot and Tax pot). Each has a starting balance. |
| `wallets` | Ledgers that keep money apart: Personal (always there) and businesses such as SnapSesh Media. A business has `rules` (label, %, which account it goes to, whether it counts as your pay), an income inbox account, and the categories that get split. |
| `categories` | Client payment, Equipment, Data/airtime and so on, each marked as money in, money out or transfer. You can add your own. |
| `txns` | Every transaction: wallet, type (`in`, `out`, `transfer`), amount, date, account, to-account, category, client and note. Your salary is a transfer from a business wallet to the Personal wallet (`toWalletId`). It moves money between accounts and counts as money out for the business and money in for Personal. |
| `splits` | The "Where to send it" list for one income: one line per rule, with its amount and whether it's done. Ticking a line creates its transfer transaction. Unticking deletes it. |
| `meta` | Settings: emergency fund goal, last backup date, the last account and category used (for speed). |

**Balances are never stored.** They are worked out from the starting balance plus every transaction, so they can't get out of step.

## Run it on a computer

```
node server.js
```

Then open http://localhost:5180. To use it on your phone, host the folder on any static host (Firebase Hosting or GitHub Pages), open it in Chrome and choose **Add to Home screen**.

## Tests

```
npm test
```

These check the money maths: splitting K200 into 60/100/20/20, odd amounts adding up exactly, balances after ticking, salary counting for Personal, CSV and backups.

## Files

- `js/model.js`: data model and all calculations (also runs in Node for the tests)
- `js/db.js`: saving to IndexedDB
- `js/pdf.js`: PDF export
- `js/app.js`: the screens
- `styles.css`: bank theme (navy #0F1C38, bank blue #1D5FD1, grey #ACAFB6, ice white #ECF3FD) with light and dark modes. Green is money in, navy is spending, grey is transfers, blue is things to do, red is problems only.
