// Copy this file to config.js and fill in the values.
// config.js is ignored by git, so the secret stays on this machine.
const APPS_SCRIPT_URL = "https://script.google.com/macros/s/<deployment id>/exec";
const SHARED_SECRET = "<the secret the email web app expects>";
// The address the email prompt is prefilled with.
const DEFAULT_EMAIL = "<your email address>";
// The Twilio account that places the call when tickets are in the basket,
// a restricted API key of that account allowed only to create calls, and
// the Twilio number the call comes from, as +447700900123.
const TWILIO_ACCOUNT_SID = "<AC...>";
const TWILIO_API_KEY_SID = "<SK...>";
const TWILIO_API_KEY_SECRET = "<the key's secret>";
const TWILIO_FROM_NUMBER = "<your Twilio number>";
// The number the phone prompt is prefilled with; "" leaves it blank.
const DEFAULT_PHONE = "";
