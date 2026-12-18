// The start window: the extension's own page that asks for the game, the
// ticket count, the email address, and the number to call when you start a
// session from the site's waiting room, where the extension shows nothing
// (R7). The service worker opens it with the tab's number and the prefilled
// values in its address (start.html?tab=7&game=3984&email=...&phone=...). OK
// sends them to the service worker and closes the window when the session has
// started; Cancel closes it and starts nothing.

const params = new URLSearchParams(location.search);
const field = (id) => document.getElementById(id);

field("game").value = params.get("game") ?? "";
field("email").value = params.get("email") ?? "";
field("phone").value = params.get("phone") ?? "";
(field("game").value ? field("count") : field("game")).focus();

field("cancel").addEventListener("click", () => window.close());

field("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = readStartForm(field("game").value, field("count").value, field("email").value, field("phone").value);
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

// The form's values, checked: { eventId, ticketCount, email, phone } or
// { error }. A blank phone is null: no call.
function readStartForm(game, count, email, phone) {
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
  const phoneText = phone.replace(/[\s()-]/g, "");
  if (phoneText !== "" && !/^\+[1-9]\d{7,14}$/.test(phoneText)) {
    return { error: "Enter the number to call with its country code, as +447700900123, or leave it blank." };
  }
  return { eventId: Number(gameText), ticketCount: Number(countText), email: emailText, phone: phoneText || null };
}
