/**
 * MailLite 反馈邮件接收 Worker
 *
 * 作用：把发往 feedback@maillite.dev 的邮件解析成纯文本，存入 KV；
 *       本机 `scripts/feedback-intake.py --once` 通过 /pull 取走并删除。
 * 同时把原邮件转发到 FORWARD_TO，保证人工也能在邮箱里看到。
 *
 * 需要绑定的环境变量 / 密钥：
 *   FEEDBACK_KV  KV 命名空间绑定
 *   PULL_TOKEN   拉取令牌（与本地 ~/.maillite-cockpit/feedback-source.json 的 workerToken 一致）
 *   FORWARD_TO   人工收件邮箱，例如 you@gmail.com
 */

const MAX_BODY = 20000;
const TTL_SECONDS = 60 * 60 * 24 * 30;

function htmlToText(html) {
  return String(html)
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&")
    .replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

function decodeBody(body, encoding) {
  const enc = String(encoding || "").toLowerCase().trim();
  try {
    if (enc === "base64") {
      const bin = atob(body.replace(/\s+/g, ""));
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      return new TextDecoder("utf-8").decode(bytes);
    }
    if (enc === "quoted-printable") {
      const src = body.replace(/=\r?\n/g, "");
      const bytes = [];
      for (let i = 0; i < src.length; i += 1) {
        if (src[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(src.substr(i + 1, 2))) {
          bytes.push(parseInt(src.substr(i + 1, 2), 16));
          i += 2;
        } else {
          bytes.push(src.charCodeAt(i) & 0xff);
        }
      }
      return new TextDecoder("utf-8").decode(Uint8Array.from(bytes));
    }
  } catch (err) {
    return body;
  }
  return body;
}

function splitMessage(raw) {
  const match = raw.match(/\r?\n\r?\n/);
  if (!match || match.index === undefined) return { headerText: raw, body: "" };
  return { headerText: raw.slice(0, match.index), body: raw.slice(match.index + match[0].length) };
}

function headerValue(headerText, name) {
  const re = new RegExp(`^${name}:\\s*([\\s\\S]*?)(?=\\r?\\n[^\\s]|$)`, "im");
  const m = headerText.match(re);
  return m ? m[1].replace(/\r?\n\s+/g, " ").trim() : "";
}

function parsePart(headerText, body, depth = 0) {
  const contentType = headerValue(headerText, "content-type") || "text/plain";
  const encoding = headerValue(headerText, "content-transfer-encoding");
  if (/^multipart\//i.test(contentType) && depth < 5) {
    const boundaryMatch = contentType.match(/boundary="?([^";]+)"?/i);
    if (!boundaryMatch) return { text: "", html: "" };
    const boundary = `--${boundaryMatch[1]}`;
    const sections = body.split(boundary);
    let text = "";
    let html = "";
    for (const section of sections) {
      const trimmed = section.replace(/^\r?\n/, "");
      if (!trimmed.trim() || /^--\s*$/.test(trimmed.trim())) continue;
      const inner = splitMessage(trimmed);
      const parsed = parsePart(inner.headerText, inner.body, depth + 1);
      if (!text && parsed.text) text = parsed.text;
      if (!html && parsed.html) html = parsed.html;
    }
    return { text, html };
  }
  const decoded = decodeBody(body, encoding);
  if (/^text\/html/i.test(contentType)) return { text: "", html: decoded };
  return { text: decoded, html: "" };
}

function extractText(raw) {
  const { headerText, body } = splitMessage(raw);
  const parsed = parsePart(headerText, body);
  const plain = (parsed.text || "").trim();
  if (plain) return plain.slice(0, MAX_BODY);
  const fromHtml = htmlToText(parsed.html || "");
  return fromHtml.slice(0, MAX_BODY);
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export default {
  async email(message, env) {
    const raw = await new Response(message.raw).text();
    const item = {
      messageId: (message.headers.get("message-id") || `cf-${Date.now()}-${crypto.randomUUID()}`).slice(0, 200),
      from: message.from || "",
      to: message.to || "",
      subject: message.headers.get("subject") || "",
      receivedAt: new Date().toISOString(),
      text: extractText(raw),
    };
    await env.FEEDBACK_KV.put(`fb:${Date.now()}:${crypto.randomUUID()}`, JSON.stringify(item), {
      expirationTtl: TTL_SECONDS,
    });
    if (env.FORWARD_TO) {
      try {
        await message.forward(env.FORWARD_TO);
      } catch (err) {
        // 转发失败不影响 KV 暂存，返回给发件人的状态仍为成功
      }
    }
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health") return jsonResponse({ ok: true, service: "maillite-feedback" });
    if (url.pathname !== "/pull") return jsonResponse({ error: "Not Found" }, 404);
    if (!env.PULL_TOKEN || url.searchParams.get("token") !== env.PULL_TOKEN) {
      return jsonResponse({ error: "Forbidden" }, 403);
    }
    const rawLimit = parseInt(url.searchParams.get("limit") || "20", 10);
    const limit = Math.min(Number.isFinite(rawLimit) ? rawLimit : 20, 50);
    const listed = await env.FEEDBACK_KV.list({ prefix: "fb:", limit });
    const messages = [];
    for (const key of listed.keys) {
      const stored = await env.FEEDBACK_KV.get(key.name);
      // KV 写入后可能短暂只可见键、取不到值：此时保留，等下一轮再取，避免消息丢失
      if (!stored) continue;
      let item = null;
      try {
        item = JSON.parse(stored);
      } catch (err) {
        item = null;
      }
      if (item && typeof item === "object") {
        messages.push(item);
      }
      await env.FEEDBACK_KV.delete(key.name);
    }
    return jsonResponse({ messages, remaining: listed.list_complete ? 0 : 1 });
  },
};
