# CE & Tee

Golf trips with dental continuing education: tournament-style golf by day, CE courses at night.
One small Node server with no packages to install.

## Run it on your computer

```bash
node server.js
```

Open http://localhost:4173. Settings live in `.env` (never commit it).

| Page | Address |
|---|---|
| Home: short intro and upcoming classes | `/` |
| A sample day | `/day` |
| The CE and the course catalog | `/ce` |
| All trips, what's included, questions, reserving | `/trips` |
| Sign in, create account, my trips | `/account` |
| Admin desk | `/admin` |

## Accounts and admin

- Anyone can create an account at `/account`. Reserving a trip needs an account.
- Admin access is automatic for any account whose email ends in `@ce-tee.com` **and has been confirmed**
  through the emailed link. Nobody else can open `/admin`, even if they sign up with a made-up
  `@ce-tee.com` address, because they can't receive the confirmation email.
- In the admin desk you can add, edit, duplicate, archive and restore trips, and see reservations and members.
  Archived trips come off the website but are kept with their reservations. Only an archived trip with no
  reservations can be deleted.
- The domain is set by `ADMIN_DOMAIN` (default `ce-tee.com`).

Until `RESEND_API_KEY` is set, emails (confirmation links, password resets) are printed in the server log
instead of being sent. Locally that is your terminal; on Render it is the service's **Logs** tab.
Running locally (no `SITE_URL`), you can also read them at http://localhost:4173/dev/outbox, which only
works from your own computer and is never available on the live site.

## How ce-tee.com is hosted (GitHub Pages)

- Every push to `main` runs `.github/workflows/pages.yml`, which publishes `public/` to GitHub Pages in about a
  minute. Watch it under the repo's **Actions** tab.
- Trips on the live site come from `data/trips.sample.json`. To add, change or hide a trip, edit that file
  (`"status": "archived"` or `"draft"` hides one) and push.
- GitHub Pages only serves files, so the account pages, the admin desk and online booking are switched off there,
  and the Reserve button says "Online reservations open soon". They work when the site runs on a server
  (`node server.js` locally, or a host like Render using `render.yaml`), or once a hosted backend such as
  Supabase is connected.
- DNS at GoDaddy: four **A** records for `@` (185.199.108.153, 185.199.109.153, 185.199.110.153, 185.199.111.153)
  and a **CNAME** `www` pointing to `rubinsteindrew.github.io`. The Microsoft 365 email records (MX, autodiscover,
  SPF, DMARC, DKIM) are separate; leave them alone.
- HTTPS: once GitHub has issued the certificate, tick **Enforce HTTPS** in the repo's Settings > Pages.

## Running the full version on a server instead

`render.yaml` sets up Render (about $7/month) with accounts, the admin desk and booking. To switch, create the
service from the repo (**New > Blueprint**), add `ce-tee.com` as a custom domain there, and point the GoDaddy
records at Render instead of GitHub. Admin emails also need an email service (for example Resend, `RESEND_API_KEY`).

## Turning on Stripe deposits

1. Add `STRIPE_SECRET_KEY` (in `.env` locally, in Render when live). Use a test key `sk_test_…` first;
   pay with card `4242 4242 4242 4242`, any future date, any CVC.
2. In Stripe, add a webhook to `https://ce-tee.com/api/stripe/webhook` with these events, and put its signing
   secret in `STRIPE_WEBHOOK_SECRET`:
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`,
   `checkout.session.expired`, `charge.refunded`, `invoice.paid`.
   Locally: `stripe listen --forward-to localhost:4173/api/stripe/webhook` prints a `whsec_…` to use.

How a booking works:

- Only signed-in members with a **confirmed email** can reserve. Each member gets one Stripe Customer
  (saved on their account) so payments and refunds in the Stripe dashboard line up with the account.
- Starting checkout **holds** the spots for the 30 minutes the Stripe page is open, so two people can't pay for
  the last spot. Pressing back on the Stripe page, or the session expiring, frees them.
- The reservation is recorded when Stripe says it's paid: by the webhook, or by the thank-you page checking with
  Stripe (so it also works before the webhook is set up). Both paths are safe to repeat.
- When a trip's price is above its deposit, members choose **Deposit** (deposit × spots now) or **Pay in full**
  (price × spots now). Set an optional **Balance due** date per trip in the admin desk.
- After a deposit, the rest is billed as a **Stripe invoice** due on that date (or the day before the trip). Stripe
  emails it and sends reminders (turn those on in Stripe: Settings > Billing > Invoices). Members can also open it
  from **My trips**. For a check or wire, mark the invoice "paid" in the Stripe dashboard and the site updates.
- **Stripe Tax** is off until you set `STRIPE_TAX=on`. First add your tax registrations and origin address in Stripe,
  and confirm with an accountant whether CE courses and trip packages are taxable where you sell.
- Each reservation keeps a list of its payments (deposit or full, then balance); paid and balance are worked out
  from that list.
- Refunds are issued in the Stripe dashboard. A partial refund lowers what was paid (treated as a discount, never
  owed again). Refunding everything marks the reservation refunded and frees the spots.

Until a key is set the site runs in preview mode: reserving works end to end but no card is charged.
See `.env.example` for every setting.

## Feedback after each trip

The morning after a trip's last day (around 9–10am Central), every guest gets one email with five tappable stars.
A tap opens `/feedback`, saves the rating straight away and offers a comment box. Responses and each trip's
average appear under **Feedback** in the admin desk. You can also send or resend it from there (handy for
testing). Trips that ended more than a week ago are skipped, so a new server never emails past guests.

## CE details, terms and marketing

**Fill these in for every trip** (admin desk > edit trip). They start empty and the site never makes them up:

| Field | What to put |
|---|---|
| CE provider (`provider`) | The accredited provider granting the credit |
| Provider approval statement (`approval`) | The provider's required statement, word for word (ADA CERP / AGD PACE wording only once approved) |
| Learning objectives (`objectives`) | One per line, as filed with the provider |
| Cancellation and refunds (`cancellation`) | Plain-words refund terms; shown before payment and in the booking email |
| CE tuition (`ceTuition`) | Optional: the dollars of the per-person price that are CE tuition |
| Not included (`notIncluded`) | Short, e.g. "Airfare and caddie tips" |

All six come back from `GET /api/trips` on every trip (empty string, or `0` for `ceTuition`, when not set).

- **Booking email.** The first time a reservation is paid, the guest gets one "You're booked" email: amount paid,
  any balance and its due date, the cancellation terms, the CE tuition line when set, a tax note and an
  **Add to calendar** button. Webhook retries and the thank-you page never send it twice
  (`confirmationSentAt` on the reservation).
- **Calendar file.** `/api/trips/<id>/calendar.ics` downloads an all-day event for a published trip.
- **Waitlist.** `POST /api/waitlist` with `{ email, profession?, tripId? }` saves an email (one per email + trip +
  profession) to `waitlist.json`. See and export them under **Waitlist** in the admin desk.
- **Linking to one trip.** Use `https://ce-tee.com/trips#trip-<id>` (the trip's id is in the admin desk).
- **Search results.** `/trips` carries schema.org Event data for every upcoming published trip (dates, place,
  price, sold out or not) and `/` carries the organization's details, so search engines can show them.
  Both use `SITE_URL` for links.

## Where things live

| What | Where |
|---|---|
| Pages | `public/*.html` |
| Look and feel | `public/styles.css` |
| Page behaviour and animation | `public/app.js`, `public/account.js` |
| Server, accounts, admin rules, payments | `server.js` |
| Trips, accounts, reservations (live data, not in git) | `data/` locally, the Render disk when live |
| Starting trips for a brand-new server | `data/trips.sample.json` |
| Photos (also offered in the admin photo picker) | `public/img/` |

Course photos come from dormienetwork.com. Get Dormie Network's permission before the site goes public.
