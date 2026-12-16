// The story of the extension, top to bottom: one session, from your click on
// the toolbar icon until tickets are in the basket or a loud stop. Read this
// file alone to know what the extension does, in order.
//
// The extension clicks nothing on any page. Every step is either one of the
// site's own requests, sent from the signed-in ticket page (the send...Request
// steps), or Chrome loading an address in the tab. The only clicks are yours:
// the toolbar icon, the two prompts, Stop, and "Join waiting Room".
//
// The mechanics live elsewhere:
//   page_steps.js  the steps run inside the ticket page: requests and banner
//   tab.js         where the tab is, waiting on its pages, running page steps
//   background.js  prompts, rings, desktop notices, email, keep-awake, storage
// The words used here (session, run, check, pause, refusal, return, ...) are
// defined in docs/TICKET_EXTENSION.md.

const PAUSE_MS = 13 * 1000;         // the pause: from a check's answer to the next check; never refused (2026-12-13)
const REFUSAL_REST_MS = 60 * 1000;  // the refusal rest after a run's first refused check
const REFUSALS_ALLOWED = 1;         // refused checks a run rests after; the next one reloads or ends the session
const RELOADS_ALLOWED = 1;          // reloads and restarts in each entry; a re-entry starts the count again
const CLOSED_REST_MS = 60 * 1000;   // the wait after a closed exchange answer
const CLOSED_ALLOWED = 4;           // closed exchange answers in a session; the last one ends it
const SEARCH_TIMEOUT_MS = 15 * 1000; // a search not answered by then is given up: a timeout
const TIMEOUT_REST_MS = 60 * 1000;   // the wait after a timeout, counted from the give-up
const TIMEOUTS_ALLOWED = 2;          // timeouts in a session; the last one ends it
const RETURNS_ALLOWED = 3;          // times in a return the home page opens the ticket page; after that it is waited out
const STUCK_MS = 2 * 60 * 1000;     // the safety net: a return with no new page for this long rings once (2026-12-16)
const BASKET_PAGE = `https://${TICKET_HOST}/arsenal/Checkout/Basket`;
const EXCHANGE_TOGGLE_LABEL = "Include Tickets Posted on Ticket Exchange";
// Requests that fail in transit are sent again 3 times: TRANSIENT_RETRIES in page_steps.js.

// ============================================================== the session

// You clicked the toolbar icon on a tab.
async function toolbarClicked(tabId) {
  const session = sessions.get(tabId);
  if (session && !session.run) {
    stopWaitingSession(session);                       // a click while the session waits ends it
    return;
  }
  if (session) {
    notify("Arsenal extension", "A run is already active in this tab.");
    return;
  }
  const page = await tabFrame(tabId);
  if (page && hostOf(page.url) === WAITING_ROOM_HOST) {
    // You are in the waiting room, before or after your click on "Join
    // waiting Room". Nothing may be shown in that page (R7), so the game,
    // ticket count, and email are asked in a window of the extension; its OK
    // calls startFromWaitingRoom.
    await openStartWindow(tabId, page);
    return;
  }
  if (!page || hostOf(page.url) !== TICKET_HOST) {
    notify("Arsenal extension", "The extension runs only on the ticketing site. Open the game's ticket page and click the icon there.");
    return;
  }

  const ticketCount = await askTicketCount(tabId, page); // prompt: 1 or 2
  if (!ticketCount) return;
  const email = await askEmail(tabId, page);             // prompt: the email address
  if (!email) return;

  // The game is read from the page's address now and kept for the whole
  // session, so a return always goes back to this game. The session runs on
  // after this click's event has been handled.
  void runSessionToTheEnd(newSession(tabId, page, ticketCount, email));
}

// The start window's OK, for a tab in the waiting room: a session that begins
// with the return, waiting for your click, and starts its first run when the
// return brings the game's ticket page (2026-12-16). Throws, with the reason
// the window shows, when the session cannot start.
async function startFromWaitingRoom(tabId, { eventId, ticketCount, email }) {
  if (sessions.has(tabId)) {
    throw new Error("A session is already active in this tab.");
  }
  const page = await tabFrame(tabId);
  if (!page || hostOf(page.url) !== WAITING_ROOM_HOST) {
    throw new Error("The tab is no longer in the waiting room. Open the game's ticket page and click the icon there.");
  }
  const session = newSession(tabId, page, ticketCount, email, eventId);
  session.startsInWaitingRoom = true;
  session.tab.runDocumentId = null;                    // no run yet
  session.tab.loads.push({ url: page.url, documentId: page.documentId }); // the waiting room page is the return's first page
  void runSessionToTheEnd(session);
}

// Runs one session and ends it whichever way it goes.
async function runSessionToTheEnd(session) {
  await startSession(session);                        // keep-awake on, session noted in storage
  try {
    await runSession(session);
  } catch (error) {
    await endWithoutTickets(session, error);
  } finally {
    await endSession(session);                        // keep-awake off when no session is left
  }
}

// One session: as many runs as it takes, with a return between them.
async function runSession(session) {
  let documentId = session.tab.page.documentId;       // the ticket page you clicked on
  let howBack = null;                                  // null for the first run
  if (session.startsInWaitingRoom) {
    // Started from the waiting room: the return comes first, and the first
    // run starts on the ticket page it brings.
    ({ documentId, howBack } = await comeBackToTicketPage(session, { startedInWaitingRoom: true }));
  }

  for (;;) {                                           // one pass per run
    // A run ends in one of three ways:
    //   { won: true }     tickets are in the basket: the session ends here.
    //   { reload: true }  the run's second refused check: the extension is to
    //                     reload the ticket page (restOrReloadAfterRefusal).
    //   { bumped: true }  the site itself moved the tab off the ticket page
    //                     during the run, usually to its waiting room. Chrome
    //                     reported the move, and the run's next step threw
    //                     TabLeftRunPage, caught here.
    // Stop and every loud stop are thrown past this loop to runSessionToTheEnd.
    let outcome;
    try {
      outcome = await searchUntilTickets(session, documentId, howBack);
    } catch (error) {
      if (!(error instanceof TabLeftRunPage)) throw error;
      outcome = { bumped: true };                      // the site moved the tab: a bump
    }

    if (outcome.won) {
      return await tellYouTicketsAreInBasket(session);
    }
    session.run = null;                                // no run is active until the ticket page is back
    if (outcome.reload) {
      await reloadTicketPage(session);                 // second refused check of the run
    }
    // Both a reload and a bump come here. Neither says where the tab ends up:
    // a reload lands on the ticket page when the entry is still valid and on
    // the waiting room when it has expired, and a bump can land anywhere the
    // site sends it. comeBackToTicketPage follows whatever pages the tab loads
    // until the game's ticket page has loaded again, and returns that page; the
    // loop then starts the next run in it.
    ({ documentId, howBack } = await comeBackToTicketPage(session, outcome));
  }
}

// ================================================================= one run

// One run in one load of the ticket page: check, pause, check, ... until
// tickets are in the basket. Returns { won } or { reload }. Throws LoudStop to
// end the session, and TabLeftRunPage when the tab leaves the page.
async function searchUntilTickets(session, documentId, howBack) {
  await startRun(session, documentId, howBack);

  for (;;) {
    throwIfRunOver(session);                           // Stop pressed, tab closed or moved
    const answer = await checkAndTakeTickets(session); // one check; tickets listed are taken in the same call

    if (answer.won) {
      return { won: true };
    }
    if (answer.toggleOff) {
      throw new LoudStop(`The page's "${EXCHANGE_TOGGLE_LABEL}" toggle was switched off during the run.`);
    }
    if (answer.refused) {
      if (await restOrReloadAfterRefusal(session, answer)) return { reload: true };
      continue;
    }
    if (answer.closed) {
      await waitWhileExchangeClosed(session, answer);
      continue;
    }
    if (answer.timedOut) {
      await waitAfterTimeout(session, answer);
      continue;
    }
    if (answer.lost) {
      await showOnBanner(session, "Someone else took the seats first. Searching again.");
      await waitInRun(session, PAUSE_MS, answer.waitFrom);
      continue;
    }
    // No tickets listed.
    const noToggle = answer.toggle === "absent" ? " The page shows no exchange toggle." : "";
    await showOnBanner(session, `No tickets yet. Check ${session.totals.checks} answered in ${answer.answeredInMs} ms.${noToggle}`);
    await waitInRun(session, PAUSE_MS, answer.waitFrom); // the pause: 13 seconds from the answer
  }
}

// The start of every run: banner, exchange toggle, the pause after a
// return, and the basket count to compare with at the end.
async function startRun(session, documentId, howBack) {
  session.run = { documentId, refused: 0, basketBefore: null, user: null, game: null };
  session.tab.runDocumentId = documentId;
  session.tab.leftRunPage = null;
  showOnToolbarIcon(session.tabId, TOOLBAR.searching); // "ON" on the toolbar icon while the run lasts
  if (howBack) {
    console.log(`Arsenal extension: starting a new run in tab ${session.tabId}. ${howBack}`);
  }

  await injectPageSteps(session);
  await showOnBanner(session, `Searching for ${session.ticketCount === 1 ? "1 ticket" : `${session.ticketCount} tickets together`}.`);
  if (!session.eventId) {
    throw new LoudStop("This is not a ticket page: its address holds no event number.");
  }
  const page = await inPage(session, "readTicketPage");
  if (page.toggle === "off") {
    throw new LoudStop(
      `The page's "${EXCHANGE_TOGGLE_LABEL}" toggle is off, so ticket exchange seats would not be searched. ` +
        "Turn it on and start again.",
    );
  }
  Object.assign(session.run, { user: page.user, game: page.game });
  await rememberSession(session);

  if (howBack) {
    // The ticket page sends its own search as it loads, so a new run waits
    // one pause before it asks the site anything.
    await showOnBanner(session, `${howBack} Searching after one pause.`);
    await waitInRun(session, PAUSE_MS);
  }
  session.run.basketBefore = await inPage(session, "sendBasketCountRequest");
  session.stopsRing = true;                            // from here on every stop rings
}

// --------------------------------------------------------- the run's steps

// One check, in one call into the page: the search of the ticket exchange for
// the wanted quantity, and, the moment it lists tickets, the lock, the basket
// request, and the basket count, back to back in the page with no round trip
// to the service worker (G1). Once seats are locked the call runs on to the
// basket even if you press Stop, so that a lock is never left held.
async function checkAndTakeTickets(session) {
  const totals = session.totals;
  let answer;
  try {
    answer = await inPage(session, "sendSearchLockAndBasketRequests", {
      eventId: session.eventId,
      ticketCount: session.ticketCount,
      check: totals.checks + 1,
      basketBefore: session.run.basketBefore,
      searchTimeoutMs: SEARCH_TIMEOUT_MS,
    });
  } catch (error) {
    // A check that failed after the site answered its search still counts.
    if (error?.counted) {
      totals.checks += 1;
      if (error.counted === "accepted") totals.accepted += 1;
      await rememberSession(session);
    }
    throw error;
  }
  if (answer.toggleOff) return answer;

  // The moment the pause counts from, on this service worker's clock.
  answer.waitFrom = performance.now() - (answer.waitFromMsAgo ?? 0);
  totals.checks += 1;
  if (answer.refused) {
    totals.refused += 1;
    session.run.refused += 1;
    console.warn(`Arsenal extension: check ${totals.checks} refused with status ${answer.refused}`);
  } else if (answer.closed) {
    totals.closed += 1;
    console.warn(`Arsenal extension: check ${totals.checks} found the ticket exchange closed: ${answer.closed}`);
  } else if (answer.timedOut) {
    totals.timeouts += 1;
    console.warn(`Arsenal extension: check ${totals.checks} timed out: no answer within ${answer.timedOut / 1000} seconds`);
  } else {
    totals.accepted += 1;
  }
  await rememberSession(session);
  return answer;
}

// A refused check: the first of the run rests; the next one reloads the page
// once in each entry; after that the session ends (R8). Returns true when the
// page is to be reloaded.
async function restOrReloadAfterRefusal(session, { refused: status, waitFrom }) {
  const check = session.totals.checks;
  const canReload = session.totals.reloads < RELOADS_ALLOWED;

  if (session.run.refused <= REFUSALS_ALLOWED) {
    await showOnBanner(
      session,
      `The site refused check ${check} (status ${status}). Resting ${REFUSAL_REST_MS / 1000} seconds; ` +
        `the next refusal ${canReload ? "reloads the page." : "ends the run."}`,
    );
    await waitInRun(session, REFUSAL_REST_MS, waitFrom); // the refusal rest: 60 seconds from the answer
    return false;
  }
  if (canReload) {
    session.totals.reloads += 1;
    await rememberSession(session);
    await showOnBanner(
      session,
      `The site refused check ${check} too (status ${status}). ` +
        "Reloading the page; a new run starts when the ticket page has loaded again.",
    );
    return true;
  }
  throw new LoudStop(
    `The ticketing site refused ${session.totals.refused} searches (status ${status}), ` +
      "and reloading the page did not help. Your entry to the site has most likely expired: " +
      "reload the ticket page, join the waiting room, and start again.",
  );
}

// A closed exchange answer waits a minute; the fourth of the session ends it.
async function waitWhileExchangeClosed(session, { closed: reason, waitFrom }) {
  const { closed, checks } = session.totals;
  if (closed >= CLOSED_ALLOWED) {
    throw new LoudStop(
      `The ticket exchange stayed closed for this game: the site answered ${closed} searches, ` +
        `a minute apart, that it is closed ("${reason}"). Start again when the club reopens it.`,
    );
  }
  await showOnBanner(
    session,
    `The ticket exchange is closed for this game (check ${checks}, ${closed} of ${CLOSED_ALLOWED}). ` +
      `Searching again in ${CLOSED_REST_MS / 1000} seconds.`,
  );
  await waitInRun(session, CLOSED_REST_MS, waitFrom);
}

// A timeout, a search not answered within 15 seconds, waits a minute; the
// second of the session ends it (2026-12-16, your decision: handled like a
// closed exchange).
async function waitAfterTimeout(session, { waitFrom }) {
  const { timeouts, checks } = session.totals;
  if (timeouts >= TIMEOUTS_ALLOWED) {
    throw new LoudStop(
      `${timeouts} searches timed out: the ticketing site did not answer them within ${SEARCH_TIMEOUT_MS / 1000} seconds ` +
        `(the last was check ${checks}). The site is most likely overloaded or down: ` +
        "check the ticket page by hand, and start again when it answers.",
    );
  }
  await showOnBanner(
    session,
    `Check ${checks} timed out: the site did not answer it within ${SEARCH_TIMEOUT_MS / 1000} seconds ` +
      `(timeout ${timeouts} of ${TIMEOUTS_ALLOWED}; the next one ends the session). ` +
      `Searching again in ${TIMEOUT_REST_MS / 1000} seconds.`,
  );
  await waitInRun(session, TIMEOUT_REST_MS, waitFrom);
}

// ============================================================== the return

// After a bump or a reload. The session's one tab shows a new page each time
// it navigates (waiting room, sign-out, sign-in, home page, ticket page...);
// this loop waits for each of those pages to finish loading and acts on it by
// its address (R10). Only three places are acted on: the waiting room waits
// for your click, the home page opens the game's ticket page, and the game's
// ticket page ends the return. Every other page, a page that could not load
// included, is passed over: nothing is searched until the ticket page is back,
// so a page on the way costs nothing, and the return waits for the next one
// (2026-12-16, your decision, after the sign-in page ended a session in vain).
//
// The safety net: when the tab stays STUCK_MS outside the waiting room
// without loading a new page, the ended ring plays once and a notice names
// the page, so that you take over; the return keeps waiting.
//
// It ends only when the game's ticket page has loaded: it returns that page
// and how the tab came back, and runSession starts a new run in it. Stop, the
// toolbar icon, and a closed tab end the session, thrown from inside the
// waits.
async function comeBackToTicketPage(session, outcome) {
  session.stopsRing = true;
  let ticketPageOpenings = 0;
  let rangForClick = Boolean(outcome.startedInWaitingRoom); // you are at the screen when you start there
  const stuck = { since: performance.now(), failed: null, told: false };
  try {
    for (;;) {
      const next = await nextLoadedPage(session, stuck.told ? undefined : timeLeft(stuck.since, STUCK_MS));
      if (!next) {                                     // nothing new loaded for STUCK_MS
        tellTabIsStuck(session, stuck);
        continue;
      }
      if (next.failed) {
        console.warn(
          `Arsenal extension: tab ${session.tabId} could not load ${pageAddress(next.failed.url)} ` +
            `(${next.failed.error}); waiting for the next page.`,
        );
        stuck.failed = next.failed;
        continue;
      }
      const page = next;
      forgetStuck(session, stuck);                     // a new page: the safety net counts again from here
      const place = placeOf(page.url, session.eventId);

      if (place === PLACE.botCheck || place === PLACE.queue) {
        await waitForPersonInWaitingRoom(session, page, { ring: !rangForClick });
        rangForClick = true;                           // one sound for one return
        forgetStuck(session, stuck);                   // the time in the waiting room does not count
        continue;
      }
      showOnToolbarIcon(session.tabId, TOOLBAR.none);  // out of the waiting room
      if (place === PLACE.ticketPage) {
        return { documentId: page.documentId, howBack: howTabCameBack(session, outcome) };
      }
      if (place === PLACE.homePage && ticketPageOpenings < RETURNS_ALLOWED) {
        ticketPageOpenings += 1;
        await navigateToTicketPage(session, ticketPageOpenings);
        continue;
      }
      console.log(
        `Arsenal extension: tab ${session.tabId} is on ${place} (${pageAddress(page.url)}); ` +
          "waiting for the game's ticket page.",
      );
    }
  } finally {
    chrome.notifications.clear(stuckNoticeId(session));
  }
}

// The safety net's notice and ring, once for each page the tab is stuck on.
function tellTabIsStuck(session, stuck) {
  stuck.told = true;
  const where = stuck.failed
    ? `${pageAddress(stuck.failed.url)}, which could not load (${stuck.failed.error})`
    : pageAddress(session.tab.page.url);
  console.warn(`Arsenal extension: tab ${session.tabId} is stuck on ${where}.`);
  notify(
    "Arsenal: the tab is stuck",
    `The tab has stayed on ${where} for ${STUCK_MS / 60000} minutes without reaching the game's ticket page. ` +
      "Take over by hand: open the game's ticket page in this tab, and the search starts by itself when it loads. " +
      "To end the session instead, click the extension's icon.",
    stuckNoticeId(session),
  );
  playRing("ended");
}

function forgetStuck(session, stuck) {
  if (stuck.told) {
    chrome.notifications.clear(stuckNoticeId(session));
  }
  Object.assign(stuck, { since: performance.now(), failed: null, told: false });
}

function stuckNoticeId(session) {
  return `arsenal-stuck:${session.tabId}`;
}

// What remains of a timed wait of `ms` that began at `since`, on the service
// worker's monotonic clock.
function timeLeft(since, ms) {
  return Math.max(0, ms - (performance.now() - since));
}

// The tab is on the waiting room's bot check, the page with the "Join waiting
// Room" button. At this point the extension is waiting for you, a person, to
// click that button; it never clicks it. The page is the site's check that a
// person is present (Queue-it's challenge type "botdeflector"), and a click
// from the extension would defeat that check, which R7 of
// docs/TICKET_EXTENSION.md rules out. So the click stays with you: the
// extension reads the tab's address, plays the ended ring once, raises a
// desktop notice that stays until the tab leaves the waiting room, shows
// CLICK on its toolbar icon, and shows a display-only monitor at the top of
// each page of the waiting room (2026-12-16, your decision). The monitor
// takes no clicks and changes nothing in the page; nothing else is run there,
// and the bot check itself is never clicked or scripted.
//
// Queue-it shows the button on more than one address, so every page of the
// waiting room, the queue included, is treated as one place here: the wait
// lasts until the tab leaves hd-queue.eticketing.co.uk.
async function waitForPersonInWaitingRoom(session, page, { ring }) {
  console.warn(`Arsenal extension: tab ${session.tabId} is in the waiting room; waiting for your click.`);
  const noticeId = `arsenal-waiting-room:${session.tabId}`;
  showOnToolbarIcon(session.tabId, TOOLBAR.waitingRoom);
  notify(
    'Arsenal: click "Join waiting Room"',
    "The tab is in the ticketing site's waiting room. When it shows \"Join waiting Room\", click it " +
      "yourself; the extension never does. The search resumes by itself when the site lets you back in. " +
      "To end the session instead, click the extension's icon.",
    noticeId,
  );
  if (ring) {
    playRing("ended");                                 // one sound, once
  }
  try {
    // Your click, then the queue, move the tab on; the monitor is shown on
    // each page of the waiting room the tab loads meanwhile.

    await clickJoinWaitingRoom(session, page);
    await waitUntilTabLeavesWaitingRoom(session, page, (roomPage) => showWaitingRoomMonitor(session, roomPage));
  } finally {
    chrome.notifications.clear(noticeId);
  }
}

// Clicks "Join waiting Room" in the waiting-room page `page`, the document the
// tab loaded, and logs one line in the worker whatever happens: clicked, no
// button, or the failure. Aimed at that document alone and given the same
// time limit as the monitor, so a page the tab has left or one Chrome keeps
// frozen cannot hold the return; a failure is logged and the wait goes on.
async function clickJoinWaitingRoom(session, page) {
  const where = pageAddress(page.url);
  console.log(`Arsenal extension: tab ${session.tabId} waiting-room click: trying on ${where}.`);
  try {
    if (!page?.documentId || hostOf(page.url) !== WAITING_ROOM_HOST) {
      throw new Error("the page is not in the waiting room; nothing was run there");
    }
    const [injection] = await withTimeLimit(
      chrome.scripting.executeScript({
        target: { tabId: session.tabId, documentIds: [page.documentId] },
        func: () => {
          console.log("I am clicking");
          const button = document.querySelector(".botdetect-button");
          button?.click();
          return { clicked: Boolean(button), url: location.href };
        },
      }),
    );
    const result = injection?.result;
    console.log(
      `Arsenal extension: tab ${session.tabId} waiting-room click: ` +
        (result?.clicked ? "button found and clicked" : "no .botdetect-button found, nothing clicked") +
        ` on ${result?.url ?? where}.`,
    );
  } catch (error) {
    console.warn(
      `Arsenal extension: tab ${session.tabId} waiting-room click failed on ${where}: ${error?.message ?? error}`,
    );
  }
}

// Navigates the tab to the game's ticket page: the same address the home
// page's "Find Tickets" link points to, for the game the session started on.
// The site completes the sign-in callback by itself on the way.
async function navigateToTicketPage(session, opening) {
  console.log(
    `Arsenal extension: tab ${session.tabId} is on the home page; opening the ticket page ` +
      `(${opening} of ${RETURNS_ALLOWED}).`,
  );
  await chrome.tabs.update(session.tabId, { url: ticketPageUrl(session.eventId) });
}

// Reloads the ticket page, at the second refused check of a run.
async function reloadTicketPage(session) {
  try {
    await chrome.tabs.reload(session.tabId);
  } catch (error) {
    throw new LoudStop(`The ticket page could not be reloaded: ${error?.message ?? error}`);
  }
}

// How the tab came back, for the banner. A return through the waiting room is
// a re-entry, which starts the count of reloads again.
function howTabCameBack(session, outcome) {
  const totals = session.totals;
  let howBack;
  if (outcome.startedInWaitingRoom) {
    howBack = "Started from the waiting room.";       // the session's first entry, not a re-entry
  } else if (session.tab.passedWaitingRoom) {
    totals.reentries += 1;
    totals.reloads = 0;
    howBack = `Back from the site's waiting room: re-entry ${totals.reentries}.`;
  } else if (outcome.reload) {
    howBack = "The page was reloaded after two refused checks.";
  } else {
    howBack = "The ticket page was loaded again during the run.";
  }
  session.tab.passedWaitingRoom = false;
  return howBack;
}

// ============================================================ the endings

// Tickets are in the basket. The session ends here, before anything else, so
// that a slow email or a closed tab cannot turn the win into a lost session.
// Then: green banner, win ring, desktop notice, the one email of the session,
// and the basket page.
async function tellYouTicketsAreInBasket(session) {
  await forgetSession(session);                       // no "session lost" from here on
  console.log(`Arsenal extension: the session in tab ${session.tabId} ended: tickets in the basket`);
  const minutes = await inPage(session, "sendBasketTimerRequest").catch(() => null);
  const held = minutes === null ? "" : ` They are held for ${minutes} minutes.`;
  const tickets = session.ticketCount === 1 ? "1 ticket is" : `${session.ticketCount} tickets are`;
  const summary = `${tickets} in the basket.${held}`;

  await showWinOnBanner(session, summary);
  const ring = playRing("win");                       // not waited for: the notice and email go at once
  notify("Arsenal tickets in the basket", summary);
  const mail = await sendEmail(
    session.email,
    `Arsenal tickets in basket: ${session.run.user}`,
    `${session.run.game}: ${summary}\n\nCheck out now: ${BASKET_PAGE}\n\n` + sessionSummary(session),
  );
  let shown = summary;
  if (!mail.ok) {
    shown = `${summary} The email could not be sent: ${mail.error}`;
    await showWinOnBanner(session, shown);
  }
  const rang = await ring;
  if (!rang.ok) {
    await showWinOnBanner(session, shown, `The win ring could not be played: ${rang.error}`);
  }
  await openBasketPage(session);
}

// Moves the tab to the basket page from the page itself, as the page flow
// did; when the page is gone, Chrome loads the address in the tab instead.
async function openBasketPage(session) {
  try {
    await inPage(session, "openBasketPage");
  } catch (error) {
    // The tab already on its way, or closed: nothing to do.
    if (error instanceof TabLeftRunPage || error instanceof SessionStopped) {
      return;
    }
    await chrome.tabs.update(session.tabId, { url: BASKET_PAGE }).catch((failure) =>
      console.error("Arsenal extension: the basket page could not be opened", failure),
    );
  }
}

// Every other end of a session. Stop and the toolbar icon end it quietly,
// closing the tab ends it silently, and anything else is a loud stop: red
// banner with the reason, the ended ring, and a desktop notice (G3, R4).
async function endWithoutTickets(session, error) {
  if (error instanceof SessionStopped) {
    console.log(`Arsenal extension: the session in tab ${session.tabId} ended: ${error.how}`);
    if (error.how === ENDED_BY.stopButton) {
      await showStopOnPage(session.tabId, "You stopped the run.", session.totals);
    }
    if (error.how === ENDED_BY.toolbarIcon) {
      notify(
        "Arsenal session stopped",
        "You clicked the extension's icon while the session waited for the ticket page, so no new run starts. " +
          "Open the ticket page and click the icon there to start a new session.",
      );
    }
    return;
  }

  const reason = error instanceof LoudStop ? error.message : `The extension failed: ${error?.stack ?? error}`;
  console.error("Arsenal extension: the run stopped.", reason);
  // A first run that stopped before its first check shows the reason in the
  // banner only. When the extension could not start the run at all, a desktop
  // notice says so too.
  if (!session.stopsRing) {
    if (!(error instanceof LoudStop) || error instanceof PageUnreachable) {
      notify("Arsenal session did not start", `The run could not be started: ${reason}`);
    }
    await showStopOnPage(session.tabId, reason, session.totals);
    return;
  }
  const ring = await playRing("ended");
  notify("Arsenal session ended", reason);
  await showStopOnPage(session.tabId, reason, session.totals, ring.ok ? "" : `The ended ring could not be played: ${ring.error}`);
}

// ================================================================== small parts

// A session holds the prompts' answers, the game, and the monitor's totals.
// The game is the ticket page's, or the one you entered in the start window.
function newSession(tabId, page, ticketCount, email, eventId = eventIdOf(page.url)) {
  return {
    tabId,
    ticketCount,
    email,
    eventId,
    totals: { startedAt: Date.now(), checks: 0, accepted: 0, refused: 0, closed: 0, timeouts: 0, reloads: 0, reentries: 0 },
    // The active run: its page, its refused checks, the basket count at its
    // start, and the signed-in user and game for the email. Null between runs.
    run: null,
    // Whether a stop rings and raises a notice: false until the first run has
    // read the basket count before its first check, or a return has begun.
    stopsRing: false,
    // One of ENDED_BY once you asked the session to end.
    stopRequested: null,
    closed: false,
    // True once the session's note in storage is removed, at the win.
    forgotten: false,
    // True for a session started from the waiting room: it begins with the return.
    startsInWaitingRoom: false,
    tab: newTabRecord(page.url, page.documentId),
  };
}

// The page's Stop button: the session ends at its next step or wait.
function stopPressed(tabId, documentId) {
  const session = sessions.get(tabId);
  if (session?.run && (!documentId || documentId === session.run.documentId)) {
    session.stopRequested = ENDED_BY.stopButton;
    wake(session);
  }
}

// The toolbar icon, clicked while the session waits outside a run.
function stopWaitingSession(session) {
  session.stopRequested = ENDED_BY.toolbarIcon;
  wake(session);
}

async function showOnBanner(session, message, state = "searching", note = "") {
  await inPage(session, "showBanner", { message, state, totals: session.totals, note });
}

// Shows a message on the banner once tickets are in the basket, where a page
// that cannot show it must not turn the win into a stop.
async function showWinOnBanner(session, message, note) {
  try {
    await showOnBanner(session, message, "success", note);
  } catch (error) {
    console.error("Arsenal extension: the banner could not be updated", error);
  }
}

// The closing lines of the email: who, how long the session ran, and how many
// searches were sent, refused, and timed out.
function sessionSummary(session) {
  const totals = session.totals;
  const seconds = Math.floor((Date.now() - totals.startedAt) / 1000);
  return (
    `Signed-in user: ${session.run.user}\n` +
    `Time active: ${Math.floor(seconds / 60)} min ${seconds % 60} s\n` +
    `Attempts: ${totals.checks}\n` +
    `Failures: ${totals.refused}\n` +
    `Exchange closed: ${totals.closed}\n` +
    `Timeouts: ${totals.timeouts}\n` +
    `Re-entries: ${totals.reentries}`
  );
}
