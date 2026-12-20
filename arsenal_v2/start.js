// The start window: the extension's own page that asks for the start file
// when you click the toolbar icon on the game's ticket page or in the site's
// waiting room, where the extension shows nothing (R7). The start file is a
// text file on your machine that holds the session's game, ticket count,
// email address, number to call, and the blocks and price bands to skip (2026-12-19,
// your decisions);
// start_file.example.txt shows its lines. The service worker opens this
// window with the tab's number in its address (start.html?tab=7). Picking the
// file shows what it holds, or why it cannot be used; OK sends it to the
// service worker and closes the window when the session has started; Cancel
// closes it and starts nothing.

const params = new URLSearchParams(location.search);
const field = (id) => document.getElementById(id);
let form = null;

field("cancel").addEventListener("click", () => window.close());

field("file").addEventListener("change", async () => {
  form = null;
  field("ok").disabled = true;
  field("summary").textContent = "";
  field("error").textContent = "";
  const file = field("file").files[0];
  if (!file) return;
  let read;
  try {
    read = readStartFile(await file.text());
  } catch (error) {
    read = { error: `The file could not be read: ${error?.message ?? error}` };
  }
  if (read.error) {
    field("error").textContent = read.error;
    return;
  }
  form = read;
  field("summary").textContent =
    `Game ${form.eventId}, ${form.ticketCount === 1 ? "1 ticket" : "2 tickets together"}.\n` +
    (form.startEmail ? `Start email to ${form.startEmail}.\n` : "No start email.\n") +
    `Basket emails to ${form.email}.\n` +
    (form.phone ? `Calls ${form.phone} on a win.` : "No call on a win.") +
    (form.skip.length ? `\nSkips blocks and price bands named with: ${form.skip.join(", ")}.` : "\nSkips nothing.");
  field("ok").disabled = false;
  field("ok").focus();
});

field("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!form) return;
  field("ok").disabled = true;
  field("error").textContent = "";
  let answer;
  try {
    answer = await chrome.runtime.sendMessage({ action: "start", tabId: Number(params.get("tab")), ...form });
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

// The start file's lines, "name: value", one per line, for the names game,
// tickets, basket_email, start_email, phone, and skip; blank lines and lines starting with # are
// passed over. Each name is given once, except skip, which may be given on
// any number of lines, one price band name start each. Returns { eventId,
// ticketCount, email, startEmail, phone, skip } or { error }. A blank or
// missing phone is null: no call. A blank or missing start_email is null: no
// start email.
function readStartFile(text) {
  const values = {};
  const skip = [];
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const match = line.match(/^(\w+)\s*:\s*(.*)$/);
    const name = match?.[1].toLowerCase();
    if (!match || !["game", "tickets", "basket_email", "start_email", "phone", "skip"].includes(name)) {
      return { error: `Line ${index + 1} of the file is not "game:", "tickets:", "basket_email:", "start_email:", "phone:" or "skip:" followed by its value: ${line}` };
    }
    if (name === "skip") {
      const band = match[2].trim().replace(/\s+/g, " ");
      if (band === "") {
        return { error: `Line ${index + 1} of the file has "skip:" with no name after it, such as Club Level.` };
      }
      skip.push(band);
      continue;
    }
    if (name in values) {
      return { error: `The file gives "${name}" twice.` };
    }
    values[name] = match[2].trim();
  }
  const form = readStartForm(values.game ?? "", values.tickets ?? "", values.basket_email ?? "", values.start_email ?? "", values.phone ?? "");
  return form.error ? form : { ...form, skip };
}

// The start file's single values, checked: { eventId, ticketCount, email,
// startEmail, phone } or { error }.
function readStartForm(game, count, email, startEmail, phone) {
  if (!/^\d+$/.test(game) || Number(game) <= 0) {
    return { error: 'The file needs "game:" with the game number: the number at the end of the game\'s ticket page address.' };
  }
  if (count !== "1" && count !== "2") {
    return { error: 'The file needs "tickets:" with 1 or 2.' };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { error: 'The file needs "basket_email:" with a valid email address.' };
  }
  if (startEmail !== "" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(startEmail)) {
    return { error: 'The file\'s "start_email:" needs a valid email address; leave it out for no start email.' };
  }
  const phoneText = phone.replace(/[\s()-]/g, "");
  if (phoneText !== "" && !/^\+[1-9]\d{7,14}$/.test(phoneText)) {
    return { error: 'The file\'s "phone:" needs the country code, as +447700900123; leave it blank for no call.' };
  }
  return { eventId: Number(game), ticketCount: Number(count), email, startEmail: startEmail || null, phone: phoneText || null };
}
