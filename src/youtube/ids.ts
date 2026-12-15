export type YtRef =
  | { kind: "video"; id: string }
  | { kind: "playlist"; id: string }
  | { kind: "channel_id"; id: string }
  | { kind: "channel_handle"; handle: string }
  | { kind: "channel_custom"; path: string };

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/** Parse any YouTube URL form. Returns undefined for non-YouTube input. */
export function parseYouTube(input: string): YtRef | undefined {
  let u: URL;
  try { u = new URL(input.trim().startsWith("http") ? input.trim() : "https://" + input.trim()); } catch { return; }
  const host = u.hostname.replace(/^(www\.|m\.|music\.)/, "");
  if (host === "youtu.be") {
    const id = u.pathname.slice(1).split("/")[0];
    return VIDEO_ID.test(id) ? { kind: "video", id } : undefined;
  }
  if (host !== "youtube.com" && host !== "youtube-nocookie.com") return;
  const parts = u.pathname.split("/").filter(Boolean);
  const v = u.searchParams.get("v");
  if (u.pathname === "/watch" && v && VIDEO_ID.test(v)) return { kind: "video", id: v };
  if (["shorts", "live", "embed", "v"].includes(parts[0]) && VIDEO_ID.test(parts[1] ?? "")) return { kind: "video", id: parts[1] };
  const list = u.searchParams.get("list");
  if (u.pathname === "/playlist" && list) return { kind: "playlist", id: list };
  if (parts[0]?.startsWith("@")) return { kind: "channel_handle", handle: parts[0] };
  if (parts[0] === "channel" && /^UC[A-Za-z0-9_-]{22}$/.test(parts[1] ?? "")) return { kind: "channel_id", id: parts[1] };
  if ((parts[0] === "c" || parts[0] === "user") && parts[1]) return { kind: "channel_custom", path: `/${parts[0]}/${parts[1]}` };
  if (parts.length === 1 && !["watch", "feed", "results", "playlist"].includes(parts[0])) return { kind: "channel_custom", path: `/${parts[0]}` };
  return;
}

export const videoUrl = (id: string) => `https://www.youtube.com/watch?v=${id}`;
export const channelFeed = (channelId: string) => `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;
export const playlistFeed = (playlistId: string) => `https://www.youtube.com/feeds/videos.xml?playlist_id=${playlistId}`;
/** Uploads playlist of a channel: UC... -> UU... */
export const uploadsPlaylist = (channelId: string) => "UU" + channelId.slice(2);
