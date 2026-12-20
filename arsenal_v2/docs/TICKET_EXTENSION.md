# Arsenal ticket extension

This document describes the Chrome extension in this repository as it
stands on 2026-12-17. The extension runs on a ticket page you already
have open. It asks the ticketing site again and again whether tickets
are listed, takes them the moment they are, puts them in the basket,
and tells you so that you can check out. When the site sends the tab
to its waiting room, the extension brings the tab back to the game and
searches on.

## Terminology

- **Ticket page**: the page of the Arsenal ticketing site where you
  choose an area and a quantity for one game. You open it and sign in
  yourself. Its address ends in `/arsenal/EDP/Event/Index/` and the
  game's event number.
- **Sign-in**: your signed-in state on the ticketing site. You report
  that it lapses after about 30 minutes; the code does not measure it.
- **Home page**: the ticketing site's start page, at `/arsenal/`, which
  lists the coming games.
- **Sign-in callback**: the short chain of pages, on the site's sign-in
  service `web-identity.tmtickets.co.uk` and at
  `/arsenal/Authentication/Callback`, through which the site renews
  your sign-in by itself on the way to a ticket page.
- **Login page**: the sign-in service's page at `/Account/Login`. The
  site can pass the tab through it and sign you in by itself; it asks
  for your password only when the sign-in has lapsed for real.
- **Toolbar icon**: the extension's football icon in the Chrome
  toolbar. Clicking it on the ticket page starts one run.
- **Run**: everything the extension does in one load of the ticket
  page, from one start until it stops or the tab leaves the page. A
  click of the toolbar icon starts a run.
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
- **Waiting room**: the queue in front of the ticketing site, run by
  the company Queue-it on `hd-queue.eticketing.co.uk`. A visitor waits
  there for a turn, and the waiting room then sends the tab back to
  the ticketing site.
- **Bot check**: a page of the waiting room, at `/softblock`, that asks
  you to click **Join waiting Room** before you join the queue. It is
  Queue-it's check that a person is present; its challenge type is
  `botdeflector`. The waiting room shows it only at some times.
- **Presence check**: a prompt, "Still here?", that the waiting room
  shows over a page some time after the page loads. It asks you to
  click **Yes, I'm here** to confirm that you are still waiting.
- **Turn prompt**: a prompt, "Your turn started at", that the waiting
  room shows over the queue page when your turn comes. It asks you to
  click **Yes, please** to confirm that you want to go on to the
  ticketing site.
- **Entry**: your admission to the ticketing site through its waiting
  room. It lasts between about 10 and 30 minutes, after which the site
  refuses every search and sends the tab back to the waiting room.
- **Service worker**: the part of a Chrome extension that runs in the
  background, outside any page. Here it runs everything the extension
  does, from your click on the toolbar icon to the end: it opens the
  start window, calls the page steps one after the other,
  waits the pause, follows the pages the tab loads, starts new runs,
  plays the rings, raises the desktop notice of a win, and sends the
  email request.
- **Page steps**: the small functions the service worker loads into the
  ticket page and calls one at a time. Each does one thing in the page
  and returns its answer: it sends one of the ticketing site's own
  requests from your signed-in page, reads the page, or shows the
  extension's messages on the page. The page steps send every request to the ticketing site.
- **Page flow**: the script that, until 2026-12-16, the service worker
  injected into the ticket page for each run, `content_arsenal.js`. It
  ran the search loop, the lock, and the basket inside the page. The
  page steps replaced it.
- **Keep-awake**: a cheap call the service worker makes to Chrome every
  20 seconds while it is searching or waiting for you, so that Chrome
  does not stop the service worker for being idle.
- **Start file**: a text file on your machine that holds a session's
  game number, ticket count, email address, number to call, and skip
  lines, one `name: value` line each (2026-12-19).
  `start_file.example.txt` shows the lines.
- **Block name**: a block with its level, as the event's config and
  the basket page name it, such as "42 Club Level", "13 Lower Tier" or
  "118 Upper Tier"; a named space keeps its own name, such as "Diamond
  Club". The search answer gives only an area's id; the config maps it
  to the block name.
- **Price band**: the site's grouping of seats by price, such as "Half
  Way Line Seats". Its names differ from game to game and need not
  name the level. The search answer gives each band by its code alone;
  the event's config names it and gives its prices.
- **Skip line**: a `skip:` line of the start file, such as `skip: Club
  Level`. A listing whose block name or price band name contains it
  is never locked or put in the basket (2026-12-19).
- **Skipped listing**: a check whose search listed tickets only in
  skipped blocks or price bands. Nothing is locked; the banner says so, and the
  skipped email goes out.
- **Start email**: the email "Looking arsenal tickets for" and the
  signed-in user, sent once per session at its first run: the game,
  its date and ground, the blocks by level with each level marked
  skipped or taken, the adult price of each price band, and the user
  (2026-12-19). It goes to the start file's `start_email:` address; with no
  such line, no start email is sent. The other emails go to its
  `basket_email:` address (2026-12-20).
- **Skipped email**: the email "Not adding ticket to basket", which
  names each block skipped with its price band and price, such as "42
  Club Level, Half Way Line Seats, £382.00", once for each in a
  session. No call goes with it.
- **Start window**: a small window of the extension's own, which opens
  when you click the toolbar icon on the game's ticket page or in the
  waiting room. Its one field is the start file, picked from your
  machine; it shows what the file holds before you press OK. It is a
  window of its own because a prompt in the waiting room's page would
  stop that page's own scripts.
- **Session**: everything between your click on the toolbar icon and
  the end of the search, over as many runs as it takes. The service
  worker keeps the session's ticket count, email address, game, and
  totals, so that a new run carries on where the last one stopped. The
  monitor and the email show the session's time active and re-entries,
  and every other count since the last entry.
- **Closed exchange**: the site's answer to a ticket exchange search
  when the club has switched the exchange off for the game. It is a
  normal answer, not a refusal. Whether it counts against the
  allowance is not known. The answer seen on 2026-12-14 was
  `{"success":false,"errors":["Resale mode TicketExchange is disabled for resale for this event 3984."]}`.
- **Timeout**: a step of a run that brought no answer within 60
  seconds: a search the site did not answer in full, or any call into
  the ticket page, the check with its lock and basket requests
  included. The extension gives it up and does not send it again. It
  is neither a refusal nor a failure in transit. Every timeout is 60
  seconds (2026-12-17, your decision); until then a search had 15
  seconds and a page step 2 minutes.
- **Failed check**: a check, or a step at the start of a run, that
  brought no answer the run can use: a
  refusal, a closed exchange, a timeout, a search that still failed in
  transit after it was sent again three times, or an answer that is a
  page or anything other than a list of areas. Since 2026-12-17 every
  kind is handled alike. Each run counts its failed checks from zero.
  Tickets that someone else locks first do not make a failed check.
- **Rest**: the 60-second wait after the first and the second failed
  check of a run, counted from the answer or from the give-up, and
  before the first check of a resumed run. Until 2026-12-17 it was the
  refusal rest, taken only after a run's first refused check.
- **Reload and restart**: what a run does at its third failed check:
  the service worker reloads the ticket page and, when the page has
  loaded again, starts a new run with the ticket count and email
  address from the start file. Reloads have no limit (2026-12-17).
- **Bump**: the tab leaving the ticket page during a run, other than to
  the basket at the end. The site moves it, most often to the waiting
  room when your entry is over, or a reload and restart lands there. A
  bump ends the run but not the session.
- **Return**: what the service worker does after a bump until the
  ticket page is back. It follows the pages the tab loads, waits in the
  waiting room, and opens the game's ticket page when the site shows
  its home page.
- **Resume**: the new run the service worker starts when the ticket
  page has loaded again after a reload and restart or a return, with
  the session's ticket count, email address, and totals. No start
  window opens.
- **Re-entry**: a resume after the tab passed through the waiting
  room. A re-entry starts every count of the monitor and the email
  from zero, except the re-entries themselves and the time active
  (2026-12-17).
- **Banner**: the large box the page steps show at the top left of the
  ticket page, with the run's state, the monitor, and a Stop button.
- **Monitor**: the lines in the banner that show how long the session
  has been active and how many re-entries it made, and, since the last
  entry, how many checks the site accepted, refused, or answered with
  a closed exchange, how many timed out, how many failed in another
  way, and how many times the page was reloaded.
- **Desktop notice**: a notification from Chrome that stays on screen
  until you dismiss it. The extension raises one only when tickets are
  in the basket. Until 2026-12-17 it also raised one at every loud
  stop, in the waiting room, for a stuck tab, and for a click on the
  toolbar icon that started nothing; you decided that day to keep only
  the one for tickets in the basket. Since then the banner, the
  waiting room monitor, the badge, and the rings tell you, and where
  none of them applies the service worker only writes a line in its
  log.
- **Badge**: the short text on the extension's toolbar icon for the
  session's tab: **ON** while a run searches, **CLICK** while the tab
  is in the waiting room, none otherwise. Pointing at the icon shows a
  line that says the same.
- **Waiting room monitor**: a box the extension shows at the top left
  of each page of the waiting room while a session waits there. It is
  display only: it says whether the page shows **Join waiting
  Room**, whether you are in the queue, or whether the captcha timed
  out, and shows the monitor's numbers. It takes no clicks and
  changes nothing in the page.
- **Waiting room clicker**: a script the extension runs in each page
  of the waiting room while a session waits there (2026-12-16). For
  as long as the page is open it clicks **Join waiting Room** on the
  bot check, **Yes, I'm here** on the presence check and **Yes,
  please** on the turn prompt whenever the page shows them, and the service worker logs each click.
- **Ring**: a short tune the service worker plays. The win ring, a
  quick rising chime, means tickets are in the basket. The ended ring,
  a slow falling buzz, means the session ended without tickets, or
  that a return has not brought the ticket page back 4 minutes after
  the tab reached the waiting room or got stuck. Until 2026-12-16 a
  third ring, the rejoin ring, a fast high trill, asked for that click.
- **Loud stop**: what happens when a session ends without tickets:
  the banner turns red and gives the reason, and the ended ring plays.
  When the tab is not on the ticketing site, the reason goes only to
  the service worker's log. No email is sent. Until 2026-12-17 a
  desktop notice carried the same reason.
- **Email web app**: a Google Apps Script deployment that sends an
  email, from the Google account that deployed it, when it receives a
  request carrying the shared secret. Its code is in
  `email_web_app/Code.gs`.
- **Shared secret**: a fixed string that the extension sends with
  every request to the email web app.
- **Win call**: a phone call that Twilio places, when tickets are in
  the basket, to the number in the start file. When
  you answer, a voice says the win message three times (2026-12-18).
  A Twilio trial account refuses words sent with the call and plays
  no address outside Twilio, so until the account is paid the call
  plays the sample recording of Twilio's own "play audio" test, and the seats are in the email alone. The lines that send the
  win message are kept in `background.js`, commented, to be restored
  then.
- **Win message**: what the email and the win call both say when
  tickets are in the basket: how long the basket holds them, the
  signed-in user, the ticket count and the game, and each seat's
  block with its level, row, seat, price class and price, then the
  total (2026-12-18). The seats are read from the basket page. A value
  that could not be read is said to be missing, never left out.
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

- It does not sign in, check out, or pay. The site completes the
  sign-in callback by itself.
- It does not choose the game. It opens the ticket page only to return
  to the game a session started on (2026-12-15).
- It does not start a session on its own. A session starts only when
  you click the toolbar icon, on the ticket page or in the waiting room;
  within a session the service worker
  starts new runs after a reload and restart or a return
  (2026-12-15).
- It does not solve a captcha. Since 2026-12-16 it answers the bot
  check and the presence check, through the waiting room clicker
  (R7); a captcha stays yours.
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
it worked. P8 was measured and answered the same day; P9 is open. P10
was answered on 2026-12-16 and P11 on 2026-12-15.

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
- **P10. The answer to a lost race.** The code treats any lock answer
  without the wanted seats as lost. Answered on 2026-12-16, when a lost
  race was seen live for the first time: at 11:56:20 check 22 listed a
  pair in area 1657, the lock was sent in the same second and answered
  status 404 with 0 of 2 seats, and the run went back to searching.
  Threatens G1.
- **P11. Your entry expires.** Between about 10 and 30 minutes after
  you enter, the site refuses every search and sends the tab to the
  waiting room, and waiting does not bring it back; you must join the
  waiting room again. Until 2026-12-15 this ended the session, and you
  had to rejoin, open the game, and start again. Threatens G1 and G3.
  Answered on 2026-12-15 by R10, with one limit until 2026-12-16:
  when the waiting room showed its bot check, you had to click **Join
  waiting Room** yourself. Since then the waiting room clicker clicks
  it.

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
- **R6. Speed is measured.** The page steps log how long each check
  took and how long after the tickets were listed the lock and the
  basket followed. Answers P1 and P3.
- **R7. The extension stays a helper in your own browser.** It works
  only in your signed-in tab, it sends only requests the ticket page
  itself sends, and it never checks out or pays. On the ticketing site
  it clicks nothing. In the waiting room it runs two scripts and no
  other: the display-only waiting room monitor, and the waiting room
  clicker, which answers the bot check and the presence check
  (2026-12-16, your decision). A captcha stays yours. Until
  2026-12-16 R7 also said that the extension does not get around any
  check the site makes on its visitors and never clicks in the
  waiting room; the clicker gets around those two checks.
- **R8. Refusals are kept to the minimum, and a failed check never
  ends the session.** The pace is one the site does not refuse. Every
  failed check, whatever its kind, gets the rest, and the third failed
  check of a run a reload and restart. Reloads have no limit, so at
  worst the page reloads every few minutes (2026-12-17, your
  decision). Until 2026-12-17 only a refusal counted toward the
  reload: the second refused check of a run reloaded the page once in
  each entry, and the fourth refusal of an entry ended the session.
  Answers P8 and P11.
- **R9. Seats that cannot be put in the basket are given back.**
  A lock that the extension cannot use is released at once.
- **R10. A session survives the waiting room.** After a bump, the
  extension brings the tab back to the game's ticket page and resumes
  with the session's ticket count, email address, and totals, without
  asking again. Every step of the return waits on a page of the tab
  finishing its load, not on a timer. A page the return does not know
  is passed over, and a tab stuck on one for 60 seconds asks for the
  ring, which plays only if the ticket page is not back 4 minutes
  later. Answers P11.

## Data sources and calls

The extension calls three external services: the ticketing site, the
email web app, and, since 2026-12-18, Twilio. It sends nothing to the waiting room: there it reads
only the tab's address, from Chrome's record of the pages the tab
loads. The keep-awake is a call to Chrome itself and reaches no
service.

The key to the ticketing site is your sign-in, and the requests need
nothing else: none carries a token. The site gives each visitor a
small allowance of searches and answers the rest with a refusal (P8).
The allowance is not published; it was measured on 2026-12-13 at about
5 searches a minute. The pace is the pause, set to 13 seconds in
`flow.js`, which is about 4.5 checks a minute. Your entry
lasts between about 10 and 30 minutes (P11); after it the site refuses
every search, the reload at the third failed check or the site itself
moves the tab to the waiting room, and the return brings the tab back.
Each entry starts its counts from zero. When the sign-in lapses during
a run, the next answer is a page in place of data, a failed check, and
the third reloads the page; when the tab lands on the Login page during
a return, the extension waits for the site, or you, to move it on.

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

You hold the key to Twilio as well: the account SID, a restricted API
key that may only create calls, and the Twilio number the call comes
from, in `config.js`. The key can be revoked without touching the
account's own auth token. The service
worker sends Twilio's own API one request to place the win call, with
what the voice says inside the request, so nothing is hosted for it.
Twilio charges for each call and for the number. Twilio's answer says
the call is placed, not that you picked up. When the call request
fails, the banner says so, and the basket is unaffected.

| Source | New or existing | Paid or free | Key | Effect on the plan |
|---|---|---|---|---|
| Ticketing site, searches | Existing since 2026-03-26 through the page; sent by the extension since 2026-12-13 | Free | Your sign-in | One search for each check, about 4.5 a minute against an allowance of about 5 |
| Ticketing site, lock, basket, and basket count | Sent by the extension since 2026-12-13 | Free | Your sign-in | A fixed handful for each run |
| Email web app on `script.google.com` | New on 2026-12-13, replacing one in use since 2026-03-26 | Free, about 100 emails a day | Shared secret in `config.js` | One request for each session that ends with tickets in the basket; none otherwise |
| Twilio calls on `api.twilio.com` | New on 2026-12-18 | Paid: each call, and the number | Account SID and restricted API key in `config.js` | One request for each session that ends with tickets in the basket and has a number to call; none otherwise |
| Waiting room on `hd-queue.eticketing.co.uk` | Visited by the tab whenever an entry ends; followed by the extension since 2026-12-15 | Free | A site permission, since 2026-12-16, used only to show the waiting room monitor | None: the extension sends it no request; it reads the tab's address and, for the monitor, the page's text |

| Part of a run | Calls | Grows with |
|---|---|---|
| Start | 1 basket count; at the session's first run only, the event config, the page's own answer, caught, with a page without one reloaded once, and 1 start email | Nothing, fixed |
| Search loop | 1 search for each check, and 1 skipped email for each new block and price band skipped; one check for each pause plus answer time, about 135 in a 30-minute entry | Time spent with no tickets listed |
| Taking tickets | 1 lock for each area tried, 1 basket request, 1 basket count, 1 basket timer, 1 load of the basket page in the background | The number of areas someone else took first |
| End with tickets | 1 email request and, with a number, 1 call request, each sent again up to twice when it fails in transit | Nothing, fixed |
| Reload and restart | 1 reload of the ticket page, then a resume | The runs that reach their third failed check; no limit |
| Return | 1 load of the ticket page each time the site shows its home page, at most 3 in a row; the waiting room and the sign-in callback are loaded by the site | The number of bumps |
| Resume | 1 basket count, then the search loop | The number of reloads and returns |

Measured on 2026-12-13, one run for one ticket on a game with one
ticket exchange seat listed: the check answered in 478 ms, the lock
followed 333 ms after the answer, and the basket count confirmed the
ticket 904 ms after the answer. Every request is listed in the
[Appendix: requests](#appendix-requests).

## Architecture

The extension has two parts of its own. The service worker runs the
session: the whole story is told, top to bottom, in one file,
`flow.js`, as plain steps in order. The page steps run inside the ticket
page and talk to the ticketing site from there, so every request
carries your sign-in and comes from the page you opened. Read
`flow.js` alone to know what the extension does and in which order;
`page_steps.js`, `tab.js`, and `background.js` hold the mechanics
([Appendix: files](#appendix-files)).

A run goes through these stages. Each stage starts when the ticketing
site answers the one before it.

1. **Start file.** The service worker opens the start window, and you
   pick the start file: the game number, the ticket count, the email
   address, and the number to call. Cancel, or a file that cannot be
   used, starts nothing. The game number is kept for the whole session.
   On the ticket page it must be that page's game, or the start is
   refused. In the waiting room the session begins with the return:
   the waiting room clicker clicks **Join waiting Room**, and stage 2
   starts when the return brings the game's ticket page.
2. **Search.** The service worker loads the page steps into the ticket
   page, shows the banner, and verifies the exchange toggle: when the
   toggle is off, the run ends at once and tells you to turn it on. At
   the session's first run it reads the event's config, for the names
   and prices of the blocks and price bands, keeps it for every later
   run, and sends the start email. Every run reads the basket count. Then it sends one check: a search of the ticket
   exchange for the wanted quantity, and for seats together when the
   quantity is two.
3. **Pause.** When the answer is empty, the service worker waits the
   pause, counted from the moment the page had the answer, and checks
   again. The page reports how long before its reply it had the answer,
   and both sides measure on a monotonic clock. This is the search loop, and it has no limit on the number of
   checks.
4. **Lock seats.** When the ticket exchange lists tickets, the page
   steps first drop every listing whose block or price band a skip
   line names. When nothing
   is left, nothing is locked: the banner names the blocks and bands
   skipped, the skipped email goes out for any not yet told, and the
   run returns to the pause. Otherwise the page steps ask the site at
   once to lock seats in the first area left, in the same call as the
   search. If the answer does not hold the wanted
   number of seats, someone else was first: the page steps release any
   partial lock and try the next listed area, and the run returns to
   the search loop when none is left.
5. **Add to basket.** In the same call, the page steps ask the site to
   put the locked seats in the basket at the adult price.
6. **Confirm basket.** In the same call, the page steps ask for the
   basket count and compare it with the count read at the start of the
   run.
7. **Tell you.** The session ends first, so that nothing later can
   report it lost or stopped. The page fetches the basket page in the
   background, without leaving the ticket page, for the seats of the
   win message. The banner turns green, the service worker plays the
   win ring, raises a desktop notice, and sends the email and, with a
   number, has Twilio place the win call, both at once; then the page
   moves itself to the basket page.

The search of stage 2 and stages 4 to 6 are a single call into the
page: from the search answer to the basket count nothing goes back to
the service worker.

When a check fails, the run follows the failure rule (R8,
`restOrReloadAfterFailure` in `flow.js`). Every kind of failed check
counts the same, and a check the site accepts in between does not
reset the count of the run. The page steps answer each failed check
as an answer, never as an error, so that the service worker can count
it.

1. **The first and the second failed check of a run:** the banner
   names what failed and which failure of the run it is, out of 3. The
   run waits the rest of 60 seconds, counted from the answer, or from
   the give-up for a timeout, and checks again.
2. **The third failed check of the run:** the service worker reloads
   the ticket page and starts a new run when the page has loaded
   again. The new run counts its failed checks from zero, and waits the
   rest before its first check. Reloads have no limit, so a failed
   check never ends the session.
3. **When the reload, or the site itself, sends the tab to the waiting
   room,** the return takes over. The resume after it is a re-entry,
   which starts every count of the monitor from zero, except the
   re-entries and the time active.

Every timeout is 60 seconds, and a timeout is a failed check like any
other (2026-12-17, your decision). The search has its own 60-second
limit; every call into the page, the check with its lock and basket
requests included, has the page's 60-second step limit, and the
service worker gives up 10 seconds later on a page that cannot answer
at all. A timeout of a step at the start of a run, such as the basket
count, is a failed check too, and the step is asked again after the
rest. A banner that times out is logged, and the run goes on. A lock
or basket request is never cut off in the page, so a check given up
during one may still be running: the page then holds the next check
back until it ends, and answers won when it put the tickets in the
basket ([Appendix: a check given up while it runs](#appendix-given-up-check)).
A failure of a lock, basket, or basket count request other than a
timeout still ends the session with a loud stop.

On the ticketing site the extension clicks nothing. Every step is one of the
site's own requests, sent from your signed-in ticket page, or Chrome
loading an address in the tab:

| Step | Request or address loaded |
|---|---|
| Event config (`readEventConfig`) | No request of the extension's own: the page's own `GET EDP/Event/Config/` answer, kept by the config catcher as the page loads; it names each area's block, such as "42 Club Level", and each price band's name and prices |
| Search (`sendSearchRequest`) | `GET EDP/Seats/AvailableResale`: which areas have ticket exchange seats for the event, the quantity, and whether they must be together |
| Lock (`sendLockRequests`) | `POST EDP/BestAvailable/ResaleSeats`: hold that many seats in this area and price band for you |
| Add to basket (`sendBasketRequest`) | `PUT EDP/BestAvailable/ResaleSeats`: put the held seats in the basket at this price class |
| Basket count (`sendBasketCountRequest`) | `POST Checkout/Basket/ItemsCount`: how many items the basket holds |
| Release a lock (`sendReleaseLocksRequest`) | `DELETE EDP/BestAvailable/PurgeLocks`: give back the seats held for you, after a partial lock or a refused basket request |
| Basket timer (`sendBasketTimerRequest`) | `POST Checkout/BasketTimer/RedesignSummaryTimer`: how long the basket holds the tickets, for the win message |
| Basket seats (`readBasketSeats`) | `GET Checkout/Basket`, the basket page, fetched in the background by the ticket page and read for the win message; sent again up to 3 times when it fails in transit |
| Open the ticket page (`navigateToTicketPage`) | `https://www.eticketing.co.uk/arsenal/EDP/Event/Index/` and the session's event number, loaded in the tab: the address the home page's **Find Tickets** link points to. The site completes its own sign-in callback on the way |
| Reload and restart (`reloadTicketPage`) | The ticket page, reloaded by Chrome, at the third failed check of a run |
| Open the basket page (`openBasketPage`) | `https://www.eticketing.co.uk/arsenal/Checkout/Basket`, loaded by the page itself once tickets are in the basket and the email is sent; by Chrome when the page is gone |

Because the event number comes from the start file, a return always
goes back to that game, not to whichever game the home page lists
first. Your clicks are the toolbar icon, the start file and OK in the
start window, Stop on the banner, and a captcha. The extension's own
clicks are in the waiting room alone: the waiting room clicker clicks
**Join waiting Room**, **Yes, I'm here**, **Yes, please** and, on the
challenge timeout page, **Get a new place in the queue** each time one
appears.
Every request is
listed in the [Appendix: requests](#appendix-requests).

A session holds the tab until it ends. The session lives in the
service worker's memory, and Chrome's session storage keeps a note of
it and its totals, so that a service worker that starts again can say
that the session was lost. When the tab moves to a new page during a
run, the run's page and its page steps are gone; the service worker
notices from Chrome's report of the new page, or from a call into the
old page that fails, and starts the return. During the return each
step waits for a page of the tab to finish loading, and the service
worker reads its address and acts:

- **The game's ticket page:** resume.
- **Any page of the waiting room, the bot check or the queue:** ask
  for the ended ring once, show **CLICK** on the toolbar icon, start the
  waiting room clicker and the monitor on each page of the waiting
  room the tab loads, and wait until the tab leaves the waiting room.
- **The home page:** open the game's ticket page, up to 3 times in a
  return; after that, pass it over like any other page.
- **Any other page, or a page that could not load:** pass it over and
  wait for the next page. Nothing is searched until the ticket page is
  back, so a page on the way costs nothing. This covers the sign-in
  service's pages, the sign-in callback, and the site's sign-out step,
  which the site moves on by itself. On the Login page, if the site
  asks for your password, you sign in and that moves it on.
- **The safety net:** when the tab stays outside the waiting room for
  60 seconds without loading a new page, the service worker's log
  names the page and the return asks for the ended ring, so that you
  take over. Open the game's ticket page in the tab and the search
  starts by itself; click the toolbar icon to end the session instead.
  The return keeps waiting either way.
- **The ring waits for the re-entry:** a ring the return asks for
  plays 4 minutes later, and only if the return has not brought the
  ticket page back by then. The ticket page, Stop, or a closed tab
  cancel it. A ring already waiting covers a second ask.

Each page and its address are listed in the
[Appendix: pages of a return](#appendix-return), and the flow recorded
on 2026-12-15 is in the
[Appendix: the recorded return](#appendix-recorded-return).

The design rests on these decisions:

- **The extension sends the site's requests itself** (2026-12-13). The
  earlier design pressed the page's controls and read what the page
  showed. Sending the page's own requests gives the extension each
  answer directly, which is the only reliable signal that a step has
  completed (R2). You asked on 2026-12-13 for steps that wait on the
  server and not on a timer.
- **The lock is sent the moment tickets are listed.** The lock, not
  the basket, decides who gets the seats, so nothing stands between
  the search answer and the lock request. The search, the lock, the
  basket request, and the basket count of one check run back to back
  in one call into the page, with no trip to the service worker between
  them (2026-12-16, kept from the page flow it replaced).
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
  It is counted from the moment the page had the answer to the next
  search. Since 2026-12-16 the next search starts from the service
  worker, so the time a reply takes from the page to the service worker
  and the time Chrome takes to start the next call into the page are
  added to each pause. In the live test of 2026-12-16 the checks came
  13.3 seconds apart, so they add about 0.3 seconds. A search every 13
  seconds was never refused in the measurements, and a faster pace
  gains nothing: at 8 and at 10 seconds the site still accepted about
  5 a minute. A burst at the start is not used either; after a burst
  of 6 the site refused every search for the next minute.
- **Every failed check gets the rest, and the third of a run a
  reload and restart, with no limit** (R8, 2026-12-17, your decision:
  all errors behave the same, "worst case, we will reload the page
  every 2-3 minutes"). A refusal, a closed exchange, a timeout, a
  search that failed in transit on every try, and an answer that is a
  page or not a list of areas are all failed checks. The first and the
  second of a run each wait the rest; the third reloads the tab, and
  the run after the reload counts from zero. When the reload lands in
  the waiting room, the return takes over. A refusal of any request
  other than the search ends the session at once.
  The rule it replaced: a refusal got one rest, the next a reload and
  restart, once in each entry, and the fourth refusal of an entry ended
  the session (your decisions of 2026-12-13; the reload was added that
  evening, after sessions ended on two refusals a few minutes in, long
  before the entry expired). Until 2026-12-15 the service worker
  waited 30 seconds after the reload and ended the session when the
  tab was not on the ticket page by then.
- **A session survives the waiting room** (2026-12-15, your decision).
  A bump, whether the site moves the tab during a run or the reload
  and restart lands in the waiting room, leads into the return, and
  the return into a resume. You no longer rejoin, open the game, and
  start again by hand. The service worker opens the ticket page by its
  address with the event number the session started on, which is what
  the home page's **Find Tickets** link does; the page's quantity
  control is not needed, because the search carries the ticket count.
- **The extension answers the waiting room's checks** (2026-12-16,
  your decision). The waiting room clicker clicks **Join waiting
  Room** on the bot check and **Yes, I'm here** on the presence check;
  since 2026-12-18, your decision, it also clicks **Yes, please** on
  the turn prompt. Since 2026-12-20, your decision, it also clicks
  **Get a new place in the queue** on Queue-it's error page for a
  challenge that took too long, the page that says "Solving challenge
  took too long" with no captcha on it. The click goes to the end of
  the line, as the site asks; going back to the ticket page also got
  in, but is not the site's flow. On Queue-it's other error pages the
  button is still yours. The page shows each button some time after it loads, so the
  clicker looks again whenever the page changes; it clicks a button
  once while it shows, and again when it shows again after hiding.
  Each click is logged in the service worker's console. It runs in
  each page of the waiting room the tab loads, in that document alone
  and with the same time limit as the monitor, so that a page the tab
  has left cannot hold the return. The risk: Queue-it may take
  automatic answers for a bot, ask for more captchas, or drop the
  place in the queue. Removing the clicker call in
  `waitForPersonInWaitingRoom` switches it off.
- **The bot check was yours** (2026-12-15, your decision; superseded
  on 2026-12-16 by the waiting room clicker). On the bot check the
  extension waited for you to click **Join waiting Room**, because the
  page is the site's check that a person is present and a click from
  the extension would defeat it, which R7 then ruled out.
- **A display-only monitor in the waiting room** (2026-12-16, your
  decision), so that you can see from the page what the session waits
  for. The manifest holds a site permission for
  `hd-queue.eticketing.co.uk`, which Chrome shows you when the
  extension is loaded or updated. On every page of the waiting room
  the tab loads while a session waits there, including a session
  started from the start window, the service worker shows a box at the
  top of the page: "Join waiting Room is showing" while the page
  shows that button, "In the queue" after it,
  and "The captcha timed out: the extension clicks Get a new place in
  the queue; if it stays, click it yourself" on Queue-it's challenge
  timeout page, with the monitor's numbers below. The box
  reads the page's text whenever the page changes, takes no clicks
  (`pointer-events: none`), and changes, clicks, focuses, or fills
  nothing of the page. It goes through the waiting room's own gate,
  `injectIntoWaitingRoom` in `tab.js`, which runs only the monitor
  and the waiting room clicker; the page steps and every request stay
  on the ticketing site. The risk:
  Queue-it's bot check may treat a page that holds an extension's
  element as less likely to be a person, and ask for more captchas or
  block the visit. Removing the monitor call in
  `waitForPersonInWaitingRoom` switches it off; removing the site
  permission from `manifest.json` switches off the clicker as well.
  The badge and the ring stay.
- **One sound and a badge in the waiting room** (2026-12-16, your
  decision). When the tab reaches the waiting room, the return asks
  for the ended ring once. Until 2026-12-17 a desktop notice also said that the
  extension clicks **Join waiting Room** and **Yes, I'm here** and that
  a captcha is yours, until the tab left the waiting room; you removed
  it that day, and the waiting room monitor shows what the session
  waits for. The toolbar icon shows **CLICK** for the whole time the tab is on any page of
  `hd-queue.eticketing.co.uk`, and **ON** while a run searches. In the
  live test the button showed on a second waiting room page, which the
  extension took for the queue, so every page of the waiting room now
  counts as one place. Until 2026-12-16 a rejoin ring, a fast high
  trill, played at the bot check and again every minute.
- **The return's ring only when the re-entry fails** (2026-12-18,
  your decision). The ended ring the waiting room or the safety net
  asks for plays 4 minutes later, and only if the ticket page is not
  back by then. Until 2026-12-18 it played at once, and was most
  often heard in vain: the clicker and the queue brought the tab back
  by themselves. A loud stop still rings at once.
- **The return waits on the tab, not on a timer** (2026-12-15). Each
  step starts when a page of the tab has finished loading. The resumed
  run waits the rest before its first request, because the ticket
  page sends its own search as it loads. Until 2026-12-17, when you
  asked for every wait to be a minute, it waited one pause.
- **Each entry starts its counts from zero** (2026-12-17, your
  decision). A re-entry zeroes every count of the monitor and the
  email, except the re-entries and the time active. From 2026-12-15
  to 2026-12-17 a re-entry restarted only the count of reloads, and
  the monitor's totals carried on.
- **The return passes over every page it does not know** (2026-12-16,
  your decision). It acts only on the waiting room, the home page, and
  the ticket page, and waits out every other page, a page that could
  not load included. Until then a page it did not know ended the
  session with a loud stop (your decision of 2026-12-15); on
  2026-12-16 that stopped a session on the sign-in service's Login
  page, which the site moved on to the ticket page by itself a few
  seconds later. A real dead end, such as a captcha, an error page,
  or another game's page, is caught by the safety net: 60 seconds
  without a new page names the page in the service worker's log and
  asks for the ring.
- **Stop, the toolbar icon, or closing the tab end a session for
  good** (2026-12-15). The Stop button tells the service worker, which
  ends the session at its next step or wait; a check that has locked
  seats runs on to the basket first, so that no lock is left held.
  While the session waits outside a run, in the waiting room for
  example, the banner is not shown, and a click on the toolbar icon
  ends the session quietly, with a line in the service worker's log.
  Closing the tab ends it silently. Tickets in the basket end it as
  before. Off the ticketing site and its waiting room a click on the
  icon injects nothing and only writes a line in the log. Until
  2026-12-17 a desktop notice confirmed the end by the icon, and
  another asked you to open the ticket page.
- **The service worker follows the tab through Chrome's `webNavigation`
  permission** (2026-12-15). The return needs the address of every
  page the tab loads, the waiting room's included. Chrome's tab events
  give an address only for sites the extension holds a permission for,
  or with the broader `tabs` permission, and the extension must hold
  none for the waiting room. `webNavigation` also reports the moment a
  page has finished loading and names that page, so a new run starts
  in exactly the page that loaded. Chrome describes the permission as
  reading your browsing history.
- **The rings play in a page of the extension** (2026-12-13). The
  service worker opens an offscreen document, a page of the extension
  that is not shown, which plays the ring and closes itself. Chrome
  lets such a page play sound without a click, the ring goes on while
  the ticket tab moves to the basket page, and the service worker can
  ring when the tab has left the ticket page.
- **One email, for tickets in the basket only** (your decision of
  the evening of 2026-12-13, replacing the three emails for start,
  basket, and end asked for earlier that day). Since 2026-12-18, your
  decision, the email is the win message and the checkout link; the
  session's statistics, the time active, re-entries, attempts,
  refusals, closed exchange answers, timeouts, other errors and
  reloads, are no longer in it.
- **A win call as well as the email** (2026-12-18, your decision).
  Twilio rings the number given at the start, from the service worker
  directly, with the Twilio key in `config.js`. The number is in the
  start file; it is optional, and a blank or missing number means no
  call. A number given while `config.js` has no Twilio
  key refuses the start.
  A session
  that ends without tickets sends nothing: the ended ring and the red
  banner tell you.
- **The config is caught from the page, not asked for** (2026-12-19,
  your decision). The site refused the extension's own config request
  with status 403, while the page's own request at load time
  succeeds. The config catcher, `config_catcher.js`, runs in every game
  ticket page from the start of its load, before the site's scripts,
  in the page's own script world. It listens to the page's
  XMLHttpRequest for the config answer, which reaches the site
  unchanged, and writes a copy into a hidden JSON element. It sends,
  clicks and shows nothing, and does nothing more without a session.
  The session's first run reads the copy, waiting up to 20 seconds for
  the page's own answer when the run starts while the page loads, and
  the session keeps it: later runs read nothing, since the config does
  not change during a session and a read an hour in, while the page
  went away, ended a session (2026-12-19, your decision). A page that loaded
  before the extension was installed or reloaded has no copy: the run
  reloads it once, and a second page without a copy ends the session
  with a loud stop. The risk: the site's bot protection could notice
  the wrapped XMLHttpRequest.
- **A start email** (2026-12-19, your decision). Once per session,
  when its first run has read the page and the event's config, the
  extension emails the game with its date and ground, the blocks by
  level, the price list, and the signed-in user, under the subject
  "Looking arsenal tickets for" and the user. It uses only what is
  known at load time, the event's config. The blocks are grouped by the
  level in their names, such as "Club Level, blocks 41 to 84:
  skipped", and the areas with names of their own, such as "Diamond
  Club", are listed as skipped or taken. The price list gives each
  band's adult face value, the highest price for a band with no adult
  price, and the booking fee per ticket. The config never says which
  blocks a band covers, so the email keeps the two lists apart and
  says so. A game not yet on sale to the account comes with an empty
  price list, as game 4008 did on 2026-12-20: the email says "no
  prices yet" in its place, and the search goes on, skipping by block
  name alone (2026-12-20, your decision). An email that could not be
  sent shows on the banner and is
  tried again at the next run; it never stops the search. The basket
  of 2026-12-18 held a Club Level Tier 2 seat at £47.50, the config's
  face value for that band, so the face value is taken as the price
  paid until a resale win shows otherwise.
- **Skip blocks by level, and say so** (2026-12-19, your decision).
  The start file's skip lines name what is never taken, matched
  against each listing's block name and price band name: `skip: Club
  Level` skips "42 Club Level" and every Club Level block in any game.
  The level is matched on the block name because price band names
  differ by game: in game 3984 Club Level seats are "Half Way Line
  Seats", "Midfield Seats" and the like, while in game 4037 they are
  "Club Level Tier 2". The block names come from the event's config,
  `Areas` for each area's block number and `Attraction.BlockInformation`
  for that number's full name, the same names the basket page and the
  win email use, so the filter and every email share one set of terms.
  A filter of what to skip, not what to take, so a block the site adds
  later is taken unless skipped. An area the config does not name is
  skipped too, since its level cannot be told. When a check lists only
  skipped listings, nothing is locked and the skipped email goes out:
  its subject is "Not adding ticket to basket" and the signed-in user,
  and it names each block with its price band and face value, once per
  listing in the session, with no call. An email that could not be
  sent is tried again at the next check that lists the same tickets,
  and the banner says it failed. The win email and call still read the
  row, seat and price from the basket page, which is the only place
  that names them. Until a few hours earlier the same day, the filter
  matched the start of the price band name alone, which skipped
  nothing in game 3984.
- **The banner carries a monitor** (2026-12-13, your request). Its
  first line shows the time the session has been active and the number
  of re-entries (added 2026-12-15). Its second line shows, since the
  last entry, the number of accepted, refused, closed, and timed-out
  checks, of other errors, and of reloads (2026-12-17). It carries on
  over a reload and restart and over a resume, starts its counts again
  at a re-entry, and keeps its last values when the session ends. The
  banner is large enough to read from across a room: up to 860 pixels
  wide, with 26-pixel text and a 34-pixel monitor.
- **The banner and the waiting room monitor sit at the top left**
  (2026-12-17, your decision), 12 pixels from the top and left edges
  of the page. At the top right, where they were until then, they
  could cover the extension's toolbar icon, which you click to end a
  session. The first version of the extension, in the repository's
  root folder, moved its banner the same day.
- **A failure in transit is tried again, then is a failed check.** A
  request that fails on the network or with a server error is sent
  again up to three times with a growing wait. For the search, a
  failure after that is a failed check (2026-12-17); for every other
  request it ends the session with a loud stop, as it did for the
  search until then. An answer that is a page in place of data is
  handled the same way, by the same date.
- **A closed exchange waits a minute** (2026-12-14, your decision).
  The club closed the exchange for event 3984 between 08:29 and 08:45
  that morning while the regular sale stayed open. After a closed
  exchange answer the search loop waits the rest and searches again,
  and the banner says so. Since 2026-12-17 a closed exchange answer is
  a failed check like any other; until then the fourth of a session,
  about three minutes after the first, ended it with a loud stop.
- **A search that times out is handled like a closed exchange**
  (2026-12-16, your decision: "handle like closed: first wait, second
  stop with the sound"). In the live test that day the site answered
  check 33 after 89,938 ms and check 38 after 159,961 ms, and at
  12:03:25 the two-minute limit on a page step ended the session with
  "The page step sendSearchLockAndBasketRequests gave no answer within
  120 seconds". From 2026-12-16 to 2026-12-17 the page steps gave a
  search up after 15 seconds, the first timeout of a session waited 60
  seconds, the second ended it with a loud stop, and the two-minute
  limit on a page step ended the session. Superseded on 2026-12-17 by
  your decision "all timeouts are 60s. Timeouts are considered a
  regular failure": the search and every page step give up after 60
  seconds, and each timeout is a failed check.
- **Every stop reason is on the red banner** (2026-12-14, your
  request. A stop names the request the site refused or answered
  wrongly and quotes the start of the answer. The service worker shows
  every stop the same way, during a run or during a return: the red
  banner in the tab when the tab is on the ticketing site, and the
  ended ring; on any other page the reason goes only to the service
  worker's log. A ring that could not be played is noted under the
  reason. A first run that stops before its first check shows the
  reason on the red banner alone, without the ring. Until 2026-12-17 a desktop notice carried
  every stop reason as well (your decision to remove it that day).
- **A session starts only on a click.** The extension declares no
  script that loads with the page. It holds a standing permission for
  the ticketing site so that the service worker can call the page steps
  in the tab for as long as the session runs, across a reload and
  restart and a return.
- **The story is told in one file** (2026-12-16, your request).
  `flow.js` tells a session top to bottom as short, named steps: a plain
  loop of check and pause, the waits for the site's answers, and the
  return as a loop over the pages the tab loads. The page steps,
  following the tab, and the service worker's plumbing sit in their own
  files. Until 2026-12-16 the search loop ran in a script injected into
  the page, the page flow (`content_arsenal.js`), and the return was a
  set of handlers in `background.js`, one for each event of the tab.
- **A session can start in the waiting room** (2026-12-16, your
  decision), so that you can click **Join waiting Room** and leave the
  rest to the extension. A click on the toolbar icon while the tab is
  on any page of `hd-queue.eticketing.co.uk`, before or after your
  click there, opens the start window, as on the ticket page. Cancel
  starts nothing. OK starts the
  session in the return: the **CLICK** badge and the waiting room
  monitor show, without a ring, since you are at the screen. The first run
  starts on the game's ticket page, with the banner "Started from the
  waiting room."; it is not counted as a re-entry. In the waiting
  room's pages only the monitor and the waiting room clicker run; no
  prompt opens there, because a prompt would stop the page's own
  scripts. A click
  on the icon while such a
  session waits ends it, as for any waiting session.
- **Every session starts from a start file** (2026-12-19, your
  decision). The start window asks only for the start file, which
  holds the game, the ticket count, the email address, and the number
  to call, so nothing is typed at the start. Until 2026-12-19 the
  ticket page asked in three prompts in the page, with the game read
  from its address, and the start window in the waiting room had four
  fields, prefilled from the waiting room's address and `config.js`.
  The file is picked, not named by its path, because Chrome does not
  let an extension open a file on your machine by its path.
- **The extension clicks nothing on the ticketing site** (2026-12-16,
  your decision). Every step there is one of the site's own requests
  or Chrome loading an address in the tab, as the table above lists;
  the step names say which (`send…Request`, `navigateToTicketPage`,
  `reloadTicketPage`). Its only clicks are the waiting room
  clicker's, in the waiting room. A click on the toolbar icon during a run
  only writes a line in the service worker's log; until 2026-12-16 it
  opened an alert in the page, which blocked the page, and until
  2026-12-17 it raised a desktop notice that a run was already active.
- **Every script goes through one gate** (2026-12-16). Every script the
  extension runs in a page of the ticketing site (the page steps, the
  banner, the red banner of a stop) goes through one
  function, `injectIntoTicketSite` in `tab.js`. It runs a script only
  in one document, named by its id, of `www.eticketing.co.uk`, and
  never in the waiting room or on any other site (R7). The waiting
  room has a separate, narrower gate, `injectIntoWaitingRoom`, which
  runs only the waiting room monitor and the waiting room clicker.
- **Every step in the page has a time limit** (2026-12-16). Chrome
  stops a service worker whose call to an extension API runs over 5
  minutes, and a call into a page that Chrome has frozen, in its
  back-and-forward cache, might never end. So each page step is raced
  against the tab leaving the run's page, the tab closing, a page that
  could not load, and Stop: the flow moves on to the return at once.
  A step still going after 60 seconds answers as a timeout, a failed
  check of the run (2026-12-17; until then a step had 2 minutes and
  its give-up ended the session with a loud stop). Stop does not cut a
  check short: a check that has locked seats runs on to the basket.
  The email request and the call request give up after 25 seconds and
  count as a failure in transit, because Chrome stops a service worker that waits more
  than 30 seconds for a fetch.
- **The service worker stays awake while a session runs** (2026-12-16).
  Chrome stops a service worker after 30 seconds without an event or a
  call to an extension API, and the pause and the rests are longer
  than that. While a session runs, the service worker calls
  `chrome.runtime.getPlatformInfo` every 20 seconds, the pattern
  Chrome documents for this, and stops when the last session ends. The
  cost: the session lives in the service worker's memory, so a restart
  of the service worker for any other reason loses it. The service
  worker notes each running session in Chrome's session storage; when
  it starts and finds such a note, as after a crash, it plays the ended
  ring and shows the red banner, saying that the session was lost,
  when the tab is on the ticketing site (G3); until 2026-12-17 a
  desktop notice said so as well. Chrome
  empties session storage when Chrome or the extension restarts, so a
  restart of Chrome, a Chrome update, or a reload of the extension ends
  a session without that report; the banner left in the page then no
  longer changes. Local storage would catch those too, but would also
  report a lost session for a tab that no longer exists after Chrome
  restarts. Until 2026-12-16 the run lived in the page and the service
  worker kept the session in session storage, so a sleeping service
  worker lost nothing; the waits of a flow told in one file need the
  service worker awake.

A reader must know what the extension does not guarantee:

- **The first listed area is taken as it comes.** The extension does
  not look at the price before it locks.
- **A session lives in the service worker.** A restart of the service
  worker during a session ends it; it does not carry on. The ended
  ring and the red banner of a lost session come after a crash of the
  service worker, not after a restart of Chrome or a reload of the
  extension.
- **A session holds the tab.** Closing the tab ends the session
  silently. Reloading the ticket page yourself leads to a resume.
  Taking the tab to any other page during a run starts the return,
  which waits there for the ticket page and rings 4 minutes after the
  safety net, so press Stop first.
- **The return knows the pages by address only.** The addresses come
  from the flow recorded on 2026-12-15. The Login page was first seen
  on 2026-12-16; the service worker takes any page of the sign-in
  service or the ticketing site whose path holds `login` for it.
- **The site is not checked beyond the address.** On a page whose
  address holds no event number, the run ends at once with the reason
  in the banner.

Hover a node for its one-line explanation, where the viewer supports
tooltips. Dashed arrows are the paths a session takes when a check
fails, the toggle is switched off, or the site moves the tab.

⬜ you · 🟪 service worker (`flow.js`) · 🟩 page steps · 🟨 outside service

```mermaid
%%{init: {"flowchart": {"rankSpacing": 34, "nodeSpacing": 34, "padding": 14, "subGraphTitleMargin": {"top": 2, "bottom": 6}}} }%%
flowchart LR
  ICON[Toolbar icon]:::edge --> ASK[Start file]:::worker --> SEARCH

  subgraph LOOP[search loop]
    SEARCH[Search]:::page -->|no tickets| PAUSE[Pause]:::worker
    PAUSE -->|again| SEARCH
  end

  SEARCH -->|tickets| LOCK[Lock seats]:::page --> ADD[Add to basket]:::page --> CONFIRM[Confirm basket]:::page --> TELL[Tell you]:::worker --> APP[Email web app]:::ext
  TELL --> TWILIO[Twilio]:::ext

  SEARCH -.->|1st, 2nd failed check| REST[Rest]:::worker
  REST -.->|again| SEARCH
  SEARCH -.->|3rd failed check| RELOAD[Reload and restart]:::worker
  RELOAD -.-> LOADED
  SEARCH -.->|bump| LOADED

  subgraph BACK[return]
    LOADED[Page loaded]:::worker -->|bot check| BOT[Bot check]:::ext
    BOT -->|clicker| ROOM[Waiting room]:::ext
    LOADED -->|queue| ROOM
    ROOM -->|your turn| LOADED
    LOADED -->|home page| OPEN[Open ticket page]:::worker
    OPEN --> LOADED
    LOADED -->|other page| LOADED
  end

  LOADED -.->|ticket page| RESUME[Resume]:::worker
  RESUME -.->|again| SEARCH
  SEARCH -.->|toggle off| STOP[Loud stop]:::worker

  click ICON callback "You click the extension's icon on the ticket page; this starts a session and its first run"
  click ASK callback "You pick the start file in the start window; it holds the game, the ticket count, 1 or 2, the email address, and the number to call, kept for the session"
  click SEARCH callback "One check: a search of the ticket exchange for the wanted quantity; when it lists tickets, the lock, basket, and count follow in the same call into the page"
  click PAUSE callback "A timed wait in the service worker of 13 seconds from the answer"
  click REST callback "After the first and the second failed check of a run, of any kind: 60 seconds from the answer or the give-up"
  click RELOAD callback "At the third failed check of a run the service worker reloads the tab, with no limit; what the tab loads decides what follows"
  click LOADED callback "Each time a page of the tab has loaded, the service worker reads its address and acts on it; any other page is passed over; 60 seconds without a new page asks for the ring, which plays 4 minutes later unless the ticket page is back"
  click BOT callback "Queue-it's check that a person is present: the ended ring is asked for, to play 4 minutes later unless the ticket page is back, the icon shows CLICK, and the waiting room clicker clicks Join waiting Room; a captcha is yours"
  click ROOM callback "The queue in front of the site; the extension waits until the waiting room sends the tab back"
  click OPEN callback "The site showed its home page: the service worker opens the game's ticket page, at most 3 times in a return"
  click RESUME callback "A new run on the loaded ticket page with the session's ticket count, email, and totals, after the rest; a re-entry after the waiting room zeroes the counts"
  click LOCK callback "Asks the site to hold seats in the first listed area, in the same call as the search; this is what takes them from other supporters"
  click ADD callback "Asks the site to put the locked seats in the basket at the adult price, in the same call"
  click CONFIRM callback "Reads the basket count, in the same call, and compares it with the count at the start of the run"
  click TELL callback "The session ends; green banner, win ring, desktop notice, email, win call, and the basket page opens"
  click APP callback "A Google Apps Script deployment in your Google account that emails the address in the start file"
  click TWILIO callback "Twilio, which rings the number in the start file when it has one"
  click STOP callback "Red banner with the reason and the ended ring; also when a lock or basket request fails"

  classDef edge fill:#e2e8f0,stroke:#475569,color:#111;
  classDef worker fill:#e9d5ff,stroke:#7c3aed,color:#111;
  classDef page fill:#dcfce7,stroke:#16a34a,color:#111;
  classDef ext fill:#fef3c7,stroke:#d97706,color:#111;
  style LOOP fill:transparent,stroke:#999,stroke-dasharray:6;
  style BACK fill:transparent,stroke:#999,stroke-dasharray:6;
```

### What was tested, and what was not

Every test below ran before 2026-12-17, under the rules the failure
rule replaced: the refusal rule, by which a run rested after its first
refused check and reloaded the page at its second, once in each entry,
and the timeout rule, by which the second timeout of a session ended
it, with a search timeout of 15 seconds and a page step limit of 2
minutes.

The restructure of 2026-12-16, which moved the story into `flow.js` and
the requests into the page steps, ran once on the live site on the
morning of 2026-12-16, in Chrome on macOS, on a sold-out game:

- 133 checks were accepted, 13.3 seconds apart, until 10:59:13. Check
  134 was refused at 10:59:27, about 30 minutes into the entry; the
  run waited the refusal rest, check 135 was refused too, and the
  service worker reloaded the tab, as the refusal rule says.
- The reload landed on the bot check at 11:00:29, and the rejoin ring
  played. At 11:00:32 the tab moved to a second waiting room page that
  still showed **Join waiting Room**; the extension took it for the
  queue. You clicked, the queue followed, and at 11:01:13 the site
  sent the tab to its sign-out step, which the extension did not know:
  the session ended with a loud stop, and the tab then sat on the home
  page.
- In a later session the same day, a lost race was seen for the first
  time (P10), and two searches answered very late, the second after
  160 seconds; the two-minute limit on a page step then ended the
  session. This led to the timeout rule.

What changed after it, the same day, has not run in Chrome: the
sign-out step is now a page of the return, and every waiting room page
counts as one place, with one ring and the badge. The refusal rule
worked as written and was not changed. The changes were checked in a
simulation outside the repository that replaced Chrome's APIs and the
ticket page with scripted stand-ins, which walked the live test's
pages in order: the reload into the bot check, the second button
page, the queue, the sign-out step, the home page, the sign-in callback, the
ticket page, and the resume. Everything below was tested on the code
before the restructure.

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
  icon, sent the emails that marked a session's start and end at the
  time; both arrived. Those two emails have since been removed.

Tested that evening with the loaded extension, its searches answered
with a refusal inside the browser so that the site received none of
them:

- **Reload and restart, on a live entry,** with the 30-second wait of
  the time. The first refused check
  was followed by the refusal rest. At the second, the service worker
  reloaded the tab, which came back to the ticket page. The run
  started again 30 seconds after the reload with the session's totals
  carried over, rested once more at the third refusal, and ended with
  a loud stop at the fourth. No email was sent.
- **Reload and restart, on an expired entry.** The reload left the
  tab at the waiting room, and 30 seconds later the service worker
  ended the session with a loud stop of its own.
- **The rings.** Both played through the offscreen document, which
  closed itself when its last note ended.
- **The banner** measured 860 pixels wide, with 26-pixel text and a
  34-pixel monitor.

One thing learned on the way: when the test also refused the search
the page itself sends as it loads, the site answered the next basket
count with status 401 and the text `identify`, and the restarted run
ended at once. A reload that left the page's own search alone cleared
it. The extension never touches the page's own requests, so this
belongs to the test, not to the design.

Not yet tested: the email for tickets in the basket sent by the
service worker itself, the win call, a pair (P9), the failure rule of 2026-12-17, a lapsed
sign-in, whether the lock counts against the allowance, a start
from the waiting room, and the waiting room clicker. The return has run in Chrome only up to the
sign-out step, and the resume not at all.

### Next steps

1. **Let an entry run out during a session again,** to test the
   waiting room's ring, monitor, and badge, the return through the sign-out step and the home page, and
   the resume as a re-entry.
2. **Press Stop during a session,** to check the Stop button of the
   restructured page steps.
3. **Run the loaded extension once on a game with tickets listed,**
   to test the email and the win call for tickets in the basket. A
   call can be tried alone first, at the cost of one call.
4. **Learn whether the lock counts against the allowance.** At the
   13-second pace little of the allowance is spare, and a refused lock
   ends the run today.
5. **Take a pair** on a game that lists one (P9).
6. **Watch the failure rule on a live entry:** two rests, the reload at
   the third failed check, and a new run that counts from zero.
7. **Try it on a busy game.**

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
- **The waiting room's other pages.** Every page on
  `hd-queue.eticketing.co.uk` other than the bot check is taken for the
  queue and waited out, an error page of the waiting room included.

## Appendix

### Files <a id="appendix-files"></a>

| File | Part | What it holds |
|---|---|---|
| `manifest.json` | Extension definition | Name, toolbar icon, the `activeTab`, `scripting`, `notifications` (for the desktop notice of a win), `storage`, `offscreen`, and `webNavigation` permissions, and the site permissions for `script.google.com`, `www.eticketing.co.uk`, and, since 2026-12-16, `hd-queue.eticketing.co.uk` for the waiting room monitor and, since 2026-12-16, the waiting room clicker. The `alarms` permission was dropped on 2026-12-16 with the alarm that repeated the rejoin ring. Since 2026-12-19 it registers the config catcher for the game ticket pages |
| `config_catcher.js` | Ticket page, the page's own script world | The config catcher: Chrome runs it in every game ticket page from the start of its load; it keeps a copy of the page's own config answer in a hidden element, `arsenal-extension-config`, and does nothing else |
| `flow.js` | Service worker | The story of a session, top to bottom: the settings, the run's loop of check and pause, the failure rule, the return, the bot check wait, and the endings. Read this file first |
| `page_steps.js` | Page steps | The steps loaded into the ticket page: the site's requests (event config, search, the skip filter, lock, basket, basket count, basket timer, release of a lock), the reading of the page, the move to the basket page and the background read of it, the banner with its Stop button, and the time limit of a step |
| `tab.js` | Service worker | Following the tab: Chrome's `webNavigation` events, the waits on the tab's pages, the timed waits of a run, the one gate every script in a page of the ticketing site goes through, the waiting room's own gate for the monitor and the clicker, the start of each, the calls of the page steps and their race against the tab, the red banner of a stop, and the addresses of the pages of a return |
| `background.js` | Service worker | The plumbing: the toolbar icon's event, opening the start window and checking its answer again, the desktop notice of a win, the rings, the email request, the call request, the keep-awake, the note of a running session in storage, and the report of a lost session |
| `ring.html`, `ring.js` | Service worker | The offscreen document that plays a ring, and the notes of the two rings |
| `waiting_room_monitor.js` | Waiting room | The display-only waiting room monitor, one of the two functions the extension runs in the waiting room |
| `waiting_room_clicker.js` | Waiting room | The waiting room clicker, the other function the extension runs in the waiting room: it clicks **Join waiting Room** and **Yes, I'm here** and reports each click to the service worker |
| `start.html`, `start.js` | Start window | The window that asks for the start file, reads the game, the ticket count, the email address, and the number to call from it, and checks them |
| `start_file.example.txt` | Start file | The shape of a start file |
| `config.js` | Service worker | The email web app's address, the shared secret, and the Twilio key and number. Git ignores this file |
| `config.example.js` | Service worker | The shape of `config.js`, without values |
| `football_v2.png` | Toolbar icon | The icon image, also shown on the desktop notice |
| `email_web_app/Code.gs` | Email web app | The code deployed in Google Apps Script |
| `email_web_app/new_secret.mjs` | Email web app | Makes a new shared secret, writes it to `config.js`, and copies it for the script property |

### Run the extension <a id="appendix-run"></a>

The repository has no build step. On a new machine, copy
`config.example.js` to `config.js` and fill in its values; without
`config.js` the service worker does not load. Load the folder in
Chrome as an unpacked extension, and reload it there after every
change to the code. Open the ticket page for the game, sign in, and
click the toolbar icon, or click it in the waiting room; then pick the
start file in the start window. Copy `start_file.example.txt` to make
one for each person and game.

### Start file <a id="appendix-start-file"></a>

One `name: value` line for each value; the names may be in any case
and any order. Blank lines and lines starting with `#` are passed over.

| Line | Accepted value | Otherwise |
|---|---|---|
| `game:` | A whole number above 0: the number at the end of the game's ticket page address | The window says what to fix |
| `tickets:` | `1` or `2` | The same |
| `start_email:` | Blank or missing for no start email, or an address of the form `name@domain.tld` | The same |
| `basket_email:` | An address of the form `name@domain.tld`: the win and skipped emails go there | The same |
| `phone:` | Blank or missing for no call, or `+` and 8 to 15 digits; spaces, dashes and brackets are dropped | The same; a number without a Twilio key in `config.js` is refused by the service worker |
| `skip:` | Part of a block name or price band name, such as `Club Level`, `Upper Tier` or `Lower Tier`; case does not matter. Any number of lines, none for no filter | The window says what to fix when it is blank |

Any other line, or a name other than `skip` given twice, is refused the same way. Once
the file is picked, the window shows its values, and OK starts the
session. Cancel closes the window and starts nothing. When the service
worker refuses the start, because the tab is on another game's ticket
page or has left the ticketing site, the window shows the reason and
stays open.

### Settings <a id="appendix-settings"></a>

The settings are constants at the top of `flow.js`, unless the table
names another file.

| Setting | Value | Meaning |
|---|---|---|
| `PAUSE_MS` | 13 seconds | The pause |
| `REST_MS` | 60 seconds | The rest |
| `FAILURES_BEFORE_RELOAD` | 3 | Failed checks in a run; the last one reloads the page |
| `SEARCH_TIMEOUT_MS` | 60 seconds | How long a search may take to answer in full before the page steps give it up: a timeout |
| `TRANSIENT_RETRIES`, in `page_steps.js` | 3 | Times a request that failed in transit is sent again |
| `RETURNS_ALLOWED` | 3 | Times in a return the service worker opens the ticket page from the home page; after that the home page is passed over |
| `STUCK_MS` | 60 seconds | The safety net: a return that loads no new page outside the waiting room for this long rings once and names the page in the service worker's log |
| `KEEP_AWAKE_MS`, in `background.js` | 20 seconds | How often the keep-awake calls Chrome while a session runs |
| `STEP_LIMIT_MS`, in `tab.js` | 60 seconds | The longest one page step may take before it answers as a timeout, a failed check; the service worker gives up 10 seconds later for a page that cannot answer |
| `EMAIL_TIMEOUT_MS`, in `background.js` | 25 seconds | How long one email request waits for its answer before it counts as a failure in transit; kept under the 30 seconds after which Chrome stops a service worker waiting on a fetch, so it is, with the call's, the one timeout not set to 60 seconds |
| `CALL_TIMEOUT_MS`, in `background.js` | 25 seconds | The same for the call request to Twilio |
| `RINGS`, in `ring.js` | Win: four rising notes, three times, 2.4 seconds. Ended: three falling notes, twice, 2.8 seconds | The notes, pace, and volume of the two rings |
| `TOOLBAR`, in `background.js` | **ON**, green, while a run searches; **CLICK**, grey, while the tab is in the waiting room | The badge and the line shown when you point at the icon |

`RESTART_WAIT_MS`, the 30-second wait between the reload and the
restart, was removed on 2026-12-15: the resume waits for the ticket
page to finish loading. `REFUSALS_ALLOWED`, `RELOADS_ALLOWED`,
`CLOSED_ALLOWED`, `TIMEOUTS_ALLOWED`, and the three separate rests for
a refusal, a closed exchange, and a timeout were replaced on
2026-12-17 by `REST_MS` and `FAILURES_BEFORE_RELOAD`. On the same day
`SEARCH_TIMEOUT_MS` went from 15 seconds, and `STEP_LIMIT_MS` and
`STUCK_MS` from 2 minutes, to 60 seconds.

### A check given up while it runs <a id="appendix-given-up-check"></a>

The check is one call into the page: the search and, when it lists
tickets, the lock, basket, and basket count. When that call gives no
answer within 60 seconds, the service worker counts a timeout, but the
lock and basket requests go on in the page, because a lock is never
cut off. Three rules keep that from going unseen (`page_steps.js`,
`run`; `flow.js`, `startRun`):

- **The next check sends nothing while it runs.** It waits for the
  check given up, within its own 60 seconds. When that check put the
  tickets in the basket, it answers won and the win follows as usual.
  When it ended without tickets, the banner says so and the run
  pauses and checks again. When it is still running, the waiting
  check is a timeout too.
- **A check given up that has ended is not counted twice.** The next
  check reads its outcome: won when it took the tickets, and otherwise
  a fresh search.
- **A reload does not hide seats it took.** When a run ends with a
  check given up and still running, the next run compares its basket
  count with the one the run before read at its start; a rise by the
  tickets wanted is a win.

### Requests <a id="appendix-requests"></a>

Observed on the live page on 2026-12-13. All paths are under
`/arsenal` on `www.eticketing.co.uk`. None of the requests carries a
token; each needs only your sign-in. The times are single
measurements.

| Step | Request | Answer that completes the step | Measured |
|---|---|---|---|
| Search, regular sale; sent by the ticket page, not by the extension | `GET EDP/Seats/AvailableRegular` with the event, the quantity, and whether the seats must be together | A list of areas; an empty list means no tickets | 262 ms |
| Search, ticket exchange | `GET EDP/Seats/AvailableResale` with the same values | A list of areas, each with its price bands and free seats; an empty list means no tickets | 282 ms |
| Event config; sent by the ticket page as it loads, and caught there by the config catcher; the extension's own copy of it was refused with status 403 on 2026-12-19 | `GET EDP/Event/Config/` and the event number, with the header `X-Requested-With: XMLHttpRequest`; opened directly in a tab it answers with an error | The event's settings; `Prices.Prices` lists each price with its band's code, `PriceCategory`, and name, `PriceCategoryDescription`; `Areas` gives each area's id, `Id`, and block number, `Name`; `Attraction.BlockInformation` gives each block number's full name, such as "42 Club Level" | Not measured |
| Lock | `POST EDP/BestAvailable/ResaleSeats` with the event, the quantity, the area, and the price band | `LockedSeats`, one entry for each seat now held for you | 333 ms |
| Add to basket | `PUT EDP/BestAvailable/ResaleSeats` with the locked seats and their price class | Status 200 | 339 ms |
| Basket count | `POST Checkout/Basket/ItemsCount` | The number of items in the basket | 232 ms |
| Basket timer | `POST Checkout/BasketTimer/RedesignSummaryTimer` | The seconds left | 222 ms |
| Release a lock | `DELETE EDP/BestAvailable/PurgeLocks` with the event | Status 200 | 255 ms |
| Remove from basket, used only to clean up after a test | `POST Checkout/Basket/Remove` | Status 200, then the basket count is 0 | 399 ms |

During a return the extension sends no request of its own. The
service worker opens the ticket page in the tab at
`/arsenal/EDP/Event/Index/` and the event number, a page load like
your own click on the home page's **Find Tickets** link.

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

### Pages of a return <a id="appendix-return"></a>

The service worker tells the pages apart by the address of the page
the tab has finished loading, in `placeOf` in `tab.js`. It
checks them in this order.

| Page | Address | What the service worker does |
|---|---|---|
| Bot check | `hd-queue.eticketing.co.uk`, path starting `/softblock` | Plays the ended ring once and shows **CLICK** on the toolbar icon until the tab leaves `hd-queue.eticketing.co.uk`. Starts the waiting room clicker and shows the waiting room monitor on each page of the waiting room, and runs nothing else there |
| Queue | Any other page of `hd-queue.eticketing.co.uk` | Treated as the bot check, since the button can show here too (seen live on 2026-12-16); the ring plays only once in a return. The tab passing through either page makes the next resume a re-entry |
| Ticket page | `www.eticketing.co.uk/arsenal/EDP/Event/Index/` and the session's event number, any query | Resumes |
| Home page | `www.eticketing.co.uk/arsenal/`, any query | Opens the ticket page, up to 3 times in a return; after that it is passed over |
| Any other page | Anything else, another game's ticket page included | Passed over: the return waits for the next page |
| A page that could not load | Any address, with Chrome's error | Passed over: the return waits for the next page |

Pages passed over on the way, as seen live: the sign-in callback
(`web-identity.tmtickets.co.uk/.../connect/authorize/...` and
`www.eticketing.co.uk/arsenal/Authentication/Callback/...`), the
site's sign-out step (`web-identity.tmtickets.co.uk/.../Account/Logout`,
after the queue, 2026-12-16), and the Login page
(`web-identity.tmtickets.co.uk/uk_arsenal/Account/Login`, 2026-12-16,
moved on to the ticket page by itself after a few seconds with no
password asked). The service worker still names them in its log.

When the tab loads no new page outside the waiting room for 60
seconds, the safety net plays the ended ring once and names the page
in the service worker's log; a new page loading starts the 60 seconds
again. Until 2026-12-17 it waited 2 minutes.
Until 2026-12-17 a desktop notice named the page and stayed until a
new page loaded.

A move of the tab that another move replaced is not a failure. The
address in a stop reason leaves out the query, which can hold the
site's tokens.

### The recorded return <a id="appendix-recorded-return"></a>

You recorded this flow live on 2026-12-15, Israel time, for event 3984.

1. At 19:33:34 the tab was on the bot check,
   `hd-queue.eticketing.co.uk/softblock/` with the waiting room's
   query, whose return address was the ticket page
   `/arsenal/EDP/Event/Index/3984?position=1`.
2. You clicked **Join waiting Room**. The tab went to
   `hd-queue.eticketing.co.uk/view`, then to the queue at
   `hd-queue.eticketing.co.uk/`.
3. About a minute later the waiting room sent the tab to the ticket
   page's address with a `queueittoken`, but the site showed its home
   page, titled "Home - eTickets", at `/arsenal/`.
4. On the home page each game has a **See availability** toggle with a
   plain **Find Tickets** link to `/arsenal/EDP/Event/Index/3984`.
   Following it went through the sign-in callback, which the site
   completed by itself, and landed on the ticket page, titled "Event
   Information Screen - eTickets".
5. You then started the extension.

The return does what you did in steps 3 and 4: it opens the ticket
page's address directly, without clicking anything on the home page.

### Page elements <a id="appendix-page-elements"></a>

| Element | How it is found |
|---|---|
| Exchange toggle | The checkbox with id `ResaleTicketsLabel` |
| Game name, for the win message | The heading with class `eventinfo__name` |
| Signed-in user, for the win message | Classes `myaccount__user` and `myaccount__membership` in the account menu |
| A seat in the basket page, for the win message | A card of class `basket-event` whose title links to the game's page; in it, the values marked `data-testid` `seat-detail-block`, `seat-detail-row`, `seat-detail-seat-number` and `seat-price-class`. The price has id `basket-item-price-` and the card's item number; the total has id `events-total-with-discount` |
| **Join waiting Room**, for the waiting room clicker | The button with class `botdetect-button` |
| **Yes, I'm here**, for the waiting room clicker | The button with id `buttonConfirmVisitorPresence` |
| **Yes, please**, for the waiting room clicker | The button with id `buttonConfirmRedirect` |
| **Get a new place in the queue**, for the waiting room clicker | The link of class `btn` in the box with id `MainPart_divWarningBox`, only when the page's body has `data-errortype` `ChallengeSolveTimeout` |

Until 2026-12-13 the page flow also took regular sale seats by
pressing the page's controls. That path was removed with the regular
sale search.

### Email request <a id="appendix-email-request"></a>

The service worker sends one `POST` with a JSON body to the email web
app's `/exec` address:

| Field | Value |
|---|---|
| `secret` | The shared secret |
| `to` | The address in the start file |
| `subject` | `Arsenal tickets in basket`, followed by the signed-in user |
| `body` | The win message, then the address of the basket page |

A request that fails in transit, gets no answer within 25 seconds, or
fails with a server error is sent again up to twice with a growing
wait. The web app answers `{"ok": true}`
when it sent the email and `{"ok": false}` with the reason when it did
not; a refusal by the web app is final.
The banner shows a failed email.

### Call request <a id="appendix-call-request"></a>

The service worker sends one `POST` to
`https://api.twilio.com/2010-04-01/Accounts/<account SID>/Calls.json`,
signed in with the restricted API key's SID and secret, with a form body:

| Field | Value |
|---|---|
| `To` | The number in the start file |
| `From` | The Twilio number set in `config.js` |
| `Url` | Twilio's "play audio" test, `https://webhooks.twilio.com/v1/Voice/Template/voice_play_audio`, while the account is a trial |
| `Twiml` | In place of `Url` once the account is paid: `<Response><Say loop="3">` and the win message |

A request that fails in transit, gets no answer within 25 seconds, or
is answered with a server error or 429 is sent again up to twice with
a growing wait. Any other refusal, such as a wrong key or a number
Twilio will not call, is final, and the banner shows Twilio's reason.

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
