// MailLite Cloudflare Email Routing 入站 Worker
// 运行环境：Cloudflare Workers（Email Workers），仅使用 Web Crypto API，无任何 npm 依赖。
//
// 必需环境变量 / Secret：
//   MAILLITE_INBOUND_URL     完整入站地址，例如 https://mail.example.com/api/v1/inbound/cf-email
//   MAILLITE_INBOUND_SECRET  MailLite 设置页「轮换密钥」生成的 64 位十六进制密钥，请用 wrangler secret put 写入
// 可选环境变量：
//   FALLBACK_FORWARD_TO      投递失败时的兜底转发邮箱；未配置时仅记录错误日志
//   REJECT_ON_FAILURE        设为 "true" 且未配置兜底转发时，失败后调用 message.setReject 拒收

const encoder = new TextEncoder();

function toHex(buffer) {
  const bytes = new Uint8Array(buffer);
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

async function signInboundPayload(secret, timestamp, rawBytes) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  // 与 Go 端完全一致：先写入 timestamp + "." 的 UTF-8 字节，再拼接原始 rawBody 字节，
  // 不经过字符串解码，避免二进制附件或非法 UTF-8 字节被替换后验签失败。
  const prefix = encoder.encode(`${timestamp}.`);
  const payload = new Uint8Array(prefix.length + rawBytes.length);
  payload.set(prefix, 0);
  payload.set(rawBytes, prefix.length);
  const signature = await crypto.subtle.sign("HMAC", key, payload);
  return `sha256=${toHex(signature)}`;
}

export default {
  async email(message, env, ctx) {
    const inboundURL = (env.MAILLITE_INBOUND_URL || "").trim();
    const secret = (env.MAILLITE_INBOUND_SECRET || "").trim();
    const fallbackForwardTo = (env.FALLBACK_FORWARD_TO || "").trim();

    try {
      if (!inboundURL) {
        throw new Error("MAILLITE_INBOUND_URL 未配置");
      }
      if (!secret) {
        throw new Error("MAILLITE_INBOUND_SECRET 未配置");
      }
      const rawBytes = new Uint8Array(await new Response(message.raw).arrayBuffer());
      const timestamp = Math.floor(Date.now() / 1000).toString();
      const signature = await signInboundPayload(secret, timestamp, rawBytes);

      const headers = {
        "Content-Type": "message/rfc822",
        "X-MailLite-Timestamp": timestamp,
        "X-MailLite-Signature": signature,
      };
      if (message.to) {
        headers["X-MailLite-Rcpt-To"] = message.to;
      }
      if (message.from) {
        headers["X-MailLite-Mail-From"] = message.from;
      }

      const response = await fetch(inboundURL, {
        method: "POST",
        headers,
        body: rawBytes,
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(`MailLite 入站接口返回 ${response.status}: ${detail.slice(0, 500)}`);
      }
      const result = await response.json().catch(() => null);
      console.log(
        `MailLite 入站投递成功: to=${message.to} message_id=${result && result.message_id} duplicate=${result && result.duplicate}`
      );
    } catch (err) {
      console.error(`MailLite 入站投递失败: to=${message.to} from=${message.from} err=${err && err.message ? err.message : String(err)}`);
      if (fallbackForwardTo) {
        try {
          await message.forward(fallbackForwardTo);
          console.warn(`MailLite 入站失败，已兜底转发至 ${fallbackForwardTo}`);
          return;
        } catch (forwardErr) {
          console.error(`MailLite 兜底转发失败: ${forwardErr && forwardErr.message ? forwardErr.message : String(forwardErr)}`);
        }
      }
      if (String(env.REJECT_ON_FAILURE || "").toLowerCase() === "true") {
        message.setReject("MailLite inbound delivery failed");
      }
    }
  },
};