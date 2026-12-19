const ENDPOINT = 'https://livieburton.goatcounter.com/count';
const LIVE_HOSTS = ['moodboardmuseum.com', 'www.moodboardmuseum.com'];
const MAX_LENGTH = 60;

let queue = [];

/** Send one count to GoatCounter, loading its script on first use. Live site only. */
function send(vars) {
  if (!LIVE_HOSTS.includes(window.location.hostname)) return;
  if (window.goatcounter?.count) {
    window.goatcounter.count(vars);
    return;
  }
  queue.push(vars);
  if (document.getElementById('goatcounter')) return; // still loading
  window.goatcounter = { no_onload: true };
  const script = document.createElement('script');
  script.id = 'goatcounter';
  script.async = true;
  script.src = 'https://gc.zgo.at/count.js';
  script.dataset.goatcounter = ENDPOINT;
  script.onload = () => {
    const waiting = queue;
    queue = [];
    waiting.forEach((v) => window.goatcounter.count(v));
  };
  document.head.appendChild(script);
}

export function trackPage(path) {
  send({ path });
}

/**
 * Count an action, e.g. trackEvent('search', 'rainy day') shows up in
 * GoatCounter as "search: rainy day". Text is tidied so "Rainy Day" and
 * "rainy day" count together, and anything that looks like an email address
 * or a long number is left out.
 */
export function trackEvent(kind, text) {
  let value = String(text).trim().toLowerCase().replace(/\s+/g, ' ');
  if (value.includes('@') || /\d[\d\s().-]{5,}\d/.test(value)) value = '(not recorded)';
  const name = `${kind}: ${value.slice(0, MAX_LENGTH)}`;
  send({ path: name, title: name, event: true });
}
