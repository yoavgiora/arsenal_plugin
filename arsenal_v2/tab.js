// Following the tab. The mechanics flow.js stands on: which page the tab is
// on, waiting for the tab to load a page, the waits of a run, and running a
// page step (page_steps.js) in the run's page. The story is in flow.js.

const TICKET_HOST = "www.eticketing.co.uk";
const SITE_ROOT = "/arsenal";
// The site's waiting room, run by Queue-it. The extension runs only two
// scripts there, through the gate injectIntoWaitingRoom below: the
// display-only monitor, and the clicker that answers the bot check and the
// presence check.
const WAITING_ROOM_HOST = "hd-queue.eticketing.co.uk";
// The site's sign-in service, which completes the sign-in callback by itself.
const SIGN_IN_HOST = "web-identity.tmtickets.co.uk";

// The pages a tab can show during a session, as the extension tells them
// apart by their address.
const PLACE = {
  ticketPage: "the game's ticket page",
  homePage: "the site's home page",
  // The waiting room, hd-queue.eticketing.co.uk, in two parts. The return
  // treats them as one place, because Queue-it does not keep to the split: on
  // 2026-12-16 the button also showed on a second address, read as the queue.
  botCheck: "the waiting room's bot check",   // before your click: /softblock, the "Join waiting Room" button
  queue: "the waiting room",                 // after your click: any other address there, the queue itself
  signInCallback: "the sign-in callback",
  signOut: "the site's sign-out step",
  loginPage: "the sign-in page",
  unknown: "a page the extension does not know",
};

// The running sessions, by tab number. A tab has at most one.
const sessions = new Map();

// ------------------------------------------------- how a session ends early

// The session ends without tickets, loudly: red banner and ended ring.
class LoudStop extends Error {}

// A loud stop because the extension could not reach the ticket page at all.
class PageUnreachable extends LoudStop {}

// The session ends because you asked, or the tab is gone. `how` is one of
// ENDED_BY.
class SessionStopped extends Error {
  constructor(how) {
    super(how);
    this.how = how;
  }
}
const ENDED_BY = {
  stopButton: "you pressed Stop",
  toolbarIcon: "you clicked the icon while the session waited",
  tabClosed: "the tab was closed",
};

// The tab left the run's page: a bump. flow.js turns it into the return.
class TabLeftRunPage extends Error {}

// A page step of a run gave no answer within STEP_LIMIT_MS, or the page gave
// none at all within STEP_BACKSTOP_MS: a timeout. flow.js counts it as a
// failed check of the run, like any other (R8, 2026-12-17).
class StepTimedOut extends Error {}

// ------------------------------------------------------ the tab's pages

// What the extension knows of a session's tab, kept up to date by Chrome's
// webNavigation events below.
function newTabRecord(url, documentId) {
  return {
    // The page the tab last committed to.
    page: { url, documentId },
    // The pages the tab finished loading and flow.js has not looked at yet.
    loads: [],
    // The page the latest run lives in; its own load is never news.
    runDocumentId: documentId,
    // The address the tab moved to while a run was active, or null.
    leftRunPage: null,
    // Whether the tab passed through the waiting room since the last run.
    passedWaitingRoom: false,
    // A page the tab could not load, which ends the session.
    failedLoad: null,
    // Waits that ask again at every event of the tab.
    waiters: new Set(),
  };
}

// Every page the tab commits to ends the run that lived in the page before.
chrome.webNavigation.onCommitted.addListener((details) => {
  const session = isTabPage(details) && sessions.get(details.tabId);
  if (!session) {
    return;
  }
  const tab = session.tab;
  tab.page = { url: details.url, documentId: details.documentId };
  const place = placeOf(details.url, session.eventId);
  if (place === PLACE.botCheck || place === PLACE.queue) {
    tab.passedWaitingRoom = true;
  }
  // Chrome does not say that a tab's badge outlives a new page, so it is set
  // again on every page the tab commits to.
  reapplyToolbarIcon(details.tabId);
  if (session.run && details.documentId !== session.run.documentId && !tab.leftRunPage) {
    if (!session.forgotten) {
      console.warn(`Arsenal extension: tab ${details.tabId} left the run's page for ${pageAddress(details.url)}`);
    }
    tab.leftRunPage = details.url;
  }
  wake(session);
});

// The tab finished loading a page.
chrome.webNavigation.onCompleted.addListener((details) => {
  const session = isTabPage(details) && sessions.get(details.tabId);
  if (!session || details.documentId === session.tab.runDocumentId) {
    return;
  }
  session.tab.loads.push({ url: details.url, documentId: details.documentId });
  wake(session);
});

// A page that could not be loaded ends the session. A navigation that
// another one replaced ends with ERR_ABORTED and is not a failure.
chrome.webNavigation.onErrorOccurred.addListener((details) => {
  const session = isTabPage(details) && sessions.get(details.tabId);
  if (!session || details.error === "net::ERR_ABORTED") {
    return;
  }
  session.tab.failedLoad = { url: details.url, error: details.error };
  wake(session);
});

// Closing the tab ends its session, silently.
chrome.tabs.onRemoved.addListener((tabId) => {
  const session = sessions.get(tabId);
  if (session) {
    session.closed = true;
    wake(session);
  }
});

// The tab's own page, not a frame inside it and not a page Chrome loads ahead
// of time.
function isTabPage(details) {
  return details.frameId === 0 && details.documentLifecycle !== "prerender";
}

function wake(session) {
  for (const waiter of [...session.tab.waiters]) {
    waiter();
  }
}

// ------------------------------------------------------------------ waits

// Resolves with the first truthy answer of `ready`, asking again at every event
// of the tab and at Stop; resolves with null after `ms` when given. When
// `ready` throws, the wait ends with that error.
function waitUntil(session, ready, ms) {
  return new Promise((resolve, reject) => {
    let timer = null;
    const finish = () => {
      session.tab.waiters.delete(check);
      clearTimeout(timer);
    };
    const check = () => {
      let answer;
      try {
        answer = ready();
      } catch (error) {
        finish();
        reject(error);
        return;
      }
      if (answer) {
        finish();
        resolve(answer);
      }
    };
    if (ms !== undefined) {
      timer = setTimeout(() => {
        finish();
        resolve(null);
      }, ms);
    }
    session.tab.waiters.add(check);
    check();
  });
}

// What ends a step of a run or of the return early: the tab is closed, or a
// page could not load.
function throwIfTabGone(session) {
  if (session.closed) {
    throw new SessionStopped(ENDED_BY.tabClosed);
  }
  const failed = session.tab.failedLoad;
  if (failed) {
    throw new LoudStop(
      `The tab could not load ${pageAddress(failed.url)} (${failed.error}). ` +
        "Take over by hand, open the game's ticket page, and start again.",
    );
  }
}

// Ends the session's current step when you pressed Stop or clicked the icon.
function throwIfStopped(session) {
  if (session.stopRequested) {
    throw new SessionStopped(session.stopRequested);
  }
}

// Ends the session's current step when the tab is closed, a page could not
// load, or you asked the session to end.
function throwIfSessionOver(session) {
  throwIfTabGone(session);
  throwIfStopped(session);
}

// The same, and ends the run when the tab has left the run's page.
function throwIfRunOver(session) {
  throwIfSessionOver(session);
  throwIfLeftRunPage(session);
}

function throwIfLeftRunPage(session) {
  if (session.tab.leftRunPage) {
    throw new TabLeftRunPage(session.tab.leftRunPage);
  }
}

// A timed wait of a run: the pause or a rest. `since` is the moment, on the
// service worker's monotonic clock, the wait counts from: when given, the
// banner update is inside the wait, not added to it, as in the page flow. It
// ends early when the session or the run is over.
async function waitInRun(session, ms, since = performance.now()) {
  await waitUntil(
    session,
    () => {
      throwIfRunOver(session);
      return false;
    },
    Math.max(0, ms - (performance.now() - since)),
  );
}

// What ends the return early: the tab is closed, or you asked the session to
// end. A page that could not load does not end it: the return waits it out
// like any other page on the way (2026-12-16, your decision).
function throwIfReturnOver(session) {
  if (session.closed) {
    throw new SessionStopped(ENDED_BY.tabClosed);
  }
  throwIfStopped(session);
}

// The return's wait for the next page. Resolves with the page when the tab
// has finished loading its current page, with { failed: { url, error } } when
// a page could not load (taken off the tab's record, so it ends nothing), or
// with null after `ms` when given. A load of a page the tab has already left
// is passed over.
function nextLoadedPage(session, ms) {
  return waitUntil(
    session,
    () => {
      throwIfReturnOver(session);
      const tab = session.tab;
      if (tab.failedLoad) {
        const failed = tab.failedLoad;
        tab.failedLoad = null;
        return { failed };
      }
      while (tab.loads.length > 0) {
        const load = tab.loads.shift();
        if (load.documentId === tab.page.documentId) {
          return load;
        }
      }
      return null;
    },
    ms,
  );
}

// Waits until the tab commits to a page outside the waiting room, any page
// of hd-queue.eticketing.co.uk, or a page could not load, and calls `onPage`
// for `page` and for each page of the waiting room the tab finishes loading
// on the way. The load of the page outside, or the failed load, is left for
// nextLoadedPage.
async function waitUntilTabLeavesWaitingRoom(session, page, onPage) {
  for (let roomPage = page; roomPage; ) {
    await onPage(roomPage);
    roomPage = await waitUntil(session, () => {
      throwIfReturnOver(session);
      const tab = session.tab;
      if (hostOf(tab.page.url) !== WAITING_ROOM_HOST || tab.failedLoad) {
        return { left: true };
      }
      while (tab.loads.length > 0) {
        const load = tab.loads.shift();
        if (load.documentId === tab.page.documentId) {
          return load;                                 // a new page of the waiting room has loaded
        }
      }
      return null;
    });
    if (roomPage.left) return;
  }
}

// ------------------------------------------- the one gate for injections

// The longest one step may take in the page: a minute, as every timeout
// (2026-12-17, your decision). The page answers a step still going after
// this as a timeout, so the service worker's call into the page always ends:
// Chrome stops a service worker whose call to an extension API runs over 5
// minutes. The service worker itself gives up 10 seconds later, for a page
// that cannot answer at all, so that the page's own answer always comes first.
const STEP_LIMIT_MS = 60 * 1000;
const STEP_BACKSTOP_MS = STEP_LIMIT_MS + 10 * 1000;

// The step of one check. Stop does not cut it short, as in the page flow: a
// check that has locked seats runs on to the basket, so that no lock is left
// held. The flow honours Stop as soon as the check has answered.
const CHECK_STEP = "sendSearchLockAndBasketRequests";

// Every script the extension runs in a page of the ticketing site goes
// through here: the page steps, the banner, the red banner of a stop, and the
// prompts. It runs only in one document, named by its id, and only when that
// document is a page of www.eticketing.co.uk. It never runs on the waiting
// room (hd-queue.eticketing.co.uk), which has its own gate below for the
// monitor alone, or on any other site. `page` is the document's address and
// id as Chrome last reported them for the tab's top page.
async function injectIntoTicketSite(tabId, page, injection) {
  if (!page?.documentId || hostOf(page.url) !== TICKET_HOST) {
    throw new Error(`the tab is not on the ticketing site (${pageAddress(page?.url)}); nothing was run there`);
  }
  return chrome.scripting.executeScript({ ...injection, target: { tabId, documentIds: [page.documentId] } });
}

// The run's page, when the tab still shows it.
function runPage(session) {
  if (session.tab.page.documentId !== session.run.documentId && !session.tab.leftRunPage) {
    session.tab.leftRunPage = session.tab.page.url;
  }
  throwIfLeftRunPage(session);
  return { url: session.tab.page.url, documentId: session.run.documentId };
}

// ------------------------------------------------- page steps in the tab

// Loads page_steps.js into the run's page.
async function injectPageSteps(session) {
  try {
    await raceAgainstTab(
      session,
      injectIntoTicketSite(session.tabId, runPage(session), { files: ["page_steps.js"] }),
      "loading the page steps",
      true,
    );
  } catch (error) {
    await failedToReachPage(session, error);
  }
}

// Runs one step of page_steps.js in the run's page and returns its answer.
// Only the run's page is ever targeted, so nothing runs in a page the tab
// moved to, the waiting room above all. The step is raced against the tab
// leaving the page, the tab closing, a page failing to load, and Stop, so the
// flow moves on at once even when Chrome keeps the old page frozen and the
// call never ends.
async function inPage(session, step, ...args) {
  let results;
  try {
    const call = injectIntoTicketSite(session.tabId, runPage(session), {
      func: (name, stepArgs, limitMs) =>
        window.arsenalPageSteps
          ? window.arsenalPageSteps.run(name, stepArgs, limitMs)
          : { ok: false, error: "The page steps are not loaded in this page." },
      args: [step, args, STEP_LIMIT_MS],
    });
    results = await raceAgainstTab(session, call, step, step !== CHECK_STEP);
  } catch (error) {
    await failedToReachPage(session, error);
  }
  const answer = results?.[0]?.result;
  if (answer?.ok) {
    return answer.value;
  }
  // An answer that came back as a failure because the page was going away is
  // a bump, not a stop.
  await throwIfTabMoved(session);
  if (answer?.timedOut) {
    throw new StepTimedOut(answer.error);
  }
  const stop = new LoudStop(answer?.error ?? `The page step ${step} gave no answer.`);
  stop.counted = answer?.counted ?? null;
  throw stop;
}

// Settles with `call`, unless first the tab is closed, leaves the run's page,
// or fails to load a page, you press Stop (when `honourStop`), or the backstop
// passes, which is a timeout like the page's own.
function raceAgainstTab(session, call, step, honourStop) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (settle, value) => {
      if (settled) return;
      settled = true;
      session.tab.waiters.delete(check);
      clearTimeout(backstop);
      settle(value);
    };
    const check = () => {
      try {
        throwIfTabGone(session);
        throwIfLeftRunPage(session);
        if (honourStop) throwIfStopped(session);
      } catch (error) {
        finish(reject, error);
      }
    };
    const backstop = setTimeout(
      () =>
        finish(
          reject,
          new StepTimedOut(`The ticket page gave no answer to the step ${step} within ${STEP_BACKSTOP_MS / 1000} seconds.`),
        ),
      STEP_BACKSTOP_MS,
    );
    session.tab.waiters.add(check);
    check();
    call.then(
      (value) => finish(resolve, value),
      (error) => finish(reject, error),
    );
  });
}

// The page could not be reached: the tab is closed, the tab moved to another
// page, you stopped the session, the page gave no answer in time (a failed
// check), or something else failed, which ends the session.
async function failedToReachPage(session, error) {
  if (
    error instanceof SessionStopped ||
    error instanceof TabLeftRunPage ||
    error instanceof LoudStop ||
    error instanceof StepTimedOut
  ) {
    throw error;
  }
  await throwIfTabMoved(session);
  throw new PageUnreachable(`The extension could not reach the ticket page: ${error?.message ?? error}`);
}

// Throws when the tab is closed or no longer shows the run's page, asking
// Chrome in case its event has not arrived yet.
async function throwIfTabMoved(session) {
  if (session.closed || !(await chrome.tabs.get(session.tabId).catch(() => null))) {
    throw new SessionStopped(ENDED_BY.tabClosed);
  }
  const frame = await tabFrame(session.tabId);
  if (frame && frame.documentId !== session.run.documentId && !session.tab.leftRunPage) {
    session.tab.leftRunPage = frame.url;
  }
  throwIfRunOver(session);
}

// The tab's top page as Chrome reports it: its address and document, or null.
async function tabFrame(tabId) {
  return chrome.webNavigation.getFrame({ tabId, frameId: 0 }).catch(() => null);
}

// The two scripts allowed in the waiting room.
const WAITING_ROOM_SCRIPTS = new Set([waitingRoomMonitor, waitingRoomClicker]);

// The waiting room's gate: the only way a script reaches a page of
// hd-queue.eticketing.co.uk. It runs one of WAITING_ROOM_SCRIPTS, the
// display-only monitor (waiting_room_monitor.js) or the clicker
// (waiting_room_clicker.js), in one document named by its id, and refuses
// every other script.
async function injectIntoWaitingRoom(tabId, page, injection) {
  if (!page?.documentId || hostOf(page.url) !== WAITING_ROOM_HOST) {
    throw new Error(`the tab is not in the waiting room (${pageAddress(page?.url)}); nothing was run there`);
  }
  if (!WAITING_ROOM_SCRIPTS.has(injection.func)) {
    throw new Error("only the monitor and the clicker run in the waiting room; nothing was run there");
  }
  return chrome.scripting.executeScript({ ...injection, target: { tabId, documentIds: [page.documentId] } });
}

// Shows the monitor in a page of the waiting room. The monitor is display
// only, so a page it cannot reach, such as one the tab has already left, is
// logged and the wait goes on.
async function showWaitingRoomMonitor(session, page) {
  try {
    await withTimeLimit(
      injectIntoWaitingRoom(session.tabId, page, { func: waitingRoomMonitor, args: [session.totals] }),
    );
  } catch (error) {
    console.warn(`Arsenal extension: the waiting room monitor could not be shown on ${pageAddress(page.url)}`, error?.message ?? error);
  }
}

// Starts the clicker in a page of the waiting room. It clicks "Join waiting
// Room", "Yes, I'm here", "Yes, please" and, on the challenge timeout page,
// "Get a new place in the queue" whenever the page shows them, and reports each
// click to the service worker. A page it cannot reach is logged and the wait
// goes on.
async function startWaitingRoomClicker(session, page) {
  try {
    const [injection] = await withTimeLimit(injectIntoWaitingRoom(session.tabId, page, { func: waitingRoomClicker }));
    if (injection?.result?.started) {
      console.log(`Arsenal extension: tab ${session.tabId} waiting-room clicker watching ${pageAddress(page.url)}.`);
    }
  } catch (error) {
    console.warn(
      `Arsenal extension: tab ${session.tabId} waiting-room clicker could not start on ${pageAddress(page.url)}: ` +
        (error?.message ?? error),
    );
  }
}

// Shows a stop reason in the tab as the red banner, in whatever page of the
// ticketing site the tab shows, so that every reason is read on the page.
// Any other page, the waiting room above all, keeps only the console line.
async function showStopOnPage(tabId, reason, totals, note) {
  const frame = await tabFrame(tabId);
  if (!frame || hostOf(frame.url) !== TICKET_HOST) {
    console.warn(`Arsenal extension: the tab is not on the ticketing site; the reason is not shown: ${reason}`);
    return;
  }
  try {
    await withTimeLimit(injectIntoTicketSite(tabId, frame, { files: ["page_steps.js"] }));
    await withTimeLimit(
      injectIntoTicketSite(tabId, frame, {
        func: (args, limitMs) => window.arsenalPageSteps.run("showBanner", [args], limitMs),
        args: [{ message: `The run stopped. ${reason}`, state: "stopped", totals, note }, STEP_LIMIT_MS],
      }),
    );
  } catch (error) {
    console.error("Arsenal extension: the reason could not be shown on the page", error);
  }
}

// A call into a page outside a session, given up after the backstop, which
// stays 10 seconds after the page's own limit; the caller logs the give-up.
function withTimeLimit(call) {
  let timer;
  const limit = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${STEP_BACKSTOP_MS / 1000} seconds`)), STEP_BACKSTOP_MS);
  });
  return Promise.race([call, limit]).finally(() => clearTimeout(timer));
}

// The host of an address, or "" when it is not one.
function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch (error) {
    return "";
  }
}

// ---------------------------------------------------------------- addresses

// Which of the session's known pages an address is.
function placeOf(url, eventId) {
  let address;
  try {
    address = new URL(url);
  } catch (error) {
    return PLACE.unknown;
  }
  const host = address.hostname;
  const path = address.pathname;

  if (host === WAITING_ROOM_HOST) {
    return path.startsWith("/softblock") ? PLACE.botCheck : PLACE.queue;
  }
  if ((host === TICKET_HOST || host === SIGN_IN_HOST) && /login/i.test(path)) {
    return PLACE.loginPage;
  }
  if (host === SIGN_IN_HOST && /\/connect\/authorize/i.test(path)) {
    return PLACE.signInCallback;
  }
  // After the queue the site signs the visitor out by itself and moves on to
  // its home page (seen live 2026-12-16 11:01:13, and in the home page's
  // "PublishLogoutDataLayer" address on 2026-12-15).
  if (host === SIGN_IN_HOST && /\/Account\/Logout/i.test(path)) {
    return PLACE.signOut;
  }
  if (host !== TICKET_HOST) {
    return PLACE.unknown;
  }
  if (/^\/arsenal\/Authentication\/Callback/i.test(path)) {
    return PLACE.signInCallback;
  }
  if (eventIdOf(url) === eventId) {
    return PLACE.ticketPage;
  }
  if (/^\/arsenal\/?$/i.test(path)) {
    return PLACE.homePage;
  }
  return PLACE.unknown;
}

// An address for a stop reason: the page without its query, which can hold
// the site's tokens.
function pageAddress(url) {
  try {
    const address = new URL(url);
    return address.origin + address.pathname;
  } catch (error) {
    return String(url);
  }
}

function eventIdOf(url) {
  try {
    return Number(new URL(url).pathname.match(/\/EDP\/Event\/Index\/(\d+)/)?.[1]);
  } catch (error) {
    return NaN;
  }
}

// The game's ticket page: the address the home page's "Find Tickets" link
// points to.
function ticketPageUrl(eventId) {
  return `https://${TICKET_HOST}${SITE_ROOT}/EDP/Event/Index/${eventId}`;
}
