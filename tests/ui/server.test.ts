import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ActionError } from "../../src/ui/actions.js";
import { type ActionRequest, createUiServer } from "../../src/ui/server.js";

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

let port = 0;
let close: () => Promise<void> = async () => undefined;
let assets = "";
let acted: ActionRequest[] = [];
let actError: Error | null = null;

function call(path: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path, method: opts.method ?? "GET", headers: { host: `127.0.0.1:${port}`, ...opts.headers } },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => {
          body += c;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

const post = (body: unknown, headers: Record<string, string> = {}) =>
  call("/api/actions", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", "x-sprintsaver-token": "jeton", ...headers },
  });

beforeEach(async () => {
  acted = [];
  actError = null;
  assets = await mkdtemp(join(tmpdir(), "ss-ui-assets-"));
  await writeFile(join(assets, "styles.css"), "body{}");
  await writeFile(join(tmpdir(), "ss-ui-secret.css"), "secret");
  const server = createUiServer({
    assetsDir: assets,
    token: "jeton",
    handlers: {
      page: async () => "<!doctype html><title>page</title>",
      main: async () => "<main>contenu</main>",
      ticket: async (key) => (key === "demo-1" ? "<p>ticket</p>" : null),
      act: async (req) => {
        if (actError) throw actError;
        acted.push(req);
        return { label: "Relancer" };
      },
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  close = () => new Promise((resolve) => server.close(() => resolve()));
});

afterEach(async () => {
  await close();
  await rm(assets, { recursive: true, force: true });
});

describe("serveur de l'interface", () => {
  it("sert la page avec une CSP stricte, et le fragment principal", async () => {
    const page = await call("/");
    expect(page.status).toBe(200);
    expect(page.body).toContain("<title>page</title>");
    expect(page.headers["content-security-policy"]).toContain("script-src 'self'");
    expect(page.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect((await call("/?main")).body).toBe("<main>contenu</main>");
  });

  it("refuse un nom d'hôte non local (DNS rebinding)", async () => {
    const res = await call("/", { headers: { host: `evil.example:${port}` } });
    expect(res.status).toBe(403);
  });

  it("304 quand la page n'a pas changé", async () => {
    const first = await call("/?main");
    const etag = String(first.headers.etag);
    expect((await call("/?main", { headers: { "if-none-match": etag } })).status).toBe(304);
  });

  it("une action demande le jeton de la page et une origine locale", async () => {
    expect((await post({ key: "demo-1", action: "retry" }, { "x-sprintsaver-token": "autre" })).status).toBe(403);
    expect((await post({ key: "demo-1", action: "retry" }, { origin: "https://evil.example" })).status).toBe(403);
    expect(acted).toEqual([]);

    const ok = await post(
      { key: "demo-1", action: "retry-phase", phase: "review", text: "consigne" },
      { origin: `http://127.0.0.1:${port}` },
    );
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body)).toEqual({ ok: true, label: "Relancer" });
    expect(acted).toEqual([{ key: "demo-1", action: "retry-phase", phase: "review", text: "consigne" }]);
  });

  it("erreur de saisie : 400 et son message ; erreur GitLab : 502", async () => {
    actError = new ActionError("Choisis la phase d'où repartir.");
    const bad = await post({ key: "demo-1", action: "retry-phase" });
    expect(bad.status).toBe(400);
    expect(JSON.parse(bad.body).error).toBe("Choisis la phase d'où repartir.");
    actError = new Error("403 Forbidden");
    expect((await post({ key: "demo-1", action: "retry" })).status).toBe(502);
    expect((await post("pas un objet")).status).toBe(400);
  });

  it("une action n'accepte que du JSON en POST", async () => {
    const res = await call("/api/actions", {
      method: "POST",
      body: "key=demo-1",
      headers: { "content-type": "text/plain", "x-sprintsaver-token": "jeton" },
    });
    expect(res.status).toBe(415);
    expect((await call("/", { method: "DELETE" })).status).toBe(405);
  });

  it("fichiers statiques : seulement ceux du dossier, avec un type connu", async () => {
    const css = await call("/assets/styles.css");
    expect(css.status).toBe(200);
    expect(css.headers["content-type"]).toContain("text/css");
    expect((await call("/assets/..%2fss-ui-secret.css")).status).toBe(404);
    expect((await call("/assets/absent.css")).status).toBe(404);
  });

  it("page d'un ticket : 404 si inconnu", async () => {
    expect((await call("/t/demo-1")).body).toBe("<p>ticket</p>");
    expect((await call("/t/demo-2")).status).toBe(404);
    expect((await call("/t/..%2Fetc")).status).toBe(404);
  });
});
