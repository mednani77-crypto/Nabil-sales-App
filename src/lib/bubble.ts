import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

/* The floating assistant bubble over other apps (Android only; native code in
 * android/app/src/main/java/com/syscoadaweh/nabil/Bubble*.java). */

interface BubbleStatus {
  enabled: boolean;
  canDraw: boolean;
}
interface BubblePlugin {
  status(): Promise<BubbleStatus>;
  setEnabled(o: { enabled: boolean }): Promise<BubbleStatus>;
  requestPermission(): Promise<void>;
  takeLaunch(): Promise<{ open: boolean }>;
  addListener(event: 'open', cb: () => void): Promise<PluginListenerHandle>;
}

const Bubble = registerPlugin<BubblePlugin>('Bubble');

export const outsideBubbleSupported = () => Capacitor.getPlatform() === 'android';

export async function bubbleStatus(): Promise<BubbleStatus | null> {
  if (!outsideBubbleSupported()) return null;
  return Bubble.status().catch(() => null);
}
export async function setOutsideBubble(enabled: boolean): Promise<BubbleStatus | null> {
  if (!outsideBubbleSupported()) return null;
  return Bubble.setEnabled({ enabled }).catch(() => null);
}
export async function askOverlayPermission() {
  if (outsideBubbleSupported()) await Bubble.requestPermission().catch(() => undefined);
}

/** Calls `open` when the app was opened (or brought back) by a tap on the outside bubble. */
export function onBubbleLaunch(open: () => void): () => void {
  if (!outsideBubbleSupported()) return () => {};
  const check = () =>
    Bubble.takeLaunch()
      .then((r) => r.open && open())
      .catch(() => undefined);
  void check();
  let handle: PluginListenerHandle | null = null;
  let gone = false;
  void Bubble.addListener('open', () => void check()).then((h) => {
    if (gone) void h.remove();
    else handle = h;
  });
  return () => {
    gone = true;
    void handle?.remove();
  };
}
