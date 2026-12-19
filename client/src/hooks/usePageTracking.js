import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { trackPage } from '../track';

/**
 * Count page views with GoatCounter (no cookies).
 *
 * The site is a single page, so GoatCounter's automatic count would only see
 * the first page. This counts each route change instead. To leave your own
 * visits out, open moodboardmuseum.com/#toggle-goatcounter once in each
 * browser you use.
 */
export default function usePageTracking() {
  const { pathname } = useLocation();
  useEffect(() => trackPage(pathname), [pathname]);
}
