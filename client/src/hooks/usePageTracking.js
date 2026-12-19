import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

const ENDPOINT = 'https://livieburton.goatcounter.com/count';
const LIVE_HOSTS = ['moodboardmuseum.com', 'www.moodboardmuseum.com'];

/**
 * Count page views with GoatCounter (no cookies, no personal data).
 *
 * The site is a single page, so GoatCounter's automatic count would only see
 * the first page. This counts each route change instead. Runs on the live
 * site only. To leave your own visits out, open
 * moodboardmuseum.com/#toggle-goatcounter once in each browser you use.
 */
export default function usePageTracking() {
  const { pathname } = useLocation();
  const queue = useRef([]);

  useEffect(() => {
    if (!LIVE_HOSTS.includes(window.location.hostname)) return;

    const count = (path) => window.goatcounter.count({ path });
    if (window.goatcounter?.count) {
      count(pathname);
      return;
    }

    queue.current.push(pathname);
    if (document.getElementById('goatcounter')) return; // still loading
    window.goatcounter = { no_onload: true };
    const script = document.createElement('script');
    script.id = 'goatcounter';
    script.async = true;
    script.src = 'https://gc.zgo.at/count.js';
    script.dataset.goatcounter = ENDPOINT;
    script.onload = () => queue.current.splice(0).forEach(count);
    document.head.appendChild(script);
  }, [pathname]);
}
