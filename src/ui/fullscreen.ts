interface FullscreenDocument extends Document {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
}

interface FullscreenElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

interface StandaloneNavigator extends Navigator {
  standalone?: boolean;
}

export function isStandalonePWA(): boolean {
  const standaloneMatch = window.matchMedia?.('(display-mode: standalone)').matches ?? false;
  const fullscreenMatch = window.matchMedia?.('(display-mode: fullscreen)').matches ?? false;
  const iosStandalone = Boolean((navigator as StandaloneNavigator).standalone);
  return standaloneMatch || fullscreenMatch || iosStandalone;
}

export function isFullscreenSupported(): boolean {
  const doc = document as FullscreenDocument;
  if (typeof doc.fullscreenEnabled === 'boolean') {
    return doc.fullscreenEnabled;
  }
  if (typeof doc.webkitFullscreenEnabled === 'boolean') {
    return doc.webkitFullscreenEnabled;
  }
  const root = document.documentElement as FullscreenElement | null;
  return Boolean(
    root &&
      (typeof root.requestFullscreen === 'function' ||
        typeof root.webkitRequestFullscreen === 'function'),
  );
}

export function isFullscreenActive(): boolean {
  const doc = document as FullscreenDocument;
  return Boolean(doc.fullscreenElement ?? doc.webkitFullscreenElement);
}

export async function enterFullscreen(): Promise<boolean> {
  if (isFullscreenActive()) return true;
  if (!isFullscreenSupported()) return false;

  const root = document.documentElement as FullscreenElement | null;
  if (!root) return false;

  try {
    if (typeof root.requestFullscreen === 'function') {
      try {
        await root.requestFullscreen({ navigationUI: 'hide' });
      } catch {
        await root.requestFullscreen();
      }
      return isFullscreenActive();
    }
    if (typeof root.webkitRequestFullscreen === 'function') {
      await Promise.resolve(root.webkitRequestFullscreen());
      return isFullscreenActive();
    }
  } catch {
    return isFullscreenActive();
  }

  return isFullscreenActive();
}

export async function exitFullscreen(): Promise<boolean> {
  if (!isFullscreenActive()) return true;

  const doc = document as FullscreenDocument;
  try {
    if (typeof doc.exitFullscreen === 'function') {
      await doc.exitFullscreen();
      return !isFullscreenActive();
    }
    if (typeof doc.webkitExitFullscreen === 'function') {
      await Promise.resolve(doc.webkitExitFullscreen());
      return !isFullscreenActive();
    }
  } catch {
    return !isFullscreenActive();
  }

  return !isFullscreenActive();
}

export async function toggleFullscreen(): Promise<'entered' | 'exited' | 'unsupported'> {
  if (!isFullscreenSupported()) {
    return 'unsupported';
  }
  if (isFullscreenActive()) {
    await exitFullscreen();
    return isFullscreenActive() ? 'entered' : 'exited';
  }
  const entered = await enterFullscreen();
  return entered || isFullscreenActive() ? 'entered' : 'unsupported';
}

export function onFullscreenChange(handler: (active: boolean) => void): () => void {
  const listener = (): void => {
    handler(isFullscreenActive());
  };
  document.addEventListener('fullscreenchange', listener);
  document.addEventListener('webkitfullscreenchange', listener);
  return () => {
    document.removeEventListener('fullscreenchange', listener);
    document.removeEventListener('webkitfullscreenchange', listener);
  };
}
