// APPS_SCRIPT_URL, SHARED_SECRET, and DEFAULT_EMAIL come from config.js, which
// git ignores.
// A missing config.js stops the service worker from loading, by design.
importScripts("config.js");

// How many times the email request is sent when it fails in transit.
const EMAIL_ATTEMPTS = 3;
// How long after a reload of the ticket page the run is started again.
const RESTART_WAIT_MS = 30000;
// A restart that is waiting for its time is kept under this name plus the
// tab's number, both as an alarm and in the session storage, so that it
// outlives a service worker that Chrome put to sleep in between.
const RESTART_PREFIX = "arsenal-restart:";
const TICKET_HOST = "www.eticketing.co.uk";

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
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

  if (message.action === "reloadAndRestart") {
    reloadAndScheduleRestart(sender.tab?.id, message).then(sendResponse);
    return true;
  }

  return false;
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (!alarm.name.startsWith(RESTART_PREFIX)) {
    return;
  }
  const stored = await chrome.storage.session.get(alarm.name);
  await chrome.storage.session.remove(alarm.name);
  const pending = stored[alarm.name];
  if (pending) {
    await restartRun(pending);
  }
});

function notify(title, message) {
  chrome.notifications.create({
    type: "basic",
    iconUrl: "football.png",
    title,
    message,
    requireInteraction: true,
  });
}

// Plays the "win" or the "ended" ring in an offscreen document: a page of the
// extension that Chrome lets play sound without a click, and that goes on
// playing while the ticket tab moves to another page. The document plays the
// ring named in its address and closes itself.
async function playRing(kind) {
  try {
    if (await chrome.offscreen.hasDocument()) {
      await chrome.offscreen.closeDocument();
    }
    await chrome.offscreen.createDocument({
      url: `ring.html?ring=${encodeURIComponent(kind)}`,
      reasons: ["AUDIO_PLAYBACK"],
      justification: "Plays the ring that tells you tickets are in the basket or the session ended.",
    });
    return { ok: true };
  } catch (error) {
    console.error("Arsenal extension: the ring could not be played", error);
    return { ok: false, error: String(error) };
  }
}

// The page flow asks for this at the second refused search since the last
// reload. The tab is reloaded now; the alarm starts the run again later.
async function reloadAndScheduleRestart(tabId, request) {
  try {
    if (!tabId) {
      throw new Error("the request did not come from a tab");
    }
    const name = RESTART_PREFIX + tabId;
    await chrome.storage.session.set({
      [name]: {
        tabId,
        ticketCount: request.ticketCount,
        email: request.email,
        eventId: request.eventId,
        carried: request.carried,
      },
    });
    await chrome.tabs.reload(tabId);
    await chrome.alarms.create(name, { when: Date.now() + RESTART_WAIT_MS });
    return { ok: true };
  } catch (error) {
    console.error("Arsenal extension: the ticket page could not be reloaded", error);
    return { ok: false, error: String(error) };
  }
}

// Starts the run again in the reloaded tab, with the ticket count and email
// typed at the start of the session. When the tab is not on the ticket page,
// the site has most likely sent it to the waiting room: the session ends here,
// with the ended ring and a desktop notice, because no page flow is left to
// say so.
async function restartRun(pending) {
  let problem;
  try {
    const tab = await chrome.tabs.get(pending.tabId);
    if (isTicketPage(tab.url, pending.eventId)) {
      await startRun(pending.tabId, pending.ticketCount, pending.email, pending.carried);
      return;
    }
    problem = "the tab was not on the ticket page";
  } catch (error) {
    problem = `the run could not be started in the tab (${error?.message ?? error})`;
  }

  const reason =
    `The ticketing site refused ${pending.carried.refused} searches. The page was reloaded, and ` +
    `${RESTART_WAIT_MS / 1000} seconds later ${problem}. Your entry to the site has most likely ` +
    "expired: join the waiting room and start again.";
  console.error("Arsenal extension: the run stopped.", reason);
  playRing("ended");
  notify("Arsenal session ended", reason);
  await showStopOnPage(pending.tabId, reason);
}

// Shows a failure of the service worker in the tab as a red banner, the same
// box the page flow shows when a run stops, so that every reason is read on
// the ticket page. A tab the extension may not write to, such as the site's
// waiting room, keeps only the console line and the desktop notice.
async function showStopOnPage(tabId, reason) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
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

function isTicketPage(url, eventId) {
  if (!url) {
    return false;
  }
  const address = new URL(url);
  const shown = address.pathname.match(/\/EDP\/Event\/Index\/(\d+)/)?.[1];
  return address.hostname === TICKET_HOST && Number(shown) === eventId;
}

// Starts the page flow in a tab. `carried` is null for a session you start
// from the toolbar, and holds the session's totals for a restart.
async function startRun(tabId, ticketCount, email, carried) {
  await chrome.scripting.executeScript({
    target: { tabId },
    func: (count, mail, totals) => {
      window.__arsenalTicketCount = count;
      window.__arsenalEmail = mail;
      window.__arsenalCarried = totals;
    },
    args: [ticketCount, email, carried],
  });

  await chrome.scripting.executeScript({
    target: { tabId },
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
    await startFromToolbar(tab);
  } catch (error) {
    const reason = `The run could not be started: ${error?.message ?? error}`;
    console.error("Arsenal extension: the run stopped.", reason);
    notify("Arsenal session did not start", reason);
    await showStopOnPage(tab.id, reason);
  }
});

async function startFromToolbar(tab) {
  // A start by hand replaces a restart that is still waiting for this tab.
  await chrome.alarms.clear(RESTART_PREFIX + tab.id);
  await chrome.storage.session.remove(RESTART_PREFIX + tab.id);

  const [promptInjection] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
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
    target: { tabId: tab.id },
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

  await startRun(tab.id, ticketCount, email, null);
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
