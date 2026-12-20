// The waiting-room monitor: one of the two scripts the extension runs in the
// site's waiting room (hd-queue.eticketing.co.uk), through the gate
// injectIntoWaitingRoom in tab.js (2026-12-16, your decision); the other is
// the clicker, waiting_room_clicker.js. It is display only. It adds one box at
// the top of the page and changes nothing else: it never clicks, focuses,
// submits, fills, removes, or changes an element of the page, adds no event
// listener to the page, and sends no request. The box takes no clicks
// (`pointer-events: none`), so the page's buttons work through it.
//
// The box shows what the waiting room waits for, read from the page's text
// whenever the page changes in place, and the session's monitor line, the
// same numbers as the banner on the ticket page. Chrome runs the function
// in the page; it must not use anything outside itself. Called again in the
// same page, it only updates the numbers.
function waitingRoomMonitor(totals) {
  const state = window.arsenalWaitingRoomMonitor ?? (window.arsenalWaitingRoomMonitor = {});
  state.totals = totals;

  // What the waiting room waits for, from the page as it is now.
  const stateText = () => {
    const visible = (element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";
    const joinButton = [...document.querySelectorAll("button, a, input[type=submit], input[type=button], [role=button]")]
      .filter((element) => !state.box?.contains(element))
      .some((element) => /join waiting room/i.test(element.textContent || element.value || "") && visible(element));
    if (joinButton) {
      return "Join waiting Room is showing: the extension clicks it; if it stays, click it yourself";
    }
    if (/took too long|get a new place/i.test(document.body?.innerText ?? "")) {
      return "The captcha timed out: the extension clicks Get a new place in the queue; if it stays, click it yourself";
    }
    return "In the queue. The search resumes by itself when the site lets you in.";
  };
  const showState = () => {
    const text = stateText();
    if (state.line.textContent !== text) state.line.textContent = text;
  };
  const showNumbers = () => {
    const t = state.totals;
    const seconds = Math.floor((Date.now() - t.startedAt) / 1000);
    const clock =
      (seconds >= 3600 ? `${Math.floor(seconds / 3600)}:` : "") +
      `${String(Math.floor((seconds % 3600) / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
    state.numbers.textContent =
      `Active ${clock} · Re-entered ${t.reentries} · This entry: Accepted ${t.accepted}` +
      ` · Refused ${t.refused} · Closed ${t.closed} · Timeouts ${t.timeouts ?? 0}` +
      ` · Errors ${t.errors ?? 0} · Reloads ${t.reloads ?? 0}`;
  };

  if (!state.box?.isConnected) {
    const box = document.createElement("div");
    box.id = "arsenal-extension-waiting-room-monitor";
    box.style.cssText =
      "position:fixed;top:12px;left:12px;z-index:2147483647;pointer-events:none;box-sizing:border-box;" +
      "width:min(520px,calc(100vw - 24px));padding:14px 18px;border-radius:10px;" +
      "font:18px/1.35 system-ui,sans-serif;color:#fff;background:#1f2937;opacity:.95;" +
      "box-shadow:0 6px 24px rgba(0,0,0,.4)";
    const title = document.createElement("div");
    title.style.cssText = "font-size:14px;color:#cbd5e1";
    title.textContent = "Arsenal extension";
    state.line = document.createElement("div");
    state.line.style.cssText = "margin-top:4px;font-weight:600";
    state.numbers = document.createElement("div");
    state.numbers.style.cssText =
      "margin-top:10px;padding-top:10px;border-top:1px solid rgba(255,255,255,.25);font-variant-numeric:tabular-nums";
    box.append(title, state.line, state.numbers);
    document.documentElement.append(box);
    state.box = box;

    // Read only: the page's own changes, such as the button giving way to
    // the queue, update the state line, at most four times a second. Changes
    // inside the box are ignored.
    let pending = false;
    new MutationObserver((records) => {
      if (pending || records.every((record) => state.box.contains(record.target))) return;
      pending = true;
      window.setTimeout(() => {
        pending = false;
        showState();
      }, 250);
    }).observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true });
    window.setInterval(showNumbers, 1000);
  }
  showState();
  showNumbers();
}
