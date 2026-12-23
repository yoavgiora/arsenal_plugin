// Page steps. The service worker injects this file into the game's ticket page
// at the start of each run, and then calls one step at a time by name, from
// flow.js, through `inPage` in tab.js. Each step does one thing in the page and
// returns its answer: it sends one of the site's own requests from the
// signed-in page, reads the page, or shows the banner. The story of what is
// called when is in flow.js; the design is in docs/TICKET_EXTENSION.md.
//
// A step never throws to the service worker: `run` turns a failure into an
// answer that names it. flow.js counts a timeout as a failed check, and ends
// the session loudly with any other reason.

(() => {
  // A second injection into the same page keeps the steps it already has.
  if (window.arsenalPageSteps) {
    return;
  }

  // How many times a request that failed in transit is sent again.
  const TRANSIENT_RETRIES = 3;
  const SITE_ROOT = "/arsenal";
  const PRICE_LIMITS = { MinimumPrice: 0, MaximumPrice: 10000000 };
  // The page's toggle that decides whether ticket exchange seats are searched.
  const EXCHANGE_TOGGLE_ID = "ResaleTicketsLabel";
  // The price class the site uses for an adult ticket.
  const ADULT_PRICE_CLASS = 1;
  const BANNER_ID = "arsenal-extension-banner";
  const BASKET_PAGE = "/arsenal/Checkout/Basket";

  const steps = {
    readTicketPage,
    readEventConfig,
    sendSearchLockAndBasketRequests,
    sendBasketCountRequest,
    sendBasketTimerRequest,
    readBasketSeats,
    showBanner,
    openBasketPage,
  };

  // The check step, the one step that can take seats.
  const CHECK_STEP = "sendSearchLockAndBasketRequests";

  // A check given up at its limit while it was still running, as
  // { done, outcome }: `done` settles with its answer, kept in `outcome`.
  // Its lock and basket requests are not cut off (a lock is never left held),
  // so it may still put seats in the basket after the give-up. Until it ends,
  // the next check sends nothing: it waits for this one and answers won when
  // this one took the tickets, so that seats are never taken unseen and two
  // checks never run at once (2026-12-17).
  let givenUpCheck = null;

  window.arsenalPageSteps = {
    // Runs one step and settles with { ok: true, value } or { ok: false, error },
    // within `limitMs`, a minute: a step still going then answers
    // { ok: false, timedOut: true }, so that the service worker's call into
    // the page always ends (Chrome stops a service worker whose call to an
    // extension API runs over 5 minutes). `counted` tells the service worker
    // how far a failed check got, so its totals count it as the page flow did.
    async run(name, args, limitMs = 60 * 1000) {
      const isCheck = name === CHECK_STEP;
      let step;
      if (isCheck && givenUpCheck?.outcome) {
        // The check given up earlier has ended. Seats it took are reported;
        // otherwise this check searches as usual.
        const { outcome } = givenUpCheck;
        givenUpCheck = null;
        if (!outcome.ok) {
          console.warn(`Arsenal extension: the check given up earlier ended with: ${outcome.error}`);
        }
        step = outcome.ok && outcome.value?.won ? Promise.resolve(outcome) : settle(name, args);
      } else if (isCheck && givenUpCheck) {
        // The check given up earlier is still running: this check waits for it.
        step = givenUpCheck.done.then((outcome) => {
          if (outcome.ok && outcome.value?.won) return outcome;
          if (!outcome.ok) console.warn(`Arsenal extension: the check given up earlier ended with: ${outcome.error}`);
          return { ok: true, value: { earlierCheckEnded: true, waitFromMsAgo: 0 } };
        });
      } else {
        step = settle(name, args);
      }

      let timer;
      const limit = new Promise((resolve) => {
        timer = window.setTimeout(
          () =>
            resolve({ ok: false, timedOut: true, error: `The page step ${name} gave no answer within ${limitMs / 1000} seconds.` }),
          limitMs,
        );
      });
      try {
        const answer = await Promise.race([step, limit]);
        if (isCheck && answer.timedOut && !givenUpCheck) {
          const record = { done: step, outcome: null };
          step.then((outcome) => {
            record.outcome = outcome;
          });
          givenUpCheck = record;
        } else if (isCheck && !answer.timedOut) {
          givenUpCheck = null;
        }
        return answer;
      } finally {
        window.clearTimeout(timer);
      }
    },
  };

  // Runs one step by name and settles with its answer; never rejects.
  async function settle(name, args) {
    try {
      return { ok: true, value: await steps[name](...args) };
    } catch (error) {
      const reason = error?.isStopRun ? error.message : `The extension failed: ${error?.stack ?? error}`;
      return { ok: false, error: reason, counted: error?.counted ?? null };
    }
  }

  // ------------------------------------------------------------ reading the page

  // What a run reads from the page at its start: the exchange toggle, the
  // signed-in user, and the game's name and when and where it is played, for
  // the emails.
  function readTicketPage() {
    return { toggle: readExchangeToggle(), user: readSignedInUser(), game: readGameName(), when: readGameWhen() };
  }

  // The state of the page's "Include Tickets Posted on Ticket Exchange" toggle:
  // "on", "off", or "absent" when the page does not show it.
  function readExchangeToggle() {
    const toggle = document.getElementById(EXCHANGE_TOGGLE_ID);
    if (!toggle) {
      return "absent";
    }
    return toggle.checked ? "on" : "off";
  }

  // The signed-in supporter as the page's account menu names them: the first
  // name and the membership number.
  function readSignedInUser() {
    const read = (selector) => document.querySelector(selector)?.textContent?.trim().replace(/\s+/g, " ") || "";
    const name = read(".myaccount__user");
    const membership = read(".myaccount__membership");
    if (!name && !membership) {
      return "user not shown by the page";
    }
    return [name, membership && `member ${membership}`].filter(Boolean).join(", ");
  }

  // The date, time and ground under the game's name, such as "Sun 10 January
  // 2027, 14:00 • Emirates Stadium": the text of the date line before its
  // links. Empty when the page does not show it.
  function readGameWhen() {
    const line = document.querySelector(".eventinfo__date");
    if (!line) {
      return "";
    }
    const text = [...line.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent)
      .join(" ");
    return text.replace(/\s+/g, " ").replace(/\s*•\s*/g, " • ").trim();
  }

  function readGameName() {
    // The page's only h1 belongs to a hidden dialog; the game name is this heading.
    const name = document.querySelector(".eventinfo__name")?.textContent?.trim().replace(/\s+/g, " ");
    return name || `Game ${location.pathname.match(/\/EDP\/Event\/Index\/(\d+)/)?.[1] ?? "unknown"}`;
  }

  // The hidden element the config catcher (config_catcher.js) writes the
  // page's config answer into.
  const CONFIG_ELEMENT_ID = "arsenal-extension-config";

  // The game's blocks and price bands from the event's config, the answer
  // the page itself asks for as it loads, as the config catcher kept it. The
  // run sends no config request of its own: the site refused one with status
  // 403 (2026-12-19, your decision). Waits for the page's own answer, at most
  // `limitMs`, since a run can start while the page is still loading. Returns
  // { missing: true } when no copy is there by then: the page loaded before
  // the extension did, so the catcher was not in it.
  //
  // The search answer names an area by its id and a band by its code alone;
  // the config names both, in the terms the basket page uses (2026-12-19).
  // Otherwise returns { blocks, bands, prices, fee }:
  //   blocks  each area's block name by its id, { "1648": "42 Club Level" }
  //   bands   each band's name and adult face value by its code,
  //           { "31": { name: "Half Way Line Seats", price: "£382.00" } }
  //   prices  the same bands in the config's order, [{ band, price }], for
  //           the start email
  //   fee     the booking fee per ticket
  // A band with no adult price gives its highest. An answer with no areas
  // ends the session: without them the filter cannot tell which listings to
  // skip. An empty price list does not: the site sends none for a game not
  // on sale to the account, as for game 4008 on 2026-12-20, and the filter
  // skips by block name alone; bands and prices are then empty.
  async function readEventConfig(eventId, limitMs) {
    const element = await caughtConfig(eventId, limitMs);
    if (!element) {
      return { missing: true };
    }
    let config = null;
    try {
      config = JSON.parse(element.textContent);
    } catch (error) {
      config = null;
    }
    if (!Array.isArray(config?.Areas) || config.Areas.length === 0) {
      throw stopRun(`The event's config named no areas: ${answerStart(element.textContent)}`);
    }
    const prices = Array.isArray(config.Prices?.Prices) ? config.Prices.Prices : [];
    const bands = {};
    const adult = new Map();
    for (const price of prices) {
      const name = String(price.PriceCategoryDescription ?? "").trim();
      const isAdult = /adult$/i.test(String(price.PriceTypeDescription ?? "").trim());
      const kept = adult.get(name);
      if (!kept || (isAdult && !kept.isAdult) || (isAdult === kept.isAdult && price.Price > kept.value)) {
        adult.set(name, { isAdult, value: price.Price, price: price.PriceFormatted });
      }
      bands[String(price.PriceCategory)] = { name, price: adult.get(name).price };
    }
    return {
      blocks: blockNames(config),
      bands,
      prices: [...adult].map(([band, { price }]) => ({ band, price })),
      fee: prices[0]?.TicketFeeFormatted ?? "",
    };
  }

  // The catcher's element for this game, once the page's config answer has
  // arrived, or null when it has not by `limitMs`.
  function caughtConfig(eventId, limitMs) {
    const find = () => {
      const element = document.getElementById(CONFIG_ELEMENT_ID);
      return element?.dataset.eventId === String(eventId) ? element : null;
    };
    return new Promise((resolve) => {
      if (find()) {
        resolve(find());
        return;
      }
      const watcher = new MutationObserver(() => {
        if (find()) finish(find());
      });
      const timer = window.setTimeout(() => finish(null), limitMs);
      function finish(element) {
        watcher.disconnect();
        window.clearTimeout(timer);
        resolve(element);
      }
      watcher.observe(document.documentElement, { childList: true });
    });
  }

  // Each area's block name by the area's id. An area gives its block's
  // number, such as "42"; the config's block list names that number with its
  // level, "42 Club Level". When it gives more than one name for a number,
  // such as "1 Lower Tier" and "1 Lower Tier (The Touchline)", the shortest
  // is kept. An area with no such name, such as "Diamond Club", keeps its own.
  function blockNames(config) {
    const byNumber = {};
    for (const [name, numbers] of Object.entries(config.Attraction?.BlockInformation ?? {})) {
      for (const number of numbers ?? []) {
        const kept = byNumber[number];
        if (!kept || name.length < kept.length) byNumber[number] = name.trim();
      }
    }
    const blocks = {};
    for (const area of config.Areas) {
      const own = String(area.DisplayName ?? area.Name ?? "").trim();
      blocks[String(area.Id)] = byNumber[String(area.Name ?? "").trim()] ?? own;
    }
    return blocks;
  }

  // ------------------------------------------------ search, lock, basket

  // One check, and when it lists tickets, the whole taking of them: lock,
  // basket, basket count, back to back in this one call, as the page flow did
  // before 2026-12-16. Nothing goes back to the service worker between the
  // search answer and the lock: the lock decides who gets the seats (G1).
  //
  // Answers one of:
  //   { toggleOff: true }                         the exchange toggle is off; nothing was sent
  //   { failed: kind, detail, waitFromMsAgo }     a failed check, one of FAILED_CHECK below
  //   { noTickets: true, answeredInMs, toggle, waitFromMsAgo }
  //   { lost: true, waitFromMsAgo }               tickets were listed, someone else locked them first
  //   { filtered: [{ block, band, price }], waitFromMsAgo }  every listing was in a block or band the start file skips
  //   { won: true }                               the basket count rose by the tickets wanted
  // and, from `run` alone, while a check given up earlier was still running:
  //   { earlierCheckEnded: true, waitFromMsAgo }  it ended within this check's limit without tickets
  // `waitFromMsAgo` is how long before this answer went back the page had the
  // site's answer (the give-up, for a failed check with no answer; after the
  // locks, for a lost race), measured on the page's
  // monotonic clock, so the flow counts its pause from there, as the page flow
  // did.
  //
  // Every way a search can fail is answered as a failed check, never thrown,
  // so that the flow counts it in the run (R8, 2026-12-17). A failure of the
  // lock or basket requests is thrown with `counted`: "accepted", as the
  // search listed areas, so the totals count it as the page flow did.
  async function sendSearchLockAndBasketRequests({ eventId, ticketCount, check, basketBefore, searchTimeoutMs, blocks, bands, skip }) {
    // The page does not search the exchange while its toggle is off, and the
    // run does not go behind the page's back.
    const toggle = readExchangeToggle();
    if (toggle === "off") {
      return { toggleOff: true };
    }

    let counted = null;
    try {
      const sentAt = performance.now();
      const answer = await sendSearchRequest(eventId, ticketCount, searchTimeoutMs);
      const answeredAt = performance.now();
      const answeredInMs = Math.round(answeredAt - sentAt);
      const msAgo = (since) => performance.now() - since;

      const failed = (kind, detail) => ({ failed: kind, detail, waitFromMsAgo: msAgo(answeredAt) });

      if (answer.failed) {
        return failed(answer.failed, answer.detail);
      }
      const closedReason = exchangeClosed(answer.json);
      if (closedReason !== null) {
        return failed(FAILED_CHECK.closed, closedReason);
      }
      if (!Array.isArray(answer.json)) {
        return failed(
          FAILED_CHECK.badAnswer,
          `The search answered with something other than a list of areas: ${answerStart(answer.text)}`,
        );
      }
      counted = "accepted";
      console.log(
        `Arsenal extension: check ${check} answered in ${answeredInMs} ms, ${answer.json.length} areas listed`,
      );
      if (answer.json.length === 0) {
        return { noTickets: true, answeredInMs, toggle, waitFromMsAgo: msAgo(answeredAt) };
      }

      // Tickets are listed. Bands the start file skips are never locked; when
      // nothing else is listed, the flow tells you what was skipped.
      const { wanted, skipped } = filterListings(answer.json, blocks, bands, skip);
      if (wanted.length === 0) {
        console.log(`Arsenal extension: check ${check} listed only skipped bands: ${JSON.stringify(skipped)}`);
        return { filtered: skipped, waitFromMsAgo: msAgo(answeredAt) };
      }

      // Lock, basket, and basket count follow at once.
      showBanner({ message: `Tickets listed at check ${check}. Taking them.` });
      const foundAt = performance.now();
      const locked = await sendLockRequests(eventId, ticketCount, wanted);
      if (locked === null) {
        return { lost: true, waitFromMsAgo: 0 }; // the pause counts from the end of the locks
      }
      logTiming("seats locked", foundAt);

      await sendBasketRequest(eventId, locked);
      await confirmBasketCountRose(ticketCount, basketBefore);
      logTiming("basket confirmed", foundAt);
      return { won: true };
    } catch (error) {
      if (error && typeof error === "object") {
        error.counted = counted;
      }
      throw error;
    }
  }

  // Splits the listed areas into the ones whose price bands may be taken, with
  // only those bands, and the { block, band, price } of each band skipped, in
  // the config's terms. A band is skipped when its block's name or its own
  // name contains a `skip` entry, case aside, so that "Club Level" skips "42
  // Club Level" in every game (2026-12-19, your decision). An area the config
  // does not name is kept and may be taken: with no block name there is nothing
  // to test against the skip list, and the run would rather take an
  // unclassified seat than miss it (2026-12-23, your decision).
  function filterListings(areas, blocks, bands, skip) {
    const skips = skip.map((name) => name.toLowerCase());
    const named = (name) => skips.some((entry) => name.toLowerCase().includes(entry));
    const wanted = [];
    const skipped = [];
    for (const area of areas) {
      const block = blocks[String(area.AreaId)];
      const blockName = block ?? "";
      const kept = [];
      for (const band of area.PriceBands ?? []) {
        const known = bands[String(band.PriceBandCode)];
        const bandName = known?.name ?? `price band ${band.PriceBandCode}`;
        if (!named(blockName) && !named(bandName)) {
          kept.push(band);
        } else {
          skipped.push({ block: block ?? `area ${area.AreaId}, not in the event's config`, band: bandName, price: known?.price ?? "" });
        }
      }
      if (kept.length > 0) {
        wanted.push({ ...area, PriceBands: kept });
      }
    }
    return { wanted, skipped };
  }

  // The ways a search fails, as a failed check names them; flow.js counts each
  // kind in its own total.
  const FAILED_CHECK = {
    refused: "refused",         // the site refused the search: status 401, 403 or 429
    closed: "closed",           // the ticket exchange is closed for the game
    timedOut: "timedOut",       // no answer within `timeoutMs`: the search was given up
    unreachable: "unreachable", // a failure in transit on every try
    badAnswer: "badAnswer",     // a page, a redirect, or anything but a list of areas
  };

  // One search of the ticket exchange, for the wanted quantity only (R1). A
  // failure of the request is returned as { failed: kind, detail }, not
  // thrown, so that the flow counts it as a failed check. Only an error of the
  // extension itself is thrown.
  async function sendSearchRequest(eventId, ticketCount, timeoutMs) {
    const query = new URLSearchParams({
      AreSeatsTogether: String(ticketCount > 1),
      EventId: String(eventId),
      ...PRICE_LIMITS,
      Quantity: String(ticketCount),
      MarketType: "1",
    });
    try {
      return await siteRequest("GET", `/EDP/Seats/AvailableResale?${query}`, undefined, timeoutMs);
    } catch (error) {
      if (error?.refusedStatus) {
        return { failed: FAILED_CHECK.refused, detail: error.refusedStatus };
      }
      if (error?.timedOut) {
        return { failed: FAILED_CHECK.timedOut, detail: timeoutMs };
      }
      if (error?.unreachable) {
        return { failed: FAILED_CHECK.unreachable, detail: error.message };
      }
      if (error?.notData) {
        return { failed: FAILED_CHECK.badAnswer, detail: error.message };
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

  // Asks the site to lock seats in each listed area in turn. Returns the lock,
  // or null when every area was taken by someone else first. A partial lock is
  // released at once (R9).
  async function sendLockRequests(eventId, ticketCount, areas) {
    for (const area of areas) {
      for (const band of area.PriceBands ?? []) {
        const answer = await siteRequest("POST", "/EDP/BestAvailable/ResaleSeats", {
          EventId: eventId,
          Quantity: ticketCount,
          AreSeatsTogether: ticketCount > 1,
          AreaId: area.AreaId,
          PriceBandId: band.PriceBandCode,
          SeatAttributeIds: [],
          ...PRICE_LIMITS,
          IsGeneralAdmissionEnabled: false,
        });

        const seats = answer.json?.LockedSeats ?? [];
        if (answer.status === 200 && seats.length === ticketCount) {
          return { areaId: area.AreaId, seats };
        }

        console.log(
          `Arsenal extension: no lock in area ${area.AreaId}, status ${answer.status}, ` +
            `${seats.length} of ${ticketCount} seats: ${answer.text.slice(0, 200)}`,
        );
        if (seats.length > 0) {
          await sendReleaseLocksRequest(eventId);
        }
      }
    }
    return null;
  }

  // Gives locked seats back, so they are not held from other supporters.
  async function sendReleaseLocksRequest(eventId) {
    await siteRequest("DELETE", "/EDP/BestAvailable/PurgeLocks", { eventId });
  }

  // ---------------------------------------------------------------- basket

  // Asks the site to put the locked seats in the basket at the adult price. A
  // refusal releases the lock and ends the run.
  async function sendBasketRequest(eventId, locked) {
    const answer = await siteRequest("PUT", "/EDP/BestAvailable/ResaleSeats", {
      EventId: eventId,
      Seats: locked.seats.map((seat) => ({ Id: seat.Id, PriceClassId: priceClassFor(seat) })),
      AreaId: locked.areaId,
    });

    if (answer.status !== 200) {
      await sendReleaseLocksRequest(eventId);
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

  // The number of items the site says are in the basket.
  async function sendBasketCountRequest() {
    const answer = await siteRequest("POST", "/Checkout/Basket/ItemsCount");
    if (typeof answer.json !== "number") {
      throw stopRun(`The site did not answer with a basket count: ${answerStart(answer.text)}`);
    }
    return answer.json;
  }

  // The site's own count is the proof that the tickets are in the basket (R5).
  async function confirmBasketCountRose(ticketCount, basketBefore) {
    const count = await sendBasketCountRequest();
    if (count < basketBefore + ticketCount) {
      throw stopRun(
        `The site accepted the seats, but the basket holds ${count} items where ` +
          `${basketBefore + ticketCount} were expected. Check the basket by hand.`,
      );
    }
  }

  // The whole minutes the basket still holds its tickets, or null.
  async function sendBasketTimerRequest() {
    const answer = await siteRequest("POST", "/Checkout/BasketTimer/RedesignSummaryTimer");
    const seconds = answer.json?.SecondsRemaining;
    return typeof seconds === "number" ? Math.floor(seconds / 60) : null;
  }

  // The game's seats in the basket, read from the basket page, which the page
  // fetches without leaving the ticket page (2026-12-18). Each seat as the
  // basket page shows it: { block, row, seat, priceClass, price }, with the
  // block as "43 Club Level"; and the basket's total. A failure in transit is
  // sent again with a growing wait and then thrown, as is a page that lists no
  // seat for this game: the win's email and call then say the seats could
  // not be read, rather than leave them out.
  async function readBasketSeats(eventId) {
    let lastFailure = "";
    for (let attempt = 0; attempt <= TRANSIENT_RETRIES; attempt += 1) {
      if (attempt > 0) {
        await new Promise((resolve) => window.setTimeout(resolve, 500 * 2 ** attempt));
      }
      let response;
      let text;
      try {
        response = await fetch(BASKET_PAGE);
        text = await response.text();
      } catch (error) {
        lastFailure = String(error);
        continue;
      }
      if (response.status >= 500) {
        lastFailure = `status ${response.status}`;
        continue;
      }
      if (!response.ok || !new URL(response.url).pathname.startsWith(BASKET_PAGE)) {
        throw stopRun(`The basket page answered status ${response.status} at ${response.url}.`);
      }
      return basketSeatsIn(new DOMParser().parseFromString(text, "text/html"), eventId);
    }
    throw stopRun(`The basket page could not be reached after ${TRANSIENT_RETRIES + 1} tries: ${lastFailure}.`);
  }

  // The basket page's ticket cards for one game. Each card names its game in
  // a link to the game's page, and each value in an element marked by the
  // site's own data-testid.
  function basketSeatsIn(page, eventId) {
    const text = (element) => element?.textContent?.trim().replace(/\s+/g, " ") || "";
    const seats = [];
    for (const card of page.querySelectorAll(".basket-event[basket-event-item-ref]")) {
      const game = card.querySelector("a.basket-event__title")?.getAttribute("href") ?? "";
      if (!new RegExp(`/EDP/Event/Index/${eventId}(\\D|$)`).test(game)) {
        continue;
      }
      const value = (testId) =>
        text(card.querySelector(`[data-testid="${testId}"] .checkout-event-seat-details__value`));
      const item = card.getAttribute("basket-event-item-ref");
      seats.push({
        block: value("seat-detail-block") || value("seat-detail-area"),
        row: value("seat-detail-row"),
        seat: value("seat-detail-seat-number"),
        priceClass: text(card.querySelector('[data-testid="seat-price-class"] dd')),
        price: text(page.getElementById(`basket-item-price-${item}`)),
      });
    }
    if (seats.length === 0) {
      throw stopRun(`The basket page lists no seat for game ${eventId}.`);
    }
    return { seats, total: text(page.getElementById("events-total-with-discount")) };
  }

  // --------------------------------------------------------- site requests

  // Sends one request to the ticketing site from the signed-in page and returns
  // its status, text, and parsed JSON. A failure in transit is sent again with a
  // growing wait and then thrown with `unreachable`; a refusal is thrown at once
  // with `refusedStatus`, and a page in place of data with `notData`. The
  // search turns each into a failed check; for every other request it ends
  // the session.
  //
  // With `timeoutMs` (the search only), a try that has no full answer within
  // that time is aborted and thrown with `timedOut`, and not sent again:
  // the flow decides what follows. Without it a request waits as long as the
  // site takes, so a lock is never cut off in flight.
  //
  // Every request but the search, which runs at every check, writes a line
  // to the page's console as it is sent and one when its answer arrives, so
  // that a request that never answers shows as a line with no answer
  // (2026-12-19, while the event config request hung).
  async function siteRequest(method, path, body, timeoutMs) {
    let lastFailure = "";
    const logged = !path.startsWith("/EDP/Seats/AvailableResale");
    const name = requestName(method, path);

    for (let attempt = 0; attempt <= TRANSIENT_RETRIES; attempt += 1) {
      if (attempt > 0) {
        await new Promise((resolve) => window.setTimeout(resolve, 500 * 2 ** attempt));
      }
      const sentAt = performance.now();
      const took = () => `${Math.round(performance.now() - sentAt)} ms`;
      if (logged) console.log(`Arsenal extension: sending ${name}, try ${attempt + 1}.`);

      const abort = timeoutMs ? new AbortController() : null;
      let gaveUp = false;
      const limit = abort
        ? window.setTimeout(() => {
            gaveUp = true;
            abort.abort();
          }, timeoutMs)
        : null;
      const timeout = () => {
        const error = stopRun(
          `${requestName(method, path)} timed out: no answer within ${timeoutMs / 1000} seconds.`,
        );
        error.timedOut = true;
        return error;
      };

      let response;
      let text;
      try {
        try {
          response = await fetch(SITE_ROOT + path, {
            method,
            headers: {
              "X-Requested-With": "XMLHttpRequest",
              ...(body === undefined ? {} : { "Content-Type": "application/json" }),
            },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: abort?.signal,
          });
        } catch (error) {
          if (gaveUp) throw timeout();
          lastFailure = String(error);
          if (logged) console.warn(`Arsenal extension: ${name} failed in transit after ${took()}: ${lastFailure}`);
          continue;
        }
        if (logged) {
          console.log(`Arsenal extension: ${name} answered status ${response.status} after ${took()}; reading its body.`);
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

        // The answer counts as given only once its body has arrived.
        try {
          text = await response.text();
        } catch (error) {
          if (gaveUp) throw timeout();
          throw error;
        }
      } finally {
        window.clearTimeout(limit);
      }

      const isPage = (response.headers.get("content-type") ?? "").includes("text/html");
      if (response.redirected || isPage) {
        const notData = stopRun(
          `The ticketing site answered ${requestName(method, path)} with a page in place of data ` +
            `(${response.url}). The sign-in has most likely lapsed, or the site moved you to its queue.`,
        );
        notData.notData = true;
        throw notData;
      }

      let json = null;
      try {
        json = text === "" ? null : JSON.parse(text);
      } catch (error) {
        json = null;
      }
      if (logged) console.log(`Arsenal extension: ${name} body read after ${took()}, ${text.length} characters.`);
      return { status: response.status, text, json };
    }

    const unreachable = stopRun(
      `The ticketing site could not be reached after ${TRANSIENT_RETRIES + 1} tries ` +
        `(${requestName(method, path)}: ${lastFailure}).`,
    );
    unreachable.unreachable = true;
    throw unreachable;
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

  function stopRun(message) {
    const error = new Error(message);
    error.isStopRun = true;
    return error;
  }

  function logTiming(what, sinceMs) {
    console.log(`Arsenal extension: ${what} ${Math.round(performance.now() - sinceMs)} ms after the tickets were listed`);
  }

  // Moves the tab to the basket page, from the page itself.
  function openBasketPage() {
    location.assign(BASKET_PAGE);
  }

  // ---------------------------------------------------------------- banner

  let banner = null;

  // Shows the banner at the top of the page, creating it on first use: the
  // state's message, the monitor, an optional note, and the Stop button.
  // `state` is "searching" (dark), "success" (green), or "stopped" (red). The
  // monitor keeps its last totals when none are given. The banner is large
  // enough to read from across a room.
  function showBanner({ message, state = "searching", totals, note }) {
    if (!banner) {
      banner = createBanner();
    }
    if (totals) {
      banner.totals = totals;
    }
    banner.text.textContent = `Arsenal extension: ${message}`;
    banner.box.style.background = { searching: "#1f2937", success: "#15803d", stopped: "#b91c1c" }[state];
    banner.stop.hidden = state !== "searching";
    if (note) {
      banner.note.textContent = note;
      banner.note.hidden = false;
    }
    banner.showMonitor();
    // The run is over in every other state, so the monitor stays as it ended.
    if (state !== "searching") {
      window.clearInterval(banner.monitorTimer);
    }
  }

  function createBanner() {
    document.getElementById(BANNER_ID)?.remove();

    const box = document.createElement("div");
    box.id = BANNER_ID;
    box.style.cssText =
      "position:fixed;top:12px;left:12px;z-index:2147483647;box-sizing:border-box;" +
      "width:min(860px,calc(100vw - 24px));padding:24px 28px;" +
      "border-radius:12px;font:26px/1.35 system-ui,sans-serif;color:#fff;background:#1f2937;" +
      "box-shadow:0 6px 24px rgba(0,0,0,.4)";
    const text = document.createElement("div");
    text.style.cssText = "white-space:pre-wrap;overflow-wrap:anywhere";
    // The monitor: time active, the times the session came back from the
    // waiting room, and, since the last entry, the count of accepted, refused,
    // closed, timed-out, and other failed searches, and of reloads.
    const monitor = document.createElement("div");
    monitor.id = "arsenal-extension-monitor";
    monitor.style.cssText =
      "margin-top:16px;padding-top:16px;border-top:2px solid rgba(255,255,255,.25);white-space:pre-line;" +
      "font-size:34px;font-weight:600;font-variant-numeric:tabular-nums";
    const note = document.createElement("div");
    note.style.cssText = "margin-top:12px;color:#fde68a";
    note.hidden = true;
    const stop = document.createElement("button");
    stop.type = "button";
    stop.textContent = "Stop";
    stop.style.cssText =
      "margin-top:16px;padding:8px 28px;border:0;border-radius:8px;cursor:pointer;font:inherit";
    // The page tells the service worker; flow.js ends the session at its next
    // step or wait.
    stop.addEventListener("click", () => {
      stop.disabled = true;
      chrome.runtime.sendMessage({ action: "stop" }).catch((error) => {
        note.textContent = `The Stop could not reach the extension: ${error?.message ?? error}`;
        note.hidden = false;
      });
    });
    box.append(text, monitor, note, stop);
    document.documentElement.append(box);

    const made = { box, text, note, stop, totals: null, monitorTimer: null };
    made.showMonitor = () => {
      const totals = made.totals;
      if (!totals) {
        monitor.hidden = true;
        return;
      }
      monitor.hidden = false;
      const seconds = Math.floor((Date.now() - totals.startedAt) / 1000);
      const clock =
        (seconds >= 3600 ? `${Math.floor(seconds / 3600)}:` : "") +
        `${String(Math.floor((seconds % 3600) / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
      monitor.textContent =
        `Active ${clock} · Re-entered ${totals.reentries}\nThis entry: Accepted ${totals.accepted}` +
        ` · Refused ${totals.refused} · Closed ${totals.closed} · Timeouts ${totals.timeouts ?? 0}` +
        ` · Errors ${totals.errors ?? 0} · Reloads ${totals.reloads ?? 0}`;
    };
    made.monitorTimer = window.setInterval(made.showMonitor, 1000);
    return made;
  }
})();
