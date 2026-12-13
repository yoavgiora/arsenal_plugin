// Email web app of the Arsenal ticket extension. It runs in Google Apps Script,
// outside the extension, and sends one email for each request that carries the
// shared secret. Deploy it as a web app that executes as you and that anyone
// can reach; the secret is what keeps strangers from using it.
//
// The secret is not in this file. It is the script property SHARED_SECRET
// (Project Settings, Script Properties), and the same value is in the
// extension's config.js.
//
// A web app always answers with status 200, so the outcome is in the answer:
// {"ok": true, ...} or {"ok": false, "error": "..."}.

function doPost(e) {
  try {
    const request = JSON.parse(e.postData.contents);
    const secret = PropertiesService.getScriptProperties().getProperty("SHARED_SECRET");
    if (!secret) {
      return reply({ ok: false, error: "the script property SHARED_SECRET is not set" });
    }
    if (request.secret !== secret) {
      return reply({ ok: false, error: "wrong secret" });
    }
    if (!request.to || !request.subject) {
      return reply({ ok: false, error: "the request needs both a recipient and a subject" });
    }

    MailApp.sendEmail(request.to, request.subject, request.body || "");
    return reply({ ok: true, to: request.to, leftToday: MailApp.getRemainingDailyQuota() });
  } catch (error) {
    return reply({ ok: false, error: String(error) });
  }
}

// Opening the web app's address in a browser shows that it is deployed.
function doGet() {
  return reply({ ok: true, app: "Arsenal ticket extension email web app" });
}

// Run this once from the editor. It asks for the permission to send email as
// you, and proves that sending works by mailing your own address.
function sendTestEmail() {
  const me = Session.getEffectiveUser().getEmail();
  MailApp.sendEmail(me, "Arsenal email web app test", "Sent from the script editor. Sending works.");
  Logger.log("Sent to " + me + "; emails left today: " + MailApp.getRemainingDailyQuota());
}

function reply(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
