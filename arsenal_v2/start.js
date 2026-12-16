// The start window: the extension's own page that asks for the game, the
// ticket count, and the email address when you start a session from the
// site's waiting room, where the extension shows nothing (R7). The service
// worker opens it with the tab's number and the prefilled values in its
// address (start.html?tab=7&game=3984&email=...). OK sends them to the
// service worker and closes the window when the session has started; Cancel
// closes it and starts nothing.

const params = new URLSearchParams(location.search);
const field = (id) => document.getElementById(id);

field("game").value = params.get("game") ?? "";
field("email").value = params.get("email") ?? "";
(field("game").value ? field("count") : field("game")).focus();

field("cancel").addEventListener("click", () => window.close());

field("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = readStartForm(field("game").value, field("count").value, field("email").value);
  if (form.error) {
    field("error").textContent = form.error;
    return;
  }
  field("ok").disabled = true;
  field("error").textContent = "";
  let answer;
  try {
    answer = await chrome.runtime.sendMessage({ action: "startFromWaitingRoom", tabId: Number(params.get("tab")), ...form });
  } catch (error) {
    answer = { ok: false, error: `The extension did not answer: ${error?.message ?? error}` };
  }
  if (answer?.ok) {
    window.close();
    return;
  }
  field("error").textContent = answer?.error ?? "The session did not start.";
  field("ok").disabled = false;
});

// The form's values, checked: { eventId, ticketCount, email } or { error }.
function readStartForm(game, count, email) {
  const gameText = game.trim();
  if (!/^\d+$/.test(gameText) || Number(gameText) <= 0) {
    return { error: "Enter the game number: the number at the end of the game's ticket page address." };
  }
  const countText = count.trim();
  if (countText !== "1" && countText !== "2") {
    return { error: "Enter 1 or 2 tickets." };
  }
  const emailText = email.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailText)) {
    return { error: "Enter a valid email address." };
  }
  return { eventId: Number(gameText), ticketCount: Number(countText), email: emailText };
}
