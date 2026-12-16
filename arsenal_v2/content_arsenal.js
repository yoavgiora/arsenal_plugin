// Page flow. The service worker injects this file into the ticket page after
// the prompts. It searches the ticket exchange until tickets are listed, locks
// them, adds them to the basket, and tells you. Every step waits for the
// site's own answer; the only deliberate wait is the pause between searches.
// The design is in docs/TICKET_EXTENSION.md.

// The rest between an answer with no tickets and the next search. The site
// accepts about 5 searches a minute; one every 13 seconds was never refused
// (measured 2026-12-13).
var PAUSE_MS = 13000;
// The run rests this long after a refused search. The next refused search
// reloads the page and restarts the run; after that reload the same rule
// applies once more, and then the next refused search ends the run. Refusals
// are kept to the minimum: at most four in each entry to the site.
var REFUSAL_REST_MS = 60000;
// Refused searches the run rests after, counted from the last reload.
var REFUSALS_ALLOWED = 1;
// How many times a session reloads the page and restarts in each entry to the
// site; a return from the waiting room starts the count again.
var RELOADS_ALLOWED = 1;
// The wait after a search the site answers with "the ticket exchange is
// closed for this event", and the number of such answers in a session that
// ends it (decided 2026-12-14).
var CLOSED_REST_MS = 60000;
var CLOSED_ALLOWED = 4;
// How many times a request that failed in transit is sent again.
var TRANSIENT_RETRIES = 3;
var SITE_ROOT = "/arsenal";
var BASKET_PAGE = "/arsenal/Checkout/Basket";
var PRICE_LIMITS = { MinimumPrice: 0, MaximumPrice: 10000000 };
// The page's toggle that decides whether ticket exchange seats are searched.
var EXCHANGE_TOGGLE_ID = "ResaleTicketsLabel";
var EXCHANGE_TOGGLE_LABEL = "Include Tickets Posted on Ticket Exchange";
// The price class the site uses for an adult ticket.
var ADULT_PRICE_CLASS = 1;

if (window.__arsenalRunActive) {
  window.alert("Arsenal extension: a run is already active in this tab.");
} else {
  window.__arsenalRunActive = true;
  // `void` keeps the run's promise from being the script's result: the
  // service worker's injection then ends when the run has started, not when
  // it is over.
  void runArsenalFlow(
    window.__arsenalTicketCount === 1 ? 1 : 2,
    window.__arsenalEmail,
    window.__arsenalCarried ?? null,
  ).finally(() => {
    window.__arsenalRunActive = false;
  });
}

// `carried` is null when you start a session from the toolbar. When the
// service worker starts a new run, after a reload or a return to the ticket
// page, it passes the session's totals so far and how the tab came back, and
// the session goes on: same start time, same counts.
async function runArsenalFlow(ticketCount, email, carried) {
  const run = {
    ticketCount,
    email,
    eventId: Number(location.pathname.match(/\/EDP\/Event\/Index\/(\d+)/)?.[1]),
    user: signedInUser(),
    startedAt: carried?.startedAt ?? Date.now(),
    checks: carried?.checks ?? 0,
    accepted: carried?.accepted ?? 0,
    refused: carried?.refused ?? 0,
    closed: carried?.closed ?? 0,
    reloads: carried?.reloads ?? 0,
    reentries: carried?.reentries ?? 0,
    refusedSinceReload: 0,
    stopRequested: false,
    // A session that got as far as searching ends with the ended ring; a
    // run that could not start only shows the reason in the banner.
    notifyOnStop: carried !== null,
  };
  const banner = createBanner(run);

  try {
    if (!run.eventId) {
      throw stopRun("This is not a ticket page: its address holds no event number.");
    }

    if (exchangeToggle() === "off") {
      throw stopRun(
        `The page's "${EXCHANGE_TOGGLE_LABEL}" toggle is off, so ticket exchange seats would not be searched. ` +
          "Turn it on and start again.",
      );
    }

    reportTotals(run);
    if (carried !== null) {
      // The ticket page sends its own search as it loads, so a new run waits
      // one pause before it asks the site anything.
      banner.show(`${carried.howBack ?? "The ticket page was loaded again."} Searching again after one pause.`);
      await waitInRun(run, PAUSE_MS);
    }

    const basketBefore = await basketCount();
    run.notifyOnStop = true;

    for (;;) {
      const areas = await searchUntilTickets(run, banner);
      const foundAt = performance.now();

      const locked = await lockResaleSeats(run, areas);
      if (locked === null) {
        banner.show("Someone else took the seats first. Searching again.");
        await waitInRun(run, PAUSE_MS);
        continue;
      }
      logTiming("seats locked", foundAt);

      await addLockedSeatsToBasket(run, locked);
      await confirmBasket(run, basketBefore);
      logTiming("basket confirmed", foundAt);
      break;
    }

    await announceBasket(run, banner);
  } catch (error) {
    announceStop(run, banner, error);
  }
}

// ---------------------------------------------------------------- search

// Searches the ticket exchange until it lists tickets, and returns the listed
// areas. One check is one search: the site counts every search against a small
// allowance, so the regular sale is not searched (decided 2026-12-13).
async function searchUntilTickets(run, banner) {
  const query = new URLSearchParams({
    AreSeatsTogether: String(run.ticketCount > 1),
    EventId: String(run.eventId),
    ...PRICE_LIMITS,
    Quantity: String(run.ticketCount),
    MarketType: "1",
  });

  for (;;) {
    // The page does not search the exchange while its toggle is off, and the
    // run does not go behind the page's back.
    const exchange = exchangeToggle();
    if (exchange === "off") {
      throw stopRun(`The page's "${EXCHANGE_TOGGLE_LABEL}" toggle was switched off during the run.`);
    }

    const sentAt = performance.now();
    const answer = await search(`/EDP/Seats/AvailableResale?${query}`);
    run.checks += 1;
    const answeredInMs = Math.round(performance.now() - sentAt);

    if (answer.refused) {
      run.refused += 1;
      run.refusedSinceReload += 1;
      reportTotals(run);
      console.warn(`Arsenal extension: check ${run.checks} refused with status ${answer.refused}`);
      await restAfterRefusal(run, banner, answer.refused);
      continue;
    }
    const closedReason = exchangeClosed(answer.json);
    if (closedReason !== null) {
      run.closed += 1;
      reportTotals(run);
      console.warn(`Arsenal extension: check ${run.checks} found the ticket exchange closed: ${closedReason}`);
      await restWhileClosed(run, banner, closedReason);
      continue;
    }
    if (!Array.isArray(answer.json)) {
      throw stopRun(
        `The search answered with something other than a list of areas: ${answerStart(answer.text)}`,
      );
    }
    run.accepted += 1;
    reportTotals(run);

    console.log(
      `Arsenal extension: check ${run.checks} answered in ${answeredInMs} ms, ` +
        `${answer.json.length} areas listed`,
    );
    if (answer.json.length > 0) {
      banner.show(`Tickets listed at check ${run.checks}. Taking them.`);
      return answer.json;
    }

    banner.show(
      `No tickets yet. Check ${run.checks} answered in ${answeredInMs} ms.` +
        (exchange === "absent" ? " The page shows no exchange toggle." : ""),
    );
    await waitInRun(run, PAUSE_MS);
  }
}

// One search. A refusal is returned, not thrown, so that the search loop can
// rest after it. Any other failure ends the run.
async function search(path) {
  try {
    return await siteRequest("GET", path);
  } catch (error) {
    if (error?.refusedStatus) {
      return { refused: error.refusedStatus };
    }
    throw error;
  }
}

// The site's reason when it answered a search with "the ticket exchange is
// closed for this event", or null for any other answer. The answer was seen on
// 2026-12-14: {"success":false,"errors":["Resale mode TicketExchange is
// disabled for resale for this event 3984."]}
function exchangeClosed(json) {
  if (json?.success !== false || !Array.isArray(json.errors)) {
    return null;
  }
  const reason = json.errors.find((error) => /disabled for resale/i.test(String(error)));
  return reason === undefined ? null : String(reason);
}

// While the ticket exchange is closed for the game, each closed answer waits
// one minute before the next search. The closed answer that reaches the limit
// ends the session.
async function restWhileClosed(run, banner, closedReason) {
  if (run.closed >= CLOSED_ALLOWED) {
    throw stopRun(
      `The ticket exchange stayed closed for this game: the site answered ${run.closed} searches, ` +
        `a minute apart, that it is closed ("${closedReason}"). Start again when the club reopens it.`,
    );
  }
  banner.show(
    `The ticket exchange is closed for this game (check ${run.checks}, ` +
      `${run.closed} of ${CLOSED_ALLOWED}). Searching again in ${CLOSED_REST_MS / 1000} seconds.`,
  );
  await waitInRun(run, CLOSED_REST_MS);
}

// A refused search gets one long rest. The next refused search reloads the
// page and restarts the run. After that reload the rule runs once more, and
// its second refused search ends the run.
async function restAfterRefusal(run, banner, refusedStatus) {
  const canReload = run.reloads < RELOADS_ALLOWED;

  if (run.refusedSinceReload <= REFUSALS_ALLOWED) {
    banner.show(
      `The site refused check ${run.checks} (status ${refusedStatus}). ` +
        `Resting ${REFUSAL_REST_MS / 1000} seconds; the next refusal ` +
        (canReload ? "reloads the page." : "ends the run."),
    );
    await waitInRun(run, REFUSAL_REST_MS);
    return;
  }

  if (canReload) {
    await reloadAndRestart(run, banner, refusedStatus);
  }
  throw stopRun(
    `The ticketing site refused ${run.refused} searches (status ${refusedStatus}), ` +
      "and reloading the page did not help. Your entry to the site has most likely expired: " +
      "reload the ticket page, join the waiting room, and start again.",
  );
}

// Asks the service worker to reload this tab. When the ticket page has loaded
// again, or the tab is back on it from the waiting room, the service worker
// starts a new run with the same ticket count and email. The reload ends this
// page flow, so the function returns only by throwing.
async function reloadAndRestart(run, banner, refusedStatus) {
  banner.show(
    `The site refused check ${run.checks} too (status ${refusedStatus}). ` +
      "Reloading the page; a new run starts when the ticket page has loaded again.",
  );
  const answer = await askWorker({
    action: "reloadAndRestart",
    carried: { ...sessionTotals(run), reloads: run.reloads + 1 },
  });
  if (!answer.ok) {
    throw stopRun(
      `The ticketing site refused ${run.refused} searches (status ${refusedStatus}), ` +
        `and the page could not be reloaded: ${answer.error}`,
    );
  }
  // The service worker reloads the tab once it has answered.
  await new Promise(() => {});
}

// The session's totals as the monitor shows them and the service worker keeps
// them for the next run.
function sessionTotals(run) {
  return {
    startedAt: run.startedAt,
    checks: run.checks,
    accepted: run.accepted,
    refused: run.refused,
    closed: run.closed,
    reloads: run.reloads,
    reentries: run.reentries,
  };
}

// Hands the totals to the service worker after every check, so that a new
// run after a bump carries them on.
function reportTotals(run) {
  void askWorker({ action: "sessionUpdate", totals: sessionTotals(run) });
}

// The state of the page's "Include Tickets Posted on Ticket Exchange" toggle:
// "on", "off", or "absent" when the page does not show it.
function exchangeToggle() {
  const toggle = document.getElementById(EXCHANGE_TOGGLE_ID);
  if (!toggle) {
    return "absent";
  }
  return toggle.checked ? "on" : "off";
}

// ------------------------------------------------- ticket exchange seats

// Asks the site to lock seats in each listed area in turn. Returns the lock,
// or null when every area was taken by someone else first.
async function lockResaleSeats(run, areas) {
  for (const area of areas) {
    for (const band of area.PriceBands ?? []) {
      const answer = await siteRequest("POST", "/EDP/BestAvailable/ResaleSeats", {
        EventId: run.eventId,
        Quantity: run.ticketCount,
        AreSeatsTogether: run.ticketCount > 1,
        AreaId: area.AreaId,
        PriceBandId: band.PriceBandCode,
        SeatAttributeIds: [],
        ...PRICE_LIMITS,
        IsGeneralAdmissionEnabled: false,
      });

      const seats = answer.json?.LockedSeats ?? [];
      if (answer.status === 200 && seats.length === run.ticketCount) {
        return { areaId: area.AreaId, seats };
      }

      console.log(
        `Arsenal extension: no lock in area ${area.AreaId}, status ${answer.status}, ` +
          `${seats.length} of ${run.ticketCount} seats: ${answer.text.slice(0, 200)}`,
      );
      if (seats.length > 0) {
        await releaseLocks(run);
      }
    }
  }

  return null;
}

async function addLockedSeatsToBasket(run, locked) {
  const answer = await siteRequest("PUT", "/EDP/BestAvailable/ResaleSeats", {
    EventId: run.eventId,
    Seats: locked.seats.map((seat) => ({ Id: seat.Id, PriceClassId: priceClassFor(seat) })),
    AreaId: locked.areaId,
  });

  if (answer.status !== 200) {
    await releaseLocks(run);
    throw stopRun(
      `The site locked the seats but refused to put them in the basket (status ${answer.status}). ` +
        "The lock was released.",
    );
  }
}

function priceClassFor(seat) {
  const prices = seat.Prices ?? [];
  const adult = prices.find((price) => price.PriceType === ADULT_PRICE_CLASS);
  return (adult ?? prices[0])?.PriceType ?? ADULT_PRICE_CLASS;
}

// Gives locked seats back, so they are not held from other supporters.
async function releaseLocks(run) {
  await siteRequest("DELETE", "/EDP/BestAvailable/PurgeLocks", { eventId: run.eventId });
}

// ---------------------------------------------------------------- basket

async function basketCount() {
  const answer = await siteRequest("POST", "/Checkout/Basket/ItemsCount");
  if (typeof answer.json !== "number") {
    throw stopRun(`The site did not answer with a basket count: ${answerStart(answer.text)}`);
  }
  return answer.json;
}

// The site's own count is the proof that the tickets are in the basket.
async function confirmBasket(run, basketBefore) {
  const count = await basketCount();
  if (count < basketBefore + run.ticketCount) {
    throw stopRun(
      `The site accepted the seats, but the basket holds ${count} items where ` +
        `${basketBefore + run.ticketCount} were expected. Check the basket by hand.`,
    );
  }
}

async function basketMinutesLeft() {
  const answer = await siteRequest("POST", "/Checkout/BasketTimer/RedesignSummaryTimer");
  const seconds = answer.json?.SecondsRemaining;
  return typeof seconds === "number" ? Math.floor(seconds / 60) : null;
}

// --------------------------------------------------------- site requests

// Sends one request to the ticketing site from the signed-in page and returns
// its status, text, and parsed JSON. A failure in transit is sent again with a
// growing wait and then ends the run; a refusal ends the run at once.
async function siteRequest(method, path, body) {
  let lastFailure = "";

  for (let attempt = 0; attempt <= TRANSIENT_RETRIES; attempt += 1) {
    if (attempt > 0) {
      await sleep(500 * 2 ** attempt);
    }

    let response;
    try {
      response = await fetch(SITE_ROOT + path, {
        method,
        headers: {
          "X-Requested-With": "XMLHttpRequest",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      lastFailure = String(error);
      continue;
    }

    if (response.status >= 500) {
      lastFailure = `status ${response.status}`;
      continue;
    }
    if (response.status === 401 || response.status === 403 || response.status === 429) {
      const refusal = stopRun(
        `The ticketing site refused ${requestName(method, path)} (status ${response.status}).`,
      );
      refusal.refusedStatus = response.status;
      throw refusal;
    }

    const text = await response.text();
    const isPage = (response.headers.get("content-type") ?? "").includes("text/html");
    if (response.redirected || isPage) {
      throw stopRun(
        `The ticketing site answered ${requestName(method, path)} with a page in place of data ` +
          `(${response.url}). The sign-in has most likely lapsed, or the site moved you to its queue.`,
      );
    }

    let json = null;
    try {
      json = text === "" ? null : JSON.parse(text);
    } catch (error) {
      json = null;
    }
    return { status: response.status, text, json };
  }

  throw stopRun(
    `The ticketing site could not be reached after ${TRANSIENT_RETRIES + 1} tries ` +
      `(${requestName(method, path)}: ${lastFailure}).`,
  );
}

// A request as the stop reason names it: the method and the address without
// its query.
function requestName(method, path) {
  return `${method} ${SITE_ROOT}${path.split("?")[0]}`;
}

// The start of a site answer, for a stop reason.
function answerStart(text) {
  return text === "" ? "an empty answer" : `"${text.slice(0, 200)}"`;
}

// ------------------------------------------------------------ announcing

// The one email of a session is sent here: only tickets in the basket are
// worth an email (decided 2026-12-13).
async function announceBasket(run, banner) {
  // Tickets in the basket end the session before the tab moves to the basket
  // page, so that the move does not bring the tab back to the ticket page.
  await endSession("tickets in the basket");
  const minutes = await basketMinutesLeft().catch(() => null);
  const held = minutes === null ? "" : ` They are held for ${minutes} minutes.`;
  const tickets = run.ticketCount === 1 ? "1 ticket is" : `${run.ticketCount} tickets are`;
  const summary = `${tickets} in the basket.${held}`;

  banner.show(summary, "success");
  playRing("win", banner);
  notifyDesktop("Arsenal tickets in the basket", summary);
  const mail = await sendEmail(
    run.email,
    `Arsenal tickets in basket: ${run.user}`,
    `${eventName()}: ${summary}\n\nCheck out now: ${location.origin}${BASKET_PAGE}\n\n` +
      sessionSummary(run),
  );
  if (!mail.ok) {
    banner.show(`${summary} The email could not be sent: ${mail.error}`, "success");
    console.error("Arsenal extension: the email could not be sent", mail);
  }

  location.assign(BASKET_PAGE);
}

// A session that ends without tickets is told by the ended ring, the red
// banner, and a desktop notice. No email is sent.
function announceStop(run, banner, error) {
  const reason = error?.isStopRun ? error.message : `The extension failed: ${error?.stack ?? error}`;
  console.error("Arsenal extension: the run stopped.", reason);
  banner.show(`The run stopped. ${reason}`, "stopped");
  void endSession(error?.quiet ? "you pressed Stop" : reason);

  if (error?.quiet || !run.notifyOnStop) {
    return;
  }
  playRing("ended", banner);
  notifyDesktop("Arsenal session ended", reason);
}

// The closing lines of the email: who, how long the session ran, and how
// many searches were sent and refused.
function sessionSummary(run) {
  const seconds = Math.floor((Date.now() - run.startedAt) / 1000);
  return (
    `Signed-in user: ${run.user}\n` +
    `Time active: ${Math.floor(seconds / 60)} min ${seconds % 60} s\n` +
    `Attempts: ${run.checks}\n` +
    `Failures: ${run.refused}\n` +
    `Exchange closed: ${run.closed}\n` +
    `Re-entries: ${run.reentries}`
  );
}

function stopRun(message, options = {}) {
  const error = new Error(message);
  error.isStopRun = true;
  error.quiet = Boolean(options.quiet);
  return error;
}

// Tells the service worker that the session is over for good: no new run
// starts in the tab afterwards.
function endSession(outcome) {
  return askWorker({ action: "endSession", outcome });
}

function sendEmail(email, subject, body) {
  return askWorker({ action: "sendEmail", email, subject, body });
}

function notifyDesktop(title, message) {
  askWorker({ action: "notify", title, message });
}

// Plays the "win" or the "ended" ring. The service worker plays it, so the
// sound does not depend on the page and outlasts a move to the basket page.
function playRing(kind, banner) {
  askWorker({ action: "ring", kind }).then((answer) => {
    if (!answer.ok) {
      console.warn(`Arsenal extension: the "${kind}" ring could not be played`, answer.error);
      banner.note(`The ${kind} ring could not be played: ${answer.error}`);
    }
  });
}

// Sends one message to the service worker and settles with its answer. A
// message that could not be delivered settles as a failure, never throws.
function askWorker(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(response ?? { ok: false, error: "no answer from the service worker" });
    });
  });
}

function createBanner(run) {
  document.getElementById("arsenal-extension-banner")?.remove();

  const box = document.createElement("div");
  box.id = "arsenal-extension-banner";
  box.style.cssText =
    "position:fixed;top:12px;right:12px;z-index:2147483647;box-sizing:border-box;" +
    "width:min(860px,calc(100vw - 24px));padding:24px 28px;" +
    "border-radius:12px;font:26px/1.35 system-ui,sans-serif;color:#fff;background:#1f2937;" +
    "box-shadow:0 6px 24px rgba(0,0,0,.4)";
  const text = document.createElement("div");
  text.style.cssText = "white-space:pre-wrap;overflow-wrap:anywhere";
  // The monitor: time active, the count of accepted, refused, and closed
  // searches, and the times the session came back from the waiting room.
  const monitor = document.createElement("div");
  monitor.id = "arsenal-extension-monitor";
  monitor.style.cssText =
    "margin-top:16px;padding-top:16px;border-top:2px solid rgba(255,255,255,.25);" +
    "font-size:34px;font-weight:600;font-variant-numeric:tabular-nums";
  const showMonitor = () => {
    const seconds = Math.floor((Date.now() - run.startedAt) / 1000);
    const clock =
      (seconds >= 3600 ? `${Math.floor(seconds / 3600)}:` : "") +
      `${String(Math.floor((seconds % 3600) / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
    monitor.textContent =
      `Active ${clock} · Accepted ${run.accepted} · Refused ${run.refused} · Closed ${run.closed}` +
      ` · Re-entered ${run.reentries}`;
  };
  showMonitor();
  const monitorTimer = window.setInterval(showMonitor, 1000);
  const stop = document.createElement("button");
  stop.type = "button";
  stop.textContent = "Stop";
  stop.style.cssText =
    "margin-top:16px;padding:8px 28px;border:0;border-radius:8px;cursor:pointer;font:inherit";
  stop.addEventListener("click", () => {
    run.stopRequested = true;
    stop.disabled = true;
    // The session ends at the click, before the run notices it, so that a
    // move of the tab in between does not start a new run.
    void endSession("you pressed Stop");
  });
  const note = document.createElement("div");
  note.style.cssText = "margin-top:12px;color:#fde68a";
  note.hidden = true;
  box.append(text, monitor, note, stop);
  document.documentElement.append(box);

  const colors = { searching: "#1f2937", success: "#15803d", stopped: "#b91c1c" };
  const banner = {
    note(message) {
      note.textContent = message;
      note.hidden = false;
    },
    show(message, state = "searching") {
      text.textContent = `Arsenal extension: ${message}`;
      box.style.background = colors[state];
      stop.hidden = state !== "searching";
      showMonitor();
      // The run is over in every other state, so the monitor stays as it ended.
      if (state !== "searching") {
        window.clearInterval(monitorTimer);
      }
    },
  };
  banner.show(`Searching for ${run.ticketCount === 1 ? "1 ticket" : `${run.ticketCount} tickets together`}.`);
  return banner;
}

// The signed-in supporter as the page's account menu names them: the first
// name and the membership number.
function signedInUser() {
  const read = (selector) => document.querySelector(selector)?.textContent?.trim().replace(/\s+/g, " ") || "";
  const name = read(".myaccount__user");
  const membership = read(".myaccount__membership");
  if (!name && !membership) {
    return "user not shown by the page";
  }
  return [name, membership && `member ${membership}`].filter(Boolean).join(", ");
}

function eventName() {
  // The page's only h1 belongs to a hidden dialog; the game name is this heading.
  const name = document.querySelector(".eventinfo__name")?.textContent?.trim().replace(/\s+/g, " ");
  return name || `Game ${location.pathname.match(/\/EDP\/Event\/Index\/(\d+)/)?.[1] ?? "unknown"}`;
}

function logTiming(what, sinceMs) {
  console.log(`Arsenal extension: ${what} ${Math.round(performance.now() - sinceMs)} ms after the tickets were listed`);
}

// A timed wait of the search loop. It ends early, and ends the run, when you
// press Stop.
async function waitInRun(run, milliseconds) {
  const until = performance.now() + milliseconds;
  for (;;) {
    if (run.stopRequested) {
      throw stopRun("You stopped the run.", { quiet: true });
    }
    const left = until - performance.now();
    if (left <= 0) {
      return;
    }
    await sleep(Math.min(left, 200));
  }
}

function sleep(milliseconds) {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}
