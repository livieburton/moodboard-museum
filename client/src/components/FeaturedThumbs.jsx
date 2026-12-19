import { useState } from 'react';

const SHOWN = 3;

/**
 * Three small pictures from a collection. If a museum's server refuses one,
 * try it through our own image proxy; if that fails too, use the next spare.
 */
export default function FeaturedThumbs({ works = [] }) {
  const [proxied, setProxied] = useState({}); // object_id -> true
  const [failed, setFailed] = useState({});   // object_id -> true

  function handleError(id) {
    if (proxied[id]) setFailed((prev) => ({ ...prev, [id]: true }));
    else setProxied((prev) => ({ ...prev, [id]: true }));
  }

  return (
    <div className="in-the-air__mosaic">
      {works.filter((w) => !failed[w.object_id]).slice(0, SHOWN).map((w) => (
        <div key={w.object_id} className="in-the-air__mosaic-cell">
          <img
            src={proxied[w.object_id] ? `/api/image-proxy?url=${encodeURIComponent(w.image)}` : w.image}
            alt=""
            className="in-the-air__mosaic-img"
            onError={() => handleError(w.object_id)}
          />
        </div>
      ))}
    </div>
  );
}
