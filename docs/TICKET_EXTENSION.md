# Arsenal ticket extension

This document describes the Chrome extension in this repository as it
stands on 2026-12-13. The extension runs on a ticket page you already
have open. It asks the ticketing site again and again whether tickets
are listed, takes them the moment they are, puts them in the basket,
and tells you so that you can check out.

## Terminology

- **Ticket page**: the page of the Arsenal ticketing site where you
  choose an area and a quantity for one game. You open it and sign in
  yourself.
- **Sign-in**: your signed-in state on the ticketing site. You report
  that it lapses after about 30 minutes; the code does not measure it.
- **Toolbar icon**: the extension's football icon in the Chrome
  toolbar. Clicking it starts one run.
- **Run**: everything the extension does after one click of the
  toolbar icon, until it stops.
- **Prompts**: the two browser dialogs that open at the start of a
  run. The first asks how many tickets, 1 or 2. The second asks which
  address receives the email.
- **Pair**: two tickets in seats next to each other. A pair is what
  you want today.
- **Regular sale**: tickets the club sells directly. The extension
  does not search it.
- **Ticket exchange**: tickets that supporters hand back for resale.
  For a sold-out game, every freed seat comes from the ticket
  exchange.
- **Exchange toggle**: the switch on the ticket page labelled
  "Include Tickets Posted on Ticket Exchange". With it off, the page
  does not search the ticket exchange. The page shows it only at some
  times.
- **Search**: the request that asks the ticketing site which areas
  have tickets for a quantity. One search covers one source: the
  ticket exchange or the regular sale.
- **Answer**: what a request to the ticketing site comes back with.
- **Check**: one search of the ticket exchange and the reading of its
  answer.
- **Pause**: the time the extension waits between a check that found
  no tickets and the next check. It is the only deliberate wait.
- **Search loop**: the repeated cycle of check and pause.
- **Lock**: the ticketing site's hold on seats for you, granted
  before they are in the basket. The lock is what takes the seats from
  other supporters.
- **Basket**: the ticketing site's shopping basket. It holds tickets
  for 8 minutes.
- **Basket count**: the number of items the ticketing site says are
  in the basket.
- **Refusal**: an answer with status 401, 403, or 429, by which the
  ticketing site declines a request.
- **Allowance**: the number of searches the ticketing site accepts
  before it starts refusing: about 5 a minute, counted over searches
  of both sources together.
- **Entry**: your admission to the ticketing site through its waiting
  room. It lasts about 30 minutes, after which the site refuses every
  search until you join the waiting room again.
- **Refusal rest**: the single 60-second wait the search loop takes
  after the first refused check of a run.
- **Service worker**: the part of a Chrome extension that runs in the
  background, outside any page. Here it shows the prompts, sends the
  email request, and raises the desktop notice.
- **Page flow**: the script the service worker injects into the ticket
  page. It sends every request to the ticketing site.
- **Banner**: the box the page flow shows in the corner of the ticket
  page, with the run's state, the monitor, and a Stop button.
- **Monitor**: the line in the banner that shows how long the run has
  been active and how many checks the site accepted and refused.
- **Desktop notice**: a notification from Chrome that stays on screen
  until you dismiss it.
- **Ring**: a short tune the page flow plays when a run ends. The win
  ring, a quick rising chime, means tickets are in the basket. The
  ended ring, a slow falling buzz, means the run ended without
  tickets.
- **Loud stop**: what happens when a run ends without tickets: the
  banner turns red and gives the reason, the page flow tries to play
  the ended ring, and a desktop notice and an email carry the same
  reason.
- **Email web app**: a Google Apps Script deployment that sends an
  email, from the Google account that deployed it, when it receives a
  request carrying the shared secret. Its code is in
  `email_web_app/Code.gs`.
- **Shared secret**: a fixed string that the extension sends with
  every request to the email web app.
- **Quantity control**: the plus and minus buttons on the ticket page
  that set how many tickets the page itself searches for.
- **Live session**: a working session in which you sign in to the
  ticketing site in Chrome and the extension is tested on the real
  ticket page.

## Goals

- **G1. Be first to a freed pair.** When a pair appears for a busy
  game, the extension's lock lands before anyone else's, or at least
  far more often than before. This is the first priority.
- **G2. Tell you at once.** You learn that the tickets are in the
  basket while the basket still holds them.
- **G3. Never probe blind.** When a run stops, you know.

The extension deliberately does not aim at the following:

- It does not sign in, check out, or pay.
- It does not choose the game or open the ticket page.
- It does not start on its own. A run starts only when you click the
  toolbar icon.
- It does not prefer better seats. Until 2026-12-12 it sorted the
  results by price, highest first, because dearer seats are usually
  better. You decided on 2026-12-12 that getting any pair comes first,
  and the sort was removed. The extension takes the first area the
  ticketing site lists.
- It does not run outside your signed-in Chrome tab, and it does not
  get around any check the site makes on its visitors. A separate
  program that talks to the ticketing site was considered on
  2026-12-12 and set aside.

## Problems

The first seven problems describe the extension as it was until
2026-12-12. The rewrite of 2026-12-13 answers them; the
[Appendix: the earlier design](#appendix-earlier-design) records how
it worked. P8 was measured and answered the same day; P9 and P10 are
open.

- **P1. Checks were rare.** One useful check about every 8 seconds.
  Threatens G1.
- **P2. Half the searches were wasted.** The page was made to search
  by pressing its quantity control down and up, which sent searches
  for the wrong quantity. Threatens G1.
- **P3. The reaction was slow.** Fixed waits of at least 1.5 seconds
  stood between seeing tickets and the basket. Threatens G1.
- **P4. A fresh answer could not be told from an old one.** The
  extension read what the page showed after a fixed wait. Threatens
  G1.
- **P5. A run stopped without telling you.** Threatens G3.
- **P6. The email was sent on a click,** whether or not the site
  accepted the tickets. Threatens G2.
- **P7. Ticket exchange seats were never added.** The extension
  picked only seats titled "Standard Ticket", and a ticket exchange
  seat is titled "Resale ticket". It locked the seat and then stopped.
  Threatens G1.
- **P8. The site's allowance is small.** The site accepts about 5
  searches a minute and refuses the rest, and it counts searches of
  the ticket exchange and of the regular sale together (measured
  2026-12-13, [Appendix: the allowance](#appendix-allowance)). A
  refused check is a blind one, and the page hides the refusal behind
  its normal no-tickets message. The earlier design sent four searches
  every 8 seconds, so it was refused most of the time. Threatens G1
  and G3.
- **P9. Open: a pair has not been taken live.** The live test took
  one ticket. Threatens G1.
- **P10. Open: the answer to a lost race has not been seen.** The
  code treats any lock answer without the wanted seats as lost.
  Threatens G1.
- **P11. Your entry expires.** About 30 minutes after you enter, the
  site refuses every search, and waiting does not bring it back; you
  must join the waiting room again. Threatens G3.

## Requirements

- **R1. One check asks only for the wanted quantity.** Answers P2.
- **R2. Every step starts on the ticketing site's answer to the step
  before.** No step waits a fixed time for the site. Answers P1, P3,
  and P4.
- **R3. The pause is one setting.** It is the only deliberate wait,
  and you choose it. It keeps the search loop inside the allowance.
  Answers P1 and P8.
- **R4. Every stop is loud.** Answers P5.
- **R5. You are told only after the basket count has risen.** Answers
  P6.
- **R6. Speed is measured.** The page flow logs how long each check
  took and how long after the tickets were listed the lock and the
  basket followed. Answers P1 and P3.
- **R7. The extension stays a helper in your own browser.** It works
  only in your signed-in tab, it sends only requests the ticket page
  itself sends, it does not get around any check the site makes on its
  visitors, and it never checks out or pays.
- **R8. Refusals are kept to the minimum.** The pace is one the site
  does not refuse. The first refused check of a run gets one long
  rest, and the second ends the run. Answers P8 and P11.
- **R9. Seats that cannot be put in the basket are given back.**
  A lock that the extension cannot use is released at once.

## Data sources and calls

The extension calls two external services: the ticketing site and the
email web app.

The key to the ticketing site is your sign-in, and the requests need
nothing else: none carries a token. The site gives each visitor a
small allowance of searches and answers the rest with a refusal (P8).
The allowance is not published; it was measured on 2026-12-13 at about
5 searches a minute. The pace is the pause, set to 13 seconds in
`content_arsenal.js`, which is about 4.5 checks a minute. Your entry
lasts about 30 minutes (P11); after it the site refuses every search,
and the run ends with a loud stop at the second refusal. When the
sign-in lapses, the next answer is a page in place of data, and the
run ends with a loud stop.

You hold the key to the email web app. It is the shared secret, kept
with the web app's address in `config.js`, a local file that git
ignores. The web app was replaced on 2026-12-13: the earlier one,
whose code and owner were not known, answered that it had sent an
email that never arrived. The new one is deployed from your own Google
account with a new secret, which the web app keeps as a script
property. Commits before 2026-12-12 contain the earlier secret in
`background.js`; it opens only the earlier web app. A web app answers
every request with status 200, so the service worker reads the outcome
from the answer. Google lets a personal account send about 100 emails
a day this way. When the email request fails, the banner says so, and
the basket is unaffected.

| Source | New or existing | Paid or free | Key | Effect on the plan |
|---|---|---|---|---|
| Ticketing site, searches | Existing since 2026-03-26 through the page; sent by the extension since 2026-12-13 | Free | Your sign-in | One search for each check, about 4.5 a minute against an allowance of about 5 |
| Ticketing site, lock, basket, and basket count | Sent by the extension since 2026-12-13 | Free | Your sign-in | A fixed handful for each run |
| Email web app on `script.google.com` | New on 2026-12-13, replacing one in use since 2026-03-26 | Free, about 100 emails a day | Shared secret in `config.js` | One request when a run starts to search, and one when it ends in the basket or in a loud stop |

| Part of a run | Calls | Grows with |
|---|---|---|
| Start | 1 basket count, 1 email request | Nothing, fixed |
| Search loop | 1 search for each check; one check for each pause plus answer time, about 135 in a 30-minute entry | Time spent with no tickets listed |
| Taking tickets | 1 lock for each area tried, 1 basket request, 1 basket count, 1 basket timer | The number of areas someone else took first |
| End | 1 email request, sent again up to twice when it fails in transit | Nothing, fixed |

Measured on 2026-12-13, one run for one ticket on a game with one
ticket exchange seat listed: the check answered in 478 ms, the lock
followed 333 ms after the answer, and the basket count confirmed the
ticket 904 ms after the answer. Every request is listed in the
[Appendix: requests](#appendix-requests).

## Architecture

The extension has two parts of its own. The service worker reacts to
the toolbar icon and talks to the email web app. The page flow is
injected into the ticket page for each run and talks to the ticketing
site from there, so every request carries your sign-in and comes from
the page you opened.

A run goes through these stages. Each stage starts when the ticketing
site answers the one before it.

1. **Prompts.** The service worker asks for the ticket count and the
   email address in the active tab. A cancelled or invalid answer ends
   the run before anything is sent.
2. **Search.** The page flow reads the event number from the page's
   address and verifies the exchange toggle: when the toggle is off,
   the run ends at once and tells you to turn it on. It then sends one
   check: a search of the ticket exchange for the wanted quantity, and
   for seats together when the quantity is two.
3. **Pause.** When the answer is empty, the page flow waits the pause
   and searches again. This is the search loop, and it has no limit on
   the number of checks.
4. **Lock seats.** When the ticket exchange lists tickets, the page
   flow asks the site to lock seats in the first listed area. If the
   answer does not hold the wanted number of seats, someone else was
   first: the page flow releases any partial lock, tries the next
   listed area, and returns to the search loop when none is left.
5. **Add to basket.** The page flow asks the site to put the locked
   seats in the basket at the adult price.
6. **Confirm basket.** The page flow asks for the basket count and
   compares it with the count it read at the start of the run.
7. **Tell you.** The banner turns green, the page flow tries to play
   the win ring, the service worker raises a desktop notice and sends
   the email, and the page flow opens the basket page when the email
   request is answered and the ring has played out.

The design rests on these decisions:

- **The page flow sends the requests itself** (2026-12-13). The
  earlier design pressed the page's controls and read what the page
  showed. Sending the page's own requests gives the page flow each
  answer directly, which is the only reliable signal that a step has
  completed (R2). You asked on 2026-12-13 for steps that wait on the
  server and not on a timer.
- **The lock is sent the moment tickets are listed.** The lock, not
  the basket, decides who gets the seats, so nothing stands between
  the search answer and the lock request.
- **Only the ticket exchange is searched** (2026-12-13, your
  decision). The site counts searches of both sources against one
  allowance: with two searches in each check, it accepted exactly one
  of the two every time. For a sold-out game every freed seat comes
  from the ticket exchange, so the regular sale search and the path
  that took its seats through the page were removed.
- **The run needs the exchange toggle on.** A run does not start
  while the toggle is off, and ends with a loud stop when the toggle
  is switched off during the run. When the page does not show the
  toggle, the run searches and the banner says so.
- **The pause is a strict 13 seconds** (2026-12-13, your decision).
  It is counted from the answer to the next search. A search every 13
  seconds was never refused in the measurements, and a faster pace
  gains nothing: at 8 and at 10 seconds the site still accepted about
  5 a minute. A burst at the start is not used either; after a burst
  of 6 the site refused every search for the next minute.
- **The first refusal gets one rest, the second ends the run** (R8,
  your decision of 2026-12-13, replacing the doubling wait chosen
  earlier that day). After the first refused check of a run the page
  flow waits the refusal rest of 60 seconds. The next refused check,
  whenever it comes, ends the run with a loud stop that tells you to
  join the waiting room again: a refusal that outlasts the rest means
  the entry has expired (P11). A refusal of any other request ends
  the run at once.
- **Three emails mark a run, each naming the signed-in user**
  (2026-12-13, your request). One is sent when the run starts to
  search, one when tickets are in the basket, and one when the run
  ends with a loud stop. The user is read from the page's account
  menu: the first name and the membership number. The start email is
  not waited for, so the first check is not delayed; if it fails, the
  banner says so.
- **The banner carries a monitor** (2026-12-13, your request). It
  shows the time the run has been active and the number of accepted
  and refused checks, and it keeps its last values when the run ends.
- **A failure in transit is tried again, then ends the run.** A
  request that fails on the network or with a server error is sent
  again up to three times with a growing wait. After that the run ends
  with a loud stop.
- **The extension runs only on a click.** It declares no script that
  loads with the page and holds no standing permission for the
  ticketing site. It uses the access Chrome grants to the active tab
  at the moment you click the toolbar icon.

A reader must know what the extension does not guarantee:

- **A ring might not play.** Chrome lets a page play sound
  only after you have interacted with it. The banner, the desktop
  notice, and the email do not depend on that.
- **The first listed area is taken as it comes.** The extension does
  not look at the price before it locks.
- **Closing or reloading the tab ends the run silently.** A loud stop
  needs the page flow to be alive.
- **The site is not checked beyond the address.** On a page whose
  address holds no event number, the run ends at once with the reason
  in the banner.

Hover a node for its one-line explanation, where the viewer supports
tooltips.

⬜ you · 🟪 service worker · 🟩 page flow · 🟨 outside service

```mermaid
%%{init: {"flowchart": {"rankSpacing": 34, "nodeSpacing": 34, "padding": 14, "subGraphTitleMargin": {"top": 2, "bottom": 6}}} }%%
flowchart LR
  ICON[Toolbar icon]:::edge --> ASK[Prompts]:::worker --> SEARCH

  subgraph LOOP[search loop]
    SEARCH[Search]:::page -->|no tickets| PAUSE[Pause]:::page
    PAUSE -->|again| SEARCH
  end

  PAUSE -.->|run ends| STOP[Loud stop]:::page
  SEARCH -->|tickets| LOCK[Lock seats]:::page --> ADD[Add to basket]:::page --> CONFIRM[Confirm basket]:::page --> TELL[Tell you]:::worker --> APP[Email web app]:::ext

  click ICON callback "You click the extension's icon on the ticket page; this starts one run"
  click ASK callback "The service worker asks for the ticket count, 1 or 2, and the email address"
  click SEARCH callback "One check: a search of the ticket exchange for the wanted quantity"
  click PAUSE callback "A timed wait of 13 seconds; 60 seconds once, after the first refused check; the second refused check ends the run"
  click LOCK callback "Asks the site to hold seats in the first listed area; this is what takes them from other supporters"
  click ADD callback "Asks the site to put the locked seats in the basket at the adult price"
  click CONFIRM callback "Reads the basket count and compares it with the count at the start of the run"
  click TELL callback "Green banner, win ring, desktop notice, email, and the basket page opens"
  click APP callback "A Google Apps Script deployment in your Google account that emails the address from the prompts"
  click STOP callback "Red banner with the reason, the ended ring, a desktop notice, and an email, whenever a run ends without tickets"

  classDef edge fill:#e2e8f0,stroke:#475569,color:#111;
  classDef worker fill:#e9d5ff,stroke:#7c3aed,color:#111;
  classDef page fill:#dcfce7,stroke:#16a34a,color:#111;
  classDef ext fill:#fef3c7,stroke:#d97706,color:#111;
  style LOOP fill:transparent,stroke:#999,stroke-dasharray:6;
```

### What was tested, and what was not

Tested on the live site on 2026-12-13, with the page flow run in the
signed-in page and the service worker replaced by a recorder:

- One ticket exchange seat was found, locked, put in the basket, and
  confirmed by the basket count. The test ticket was then removed.
- The allowance was measured on a sold-out game
  ([Appendix: the allowance](#appendix-allowance)).
- The 13-second pause, the monitor, and the refusal rule ran for 7.5
  minutes on a sold-out game, across the end of an entry: 27 checks in
  a row were accepted, the 28th was refused 29.5 minutes after the
  entry began, the run rested 60 seconds, the 29th was refused, and
  the run ended with a loud stop whose notice and email were recorded.
- The exchange toggle was read correctly as on.
- The new email web app delivered a test email, sent with the request
  the service worker sends and found in the inbox.

- The extension itself, loaded in Chrome and started from the toolbar
  icon, sent the email for a session's start and, at the end of the
  entry, the email for its end; both arrived.

Not yet tested: the email for tickets in the basket sent by the
service worker itself, a pair (P9), a lost race (P10), a lapsed
sign-in, and whether the lock counts against the allowance.

### Next steps

1. **Run the loaded extension once on a game with tickets listed,**
   to test the email for tickets in the basket.
2. **Learn whether the lock counts against the allowance.** At the
   13-second pace little of the allowance is spare, and a refused lock
   ends the run today.
3. **Take a pair** on a game that lists one (P9).
4. **Try it on a busy game.**

Live sessions follow these rules:

- Tickets that a test puts in the basket are removed at once. They are
  held from other supporters for as long as they sit there.
- Nothing is ever paid for in a test.
- The pause in a test is never shorter than the one you chose.
- A refusal ends the testing for a while. It is not worked around.

## Decisions for you

- **A refused lock.** Today it ends the run. Sending the lock again
  after a short wait would cost at most a few seconds when the seats
  are still free.
- **Which game** the next live session uses.

## Appendix

### Files <a id="appendix-files"></a>

| File | Part | What it holds |
|---|---|---|
| `manifest.json` | Extension definition | Name, toolbar icon, the `activeTab`, `scripting`, and `notifications` permissions, and the site permission for `script.google.com` |
| `background.js` | Service worker | The prompts, the injection of the page flow, the email request, and the desktop notice |
| `config.js` | Service worker | The email web app's address, the shared secret, and the default address of the email prompt. Git ignores this file |
| `config.example.js` | Service worker | The shape of `config.js`, without values |
| `content_arsenal.js` | Page flow | The search loop, the lock, the basket, the banner, and the settings |
| `football.png` | Toolbar icon | The icon image |
| `email_web_app/Code.gs` | Email web app | The code deployed in Google Apps Script |
| `email_web_app/new_secret.mjs` | Email web app | Makes a new shared secret, writes it to `config.js`, and copies it for the script property |

### Run the extension <a id="appendix-run"></a>

The repository has no build step. On a new machine, copy
`config.example.js` to `config.js` and fill in its values; without
`config.js` the service worker does not load. Load the folder in
Chrome as an unpacked extension, and reload it there after every
change to the code. Open the ticket page for the game, sign in, and
click the toolbar icon.

### Prompts <a id="appendix-prompts"></a>

| Prompt | Prefilled answer | Accepted answer | Otherwise |
|---|---|---|---|
| How many tickets | `2` | `1` or `2` | An alert, and the run ends |
| Email address | The default address set in `config.js` | Any text containing `@` | An alert, and the run ends |

Cancelling either prompt ends the run without an alert.

### Settings <a id="appendix-settings"></a>

The settings are constants at the top of `content_arsenal.js`.

| Setting | Value | Meaning |
|---|---|---|
| `PAUSE_MS` | 13 seconds | The pause |
| `REFUSAL_REST_MS` | 60 seconds | The refusal rest |
| `REFUSALS_ALLOWED` | 1 | Refused checks a run survives; the next one ends it |
| `TRANSIENT_RETRIES` | 3 | Times a request that failed in transit is sent again |
| `RINGS` | Win: four rising notes, three times, 2.7 seconds. Ended: three falling notes, twice, 3.2 seconds | The notes, pace, and volume of the two rings |

### Requests <a id="appendix-requests"></a>

Observed on the live page on 2026-12-13. All paths are under
`/arsenal` on `www.eticketing.co.uk`. None of the requests carries a
token; each needs only your sign-in. The times are single
measurements.

| Step | Request | Answer that completes the step | Measured |
|---|---|---|---|
| Search, regular sale; sent by the ticket page, not by the extension | `GET EDP/Seats/AvailableRegular` with the event, the quantity, and whether the seats must be together | A list of areas; an empty list means no tickets | 262 ms |
| Search, ticket exchange | `GET EDP/Seats/AvailableResale` with the same values | A list of areas, each with its price bands and free seats; an empty list means no tickets | 282 ms |
| Lock | `POST EDP/BestAvailable/ResaleSeats` with the event, the quantity, the area, and the price band | `LockedSeats`, one entry for each seat now held for you | 333 ms |
| Add to basket | `PUT EDP/BestAvailable/ResaleSeats` with the locked seats and their price class | Status 200 | 339 ms |
| Basket count | `POST Checkout/Basket/ItemsCount` | The number of items in the basket | 232 ms |
| Basket timer | `POST Checkout/BasketTimer/RedesignSummaryTimer` | The seconds left | 222 ms |
| Release a lock | `DELETE EDP/BestAvailable/PurgeLocks` with the event | Status 200 | 255 ms |
| Remove from basket, used only to clean up after a test | `POST Checkout/Basket/Remove` | Status 200, then the basket count is 0 | 399 ms |

The ticket page sends the lock when you open a result and the basket
request when you click **ADD TO BASKET**. It also loads a
robot-detection component, a device fingerprint, and an invisible
reCAPTCHA.

On the same day, from 11:57 Israel time, the site refused every search
on a sold-out game with status 403 and the answer
`{"response":"block"}`, issued by the protective layer in front of the
ticketing system. It refused the page's own searches, made by pressing
the page's controls by hand, as well as the extension's. Searches sent
earlier that day on the same page were answered normally. The page
shows its normal no-tickets message when a search is refused. Shortly
after 12:26 the site moved the window to its robot check page, and after you
passed the check the searches were accepted again.

### The allowance <a id="appendix-allowance"></a>

Measured on 2026-12-13 on a sold-out game, from the signed-in ticket
page. Every stage sent searches at a fixed pace, counted from one
search to the next.

| Pace, ticket exchange only | Sent | Accepted |
|---|---|---|
| One every 15 seconds | 20 | 20 |
| One every 13 seconds | 10 | 10 |
| One every 12 seconds | 29 | 25; the 4 refused came right after a burst of 6 |
| One every 10 seconds | 15 | 12 |
| One every 8 seconds | 15 | 10, in a repeating pattern of one refused and two accepted |

- **Both sources share the allowance.** With a ticket exchange search
  and a regular sale search in each check, one check every 12 seconds,
  the site accepted 10 of 20 searches: exactly one of the two at every
  check.
- **A burst is accepted after a rest, and then costs a minute.** After
  a rest of 90 seconds the site accepted 6 searches sent one second
  apart, and then refused every search for the next 60 seconds. Other
  bursts ended after 3 accepted searches.
- **A refused search costs nothing.** At the 8-second pace the next
  grant arrived on schedule after each refusal.
- **No simple rule fits every answer.** "At most 5 accepted in any 60
  seconds" and "one more search every 12 seconds" each predict about 9
  answers in 10.
- **The entry expires.** A run that began 23 minutes after you entered
  met its first failure at 29.5 minutes: one search got no answer, and
  every later search was refused, 33 in a row over 7 minutes. A reload
  of the page then led to the site's waiting room.
- **An earlier run with the doubling wait** sent two searches a check
  for 5 minutes: 24 of 64 searches were accepted, 17 of them ticket
  exchange searches, with up to 32 seconds between accepted ones.

### Page elements <a id="appendix-page-elements"></a>

| Element | How the page flow finds it |
|---|---|
| Exchange toggle | The checkbox with id `ResaleTicketsLabel` |
| Game name, for the email | The heading with class `eventinfo__name` |
| Signed-in user, for the email | Classes `myaccount__user` and `myaccount__membership` in the account menu |

Until 2026-12-13 the page flow also took regular sale seats by
pressing the page's controls. That path was removed with the regular
sale search.

### Email request <a id="appendix-email-request"></a>

The service worker sends one `POST` with a JSON body to the email web
app's `/exec` address:

| Field | Value |
|---|---|
| `secret` | The shared secret |
| `to` | The address from the prompts |
| `subject` | `Arsenal session started`, `Arsenal tickets in basket`, or `Arsenal session ended`, each followed by the signed-in user |
| `body` | The game, the signed-in user, and what happened. For tickets, the address of the basket page. Both emails that end a session close with the time active, the attempts (searches sent), and the failures (searches refused) |

A request that fails in transit, or with a server error, is sent again
up to twice with a growing wait. The web app answers `{"ok": true}`
when it sent the email and `{"ok": false}` with the reason when it did
not; a refusal by the web app is final.
The page flow shows a failed email in the banner.

### The earlier design <a id="appendix-earlier-design"></a>

Until 2026-12-12 the page flow did not talk to the ticketing site. It
pressed the page's quantity control up and down to make the page
search, waited fixed times, read the page for results, clicked the
first result, pressed plus on each seat titled "Standard Ticket",
clicked **ADD TO BASKET**, and sent the email half a second later. A
small helper, `steps.js`, ran those actions and waits in order. One
round of its search loop lasted about 8 seconds and sent four
searches. It was superseded on 2026-12-13 by the design above, and
`steps.js` was removed.
