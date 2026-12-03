import { createClient, type RealtimeChannel } from "@supabase/supabase-js";

let client: ReturnType<typeof createClient> | null = null;

const getClient = () => {
  const url = import.meta.env.VITE_SUPABASE_URL?.trim();
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();
  if (!url || !anonKey) {
    throw new Error("Live messaging is not configured. Please contact the cafe.");
  }
  if (!client) {
    client = createClient(url, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
      realtime: { params: { eventsPerSecond: 10 } },
    });
  }
  return client;
};

const subscribeToLocalBroadcast = (
  topic: string,
  eventName: string,
  onMessage: (payload: unknown) => void,
  onError?: () => void,
): (() => void) => {
  const startedAt = Date.now();
  let cursor = 0;
  let timer = 0;
  let stopped = false;
  let inFlight = false;
  let reportedError = false;
  const poll = async () => {
    if (stopped || inFlight) return;
    inFlight = true;
    try {
      const query = new URLSearchParams({ topic, after: String(cursor), since: String(startedAt) });
      const response = await fetch(`/api/realtime/messages?${query}`, { cache: "no-store" });
      if (stopped) return;
      if (!response.ok) throw new Error("Local live-message polling failed.");
      const result: { events: { id: number; event: string; payload: unknown }[]; nextCursor: number } = await response.json();
      if (!Array.isArray(result.events) || !Number.isSafeInteger(result.nextCursor)) throw new Error("Invalid local live-message response.");
      for (const message of result.events) {
        if (message.event === eventName) onMessage(message.payload);
      }
      cursor = result.nextCursor;
      reportedError = false;
      timer = window.setTimeout(poll, 1200);
    } catch {
      if (stopped) return;
      if (!reportedError) onError?.();
      reportedError = true;
      timer = window.setTimeout(poll, 4000);
    } finally {
      inFlight = false;
    }
  };
  void poll();
  return () => {
    stopped = true;
    window.clearTimeout(timer);
  };
};

export const subscribeToBroadcast = (
  topic: string,
  event: string,
  onMessage: (payload: unknown) => void,
  onError?: () => void,
): (() => void) => {
  if ((!import.meta.env.VITE_SUPABASE_URL || !import.meta.env.VITE_SUPABASE_ANON_KEY) && import.meta.env.DEV) {
    return subscribeToLocalBroadcast(topic, event, onMessage, onError);
  }
  const supabase = getClient();
  const channel: RealtimeChannel = supabase.channel(topic);
  channel
    .on("broadcast", { event }, ({ payload }) => onMessage(payload))
    .subscribe((status) => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") onError?.();
    });
  return () => { void supabase.removeChannel(channel); };
};
