import { useEffect, useRef, useState } from 'react';

/**
 * In-memory cache of successfully decoded image URLs during the session so
 * navigating from Home -> Game Detail displays cached Steam art immediately
 * without flashing the fallback placeholder.
 */
const loadedImageCache = new Set<string>();

interface SteamImageProps {
  src: string;
  alt: string;
  appId: number;
  fallbackTitle: string;
  fallbackHeadingClass?: string;
  priority?: boolean;
}

export function SteamImage({
  src,
  alt,
  appId,
  fallbackTitle,
  fallbackHeadingClass = 'heading-md',
  priority = false,
}: SteamImageProps) {
  const imgRef = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState<boolean>(() => loadedImageCache.has(src));
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    if (loadedImageCache.has(src)) {
      setLoaded(true);
      return;
    }
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      loadedImageCache.add(src);
      setLoaded(true);
    } else {
      setLoaded(false);
    }
  }, [src]);

  return (
    <>
      <div className="game-tile-fallback" aria-hidden={loaded}>
        <span className="fallback-accent" aria-hidden="true" />
        <span className="caption-sm" style={{ color: 'var(--color-mute-dark)' }}>
          AppID {appId}
        </span>
        <span
          className={fallbackHeadingClass}
          style={{ color: 'var(--color-on-dark)', fontWeight: 600 }}
        >
          {fallbackTitle}
        </span>
        {!failed && !loaded && (
          <span className="caption-sm" style={{ color: 'var(--color-mute-dark)' }}>
            加载封面中…
          </span>
        )}
      </div>
      {!failed && (
        <img
          ref={imgRef}
          src={src}
          alt={alt}
          width={460}
          height={215}
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          fetchPriority={priority ? 'high' : 'auto'}
          referrerPolicy="no-referrer"
          onLoad={() => {
            loadedImageCache.add(src);
            setLoaded(true);
          }}
          onError={() => setFailed(true)}
          style={{
            position: 'absolute',
            inset: 0,
            opacity: loaded ? 1 : 0,
            transition: loadedImageCache.has(src) ? 'none' : 'opacity 160ms ease',
          }}
        />
      )}
    </>
  );
}
