// Bale -> Telegram file-transfer bridge (Cloudflare Worker, module syntax).
//
// Security model:
// - No credentials in code. Tokens/secrets come from Worker secrets (env).
// - Bale's Bot API documents no secret_token header for webhooks, so the
//   webhook lives on an unguessable secret path: /endpoint/<WEBHOOK_SECRET>.
//   Anyone who does not know the secret gets a plain 404, so a forged
//   update cannot impersonate an allowlisted Bale user.
// - /rw (webhook registration) requires the ADMIN_SECRET header.
// - The worker fails closed when a required secret is missing.

const MAX_FILE_SIZE = 20 * 1024 * 1024; // 20 MB (Bale bot download limit)
const REQUIRED_ENV = [
  "TELEGRAM_BOT_TOKEN",
  "BALE_BOT_TOKEN",
  "WEBHOOK_SECRET",
  "ADMIN_SECRET",
  "USER_MAPPING",
];

export default {
  async fetch(request, env) {
    const missing = REQUIRED_ENV.filter((name) => !env[name]);
    if (missing.length > 0) {
      console.error("Missing required env:", missing.join(", "));
      return new Response("Server misconfigured", { status: 500 });
    }

    const url = new URL(request.url);

    if (url.pathname === "/rw" || url.pathname === "/registerWebhook") {
      if (!timingSafeEqual(request.headers.get("x-admin-secret") ?? "", env.ADMIN_SECRET)) {
        return new Response("Not Found", { status: 404 });
      }
      return registerWebhook(url, env);
    }

    const webhookPath = `/endpoint/${env.WEBHOOK_SECRET}`;
    if (timingSafeEqual(url.pathname, webhookPath)) {
      if (request.method !== "POST") {
        return new Response("Method Not Allowed", { status: 405 });
      }
      return handleWebhook(request, env);
    }

    return new Response("Not Found", { status: 404 });
  },
};

// Constant-time string comparison (lengths may leak, contents do not).
function timingSafeEqual(a, b) {
  const enc = new TextEncoder();
  const ba = enc.encode(a);
  const bb = enc.encode(b);
  let diff = ba.length ^ bb.length;
  const len = Math.max(ba.length, bb.length);
  for (let i = 0; i < len; i++) {
    diff |= (ba[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

async function registerWebhook(url, env) {
  const webhookUrl = `${url.origin}/endpoint/${env.WEBHOOK_SECRET}`;
  const response = await fetch(`https://tapi.bale.ai/bot${env.BALE_BOT_TOKEN}/setWebhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: webhookUrl }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.ok) {
    console.error("setWebhook failed:", response.status);
    return new Response("Webhook registration failed", { status: 502 });
  }
  return Response.json({ ok: true });
}

async function handleWebhook(request, env) {
  let update;
  try {
    update = await request.json();
  } catch {
    return new Response("Bad Request", { status: 400 });
  }
  if (update?.message?.chat?.id != null) {
    try {
      await processMessage(update.message, env);
    } catch (error) {
      console.error("Error processing message:", error);
    }
  }
  return new Response("OK");
}

function parseUserMapping(env) {
  try {
    const mapping = JSON.parse(env.USER_MAPPING);
    return mapping && typeof mapping === "object" ? mapping : {};
  } catch {
    console.error("USER_MAPPING is not valid JSON");
    return {};
  }
}

async function processMessage(message, env) {
  const userId = String(message.chat.id);
  const recipientId = parseUserMapping(env)[userId];

  if (!recipientId) {
    await sendBaleMessage(env, userId, message.message_id, "❌ You are not authorized to use this bot.");
    return;
  }

  if (message.text === "/start") {
    await sendBaleMessage(
      env, userId, message.message_id,
      "👋 Welcome!\n\nSend a file to forward to the recipient.\n\n📁 Max file size: 20 MB",
    );
    return;
  }

  const media = pickMedia(message);
  if (!media) {
    await sendBaleMessage(env, userId, message.message_id, "❌ Please send a file.");
    return;
  }

  await transferFile(env, userId, String(recipientId), media, message.caption);
}

function pickMedia(message) {
  if (message.document) {
    return { kind: "document", method: "sendDocument", file: message.document, name: message.document.file_name || "file" };
  }
  if (Array.isArray(message.photo) && message.photo.length > 0) {
    const largest = message.photo[message.photo.length - 1];
    return { kind: "photo", method: "sendPhoto", file: largest, name: "photo.jpg" };
  }
  if (message.video) {
    return { kind: "video", method: "sendVideo", file: message.video, name: message.video.file_name || "video.mp4" };
  }
  if (message.audio) {
    return { kind: "audio", method: "sendAudio", file: message.audio, name: message.audio.file_name || "audio.mp3" };
  }
  return null;
}

async function transferFile(env, senderId, recipientId, media, caption) {
  const { kind, method, file, name } = media;

  if (file.file_size && file.file_size > MAX_FILE_SIZE) {
    await sendBaleMessage(env, senderId, null,
      `❌ Error: File size (${formatSize(file.file_size)}) exceeds max limit (20 MB).`);
    return;
  }

  try {
    await sendBaleMessage(env, senderId, null, "⏳ Processing...");

    const filePath = await getBaleFilePath(env, file.file_id);
    const buffer = await downloadBaleFile(env, filePath);

    const formData = new FormData();
    formData.append("chat_id", recipientId);
    formData.append(kind, new Blob([buffer]), name);
    if (kind === "video") formData.append("supports_streaming", "true");
    if (caption) formData.append("caption", caption.slice(0, 1024));

    const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: "POST",
      body: formData,
    });
    const result = await response.json().catch(() => null);

    if (response.ok && result?.ok) {
      await sendBaleMessage(env, senderId, null, "✅ File sent successfully to Telegram.");
    } else {
      console.error("Telegram API error:", response.status, result?.description ?? "");
      await sendBaleMessage(env, senderId, null, "❌ Error while transferring file to Telegram.");
    }
  } catch (error) {
    console.error("Error transferring file:", error);
    await sendBaleMessage(env, senderId, null, "❌ Error while transferring file to Telegram.");
  }
}

// ==================== Bale API ====================

async function sendBaleMessage(env, chatId, replyId, text) {
  const params = { chat_id: chatId, text };
  if (replyId) params.reply_to_message_id = replyId;
  const response = await fetch(`https://tapi.bale.ai/bot${env.BALE_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!response.ok) console.error("Bale sendMessage failed:", response.status);
}

async function getBaleFilePath(env, fileId) {
  const response = await fetch(
    `https://tapi.bale.ai/bot${env.BALE_BOT_TOKEN}/getFile?file_id=${encodeURIComponent(fileId)}`,
  );
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.ok || !data.result?.file_path) {
    throw new Error(`Bale getFile failed (${response.status})`);
  }
  return data.result.file_path;
}

async function downloadBaleFile(env, filePath) {
  const response = await fetch(`https://tapi.bale.ai/bot${env.BALE_BOT_TOKEN}/${filePath}`);
  if (!response.ok) {
    throw new Error(`Bale file download failed (${response.status})`);
  }
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > MAX_FILE_SIZE) throw new Error("Downloaded file exceeds max limit");
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > MAX_FILE_SIZE) throw new Error("Downloaded file exceeds max limit");
  return buffer;
}

// ==================== Utilities ====================

function formatSize(bytes) {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const sizes = ["B", "KB", "MB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
}
