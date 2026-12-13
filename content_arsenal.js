// Page flow. The service worker injects this file into the ticket page after
// the prompts. It searches the ticket exchange until tickets are listed, locks
// them, adds them to the basket, and tells you. Every step waits for the
// site's own answer; the only deliberate wait is the pause between searches.
// The design is in docs/TICKET_EXTENSION.md.

// The rest between an answer with no tickets and the next search. The site
// accepts about 5 searches a minute; one every 13 seconds was never refused
// (measured 2026-12-13).
var PAUSE_MS = 13000;
// The run rests this long after its first refused search. A second refused
// search ends the run: refusals are kept to the minimum, and a refusal that
// outlasts the rest means the entry to the site has expired.
var REFUSAL_REST_MS = 60000;
var REFUSALS_ALLOWED = 1;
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
// The two rings, told apart by ear: a quick rising chime when the tickets are
// in the basket, a slow falling buzz when the session ends without tickets.
// The notes, in hertz, play one after the other; the phrase plays `rounds`
// times with a gap between rounds.
var RINGS = {
  win: {
    wave: "triangle",
    notes: [523.25, 659.25, 783.99, 1046.5],
    noteSeconds: 0.16,
    gapSeconds: 0.25,
    rounds: 3,
    volume: 0.6,
  },
  ended: {
    wave: "sawtooth",
    notes: [392.0, 311.13, 233.08],
    noteSeconds: 0.4,
    gapSeconds: 0.4,
    rounds: 2,
    volume: 0.3,
  },
};

if (window.__arsenalRunActive) {
  window.alert("Arsenal extension: a run is already active in this tab.");
} else {
  window.__arsenalRunActive = true;
  runArsenalFlow(window.__arsenalTicketCount === 1 ? 1 : 2, window.__arsenalEmail).finally(() => {
    window.__arsenalRunActive = false;
  });
}

async function runArsenalFlow(ticketCount, email) {
  const run = {
    ticketCount,
    email,
    eventId: Number(location.pathname.match(/\/EDP\/Event\/Index\/(\d+)/)?.[1]),
    user: signedInUser(),
    startedAt: Date.now(),
    checks: 0,
    accepted: 0,
    refused: 0,
    stopRequested: false,
    notifyOnStop: false,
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

    const basketBefore = await basketCount();
    run.notifyOnStop = true;
    announceStart(run, banner);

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
    await announceStop(run, banner, error);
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
      console.warn(`Arsenal extension: check ${run.checks} refused with status ${answer.refused}`);
      await restAfterRefusal(run, banner, answer.refused);
      continue;
    }
    if (!Array.isArray(answer.json)) {
      throw stopRun("The search answered with something other than a list of areas.");
    }
    run.accepted += 1;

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

// The first refused search of a run gets one long rest. The next refused
// search, whenever it comes, ends the run.
async function restAfterRefusal(run, banner, refusedStatus) {
  if (run.refused > REFUSALS_ALLOWED) {
    throw stopRun(
      `The ticketing site refused a search for the ${run.refused === 2 ? "second" : `${run.refused}th`} time ` +
        `(status ${refusedStatus}). Your entry to the site has most likely expired: ` +
        "reload the ticket page, join the waiting room, and start again.",
    );
  }

  banner.show(
    `The site refused check ${run.checks} (status ${refusedStatus}). ` +
      `Resting ${REFUSAL_REST_MS / 1000} seconds; the next refusal ends the run.`,
  );
  await waitInRun(run, REFUSAL_REST_MS);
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
    throw stopRun("The site did not answer with a basket count.");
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
      const refusal = stopRun(`The ticketing site refused the request (status ${response.status}).`);
      refusal.refusedStatus = response.status;
      throw refusal;
    }

    const text = await response.text();
    const isPage = (response.headers.get("content-type") ?? "").includes("text/html");
    if (response.redirected || isPage) {
      throw stopRun(
        "The ticketing site answered with a page in place of data. " +
          "The sign-in has most likely lapsed, or the site moved you to its queue.",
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
      `(${method} ${path.split("?")[0]}: ${lastFailure}).`,
  );
}

// ------------------------------------------------------------ announcing

// Tells you by email that a run has begun, and for which signed-in user.
// The run does not wait for the email; a failure shows in the banner's
// monitor line and in the console.
function announceStart(run, banner) {
  const tickets = run.ticketCount === 1 ? "1 ticket" : `${run.ticketCount} tickets together`;
  sendEmail(
    run.email,
    `Arsenal session started: ${run.user}`,
    `${eventName()}: searching the ticket exchange for ${tickets}.\n\n` +
      `Signed-in user: ${run.user}\nStarted: ${new Date(run.startedAt).toLocaleString()}`,
  ).then((mail) => {
    if (!mail.ok) {
      banner.note(`The start email could not be sent: ${mail.error}`);
      console.error("Arsenal extension: the start email could not be sent", mail);
    }
  });
}

async function announceBasket(run, banner) {
  const minutes = await basketMinutesLeft().catch(() => null);
  const held = minutes === null ? "" : ` They are held for ${minutes} minutes.`;
  const tickets = run.ticketCount === 1 ? "1 ticket is" : `${run.ticketCount} tickets are`;
  const summary = `${tickets} in the basket.${held}`;

  banner.show(summary, "success");
  const ringEnded = playRing("win");
  notifyDesktop("Arsenal tickets in the basket", summary);
  const mail = await sendEmail(
    run.email,
    `Arsenal tickets in basket: ${run.user}`,
    `${eventName()}: ${summary}\n\nCheck out now: ${location.origin}${BASKET_PAGE}\n\n` +
      sessionSummary(run, "tickets in the basket"),
  );
  if (!mail.ok) {
    banner.show(`${summary} The email could not be sent: ${mail.error}`, "success");
    console.error("Arsenal extension: the email could not be sent", mail);
  }

  // Leaving the page cuts the sound, so the basket page opens once the win
  // ring has played out.
  await ringEnded;
  location.assign(BASKET_PAGE);
}

async function announceStop(run, banner, error) {
  const reason = error?.isStopRun ? error.message : `The extension failed: ${error?.stack ?? error}`;
  console.error("Arsenal extension: the run stopped.", reason);
  banner.show(`The run stopped. ${reason}`, "stopped");

  if (error?.quiet || !run.notifyOnStop) {
    return;
  }
  playRing("ended");
  notifyDesktop("Arsenal session ended", reason);
  const mail = await sendEmail(
    run.email,
    `Arsenal session ended: ${run.user}`,
    `${eventName()}: the session ended without tickets.\n\n${reason}\n\n` +
      sessionSummary(run, "no tickets"),
  );
  if (!mail.ok) {
    console.error("Arsenal extension: the email could not be sent", mail);
  }
}

// The closing lines of both emails that end a session: who, how it ended,
// how long it ran, and how many searches were sent and refused.
function sessionSummary(run, outcome) {
  const seconds = Math.floor((Date.now() - run.startedAt) / 1000);
  return (
    `Signed-in user: ${run.user}\n` +
    `Session ended with: ${outcome}\n` +
    `Time active: ${Math.floor(seconds / 60)} min ${seconds % 60} s\n` +
    `Attempts: ${run.checks}\n` +
    `Failures: ${run.refused}`
  );
}

function stopRun(message, options = {}) {
  const error = new Error(message);
  error.isStopRun = true;
  error.quiet = Boolean(options.quiet);
  return error;
}

function sendEmail(email, subject, body) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ action: "sendEmail", email, subject, body }, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(response ?? { ok: false, error: "no answer from the service worker" });
    });
  });
}

function notifyDesktop(title, message) {
  chrome.runtime.sendMessage({ action: "notify", title, message }, () => {
    // Reading lastError keeps Chrome from logging an unchecked error.
    void chrome.runtime.lastError;
  });
}

// Plays the "win" or the "ended" ring. Chrome only lets a page play sound
// after you have interacted with it, so a ring is an addition to the banner,
// the desktop notice, and the email. The promise settles when the ring's own
// length has passed, whether or not Chrome let it sound.
function playRing(kind) {
  const ring = RINGS[kind];
  const roundSeconds = ring.notes.length * ring.noteSeconds + ring.gapSeconds;
  try {
    const audio = new AudioContext();
    for (let round = 0; round < ring.rounds; round += 1) {
      ring.notes.forEach((hertz, index) => {
        const start = audio.currentTime + round * roundSeconds + index * ring.noteSeconds;
        const end = start + ring.noteSeconds;
        const oscillator = audio.createOscillator();
        const volume = audio.createGain();
        oscillator.type = ring.wave;
        oscillator.frequency.value = hertz;
        // Each note fades out, so the notes are heard apart and do not click.
        volume.gain.setValueAtTime(ring.volume, start);
        volume.gain.exponentialRampToValueAtTime(0.001, end);
        oscillator.connect(volume).connect(audio.destination);
        oscillator.start(start);
        oscillator.stop(end);
      });
    }
  } catch (error) {
    console.warn(`Arsenal extension: the "${kind}" ring could not be played`, error);
    return Promise.resolve();
  }
  return sleep(ring.rounds * roundSeconds * 1000);
}

function createBanner(run) {
  document.getElementById("arsenal-extension-banner")?.remove();

  const box = document.createElement("div");
  box.id = "arsenal-extension-banner";
  box.style.cssText =
    "position:fixed;top:12px;right:12px;z-index:2147483647;max-width:420px;padding:12px 14px;" +
    "border-radius:8px;font:14px/1.4 system-ui,sans-serif;color:#fff;background:#1f2937;" +
    "box-shadow:0 4px 16px rgba(0,0,0,.35)";
  const text = document.createElement("div");
  // The monitor: time active and the count of accepted and refused searches.
  const monitor = document.createElement("div");
  monitor.id = "arsenal-extension-monitor";
  monitor.style.cssText =
    "margin-top:8px;padding-top:8px;border-top:1px solid rgba(255,255,255,.25);" +
    "font-variant-numeric:tabular-nums";
  const showMonitor = () => {
    const seconds = Math.floor((Date.now() - run.startedAt) / 1000);
    const clock =
      (seconds >= 3600 ? `${Math.floor(seconds / 3600)}:` : "") +
      `${String(Math.floor((seconds % 3600) / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
    monitor.textContent = `Active ${clock} · Accepted ${run.accepted} · Refused ${run.refused}`;
  };
  showMonitor();
  const monitorTimer = window.setInterval(showMonitor, 1000);
  const stop = document.createElement("button");
  stop.type = "button";
  stop.textContent = "Stop";
  stop.style.cssText =
    "margin-top:8px;padding:4px 12px;border:0;border-radius:4px;cursor:pointer;font:inherit";
  stop.addEventListener("click", () => {
    run.stopRequested = true;
    stop.disabled = true;
  });
  const note = document.createElement("div");
  note.style.cssText = "margin-top:6px;color:#fde68a";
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
