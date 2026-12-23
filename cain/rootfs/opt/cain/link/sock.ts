// Root's own unix socket to the link (C1), named in one place (Cain 0.35.10): the link serves it (http.ts serveRoot),
// and root's callers (the site feed's linkCard and linkRelay) post to it, so the path the feed calls is the one served.
export const ROOT_SOCK = "/run/cain/link.sock";
export const rootSock = (env: Record<string, string | undefined> = process.env): string => env.CAIN_LINK_SOCK ?? ROOT_SOCK;
