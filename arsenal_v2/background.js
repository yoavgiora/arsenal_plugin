// APPS_SCRIPT_URL, SHARED_SECRET, and DEFAULT_EMAIL come from config.js, which
// git ignores.
// A missing config.js stops the service worker from loading, by design.
importScripts("config.js");

// How many times the email request is sent when it fails in transit.
const EMAIL_ATTEMPTS = 3;
// How many times in a row the service worker opens the game's ticket page and
// the site shows its home page instead, before the session ends.
const RETURNS_ALLOWED = 3;
// How often the rejoin ring plays again while the tab stays on the bot check.
const BOT_CHECK_RING_MINUTES = 1;
// The session of a tab is kept in the session storage under this name plus the
// tab's number, so that it outlives a service worker that Chrome put to sleep.
const SESSION_PREFIX = "arsenal-session:";
// The alarm and the desktop notice of a bot check carry this name plus the
// tab's number.
const BOT_CHECK_PREFIX = "arsenal-bot-check:";
const TICKET_HOST = "www.eticketing.co.uk";
const SITE_ROOT = "/arsenal";
// The site's waiting room, run by Queue-it. The extension never injects into
// it, never clicks in it, and holds no permission for it: it reads only the
// tab's address there.
const WAITING_ROOM_HOST = "hd-queue.eticketing.co.uk";
// The site's sign-in service, which completes the sign-in callback by itself.
const SIGN_IN_HOST = "web-identity.tmtickets.co.uk";

// The pages a tab can show during a session, as the service worker tells them
// apart by their address. Any other page ends the session.
const PLACE = {
  ticketPage: "the game's ticket page",
  homePage: "the site's home page",
  botCheck: "the waiting room's bot check",
  queue: "the waiting room",
  signInCallback: "the sign-in callback",
  loginPage: "the sign-in page",
  unknown: "a page the extension does not know",
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const tabId = sender.tab?.id;

  if (message.action === "sendEmail") {
    sendEmail(message).then(sendResponse);
    return true;
  }

  if (message.action === "notify") {
    notify(message.title, message.message);
    sendResponse({ ok: true });
    return false;
  }

  if (message.action === "ring") {
    playRing(message.kind).then(sendResponse);
    return true;
  }

  if (message.action === "sessionUpdate") {
    answerInTabOrder(tabId, () => keepTotals(tabId, sender.documentId, message.totals), sendResponse);
    return true;
  }

  if (message.action === "endSession") {
    answerInTabOrder(tabId, () => endSession(tabId, sender.documentId, message.outcome), sendResponse);
    return true;
  }

  if (message.action === "reloadAndRestart") {
    // The page flow gets its answer before the reload, so that the reload
    // cannot cut the answer off and make the page flow stop the session.
    answerInTabOrder(tabId, () => prepareReload(tabId, message), (answer) => {
      sendResponse(answer);
      if (answer.ok) {
        followTab(tabId, () => reloadTab(tabId));
      }
    });
    return true;
  }

  return false;
});

// ------------------------------------------------------------- the session

// The session of each tab: the ticket count and email from the prompts, the
// event number of the game, and the monitor's totals, which the page flow
// sends after every check. `phase` is "running" while a page flow is alive
// in the tab, and "returning" from a bump or a reload until a new run starts.
function newSession(tabId, ticketCount, email, eventId, documentId) {
  return {
    tabId,
    ticketCount,
    email,
    eventId,
    totals: {
      startedAt: Date.now(),
      checks: 0,
      accepted: 0,
      refused: 0,
      closed: 0,
      reloads: 0,
      reentries: 0,
    },
    phase: "running",
    // The page the run lives in; a page loaded after it means the run is gone.
    runDocumentId: documentId,
    // "reload" when the session reloaded the tab itself, "navigated" when the
    // tab left the run's page some other way.
    cause: null,
    viaWaitingRoom: false,
    returns: 0,
  };
}

async function readSession(tabId) {
  if (!tabId) {
    return null;
  }
  const key = SESSION_PREFIX + tabId;
  const stored = await chrome.storage.session.get(key);
  return stored[key] ?? null;
}

async function saveSession(session) {
  await chrome.storage.session.set({ [SESSION_PREFIX + session.tabId]: session });
}

async function removeSession(tabId) {
  await chrome.storage.session.remove(SESSION_PREFIX + tabId);
  await clearBotCheck(tabId);
}

// The page flow's totals after a check. A message from a page that is no
// longer the run's page is dropped.
async function keepTotals(tabId, documentId, totals) {
  const session = await readSession(tabId);
  if (!session || session.phase !== "running" || isOtherPage(session, documentId)) {
    return { ok: true };
  }
  session.totals = totals;
  await saveSession(session);
  return { ok: true };
}

// Tickets in the basket, a stop of the page flow, or your Stop button end the
// session for good: no new run starts in the tab afterwards.
async function endSession(tabId, documentId, outcome) {
  const session = await readSession(tabId);
  if (!session || isOtherPage(session, documentId)) {
    return { ok: true };
  }
  console.log(`Arsenal extension: the session in tab ${tabId} ended: ${outcome}`);
  await removeSession(tabId);
  return { ok: true };
}

function isOtherPage(session, documentId) {
  return Boolean(session.runDocumentId && documentId && documentId !== session.runDocumentId);
}

// The handlers of one tab run one at a time, in the order their events came,
// so that no two of them read and write the tab's session at once.
const tabQueues = new Map();

function inTabOrder(tabId, work) {
  const previous = tabQueues.get(tabId) ?? Promise.resolve();
  const next = previous.then(work);
  const tail = next.catch(() => {});
  tabQueues.set(tabId, tail);
  tail.then(() => {
    if (tabQueues.get(tabId) === tail) {
      tabQueues.delete(tabId);
    }
  });
  return next;
}

function answerInTabOrder(tabId, work, answer) {
  inTabOrder(tabId, work).then(answer, (error) => {
    console.error("Arsenal extension: the service worker failed", error);
    answer({ ok: false, error: String(error?.message ?? error) });
  });
}

// Runs a handler that follows the tab. A failure in it ends the session
// loudly, because no page flow is left to say so.
function followTab(tabId, work) {
  inTabOrder(tabId, work).catch((error) =>
    inTabOrder(tabId, () =>
      stopSession(tabId, `The extension failed while following the tab: ${error?.message ?? error}`),
    ),
  );
}

// -------------------------------------------------- following the tab

// Every page the tab commits to ends the run that lived in the page before.
chrome.webNavigation.onCommitted.addListener((details) => {
  if (isTabPage(details)) {
    followTab(details.tabId, () => pageCommitted(details));
  }
});

// The service worker acts when the page has finished loading.
chrome.webNavigation.onCompleted.addListener((details) => {
  if (isTabPage(details)) {
    followTab(details.tabId, () => pageLoaded(details));
  }
});

// A page that could not be loaded is a page the extension does not handle.
// A navigation that another one replaced ends with ERR_ABORTED and is not a
// failure.
chrome.webNavigation.onErrorOccurred.addListener((details) => {
  if (isTabPage(details) && details.error !== "net::ERR_ABORTED") {
    followTab(details.tabId, () => pageFailed(details));
  }
});

// Closing the tab ends its session for good, silently.
chrome.tabs.onRemoved.addListener((tabId) => {
  followTab(tabId, () => removeSession(tabId));
});

// The tab's own page, not a frame inside it and not a page Chrome loads ahead
// of time.
function isTabPage(details) {
  return details.frameId === 0 && details.documentLifecycle !== "prerender";
}

async function pageCommitted({ tabId, url }) {
  const session = await readSession(tabId);
  if (!session) {
    return;
  }
  leaveRun(session, url);
  const place = placeOf(url, session.eventId);
  if (place === PLACE.botCheck || place === PLACE.queue) {
    session.viaWaitingRoom = true;
  }
  if (place !== PLACE.botCheck) {
    await clearBotCheck(tabId);
  }
  await saveSession(session);
}

async function pageLoaded({ tabId, url, documentId }) {
  const session = await readSession(tabId);
  if (!session || documentId === session.runDocumentId) {
    return;
  }
  leaveRun(session, url);
  const place = placeOf(url, session.eventId);

  if (place === PLACE.ticketPage) {
    await resumeRun(session, documentId);
    return;
  }
  if (place === PLACE.botCheck) {
    await awaitJoinClick(session);
    return;
  }
  if (place === PLACE.queue || place === PLACE.signInCallback) {
    console.log(`Arsenal extension: tab ${tabId} is on ${place}; waiting for the site to move it on.`);
    await saveSession(session);
    return;
  }
  if (place === PLACE.homePage) {
    await openTicketPage(session, url);
    return;
  }
  if (place === PLACE.loginPage) {
    await stopSession(
      tabId,
      `Your sign-in to the ticketing site has lapsed: the tab is on the sign-in page, which asks for your ` +
        `password (${pageAddress(url)}). Sign in, open the game's ticket page, and start again.`,
    );
    return;
  }
  await stopSession(
    tabId,
    `The tab landed on a page the extension does not handle: ${pageAddress(url)}. ` +
      "Take over by hand, open the game's ticket page, and start again.",
  );
}

async function pageFailed({ tabId, url, error }) {
  const session = await readSession(tabId);
  if (!session) {
    return;
  }
  await stopSession(
    tabId,
    `The tab could not load ${pageAddress(url)} (${error}). ` +
      "Take over by hand, open the game's ticket page, and start again.",
  );
}

// The tab has left the page the run lived in, so the page flow is gone.
function leaveRun(session, url) {
  if (session.phase !== "running") {
    return;
  }
  console.warn(`Arsenal extension: tab ${session.tabId} left the run's page for ${pageAddress(url)}`);
  session.phase = "returning";
  session.runDocumentId = null;
  session.cause = session.cause ?? "navigated";
}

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
  if (host !== TICKET_HOST) {
    return PLACE.unknown;
  }
  if (/^\/arsenal\/Authentication\/Callback/i.test(path)) {
    return PLACE.signInCallback;
  }
  if (isTicketPage(url, eventId)) {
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

function isTicketPage(url, eventId) {
  if (!url) {
    return false;
  }
  return new URL(url).hostname === TICKET_HOST && eventIdOf(url) === eventId;
}

function eventIdOf(url) {
  try {
    return Number(new URL(url).pathname.match(/\/EDP\/Event\/Index\/(\d+)/)?.[1]);
  } catch (error) {
    return NaN;
  }
}

function ticketPageUrl(eventId) {
  return `https://${TICKET_HOST}${SITE_ROOT}/EDP/Event/Index/${eventId}`;
}

async function tabAddress(tabId) {
  const frame = await chrome.webNavigation.getFrame({ tabId, frameId: 0 }).catch(() => null);
  return frame ?? null;
}

// ------------------------------------------------ back to the ticket page

// The site showed its home page, as it does when the waiting room sends the
// tab back: the service worker opens the game's ticket page, and the site
// completes the sign-in callback by itself on the way.
async function openTicketPage(session, url) {
  if (session.returns >= RETURNS_ALLOWED) {
    await stopSession(
      session.tabId,
      `The site showed its home page (${pageAddress(url)}) each of the ${session.returns} times the ` +
        "extension opened the game's ticket page. Open the ticket page by hand and start again.",
    );
    return;
  }
  session.returns += 1;
  await saveSession(session);
  console.log(
    `Arsenal extension: tab ${session.tabId} is on the home page; opening the ticket page ` +
      `(${session.returns} of ${RETURNS_ALLOWED}).`,
  );
  await chrome.tabs.update(session.tabId, { url: ticketPageUrl(session.eventId) });
}

// The ticket page has loaded again: a new run starts in it, with the
// session's ticket count, email, and totals, the same way as after a reload
// and restart. A run after the waiting room is a re-entry and gets a fresh
// refusal budget.
async function resumeRun(session, documentId) {
  const totals = { ...session.totals };
  let howBack;
  if (session.viaWaitingRoom) {
    totals.reentries += 1;
    totals.reloads = 0;
    howBack = `Back from the site's waiting room: re-entry ${totals.reentries}.`;
  } else if (session.cause === "reload") {
    howBack = "The page was reloaded after two refused checks.";
  } else {
    howBack = "The ticket page was loaded again during the run.";
  }
  Object.assign(session, {
    totals,
    phase: "running",
    runDocumentId: documentId,
    cause: null,
    viaWaitingRoom: false,
    returns: 0,
  });
  await saveSession(session);
  console.log(`Arsenal extension: starting a new run in tab ${session.tabId}. ${howBack}`);

  try {
    await startRun(session.tabId, documentId, session.ticketCount, session.email, { ...totals, howBack });
  } catch (error) {
    await stopSession(session.tabId, `The run could not be started again in the tab: ${error?.message ?? error}`);
  }
}

// The page flow asks for this at the second refused search since the last
// reload. The session's totals are kept here; the page that finishes loading
// after the reload decides what follows.
async function prepareReload(tabId, request) {
  const session = await readSession(tabId);
  if (!session) {
    return { ok: false, error: "the service worker holds no session for this tab" };
  }
  Object.assign(session, {
    totals: request.carried,
    phase: "returning",
    runDocumentId: null,
    cause: "reload",
    returns: 0,
  });
  await saveSession(session);
  return { ok: true };
}

async function reloadTab(tabId) {
  try {
    await chrome.tabs.reload(tabId);
  } catch (error) {
    await stopSession(tabId, `The ticket page could not be reloaded: ${error?.message ?? error}`);
  }
}

// ------------------------------------------------------------ bot check

// The tab is on the waiting room's bot check, the page with the "Join waiting
// Room" button. At this point the extension is waiting for you, a person, to
// click that button; it never clicks it. The page is the site's check that a
// person is present (Queue-it's challenge type "botdeflector"), and a click
// from the extension would defeat that check, which R7 of
// docs/TICKET_EXTENSION.md rules out. So the click stays with you: the
// service worker only reads the tab's address, plays the rejoin ring, raises a
// desktop notice, and plays the ring again every minute while the tab stays on
// the page. It injects nothing into the waiting room.
async function awaitJoinClick(session) {
  await saveSession(session);
  const name = BOT_CHECK_PREFIX + session.tabId;
  if (!(await chrome.alarms.get(name))) {
    notify(
      'Arsenal: click "Join waiting Room"',
      "The ticketing site sent the tab to its waiting room, which first asks whether you are a person. " +
        'Click "Join waiting Room" in the tab yourself; the extension never does. The search resumes by ' +
        "itself when the site lets you back in. To end the session instead, click the extension's icon.",
      name,
    );
    await chrome.alarms.create(name, { periodInMinutes: BOT_CHECK_RING_MINUTES });
  }
  console.warn(`Arsenal extension: tab ${session.tabId} is on the bot check; waiting for your click.`);
  await playRing("rejoin");
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (!alarm.name.startsWith(BOT_CHECK_PREFIX)) {
    return;
  }
  const tabId = Number(alarm.name.slice(BOT_CHECK_PREFIX.length));
  followTab(tabId, () => ringAgainAtBotCheck(tabId));
});

async function ringAgainAtBotCheck(tabId) {
  const session = await readSession(tabId);
  const frame = await tabAddress(tabId);
  if (session && frame && placeOf(frame.url, session.eventId) === PLACE.botCheck) {
    await playRing("rejoin");
    return;
  }
  await clearBotCheck(tabId);
}

async function clearBotCheck(tabId) {
  const name = BOT_CHECK_PREFIX + tabId;
  await chrome.alarms.clear(name);
  await chrome.notifications.clear(name);
}

// ---------------------------------------------------------- loud stops

// Ends the session from the service worker, when no page flow is left to say
// so: the ended ring, a desktop notice, and the red banner when the tab is on
// the ticketing site.
async function stopSession(tabId, reason) {
  await removeSession(tabId);
  console.error("Arsenal extension: the run stopped.", reason);
  playRing("ended");
  notify("Arsenal session ended", reason);
  await showStopOnPage(tabId, reason);
}

function notify(title, message, id) {
  const options = {
    type: "basic",
    iconUrl: "football.png",
    title,
    message,
    requireInteraction: true,
  };
  if (id) {
    chrome.notifications.create(id, options);
  } else {
    chrome.notifications.create(options);
  }
}

// Plays the "win", "ended", or "rejoin" ring in an offscreen document: a page
// of the extension that Chrome lets play sound without a click, and that goes
// on playing while the ticket tab moves to another page. The document plays
// the ring named in its address and closes itself.
async function playRing(kind) {
  try {
    if (await chrome.offscreen.hasDocument()) {
      await chrome.offscreen.closeDocument();
    }
    await chrome.offscreen.createDocument({
      url: `ring.html?ring=${encodeURIComponent(kind)}`,
      reasons: ["AUDIO_PLAYBACK"],
      justification: "Plays the ring that tells you tickets are in the basket, the session ended, or the waiting room needs your click.",
    });
    return { ok: true };
  } catch (error) {
    console.error("Arsenal extension: the ring could not be played", error);
    return { ok: false, error: String(error) };
  }
}

// Shows a failure of the service worker in the tab as a red banner, the same
// box the page flow shows when a run stops, so that every reason is read on
// the ticket page. Only a page of the ticketing site gets the banner; any
// other page, the waiting room above all, keeps only the console line and the
// desktop notice.
async function showStopOnPage(tabId, reason) {
  const frame = await tabAddress(tabId);
  if (!frame || new URL(frame.url).hostname !== TICKET_HOST) {
    console.warn("Arsenal extension: the tab is not on the ticketing site; the reason is in the desktop notice.");
    return;
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId, documentIds: [frame.documentId] },
      args: [reason],
      func: (message) => {
        document.getElementById("arsenal-extension-banner")?.remove();
        const box = document.createElement("div");
        box.id = "arsenal-extension-banner";
        box.style.cssText =
          "position:fixed;top:12px;right:12px;z-index:2147483647;box-sizing:border-box;" +
          "width:min(860px,calc(100vw - 24px));padding:24px 28px;white-space:pre-wrap;" +
          "border-radius:12px;font:26px/1.35 system-ui,sans-serif;color:#fff;background:#b91c1c;" +
          "box-shadow:0 6px 24px rgba(0,0,0,.4)";
        box.textContent = `Arsenal extension: the run stopped. ${message}`;
        document.documentElement.append(box);
      },
    });
  } catch (error) {
    console.error("Arsenal extension: the reason could not be shown on the page", error);
  }
}

// ------------------------------------------------------------ starting

// Starts the page flow in one page of a tab. `carried` is null for a session
// you start from the toolbar, and holds the session's totals and how the tab
// came back for a run the service worker starts.
async function startRun(tabId, documentId, ticketCount, email, carried) {
  const target = { tabId, documentIds: [documentId] };
  await chrome.scripting.executeScript({
    target,
    func: (count, mail, totals) => {
      window.__arsenalTicketCount = count;
      window.__arsenalEmail = mail;
      window.__arsenalCarried = totals;
    },
    args: [ticketCount, email, carried],
  });

  await chrome.scripting.executeScript({
    target,
    files: ["content_arsenal.js"],
  });
}

// Posts one email request to the email web app. A failure in transit is sent
// again with a growing wait; a refusal by the web app is final. The caller
// always gets the outcome and shows a failure on the ticket page.
async function sendEmail({ email, subject, body }) {
  let lastError = "";

  for (let attempt = 0; attempt < EMAIL_ATTEMPTS; attempt += 1) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
    }

    try {
      const response = await fetch(APPS_SCRIPT_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ secret: SHARED_SECRET, to: email, subject, body }),
      });
      const responseText = await response.text();
      if (response.ok) {
        // A Google Apps Script web app answers 200 even when it refused or
        // failed, so the outcome is read from the answer itself.
        const refusal = webAppRefusal(responseText);
        if (refusal === null) {
          return { ok: true, responseText };
        }
        lastError = `the email web app answered: ${refusal}`;
        break;
      }

      lastError = `status ${response.status}: ${responseText.slice(0, 200)}`;
      if (response.status < 500 && response.status !== 429) {
        break;
      }
    } catch (error) {
      lastError = String(error);
    }
  }

  console.error("Arsenal extension: the email request failed", lastError);
  return { ok: false, error: lastError };
}

// A failure anywhere in a start from the toolbar is shown on the page, and
// as a desktop notice when the page cannot show it.
chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id) {
    return;
  }
  try {
    await clickedOnTab(tab.id);
  } catch (error) {
    const reason = `The run could not be started: ${error?.message ?? error}`;
    console.error("Arsenal extension: the run stopped.", reason);
    notify("Arsenal session did not start", reason);
    await showStopOnPage(tab.id, reason);
  }
});

// A click on the toolbar icon ends a session that is waiting for the ticket
// page, starts a session on a page of the ticketing site, and does nothing
// anywhere else: the extension never writes to the waiting room.
async function clickedOnTab(tabId) {
  const session = await readSession(tabId);
  if (session?.phase === "returning") {
    await inTabOrder(tabId, () => removeSession(tabId));
    console.log(`Arsenal extension: the session in tab ${tabId} ended: you clicked the icon while it waited.`);
    notify(
      "Arsenal session stopped",
      "You clicked the extension's icon while the session waited for the ticket page, so no new run starts. " +
        "Open the ticket page and click the icon there to start a new session.",
    );
    return;
  }

  const frame = await tabAddress(tabId);
  if (!frame || new URL(frame.url).hostname !== TICKET_HOST) {
    notify(
      "Arsenal extension",
      "The extension runs only on the ticketing site. Open the game's ticket page and click the icon there.",
    );
    return;
  }

  if (await runIsAlive(tabId, frame.documentId)) {
    await chrome.scripting.executeScript({
      target: { tabId, documentIds: [frame.documentId] },
      func: () => window.alert("Arsenal extension: a run is already active in this tab."),
    });
    return;
  }

  await startFromToolbar(tabId);
}

async function runIsAlive(tabId, documentId) {
  const [probe] = await chrome.scripting.executeScript({
    target: { tabId, documentIds: [documentId] },
    func: () => window.__arsenalRunActive === true,
  });
  return probe?.result === true;
}

async function startFromToolbar(tabId) {
  const [promptInjection] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const input = window.prompt("How many tickets? Enter 1 or 2:", "2");
      if (input === null) {
        return null;
      }
      const value = input.trim();
      if (value === "1" || value === "2") {
        return Number(value);
      }
      window.alert("Arsenal extension: please enter 1 or 2.");
      return null;
    },
  });

  const ticketCount = promptInjection?.result;
  if (ticketCount !== 1 && ticketCount !== 2) {
    return;
  }

  const [emailInjection] = await chrome.scripting.executeScript({
    target: { tabId },
    args: [DEFAULT_EMAIL],
    func: (defaultEmail) => {
      const input = window.prompt("Send the session emails to:", defaultEmail);
      if (input === null) {
        return null;
      }
      const value = input.trim();
      if (!value.includes("@")) {
        window.alert("Arsenal extension: please enter a valid email address.");
        return null;
      }
      return value;
    },
  });

  const email = emailInjection?.result;
  if (!email) {
    return;
  }

  // The session is held from here on, before the run starts, so that a
  // navigation of the tab at any later moment leads back to the ticket page.
  await inTabOrder(tabId, async () => {
    const frame = await tabAddress(tabId);
    if (!frame) {
      throw new Error("the tab's page could not be read");
    }
    await saveSession(newSession(tabId, ticketCount, email, eventIdOf(frame.url), frame.documentId));
    try {
      await startRun(tabId, frame.documentId, ticketCount, email, null);
    } catch (error) {
      // A session whose first run never started must not come back later.
      await removeSession(tabId);
      throw error;
    }
  });
}

// The reason the email web app gave for not sending, or null when it sent.
// An answer that is not the app's JSON means the address is not the app.
function webAppRefusal(responseText) {
  let answer;
  try {
    answer = JSON.parse(responseText);
  } catch (error) {
    return `something other than its JSON answer: ${responseText.slice(0, 120)}`;
  }
  if (answer?.ok === true) {
    return null;
  }
  return String(answer?.error ?? responseText.slice(0, 120));
}
