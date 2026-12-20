// The waiting-room clicker: runs in each page of the site's waiting room
// (hd-queue.eticketing.co.uk), through the gate injectIntoWaitingRoom in
// tab.js (2026-12-16, your decision). For as long as the page is open it
// clicks four of Queue-it's buttons as soon as one shows and can be clicked:
//   "Join waiting Room"  the bot check, .botdetect-button
//   "Yes, I'm here"      the presence check, #buttonConfirmVisitorPresence
//   "Yes, please"        the turn prompt, #buttonConfirmRedirect (2026-12-18)
//   "Get a new place in the queue"
//                        the error page for a challenge that took too long,
//                        error type ChallengeSolveTimeout (2026-12-20); on
//                        other error pages the button is left to you
// The page shows each button some time after it loads, so the clicker looks
// again whenever the page changes. A button is clicked once while it shows;
// when it hides or is disabled and later shows again, it is clicked again.
// Every click is reported to the service worker, which logs it.
//
// Chrome runs the function in the page; it must not use anything outside
// itself. Called again in the same page, it does nothing more.
function waitingRoomClicker() {
  if (window.arsenalWaitingRoomClicker) {
    return { started: false };
  }
  window.arsenalWaitingRoomClicker = true;

  const BUTTONS = [
    { name: "Join waiting Room", selector: ".botdetect-button" },
    { name: "Yes, I'm here", selector: "#buttonConfirmVisitorPresence" },
    { name: "Yes, please", selector: "#buttonConfirmRedirect" },
    {
      name: "Get a new place in the queue",
      selector: 'body[data-errortype="ChallengeSolveTimeout"] #MainPart_divWarningBox a.btn',
    },
  ];
  const clickedWhileShowing = new WeakSet();
  const visible = (element) =>
    element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";

  const clickWhatShows = () => {
    for (const { name, selector } of BUTTONS) {
      for (const button of document.querySelectorAll(selector)) {
        if (button.disabled || !visible(button)) {
          clickedWhileShowing.delete(button);          // hidden or disabled: the next showing is clicked again
          continue;
        }
        if (clickedWhileShowing.has(button)) continue;
        clickedWhileShowing.add(button);
        console.log(`Arsenal extension: clicking "${name}".`);
        button.click();
        chrome.runtime.sendMessage({ action: "waitingRoomClick", button: name }).catch(() => {});
      }
    }
  };

  new MutationObserver(clickWhatShows).observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["style", "class", "disabled", "hidden"],
  });
  clickWhatShows();
  return { started: true };
}
