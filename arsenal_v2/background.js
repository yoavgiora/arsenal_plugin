// The service worker's plumbing: the toolbar icon, the prompts, the rings,
// the desktop notice of a win, the email request, the phone call, keep-awake,
// and storage. The story of a session is in flow.js; following the tab is in
// tab.js.
//
// APPS_SCRIPT_URL, SHARED_SECRET, DEFAULT_EMAIL, the TWILIO_ settings, and
// DEFAULT_PHONE come from config.js, which git ignores. A missing config.js stops the service worker from loading, by
// design.
importScripts("config.js", "waiting_room_monitor.js", "waiting_room_clicker.js", "tab.js", "flow.js");

// How many times the email request is sent when it fails in transit.
const EMAIL_ATTEMPTS = 3;
// How long one email request may wait for its answer before it counts as a
// failure in transit: under the 30 seconds after which Chrome stops a service
// worker waiting on a fetch.
const EMAIL_TIMEOUT_MS = 25 * 1000;
// The same two for the call request to Twilio.
const CALL_ATTEMPTS = 3;
const CALL_TIMEOUT_MS = 25 * 1000;
// What the call plays while the Twilio account is a trial, which refuses
// words sent with the call and any address outside Twilio: the sample
// recording of Twilio's own "play audio" test (2026-12-18, your decision).
// The seats are in the email.
const TRIAL_CALL_URL = "https://webhooks.twilio.com/v1/Voice/Template/voice_play_audio";
// A phone number as Twilio takes it: a plus, the country code, the number.
const PHONE_PATTERN = /^\+[1-9]\d{7,14}$/;
// A running session is noted in Chrome's session storage under this name plus
// the tab's number, so that a service worker that starts again in the same
// browser session finds it and says the session was lost. Session storage is
// emptied when Chrome or the extension restarts, so a note never outlives the
// tab it names.
const SESSION_PREFIX = "arsenal-session:";
// How often the service worker makes a cheap extension call while a session
// runs, to stay awake (Chrome stops an idle worker after 30 seconds).
const KEEP_AWAKE_MS = 20 * 1000;
// The extension's own page that asks for the game when you start in the
// waiting room, where nothing may be shown in the site's page.
const START_WINDOW_PAGE = "start.html";

// ------------------------------------------------------------ events

// A failure anywhere in a start from the toolbar is shown on the page.
chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id) {
    return;
  }
  try {
    await lostSessionsReported;
    await toolbarClicked(tab.id);
  } catch (error) {
    const reason = `The run could not be started: ${error?.message ?? error}`;
    console.error("Arsenal extension: the run stopped.", reason);
    await showStopOnPage(tab.id, reason);
  }
});

// The banner's Stop button, the start window's OK, and the waiting-room
// clicker's report of a click.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === "waitingRoomClick" && sender.tab?.id && hostOf(sender.url) === WAITING_ROOM_HOST) {
    console.log(
      `Arsenal extension: tab ${sender.tab.id} waiting-room click: clicked "${message.button}" on ${pageAddress(sender.url)}.`,
    );
    return false;
  }
  if (message.action === "stop" && sender.tab?.id) {
    stopPressed(sender.tab.id, sender.documentId);
    sendResponse({ ok: true });
    return false;
  }
  if (message.action === "startFromWaitingRoom" && sender.url?.startsWith(chrome.runtime.getURL(START_WINDOW_PAGE))) {
    // The window stays open until the answer, and shows a refusal.
    lostSessionsReported
      .then(() => startFromWaitingRoom(message.tabId, checkedStartForm(message)))
      .then(
        () => sendResponse({ ok: true }),
        (error) => sendResponse({ ok: false, error: error?.message ?? String(error) }),
      );
    return true;
  }
  return false;
});

// ------------------------------------------------ session bookkeeping

async function startSession(session) {
  sessions.set(session.tabId, session);
  keepAwakeWhileSessionsRun();
  await rememberSession(session);
}

async function endSession(session) {
  sessions.delete(session.tabId);
  keepAwakeWhileSessionsRun();
  showOnToolbarIcon(session.tabId, TOOLBAR.none);
  await forgetSession(session);
}

// Removes the note of the session, so that nothing later reports it lost.
async function forgetSession(session) {
  session.forgotten = true;
  try {
    await chrome.storage.session.remove(SESSION_PREFIX + session.tabId);
  } catch (error) {
    console.error("Arsenal extension: the ended session could not be removed from storage", error);
  }
}

// Notes the running session and its totals, after every check.
async function rememberSession(session) {
  if (session.forgotten) {
    return;
  }
  await chrome.storage.session.set({
    [SESSION_PREFIX + session.tabId]: { tabId: session.tabId, eventId: session.eventId, totals: session.totals },
  });
}

// A session lives in this service worker's memory. Chrome stops a worker that
// is idle for 30 seconds, and a session's pauses and rests are longer than
// that, so while a session runs the worker calls a cheap extension API every
// 20 seconds, which Chrome counts as activity (Chrome 110 and later; the
// pattern in Chrome's documentation).
let keepAwakeTimer = null;

function keepAwakeWhileSessionsRun() {
  if (sessions.size > 0 && keepAwakeTimer === null) {
    keepAwakeTimer = setInterval(() => chrome.runtime.getPlatformInfo(), KEEP_AWAKE_MS);
  }
  if (sessions.size === 0 && keepAwakeTimer !== null) {
    clearInterval(keepAwakeTimer);
    keepAwakeTimer = null;
  }
}

// When the worker starts and session storage holds a session, Chrome stopped
// the worker while the session ran, a crash for example. The session cannot carry on in a new worker, so the stop is
// loud: the ended ring, and the red banner when the tab is on the ticketing
// site (G3).
const lostSessionsReported = reportLostSessions().catch((error) =>
  console.error("Arsenal extension: lost sessions could not be checked", error),
);

async function reportLostSessions() {
  const stored = await chrome.storage.session.get(null);
  for (const [key, lost] of Object.entries(stored)) {
    if (!key.startsWith(SESSION_PREFIX)) {
      continue;
    }
    const reason =
      "The session was lost: Chrome restarted the extension's background part, and a session cannot " +
      "carry on across that. Open the game's ticket page and start again.";
    console.error(`Arsenal extension: the session in tab ${lost.tabId} was lost.`, reason);
    const ring = await playRing("ended");
    await showStopOnPage(lost.tabId, reason, lost.totals, ring.ok ? "" : `The ended ring could not be played: ${ring.error}`);
    showOnToolbarIcon(lost.tabId, TOOLBAR.none);
    await chrome.storage.session.remove(key);
  }
}

// ---------------------------------------------------------------- prompts

// The first prompt: how many tickets, 1 or 2. Null when cancelled or invalid.
// `page` is the ticket site page you clicked on; the prompt opens only there.
async function askTicketCount(tabId, page) {
  const [promptInjection] = await injectIntoTicketSite(tabId, page, {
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
  return ticketCount === 1 || ticketCount === 2 ? ticketCount : null;
}

// The second prompt: the address that receives the email. Null when cancelled
// or invalid.
async function askEmail(tabId, page) {
  const [emailInjection] = await injectIntoTicketSite(tabId, page, {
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
  return emailInjection?.result || null;
}

// The third prompt: the number called when tickets are in the basket.
// { phone } with null for a blank answer, which means no call; null when
// cancelled or invalid.
async function askPhone(tabId, page) {
  const [phoneInjection] = await injectIntoTicketSite(tabId, page, {
    args: [DEFAULT_PHONE, PHONE_PATTERN.source],
    func: (defaultPhone, pattern) => {
      const input = window.prompt("Call this number when tickets are in the basket (blank for no call):", defaultPhone);
      if (input === null) {
        return null;
      }
      const value = input.replace(/[\s()-]/g, "");
      if (value === "") {
        return { phone: null };
      }
      if (!new RegExp(pattern).test(value)) {
        window.alert("Arsenal extension: please enter the number with its country code, as +447700900123.");
        return null;
      }
      return { phone: value };
    },
  });
  return phoneInjection?.result ?? null;
}

// Refuses a number to call when config.js has no Twilio account to call from.
function checkCallSetUp(phone) {
  if (phone && !(TWILIO_ACCOUNT_SID && TWILIO_API_KEY_SID && TWILIO_API_KEY_SECRET && TWILIO_FROM_NUMBER)) {
    throw new Error("A number to call was given, but config.js has no Twilio account. Fill in the TWILIO_ settings, or leave the number blank.");
  }
}

// ------------------------------------------------------- the start window

// Opens the start window for a tab in the waiting room. The game number is
// prefilled from the waiting room's address, whose `t` parameter holds the
// address the site returns you to, such as the game's ticket page.
async function openStartWindow(tabId, page) {
  let game = "";
  try {
    const returnTo = new URL(page.url).searchParams.get("t");
    const eventId = returnTo ? eventIdOf(returnTo) : NaN;
    game = eventId > 0 ? String(eventId) : "";
  } catch (error) {
    game = "";
  }
  const query = new URLSearchParams({ tab: String(tabId), game, email: DEFAULT_EMAIL, phone: DEFAULT_PHONE });
  await chrome.windows.create({
    url: chrome.runtime.getURL(`${START_WINDOW_PAGE}?${query}`),
    type: "popup",
    width: 440,
    height: 470,
    focused: true,
  });
}

// The start window checks its form; the service worker checks it again.
function checkedStartForm({ eventId, ticketCount, email, phone }) {
  if (!Number.isInteger(eventId) || eventId <= 0) {
    throw new Error("The game number must be a whole number above 0.");
  }
  if (ticketCount !== 1 && ticketCount !== 2) {
    throw new Error("The ticket count must be 1 or 2.");
  }
  if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("The email address is not valid.");
  }
  if (phone !== null && (typeof phone !== "string" || !PHONE_PATTERN.test(phone))) {
    throw new Error("The phone number is not valid.");
  }
  checkCallSetUp(phone);
  return { eventId, ticketCount, email, phone };
}

// ------------------------------------------------------- the toolbar icon

// What the toolbar icon shows for a tab during a session: a short badge and
// the text shown when you point at the icon. The icon is the only place the
// extension shows anything while the tab is in the waiting room, where it
// injects nothing.
const TOOLBAR = {
  none: null,
  searching: { text: "ON", color: "#15803d", title: "Arsenal: searching for tickets in this tab" },
  waitingRoom: {
    text: "CLICK",
    color: "#6b7280",
    title: 'Arsenal: waiting for you to click "Join waiting Room" in the site\'s waiting room',
  },
};
const toolbarShown = new Map();

function showOnToolbarIcon(tabId, state) {
  if (state) {
    toolbarShown.set(tabId, state);
  } else {
    toolbarShown.delete(tabId);
  }
  reapplyToolbarIcon(tabId);
}

// Sets the tab's badge and title from what it should show; a failure, such
// as a tab that is already closed, is logged.
function reapplyToolbarIcon(tabId) {
  const state = toolbarShown.get(tabId) ?? null;
  const title = state?.title ?? chrome.runtime.getManifest().action.default_title;
  Promise.all([
    chrome.action.setBadgeText({ tabId, text: state?.text ?? "" }),
    state ? chrome.action.setBadgeBackgroundColor({ tabId, color: state.color }) : null,
    chrome.action.setTitle({ tabId, title }),
  ]).catch((error) => console.warn("Arsenal extension: the toolbar icon could not be updated", error?.message ?? error));
}

// ------------------------------------------------------- notice and rings

// The one desktop notice: tickets in the basket. Every other message is shown
// on the info screen or not at all (2026-12-17, your decision).
function notify(title, message) {
  chrome.notifications.create({
    type: "basic",
    iconUrl: "football_v2.png",
    title,
    message,
    requireInteraction: true,
  });
}

// Plays the "win" or "ended" ring in an offscreen document: a page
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

// ------------------------------------------------------------------ email

// Posts one email request to the email web app. A failure in transit is sent
// again with a growing wait; a refusal by the web app is final. The caller
// always gets the outcome and shows a failure on the ticket page.
async function sendEmail(email, subject, body) {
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
        signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS),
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

// ------------------------------------------------------------ phone call

// Asks Twilio to call the number. While the account is a trial the call
// plays TRIAL_CALL_URL and `message` goes unused; the commented lines below
// make it say the message three times once the account is paid. A failure in transit
// or a 5xx or 429 answer is sent again with a growing wait; any other refusal
// is final. Twilio's 201 means the call is placed, not that you answered. The
// caller always gets the outcome and shows a failure on the ticket page.
async function placeCall(phone, message) {
  const address = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(TWILIO_ACCOUNT_SID)}/Calls.json`;
  // Uncomment when the Twilio account is paid, and send `Twiml: twiml` below
  // in place of `Url: TRIAL_CALL_URL`.
  // const spoken = message.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  // const twiml = `<Response><Say loop="3">${spoken}</Say></Response>`;
  let lastError = "";

  for (let attempt = 0; attempt < CALL_ATTEMPTS; attempt += 1) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
    }

    try {
      const response = await fetch(address, {
        method: "POST",
        headers: { Authorization: `Basic ${btoa(`${TWILIO_API_KEY_SID}:${TWILIO_API_KEY_SECRET}`)}` },
        body: new URLSearchParams({
          To: phone,
          From: TWILIO_FROM_NUMBER,
          Url: TRIAL_CALL_URL,                        // paid account: Twiml: twiml,
        }),
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
      const responseText = await response.text();
      if (response.ok) {
        console.log(`Arsenal extension: Twilio placed the call to ${phone}.`);
        return { ok: true };
      }

      lastError = `Twilio answered status ${response.status}: ${twilioReason(responseText)}`;
      if (response.status < 500 && response.status !== 429) {
        break;
      }
    } catch (error) {
      lastError = String(error);
    }
  }

  console.error("Arsenal extension: the call request failed", lastError);
  return { ok: false, error: lastError };
}

// Twilio's message in a refusal, or the start of the answer when it has none.
function twilioReason(responseText) {
  try {
    const message = JSON.parse(responseText)?.message;
    if (message) {
      return String(message);
    }
  } catch (error) {
    // Not Twilio's JSON: the raw text below.
  }
  return responseText.slice(0, 200);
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
