# CE & Tee design rules

Rules for anyone changing the site, human or AI. If a change breaks one, change the change.

## Color

Write every color in OKLCH. Derive tints and shades by changing lightness or chroma, never by adding new hues.

| Token | Hex | Use |
|---|---|---|
| Cloud Gray | `#B5CEE6` | Light surfaces, borders, text on navy |
| Navy | `#162644` | Text, dark sections, headers |
| Alpenglow | `#F57E6F` | Primary buttons, key accents, focus rings |

- Cloud Gray and Navy (and their tints) make up about 90% of any screen; Alpenglow about 10%.
- Alpenglow is never text on a light background (2.6:1). Use it as a button fill with navy text, or as text on navy (6:1).
- Body text at least 4.5:1 contrast; large text and UI edges at least 3:1.

Exception: emails (`brandedEmail()` in `server.js`) use hex colors, inline styles and a system font, because email
programs don't support OKLCH or web fonts. Same palette, same rules otherwise.

## Type

- Headings: Big Shoulders Display. Body: IBM Plex Sans. Numbers and data: IBM Plex Mono with `tabular-nums`.
- Never use Inter or Instrument Serif.
- No tiny ALL CAPS. Labels under 14px use sentence case.
- `text-wrap: balance` on headings, `pretty` on paragraphs.

## Wording

- Short and plain. Say it once.
- No hype words: "unforgettable", "world-class", "elevate", "seamless", "unlock", "ultimate", "game-changing".
- Buttons say what happens: "Reserve 2 spots", "Pay deposit", not "Get started".
- No fake reviews, testimonials, counts or logos. Only real ones, with permission.

## Layout

- Left-align content. Center only a single short message (the confirmation page, an empty state).
- No pill above the headline, no stat banner, no icon-in-a-box feature grids, no emoji in navigation.
- Corners: 6–10px. No pill (999px) corners on buttons, tags or chips.
- Images always have `width`/`height` or `aspect-ratio`, so nothing shifts as they load.

## Surfaces

Allowed:
- Flat fills in the palette.
- Grainy gradients: a soft gradient within the navy/cloud family under a low-opacity SVG noise layer. Use them on large areas only (hero, night sections).

Not allowed:
- Purple anything.
- Gradient text.
- Glows (colored shadows or text-shadows).
- Glossy blobs or blurred orbs.

## Motion

- Snappy: 120–200ms for UI, up to 300ms for page-level reveals.
- Easing: ease-out (`cubic-bezier(.23, 1, .32, 1)`) for entering and exiting, ease-in-out for moving. No bounce or overshoot.
- Animate `transform` and `opacity` only. Never animate from `scale(0)`; start at about `.95`.
- Buttons press to `scale(.97)`.
- Backgrounds and photos never follow the cursor (no pointer parallax or tilt).
- Hover effects only under `@media (hover: hover) and (pointer: fine)`.
- Respect `prefers-reduced-motion` and the site's `html.calm` setting.
- Don't animate things people use constantly (typing, key presses, menus opened many times a minute).
- Popovers, tooltips and menus grow from the control that opened them (`transform-origin` toward the trigger).
- Open animations use `@starting-style`; closing is quicker than opening.
- Every animation can be stopped: `prefers-reduced-motion` and `html.calm` turn it off.

## Feedback

- Quick, safe actions (changing spot count, toggling a filter) update on screen immediately, then reconcile with the
  server; roll back with a clear message if the server says no. Never do this for payments.
- While lists load, show skeletons the same size as the real rows/cards, not "Loading…".
- Confirm small saves on the button itself ("Saved" for about 1.5s), not with a pop-up.
- Never move the layout under someone's finger: no content inserted above what they're about to tap, reserve space
  for anything that appears late (errors, images, banners).

## Forms and buttons

- Touch targets at least 44×44px.
- On submit, disable the button and show progress (`aria-busy`). Keep it disabled if the page is navigating away.
- Show errors only after submit, next to the field, then clear each one as it's fixed.
- Enter submits; Ctrl/Cmd+Enter submits from a textarea.
- Inputs use 16px text on mobile and correct `autocomplete`, `inputmode` and `enterkeyhint`.
- No theme flash: each page's inline `<head>` style matches its first-paint colors.

## Familiar patterns (Jakob's law)

People arrive knowing how golf-travel sites (Golfbreaks, PerryGolf), dental travel-CE sites (ADA travel CE,
university "Travel and Learn" programs, PES) and booking sites (Airbnb, Booking.com) work. Match them:

- **Nav:** logo left, a few text links, then "Sign in" and one primary "Reserve" button on the right.
  On phones, a menu button on the right.
- **Trip card:** photo, then course/club, place, dates, CE hours, price per person and spots left, then one button.
- **Trip page order:** photo and key facts (dates, place, CE hours, price, spots left), day-by-day itinerary,
  course and instructor, what's included and not included, lodging and travel, FAQ, reserve.
- **CE details where dentists look for them:** credit hours, format (lecture/hands-on), provider approval
  (e.g. ADA CERP or AGD PACE once approved; never claim one we don't have), and course objectives.
- **Price clarity before payment:** deposit per spot, number of spots, total due now, balance and when it's due,
  cancellation and refund policy, all next to the Reserve button, before Stripe.
- **Checkout:** Stripe's hosted page (people know it and trust it), then a confirmation page that says
  what happens next.
- **Account:** "My trips" first (like Airbnb's Trips), then profile and password.
- **Footer:** the same links as the nav, plus privacy and contact.
