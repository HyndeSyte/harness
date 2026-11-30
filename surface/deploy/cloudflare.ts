// The Cloudflare API, the few calls the surface's setup, smoke test and Pi steps make
// (surface/README.md, Deploy). A token goes in a header only: never into a URL, a message or an error.
// Every error names the call (method and path, with ids) and Cloudflare's own error codes, never a body
// that could echo a value back.

export const API = "https://api.cloudflare.com/client/v4";

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export class CfError extends Error {
  constructor(
    readonly method: string,
    readonly path: string,
    readonly status: number,
    readonly codes: number[],
  ) {
    super(`Cloudflare ${method} ${path}: ${status}${codes.length ? ` (codes ${codes.join(", ")})` : ""}`);
  }
}

export interface Cf {
  get<T = unknown>(path: string): Promise<T>;
  // Every page of a list (perPage a page, 50 unless the endpoint takes fewer); a non-list throws.
  list<T = unknown>(path: string, perPage?: number): Promise<T[]>;
  // One GET whose result must be a list (not paged); anything else throws.
  rows<T = unknown>(path: string): Promise<T[]>;
  post<T = unknown>(path: string, body: unknown): Promise<T>;
  put<T = unknown>(path: string, body: unknown): Promise<T>;
  patch<T = unknown>(path: string, body: unknown): Promise<T>;
  del<T = unknown>(path: string): Promise<T>;
  // A multipart upload (a Pages deployment, a Worker script): the form goes as the body, as is.
  form<T = unknown>(method: "POST" | "PUT", path: string, body: FormData): Promise<T>;
  // Whether the path answers (a 404 is false; any other failure throws).
  exists(path: string): Promise<boolean>;
  // Every call made, as "METHOD path": the tests read it, and a dry plan prints it.
  readonly calls: string[];
}

// A client for one token. Paths are below /client/v4 and start with "/".
export function cloudflare(token: string, fetchFn: Fetch = (u, i) => fetch(u, i)): Cf {
  if (!token || /\s/.test(token)) throw new Error("the Cloudflare token is missing or not one line");
  const calls: string[] = [];
  async function call<T>(method: string, path: string, body?: unknown): Promise<{ status: number; result: T; info?: { total_pages?: number } }> {
    if (!path.startsWith("/") || path.includes("://")) throw new Error(`not an API path: ${path}`);
    calls.push(`${method} ${path.split("?")[0]}`);
    const isForm = body instanceof FormData;
    let res: Response;
    try {
      res = await fetchFn(API + path, {
        method,
        redirect: "manual",
        headers: { authorization: `Bearer ${token}`, ...(body === undefined || isForm ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: isForm ? body : JSON.stringify(body) }),
      });
    } catch {
      throw new CfError(method, path.split("?")[0], 0, []);
    }
    let parsed: { success?: boolean; result?: T; errors?: { code?: number }[]; result_info?: { total_pages?: number } } = {};
    try {
      parsed = await res.json();
    } catch {}
    if (!res.ok || parsed.success === false) {
      const codes = (parsed.errors ?? []).map((e) => Number(e?.code)).filter((c) => Number.isFinite(c));
      throw new CfError(method, path.split("?")[0], res.status, codes);
    }
    return { status: res.status, result: parsed.result as T, info: parsed.result_info };
  }
  return {
    calls,
    get: async (p) => (await call<never>("GET", p)).result,
    async list<T>(p: string, perPage = 50): Promise<T[]> {
      const out: T[] = [];
      for (let page = 1; page <= 50; page++) {
        const sep = p.includes("?") ? "&" : "?";
        const r = await call<T[]>("GET", `${p}${sep}page=${page}&per_page=${perPage}`);
        // A list that isn't a list is an answer this can't read: never taken as "none there".
        if (!Array.isArray(r.result)) throw new Error(`Cloudflare GET ${p.split("?")[0]}: the answer is not a list`);
        out.push(...r.result);
        const pages = r.info?.total_pages ?? 1;
        if (page >= pages || r.result.length === 0) return out;
      }
      throw new Error(`Cloudflare GET ${p.split("?")[0]}: more than 50 pages`);
    },
    async rows<T>(p: string): Promise<T[]> {
      const r = (await call<T[]>("GET", p)).result;
      if (!Array.isArray(r)) throw new Error(`Cloudflare GET ${p.split("?")[0]}: the answer is not a list`);
      return r;
    },
    post: async (p, b) => (await call<never>("POST", p, b)).result,
    put: async (p, b) => (await call<never>("PUT", p, b)).result,
    patch: async (p, b) => (await call<never>("PATCH", p, b)).result,
    del: async (p) => (await call<never>("DELETE", p)).result,
    form: async (m, p, b) => (await call<never>(m, p, b)).result,
    async exists(p) {
      try {
        await call("GET", p);
        return true;
      } catch (e) {
        if (e instanceof CfError && e.status === 404) return false;
        throw e;
      }
    },
  };
}
