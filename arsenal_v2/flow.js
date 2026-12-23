// The story of the extension, top to bottom: one session, from your click on
// the toolbar icon until tickets are in the basket or a loud stop. Read this
// file alone to know what the extension does, in order.
//
// On the ticketing site the extension clicks nothing. Every step there is
// either one of the site's own requests, sent from the signed-in ticket page
// (the send...Request steps), or Chrome loading an address in the tab. In the
// waiting room it clicks four buttons, "Join waiting Room", "Yes, I'm here",
// "Yes, please" and, on the challenge timeout page, "Get a new place in the
// queue" (2026-12-16, 2026-12-18 and 2026-12-20, your decisions). Every other click is yours: the toolbar icon,
// the start file in the start window, Stop, and a captcha.
//
// The mechanics live elsewhere:
//   page_steps.js  the steps run inside the ticket page: requests and banner
//   tab.js         where the tab is, waiting on its pages, running page steps
//   background.js  the start window, rings, the win notice, email, the call, keep-awake, storage
// The words used here (session, run, check, pause, rest, failed check, return, ...) are
// defined in docs/TICKET_EXTENSION.md.

const PAUSE_MS = 13 * 1000;         // the pause: from a check's answer to the next check; never refused (2026-12-13)
const REST_MS = 60 * 1000;          // the rest: after a failed check, and before a new run's first check (2026-12-17)
const FAILURES_BEFORE_RELOAD = 3;   // failed checks in a run; the last one reloads the page, with no limit on reloads (2026-12-17)
const SEARCH_TIMEOUT_MS = 60 * 1000; // a search not answered by then is given up: a failed check (2026-12-17)
const CONFIG_WAIT_MS = 20 * 1000;   // a run waits this long for the page's own config answer (2026-12-19)
const RETURNS_ALLOWED = 3;          // times in a return the home page opens the ticket page; after that it is waited out
const STUCK_MS = 60 * 1000;         // the safety net: a return with no new page for this long asks for the ring (2026-12-17)
const RING_UNLESS_BACK_MS = 4 * 60 * 1000; // a return's ended ring plays only if the ticket page is not back by then (2026-12-18)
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
    console.log(`Arsenal extension: tab ${tabId} already runs a session; the click is ignored.`);
    return;
  }
  const page = await tabFrame(tabId);
  const host = page && hostOf(page.url);
  if (host !== TICKET_HOST && host !== WAITING_ROOM_HOST) {
    console.log(`Arsenal extension: tab ${tabId} is not on the ticketing site; the click is ignored.`);
    return;
  }
  // The game, ticket count, email, and phone come from the start file, picked
  // in a window of the extension, never in the site's page (R7) (2026-12-19,
  // your decision); its OK calls startFromFile.
  await openStartWindow(tabId);
}

// The start window's OK, with the start file's game, ticket count, email, and
// phone. On the game's ticket page the first run starts at once. In the
// waiting room the session begins with the return, waiting for your click,
// and starts its first run when the return brings the game's ticket page
// (2026-12-16). Throws, with the reason the window shows, when the session
// cannot start.
async function startFromFile(tabId, form) {
  const { eventId } = form;
  if (sessions.has(tabId)) {
    throw new Error("A session is already active in this tab.");
  }
  const page = await tabFrame(tabId);
  const host = page && hostOf(page.url);
  if (host === TICKET_HOST) {
    if (eventIdOf(page.url) !== eventId) {
      throw new Error(`The file is for game ${eventId}, but the tab is not on that game's ticket page. Open ${ticketPageUrl(eventId)} and start again.`);
    }
    // The game is kept for the whole session, so a return always goes back
    // to it. The session runs on after this answer has been sent.
    void runSessionToTheEnd(newSession(tabId, page, form));
    return;
  }
  if (host !== WAITING_ROOM_HOST) {
    throw new Error("The tab is no longer on the game's ticket page or in the waiting room.");
  }
  const session = newSession(tabId, page, form);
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
    //   { reload: true }  the run's third failed check: the extension is to
    //                     reload the ticket page (restOrReloadAfterFailure).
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
    // A check given up while still running may yet put seats in the basket
    // after the page is gone; the next run compares its basket count with
    // this run's (startRun).
    session.basketBeforeGivenUpCheck = session.run?.checkGivenUp ? session.run.basketBefore : null;
    session.run = null;                                // no run is active until the ticket page is back
    if (outcome.reload) {
      await reloadTicketPage(session);                 // third failed check of the run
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
  const started = await startRun(session, documentId, howBack);
  if (started) return started;                         // { won } or { reload }, before the first check

  for (;;) {
    throwIfRunOver(session);                           // Stop pressed, tab closed or moved
    const answer = await checkAndTakeTickets(session); // one check; tickets listed are taken in the same call

    if (answer.won) {
      return { won: true };
    }
    if (answer.toggleOff) {
      throw new LoudStop(`The page's "${EXCHANGE_TOGGLE_LABEL}" toggle was switched off during the run.`);
    }
    if (answer.failed) {
      if (await restOrReloadAfterFailure(session, answer)) return { reload: true };
      continue;
    }
    if (answer.filtered) {
      await tellYouTicketsWereSkipped(session, answer.filtered);
      await waitInRun(session, PAUSE_MS, answer.waitFrom);
      continue;
    }
    if (answer.lost) {
      await showOnBanner(session, "Someone else took the seats first. Searching again.");
      await waitInRun(session, PAUSE_MS, answer.waitFrom);
      continue;
    }
    if (answer.earlierCheckEnded) {
      await showOnBanner(session, "The check given up earlier has ended without tickets. Searching again.");
      await waitInRun(session, PAUSE_MS, answer.waitFrom);
      continue;
    }
    // No tickets listed.
    const noToggle = answer.toggle === "absent" ? " The page shows no exchange toggle." : "";
    await showOnBanner(session, `No tickets yet. Check ${session.totals.checks} answered in ${answer.answeredInMs} ms.${noToggle}`);
    await waitInRun(session, PAUSE_MS, answer.waitFrom); // the pause: 13 seconds from the answer
  }
}

// The start of every run: banner, exchange toggle, the rest after a
// return, and the basket count to compare with at the end. Returns null, or
// { reload } when its page steps timed out three times, or { won } when a
// check given up in the run before put the tickets in the basket after all.
async function startRun(session, documentId, howBack) {
  session.run = { documentId, failures: 0, checkGivenUp: false, basketBefore: null, user: null, game: null, blocks: null, bands: null };
  session.tab.runDocumentId = documentId;
  session.tab.leftRunPage = null;
  showOnToolbarIcon(session.tabId, TOOLBAR.searching); // "ON" on the toolbar icon while the run lasts
  if (howBack) {
    console.log(`Arsenal extension: starting a new run in tab ${session.tabId}. ${howBack}`);
  }

  const loaded = await stepOfRun(session, "loading the page steps", () => injectPageSteps(session));
  if (loaded.reload) return loaded;
  await showOnBanner(session, `Searching for ${session.ticketCount === 1 ? "1 ticket" : `${session.ticketCount} tickets together`}.`);
  if (!session.eventId) {
    throw new LoudStop("This is not a ticket page: its address holds no event number.");
  }
  const read = await stepOfRun(session, "readTicketPage", () => inPage(session, "readTicketPage"));
  if (read.reload) return read;
  const page = read.value;
  if (page.toggle === "off") {
    throw new LoudStop(
      `The page's "${EXCHANGE_TOGGLE_LABEL}" toggle is off, so ticket exchange seats would not be searched. ` +
        "Turn it on and start again.",
    );
  }
  Object.assign(session.run, { user: page.user, game: page.game, when: page.when });
  await rememberSession(session);
  // The names of the game's blocks and price bands, for the start file's skip
  // lines and the emails, from the page's own config answer. They are read
  // once, at the session's start, and kept for every later run: they do not
  // change during a session, and each read waits on the page (2026-12-19,
  // your decision, after a read an hour in ended a session). A page that
  // loaded before the extension has no copy of it: the run reloads the page
  // once to get one, and a second page without one ends the session.
  if (!session.config) {
    const config = await stepOfRun(session, "readEventConfig", () =>
      inPage(session, "readEventConfig", session.eventId, CONFIG_WAIT_MS),
    );
    if (config.reload) return config;
    if (config.value.missing) {
      if (session.reloadedForConfig) {
        throw new LoudStop(
          `The ticket page's config answer was not caught within ${CONFIG_WAIT_MS / 1000} seconds of a reload. ` +
            "Reload the extension and the ticket page, and start again.",
        );
      }
      session.reloadedForConfig = true;
      await showOnBanner(session, "Reloading the page once to read the game's blocks and prices.");
      return { reload: true, forConfig: true };
    }
    session.config = config.value;
  }
  session.run.blocks = session.config.blocks;
  session.run.bands = session.config.bands;
  if (!session.startTold) {
    await tellYouTheSearchStarted(session, session.config);
  }

  if (howBack) {
    // The ticket page sends its own search as it loads, and a return most
    // often follows failed checks, so a new run rests before it asks the
    // site anything (2026-12-17, your decision: every wait a minute).
    await showOnBanner(session, `${howBack} Searching after a ${REST_MS / 1000}-second rest.`);
    await waitInRun(session, REST_MS);
  }
  const counted = await stepOfRun(session, "sendBasketCountRequest", () => inPage(session, "sendBasketCountRequest"));
  if (counted.reload) return counted;
  session.run.basketBefore = counted.value;
  session.stopsRing = true;                            // from here on every stop rings

  const before = session.basketBeforeGivenUpCheck;
  session.basketBeforeGivenUpCheck = null;
  if (before != null && counted.value >= before + session.ticketCount) {
    console.log("Arsenal extension: the check given up in the run before put the tickets in the basket.");
    return { won: true };
  }
  return null;
}

// A page step at the start of a run. A step the page gave no answer to
// within STEP_LIMIT_MS is a failed check of the run, like any other (R8,
// 2026-12-17, your decision): it is asked again after the rest, and the third
// failure reloads the page. Returns { value } or { reload: true }.
async function stepOfRun(session, step, call) {
  for (;;) {
    try {
      return { value: await call() };
    } catch (error) {
      if (!(error instanceof StepTimedOut)) throw error;
      const answer = countTimeout(session, { step, message: error.message });
      await rememberSession(session);
      if (await restOrReloadAfterFailure(session, answer)) return { reload: true };
    }
  }
}

// Counts a page step given up at its limit as a failed check of the run, and
// returns it as one, with the rest counting from the give-up.
function countTimeout(session, { step, message }) {
  session.totals.timeouts += 1;
  session.run.failures += 1;
  const answer = { failed: "timedOut", detail: STEP_LIMIT_MS, step, message, waitFrom: performance.now() };
  console.warn(`Arsenal extension: ${whatFailed(answer, session.totals.checks)} ${message}`);
  return answer;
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
      blocks: session.run.blocks,
      bands: session.run.bands,
      skip: session.skip,
    });
  } catch (error) {
    // A check the page gave no answer to within STEP_LIMIT_MS is a failed
    // check. It may still be running in the page; the page holds the next
    // check back until it ends (page_steps.js, `run`).
    if (error instanceof StepTimedOut) {
      totals.checks += 1;
      session.run.checkGivenUp = true;
      const answer = countTimeout(session, { step: null, message: error.message });
      await rememberSession(session);
      return answer;
    }
    // A check that failed after the site answered its search still counts.
    if (error?.counted) {
      totals.checks += 1;
      if (error.counted === "accepted") totals.accepted += 1;
      await rememberSession(session);
    }
    throw error;
  }
  session.run.checkGivenUp = false;                    // any answer means no check is left running
  if (answer.toggleOff) return answer;

  // The moment the pause or the rest counts from, on this service worker's clock.
  answer.waitFrom = performance.now() - (answer.waitFromMsAgo ?? 0);
  if (answer.earlierCheckEnded) return answer;         // no search was sent
  totals.checks += 1;
  if (answer.failed) {
    totals[FAILED_CHECK_TOTAL[answer.failed]] += 1;
    session.run.failures += 1;
    console.warn(`Arsenal extension: ${whatFailed(answer, totals.checks)}`);
  } else {
    totals.accepted += 1;
  }
  await rememberSession(session);
  return answer;
}

// The session total each kind of failed check is counted in.
const FAILED_CHECK_TOTAL = {
  refused: "refused",
  closed: "closed",
  timedOut: "timeouts",
  unreachable: "errors",
  badAnswer: "errors",
};

// A failed check, every kind alike (R8, 2026-12-17, your decision): the
// first and second of the run rest a minute from the answer, or from the
// give-up, and search again; the third reloads the ticket page, and the run
// after the reload counts from zero. Reloads have no limit, so a failed check
// never ends the session. Returns true when the page is to be reloaded.
async function restOrReloadAfterFailure(session, answer) {
  const failures = session.run.failures;
  const which = `Failure ${failures} of ${FAILURES_BEFORE_RELOAD} in this run`;

  if (failures < FAILURES_BEFORE_RELOAD) {
    await showOnBanner(
      session,
      `${whatFailed(answer, session.totals.checks)} ${which}: resting ${REST_MS / 1000} seconds, then searching again.`,
    );
    await waitInRun(session, REST_MS, answer.waitFrom); // the rest: a minute from the answer
    return false;
  }
  session.totals.reloads += 1;
  await rememberSession(session);
  await showOnBanner(
    session,
    `${whatFailed(answer, session.totals.checks)} ${which}: reloading the page; ` +
      "a new run starts when the ticket page has loaded again.",
  );
  return true;
}

// What went wrong in a failed check, for the banner and the log.
function whatFailed({ failed, detail, step }, check) {
  switch (failed) {
    case "refused":
      return `The site refused check ${check} (status ${detail}).`;
    case "closed":
      return `Check ${check} found the ticket exchange closed for this game ("${detail}").`;
    case "timedOut":
      return step
        ? `The page step ${step} timed out: no answer within ${detail / 1000} seconds.`
        : `Check ${check} timed out: no answer within ${detail / 1000} seconds.`;
    case "unreachable":
    case "badAnswer":
      return `Check ${check} failed: ${detail}`;
    default:
      return `Check ${check} failed (${failed}).`;
  }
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
// without loading a new page, the worker logs the page and asks for the
// ended ring, so that you take over; the return keeps waiting.
//
// The ring a return asks for, at the waiting room or from the safety net,
// waits RING_UNLESS_BACK_MS and plays only if the return has not brought the
// ticket page back by then: a re-entry most often follows by itself, and the
// ring is for the return that does not (2026-12-18, your decision).
//
// It ends only when the game's ticket page has loaded: it returns that page
// and how the tab came back, and runSession starts a new run in it. Stop, the
// toolbar icon, and a closed tab end the session, thrown from inside the
// waits.
async function comeBackToTicketPage(session, outcome) {
  session.stopsRing = true;
  const stuck = { since: performance.now(), failed: null, told: false };
  const ring = { timer: null };                      // the ended ring asked for, until the ticket page is back
  try {
    return await followTabToTicketPage(session, outcome, stuck, ring);
  } finally {
    clearTimeout(ring.timer);                        // back, or the session ended: no ring
  }
}

async function followTabToTicketPage(session, outcome, stuck, ring) {
  let ticketPageOpenings = 0;
  let rangForClick = Boolean(outcome.startedInWaitingRoom); // you are at the screen when you start there
  for (;;) {
    const next = await nextLoadedPage(session, stuck.told ? undefined : timeLeft(stuck.since, STUCK_MS));
    if (!next) {                                     // nothing new loaded for STUCK_MS
      tellTabIsStuck(session, stuck);
      ringUnlessBack(session, ring, "the tab was stuck");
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
    forgetStuck(stuck);                              // a new page: the safety net counts again from here
    const place = placeOf(page.url, session.eventId);

    if (place === PLACE.botCheck || place === PLACE.queue) {
      if (!rangForClick) {
        ringUnlessBack(session, ring, "the tab reached the waiting room");
        rangForClick = true;                         // one sound for one return
      }
      await waitForPersonInWaitingRoom(session, page);
      forgetStuck(stuck);                            // the time in the waiting room does not count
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
}

// The safety net's log line, once for each page the tab is stuck on.
function tellTabIsStuck(session, stuck) {
  stuck.told = true;
  const where = stuck.failed
    ? `${pageAddress(stuck.failed.url)}, which could not load (${stuck.failed.error})`
    : pageAddress(session.tab.page.url);
  console.warn(
    `Arsenal extension: tab ${session.tabId} has stayed on ${where} for ${STUCK_MS / 1000} seconds ` +
      "without reaching the game's ticket page. Open the game's ticket page in this tab, and the search " +
      "starts by itself when it loads; to end the session instead, click the extension's icon.",
  );
}

// Asks for the ended ring: it plays RING_UNLESS_BACK_MS from now unless the
// return brings the ticket page back first. A ring already waiting covers
// this one.
function ringUnlessBack(session, ring, why) {
  if (ring.timer !== null) {
    return;
  }
  console.log(
    `Arsenal extension: tab ${session.tabId}: ${why}; the ended ring plays in ${RING_UNLESS_BACK_MS / 60000} minutes ` +
      "unless the ticket page is back by then.",
  );
  ring.timer = setTimeout(() => {
    ring.timer = null;
    console.warn(
      `Arsenal extension: tab ${session.tabId} has not come back to the ticket page ` +
        `${RING_UNLESS_BACK_MS / 60000} minutes after ${why}; playing the ended ring.`,
    );
    playRing("ended");
  }, RING_UNLESS_BACK_MS);
}

function forgetStuck(stuck) {
  Object.assign(stuck, { since: performance.now(), failed: null, told: false });
}

// What remains of a timed wait of `ms` that began at `since`, on the service
// worker's monotonic clock.
function timeLeft(since, ms) {
  return Math.max(0, ms - (performance.now() - since));
}

// The tab is in the site's waiting room, on the bot check (the page with the
// "Join waiting Room" button) or in the queue. Since 2026-12-16 (your
// decision, which changed R7 of docs/TICKET_EXTENSION.md) the extension
// answers Queue-it's checks that a person is present: on each page of the
// waiting room the tab loads, the clicker clicks "Join waiting Room",
// "Yes, I'm here", since 2026-12-18 "Yes, please", and since 2026-12-20
// "Get a new place in the queue" on the challenge timeout page whenever the
// page shows them, and the worker logs each
// click. A captcha, or a button the clicker does not know, is still yours.
// The extension also shows CLICK on its toolbar icon and the display-only
// monitor at the top of each page of the waiting room; the return asks for
// the ended ring.
//
// Queue-it shows the button on more than one address, so every page of the
// waiting room, the queue included, is treated as one place here: the wait
// lasts until the tab leaves hd-queue.eticketing.co.uk.
async function waitForPersonInWaitingRoom(session, page) {
  console.warn(`Arsenal extension: tab ${session.tabId} is in the waiting room; the clicker answers its checks.`);
  showOnToolbarIcon(session.tabId, TOOLBAR.waitingRoom);
  // The clicks, then the queue, move the tab on; the clicker and the
  // monitor start on each page of the waiting room the tab loads meanwhile.
  await waitUntilTabLeavesWaitingRoom(session, page, async (roomPage) => {
    await startWaitingRoomClicker(session, roomPage);
    await showWaitingRoomMonitor(session, roomPage);
  });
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

// Reloads the ticket page, at the third failed check of a run.
async function reloadTicketPage(session) {
  try {
    await chrome.tabs.reload(session.tabId);
  } catch (error) {
    throw new LoudStop(`The ticket page could not be reloaded: ${error?.message ?? error}`);
  }
}

// How the tab came back, for the banner. A return through the waiting room is
// a re-entry, which starts every count from zero but the re-entries and the
// session's start time (2026-12-17, your decision).
function howTabCameBack(session, outcome) {
  const totals = session.totals;
  let howBack;
  if (outcome.startedInWaitingRoom) {
    howBack = "Started from the waiting room.";       // the session's first entry, not a re-entry
  } else if (session.tab.passedWaitingRoom) {
    Object.assign(totals, newTotals(totals.startedAt), { reentries: totals.reentries + 1 });
    howBack = `Back from the site's waiting room: re-entry ${totals.reentries}.`;
  } else if (outcome.forConfig) {
    howBack = "The page was reloaded to read the game's blocks and prices.";
  } else if (outcome.reload) {
    howBack = `The page was reloaded after ${FAILURES_BEFORE_RELOAD} failed checks.`;
  } else {
    howBack = "The ticket page was loaded again during the run.";
  }
  session.tab.passedWaitingRoom = false;
  return howBack;
}

// ========================================================= the start email

// The one email at the start of a session, at its first run once the page
// and the event's config are read (2026-12-19, your decisions): the game, the
// blocks by level with the ones skipped and taken, the price list, and the
// signed-in user. Its subject is "Looking arsenal tickets for" and the user.
// It goes to the start file's start_email address; with none, no start
// email is sent. The other emails go to its basket_email.
// It uses only what is known at load time: the config names every block with
// its level and every price band with its price, but never which band covers
// which block, so the two lists stand apart. A game not on sale to the
// account comes with no price list, and the email says no prices yet in its
// place (2026-12-20, your decision). A failure shows on the banner
// and is tried again at the next run; it never stops the search.
async function tellYouTheSearchStarted(session, { blocks, prices, fee }) {
  if (!session.startEmail) {
    session.startTold = true;
    return;
  }
  const run = session.run;
  const skipped = (name) => session.skip.some((entry) => name.toLowerCase().includes(entry.toLowerCase()));
  const mark = (name) => (skipped(name) ? "skipped" : "taken");
  const tickets = session.ticketCount === 1 ? "1 ticket" : `${session.ticketCount} tickets together`;
  const { levels, named } = blocksByLevel(Object.values(blocks));
  const namedOf = (which) => named.filter((name) => mark(name) === which);
  const body =
    `Looking for Arsenal tickets.\n\n` +
    `Game: ${run.game}${run.when ? `, ${run.when}` : ""} (event ${session.eventId}).\n` +
    `Searching for ${tickets}` +
    (session.skip.length ? `, skipping every block and price band whose name contains: ${session.skip.join(", ")}.\n\n` : ", skipping nothing.\n\n") +
    `Blocks:\n` +
    levels.map(({ level, numbers }) => `- ${level}, blocks ${ranges(numbers)}: ${mark(level)}`).join("\n") +
    (namedOf("skipped").length ? `\n- Other areas skipped: ${namedOf("skipped").join(", ")}` : "") +
    (namedOf("taken").length ? `\n- Other areas taken: ${namedOf("taken").join(", ")}` : "") +
    (prices.length
      ? `\n\nPrice bands, adult face value${fee ? `, plus a ${fee} booking fee per ticket` : ""}. ` +
        `The site does not say which blocks each band covers:\n` +
        prices.map(({ band, price }) => `- ${band}: ${price}${skipped(band) ? " (skipped)" : ""}`).join("\n")
      : `\n\nPrice bands: no prices yet. The site sends them only once the game is on sale to this account.`) +
    `\n\nThe user is: ${run.user}.`;
  const mail = await sendEmail(session.startEmail, `Looking arsenal tickets for ${run.user}`, body);
  if (!mail.ok) {
    console.error(`Arsenal extension: the start email could not be sent: ${mail.error}`);
    await showOnBanner(session, `The start email could not be sent: ${mail.error}`);
    return;
  }
  session.startTold = true;
}

// The config's block names grouped by level: a name such as "42 Club Level"
// is block 42 of the level "Club Level"; any other name, such as "Diamond
// Club", is an area of its own. Levels come in the order of their lowest
// block.
function blocksByLevel(names) {
  const levels = new Map();
  const named = new Set();
  for (const name of names) {
    const match = name.match(/^(\d+)\s+(.+)$/);
    if (!match) {
      named.add(name);
      continue;
    }
    const level = match[2].trim();
    if (!levels.has(level)) levels.set(level, new Set());
    levels.get(level).add(Number(match[1]));
  }
  const sorted = [...levels].map(([level, numbers]) => ({ level, numbers: [...numbers].sort((a, b) => a - b) }));
  sorted.sort((a, b) => a.numbers[0] - b.numbers[0]);
  return { levels: sorted, named: [...named].sort() };
}

// Block numbers as ranges: [1, 2, 3, 5] as "1 to 3, 5".
function ranges(numbers) {
  const parts = [];
  for (let i = 0; i < numbers.length; i += 1) {
    let j = i;
    while (j + 1 < numbers.length && numbers[j + 1] === numbers[j] + 1) j += 1;
    parts.push(j > i ? `${numbers[i]} to ${numbers[j]}` : `${numbers[i]}`);
    i = j;
  }
  return parts.join(", ");
}

// ======================================================= skipped tickets

// A check listed tickets only in blocks or price bands the start file skips: nothing
// was locked. The banner says so at every such check, and the email "Not
// adding ticket to basket" goes once for each block and band in the session,
// with no call and no ring (2026-12-19, your decision). A block and band is
// counted as told only once its email has gone, so an email that failed is
// tried again at the next check that lists it.
async function tellYouTicketsWereSkipped(session, skipped) {
  const where = (listing) => [listing.block, listing.band, listing.price].filter(Boolean).join(", ");
  const listed = [...new Set(skipped.map(where))];
  await showOnBanner(session, `Tickets listed only in skipped blocks: ${listed.join("; ")}. Searching again.`);
  const fresh = listed.filter((listing) => !session.skippedTold.has(listing));
  if (fresh.length === 0) {
    return;
  }
  const tickets = session.ticketCount === 1 ? "1 ticket" : `${session.ticketCount} tickets together`;
  const mail = await sendEmail(
    session.email,
    `Not adding ticket to basket: ${session.run.user}`,
    `Not adding ticket to basket. The site listed ${tickets} for ${session.run.game}, ` +
      `but only in blocks or price bands the start file skips (skip: ${session.skip.join(", ")}):\n\n` +
      fresh.map((listing) => `- ${listing}`).join("\n") +
      "\n\nNothing was locked or put in the basket. The search goes on.",
  );
  if (!mail.ok) {
    console.error(`Arsenal extension: the skipped-tickets email could not be sent: ${mail.error}`);
    await showOnBanner(session, `Tickets listed only in skipped blocks. The email about them could not be sent: ${mail.error}`);
    return;
  }
  fresh.forEach((listing) => session.skippedTold.add(listing));
}

// ============================================================ the endings

// Tickets are in the basket. The session ends here, before anything else, so
// that a slow email or a closed tab cannot turn the win into a lost session.
// Then: green banner, win ring, desktop notice, the one email of the session
// and, when you gave a number, the one call, and the basket page. The email
// and the call say the same message, with the seats read from the basket page.
async function tellYouTicketsAreInBasket(session) {
  await forgetSession(session);                       // no "session lost" from here on
  console.log(`Arsenal extension: the session in tab ${session.tabId} ended: tickets in the basket`);
  const minutes = await inPage(session, "sendBasketTimerRequest").catch(() => null);
  const held = minutes === null ? "" : ` They are held for ${minutes} minutes.`;
  const tickets = session.ticketCount === 1 ? "1 ticket is" : `${session.ticketCount} tickets are`;
  const summary = `${tickets} in the basket.${held}`;
  const readAt = Date.now();
  const basket = await inPage(session, "readBasketSeats", session.eventId).catch((error) => ({
    error: error?.message ?? String(error),
  }));
  console.log(`Arsenal extension: the basket page was read in ${Date.now() - readAt} ms.`);
  const message = winMessage(session, minutes, basket);

  await showWinOnBanner(session, summary);
  const ring = playRing("win");                       // not waited for: the notice, email and call go at once
  notify("Arsenal tickets in the basket", summary);
  const [mail, call] = await Promise.all([
    sendEmail(
      session.email,
      `Arsenal tickets in basket: ${session.run.user}`,
      `${message}\n\nCheck out now: ${BASKET_PAGE}`,
    ),
    session.phone ? placeCall(session.phone, message) : { ok: true },
  ]);
  let shown = summary;
  if (!mail.ok) {
    shown = `${shown} The email could not be sent: ${mail.error}`;
  }
  if (!call.ok) {
    shown = `${shown} The call could not be placed: ${call.error}`;
  }
  if (shown !== summary) {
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

// Every other end of a session. A Stop you pressed and the toolbar icon both
// turn the banner red where you can see it; closing the tab ends it silently,
// and anything else is a loud stop: red banner with the reason and the ended
// ring (G3, R4).
async function endWithoutTickets(session, error) {
  if (error instanceof SessionStopped) {
    console.log(`Arsenal extension: the session in tab ${session.tabId} ended: ${error.how}`);
    if (error.how === ENDED_BY.stopButton || error.how === ENDED_BY.toolbarIcon) {
      await tellYouYouStopped(session);
    }
    return;
  }

  const reason = error instanceof LoudStop ? error.message : `The extension failed: ${error?.stack ?? error}`;
  console.error("Arsenal extension: the run stopped.", reason);
  // A first run that stopped before its first check shows the reason in the
  // banner only, without the ring.
  if (!session.stopsRing) {
    await showStopOnPage(session.tabId, reason, session.totals);
    return;
  }
  const ring = await playRing("ended");
  await showStopOnPage(session.tabId, reason, session.totals, ring.ok ? "" : `The ended ring could not be played: ${ring.error}`);
}

// The red "stopped" banner after you ask the run to end. A live run still
// holds its page, so the banner goes there, the very page whose searching
// banner you were watching, through the same channel every other banner uses.
// A toolbar stop between runs holds no page, so it falls back to the tab's
// top frame; so does a run page that can no longer be reached.
async function tellYouYouStopped(session) {
  if (session.run) {
    try {
      await showOnBanner(session, "The run stopped. You stopped the run.", "stopped");
      return;
    } catch (error) {
      console.warn(
        `Arsenal extension: the stop banner could not be shown on the run page: ${error?.message ?? error}`,
      );
    }
  }
  await showStopOnPage(session.tabId, "You stopped the run.", session.totals);
}

// ================================================================== small parts

// A session holds the start file's game, ticket count, email, phone, and skip
// lines, and the monitor's totals.
// `phone` is null when you gave no number to call.
function newSession(tabId, page, { eventId, ticketCount, email, startEmail, phone, skip }) {
  return {
    tabId,
    ticketCount,
    email,
    // The address the start email goes to, or null for no start email.
    startEmail,
    phone,
    eventId,
    // The start of each price band name never taken, as "Club Level".
    skip,
    // The blocks and bands already told about in a "Not adding ticket to
    // basket" email, as "42 Club Level, Half Way Line Seats, £382.00".
    skippedTold: new Set(),
    // True once the start email has gone.
    startTold: false,
    // True once a run reloaded the page for a missing config copy.
    reloadedForConfig: false,
    // The event's config as the session's first run read it: the blocks,
    // bands, prices and fee, kept for every later run. Null until then.
    config: null,
    totals: newTotals(Date.now()),
    // The active run: its page, its failed checks, the basket count at its
    // start, and the signed-in user and game for the email. Null between runs.
    run: null,
    // Whether a stop rings: false until the first run has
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

// The monitor's totals: the session's start time and re-entries, and every
// other count since the last entry. `errors` counts the failed checks that
// were neither refused, closed nor timed out.
function newTotals(startedAt) {
  return { startedAt, checks: 0, accepted: 0, refused: 0, closed: 0, timeouts: 0, errors: 0, reloads: 0, reentries: 0 };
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

// A banner the page gave no answer to in time is logged and the run goes on:
// the banner is display only, so its timeout is no failed check.
async function showOnBanner(session, message, state = "searching", note = "") {
  try {
    await inPage(session, "showBanner", { message, state, totals: session.totals, note });
  } catch (error) {
    if (!(error instanceof StepTimedOut)) throw error;
    console.warn(`Arsenal extension: the banner was not updated: ${error.message} It was to say: ${message}`);
  }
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

// What the email and the call say when tickets are in the basket: how long
// the basket holds them, the signed-in user, the tickets and the game, and
// each seat's block, row, seat, price class and price, then the total. A
// value that could not be read is said to be missing, never left out.
function winMessage(session, minutes, basket) {
  const held = minutes === null ? "The basket timer could not be read." : `They are held for ${minutes} minutes.`;
  const seats = basket.error
    ? `The seats could not be read: ${basket.error}`
    : basket.seats
        .map((seat) => `Block ${seat.block}, row ${seat.row}, seat ${seat.seat}, ${seat.priceClass}, ${seat.price}.`)
        .join(" ") + (basket.total ? ` Total ${basket.total}.` : "");
  return (
    `Arsenal tickets in basket. ${held} The user is: ${session.run.user}. ` +
    `We got: ${session.ticketCount} ${session.ticketCount === 1 ? "ticket" : "tickets"}, for ${session.run.game}. ` +
    seats
  );
}
