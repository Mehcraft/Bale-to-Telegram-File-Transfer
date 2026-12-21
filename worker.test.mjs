// Run with: node --test worker.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";

const ENV = {
  TELEGRAM_BOT_TOKEN: "tg-token",
  BALE_BOT_TOKEN: "bale-token",
  WEBHOOK_SECRET: "s3cret-path-value",
  ADMIN_SECRET: "admin-value",
  USER_MAPPING: JSON.stringify({ "111": "222" }),
};

function mockFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  };
  return calls;
}

const okJson = (body) =>
  new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });

test("forged update on the old public /endpoint path is rejected", async () => {
  const calls = mockFetch(() => okJson({ ok: true }));
  const res = await worker.fetch(
    new Request("https://w.example/endpoint", {
      method: "POST",
      body: JSON.stringify({ message: { chat: { id: 111 }, document: { file_id: "x" } } }),
    }),
    ENV,
  );
  assert.equal(res.status, 404);
  assert.equal(calls.length, 0); // nothing reaches Bale or Telegram
});

test("/rw without the admin secret does nothing", async () => {
  const calls = mockFetch(() => okJson({ ok: true }));
  const res = await worker.fetch(new Request("https://w.example/rw"), ENV);
  assert.equal(res.status, 404);
  assert.equal(calls.length, 0);
});

test("/rw with the admin secret registers the secret webhook path", async () => {
  const calls = mockFetch(() => okJson({ ok: true, result: true }));
  const res = await worker.fetch(
    new Request("https://w.example/rw", { headers: { "x-admin-secret": ENV.ADMIN_SECRET } }),
    ENV,
  );
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /tapi\.bale\.ai\/botbale-token\/setWebhook/);
  assert.equal(
    JSON.parse(calls[0].init.body).url,
    `https://w.example/endpoint/${ENV.WEBHOOK_SECRET}`,
  );
});

test("missing secrets fail closed", async () => {
  const res = await worker.fetch(new Request("https://w.example/rw"), {});
  assert.equal(res.status, 500);
});

test("unauthorized Bale user never reaches Telegram", async () => {
  const calls = mockFetch(() => okJson({ ok: true }));
  const res = await worker.fetch(
    new Request(`https://w.example/endpoint/${ENV.WEBHOOK_SECRET}`, {
      method: "POST",
      body: JSON.stringify({
        message: { chat: { id: 999 }, message_id: 1, document: { file_id: "x", file_size: 10 } },
      }),
    }),
    ENV,
  );
  assert.equal(res.status, 200);
  assert.ok(calls.every((c) => !c.url.includes("api.telegram.org")));
});

test("authorized document is forwarded with its caption", async () => {
  const calls = mockFetch((url) => {
    if (url.includes("/getFile")) return okJson({ ok: true, result: { file_path: "files/a.pdf" } });
    if (url.includes("files/a.pdf")) return new Response(new Uint8Array([1, 2, 3]));
    return okJson({ ok: true });
  });
  const res = await worker.fetch(
    new Request(`https://w.example/endpoint/${ENV.WEBHOOK_SECRET}`, {
      method: "POST",
      body: JSON.stringify({
        message: {
          chat: { id: 111 },
          message_id: 2,
          caption: "hello",
          document: { file_id: "x", file_size: 3, file_name: "a.pdf" },
        },
      }),
    }),
    ENV,
  );
  assert.equal(res.status, 200);
  const tg = calls.find((c) => c.url.includes("api.telegram.org"));
  assert.ok(tg, "Telegram was called");
  assert.match(tg.url, /sendDocument/);
  assert.equal(tg.init.body.get("chat_id"), "222");
  assert.equal(tg.init.body.get("caption"), "hello");
});

test("oversized photo is rejected before download", async () => {
  const calls = mockFetch(() => okJson({ ok: true }));
  await worker.fetch(
    new Request(`https://w.example/endpoint/${ENV.WEBHOOK_SECRET}`, {
      method: "POST",
      body: JSON.stringify({
        message: {
          chat: { id: 111 },
          message_id: 3,
          photo: [{ file_id: "small", file_size: 10 }, { file_id: "big", file_size: 30 * 1024 * 1024 }],
        },
      }),
    }),
    ENV,
  );
  assert.ok(calls.every((c) => !c.url.includes("/getFile")));
  assert.ok(calls.every((c) => !c.url.includes("api.telegram.org")));
});
