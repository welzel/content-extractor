import { youtubeConnector } from "./youtube.js";
import { rssConnector } from "./rss.js";
import type { ResolvedSource, SourceConnector } from "./types.js";

/** Order matters: specific connectors before the generic RSS / web one. */
export const connectors: SourceConnector[] = [youtubeConnector, rssConnector];

export const connectorFor = (input: string) => connectors.find(c => c.canHandle(input));
export const connectorForSource = (s: Pick<ResolvedSource, "type">) =>
  s.type.startsWith("youtube") ? youtubeConnector : rssConnector;
