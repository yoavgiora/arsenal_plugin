// APPS_SCRIPT_URL, SHARED_SECRET, and DEFAULT_EMAIL come from config.js, which
// git ignores.
// A missing config.js stops the service worker from loading, by design.
importScripts("config.js");

// How many times the email request is sent when it fails in transit.
const EMAIL_ATTEMPTS = 3;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === "sendEmail") {
    sendEmail(message).then(sendResponse);
    return true;
  }

  if (message.action === "notify") {
    chrome.notifications.create({
      type: "basic",
      iconUrl: "football.png",
      title: message.title,
      message: message.message,
      requireInteraction: true,
    });
  }

  return false;
});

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

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id) {
    return;
  }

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

  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: (count, mail) => {
      window.__arsenalTicketCount = count;
      window.__arsenalEmail = mail;
    },
    args: [ticketCount, email],
  });

  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ["content_arsenal.js"],
  });
});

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
