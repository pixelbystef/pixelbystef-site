// pixelbystef.com — static site + enquiry form handler.
import { EmailMessage } from "cloudflare:email";
import { handleGallery, handleAdmin } from "./gallery.js";
import { handleStudio } from "./studio.js";
// Static files in ./public are served directly by Cloudflare; this Worker only
// runs for paths that aren't files (e.g. POST /api/enquiry).

const TO = "pixelbystef@gmail.com";
const CANONICAL_HOST = "pixelbystef.com";
const FROM = { email: "website@pixelbystef.com", name: "pixelbystef website" };

const clean = (v, max = 200) =>
  String(v ?? "").replace(/[\r\n]+/g, " ").trim().slice(0, max);
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));


// Base64 for UTF-8 text (MIME bodies and encoded-word headers).
const b64 = (str) => {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
};
const wrap76 = (s) => s.replace(/.{1,76}/g, "$&\r\n");
const encWord = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`);

// Fallback: classic Email Routing "send email from Worker" with a raw MIME message.
async function sendRaw(env, { subject, text, html, replyName, replyEmail }) {
  const boundary = "pbs-" + crypto.randomUUID();
  const raw = [
    `From: ${encWord(FROM.name)} <${FROM.email}>`,
    `To: <${TO}>`,
    ...(replyEmail ? [`Reply-To: ${encWord(replyName)} <${replyEmail}>`] : []),
    `Subject: ${encWord(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@pixelbystef.com>`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrap76(b64(text)),
    `--${boundary}`,
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrap76(b64(html)),
    `--${boundary}--`,
    "",
  ].join("\r\n");
  await env.EMAIL.send(new EmailMessage(FROM.email, TO, raw));
}

function reply(request, status, body) {
  const wantsJson = (request.headers.get("Accept") || "").includes("application/json");
  if (wantsJson) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
  // No-JS fallback: go to the thank-you page, or back to the form on error.
  return Response.redirect(new URL(body.ok ? "/thanks" : "/contact", request.url), 303);
}

async function handleEnquiry(request, env) {
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  }

  let data;
  try {
    data = await request.formData();
  } catch {
    return reply(request, 400, { ok: false, error: "Couldn't read the form." });
  }
  const get = (k) => data.get(k);

  // Honeypot: real people never fill this hidden field. Pretend success.
  if (clean(get("company"))) return reply(request, 200, { ok: true });

  const f = {
    names: clean(get("names"), 120),
    email: clean(get("email"), 160),
    phone: clean(get("phone"), 40),
    type: clean(get("type"), 60),
    medium: clean(get("medium"), 40),
    date: clean(get("date"), 80),
    place: clean(get("place"), 120),
    source: clean(get("source"), 120),
    message: String(get("message") ?? "").trim().slice(0, 5000),
  };

  // An email is needed unless they left a phone number instead (the /prewedindo form only asks for WhatsApp).
  const canReply = f.email ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email) : f.phone.replace(/\D/g, "").length >= 6;
  if (!f.names || !f.message || !canReply) {
    return reply(request, 400, { ok: false, error: f.email || !f.phone ? "Please add your names, a valid email and a short message." : "Please add your names and a full phone number." });
  }

  const rows = [
    ["Names", f.names],
    ["Email", f.email],
    ["Phone", f.phone],
    ["Shooting", f.type],
    ["Photo / film", f.medium],
    ["Date", f.date],
    ["Where", f.place],
    ["Found me via", f.source],
  ].filter(([, v]) => v);

  const howToReply = f.email ? "Hit reply to answer them directly." : `They left no email, so reply by WhatsApp or phone: ${f.phone}`;
  const sentFrom = `Sent from the ${f.email ? "contact form on pixelbystef.com" : "pixelbystef.com website"}. ${howToReply}`;
  const text =
    rows.map(([k, v]) => `${k}: ${v}`).join("\n") +
    `\n\nTheir story:\n${f.message}\n\n— ${sentFrom}`;

  const htmlBody = `<div style="font-family:Georgia,serif;max-width:600px">
<h2 style="font-weight:normal">New enquiry: ${esc(f.type || "enquiry")}</h2>
<table style="font-family:Arial,sans-serif;font-size:14px;border-collapse:collapse">
${rows.map(([k, v]) => `<tr><td style="padding:4px 16px 4px 0;color:#6f6863">${esc(k)}</td><td style="padding:4px 0">${esc(v)}</td></tr>`).join("\n")}
</table>
<h3 style="font-weight:normal;margin-top:24px">Their story</h3>
<p style="font-family:Arial,sans-serif;font-size:15px;white-space:pre-wrap">${esc(f.message)}</p>
<p style="font-family:Arial,sans-serif;font-size:12px;color:#6f6863">${esc(sentFrom)}</p>
</div>`;

  const subject = `New enquiry: ${f.type || "enquiry"} · ${f.names}${f.date ? " · " + f.date : ""}`;
  let firstErr;
  try {
    await env.EMAIL.send({
      to: TO,
      from: FROM,
      ...(f.email ? { replyTo: { email: f.email, name: f.names } } : {}),
      subject,
      text,
      html: htmlBody,
    });
  } catch (err) {
    firstErr = err;
    console.error("structured send failed", err && err.code, err && err.message);
    try {
      await sendRaw(env, { subject, text, html: htmlBody, replyName: f.names, replyEmail: f.email });
      firstErr = null;
    } catch (err2) {
      console.error("raw send failed", err2 && err2.code, err2 && err2.message);
      const c1 = String((firstErr && (firstErr.code || firstErr.message)) || "?").slice(0, 60);
      const c2 = String((err2 && (err2.code || err2.message)) || "?").slice(0, 60);
      return reply(request, 500, { ok: false, error: `(Error: ${c1} / ${c2})` });
    }
  }
  return reply(request, 200, { ok: true });
}

const PAGE_ALIASES = {
  "/wedding": "/weddings",
  "/proposal": "/proposals",
  "/elopement": "/elopements",
  "/couple": "/couples",
  "/film": "/films",
};
// Capitalised spellings of the real pages (e.g. /Weddings) also land on the lowercase page.
for (const p of Object.values(PAGE_ALIASES)) PAGE_ALIASES[p] = p;
// Graduation shoots aren't offered for now: old links go to the homepage.
for (const p of ["/grad", "/grads", "/graduation", "/graduations"]) PAGE_ALIASES[p] = "/";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // One address for everyone (and Google): www. and new. go to pixelbystef.com. Preview hosts (<branch>.new.pixelbystef.com) are left alone.
    if (url.hostname === "www." + CANONICAL_HOST || url.hostname === "new." + CANONICAL_HOST) {
      url.hostname = CANONICAL_HOST;
      url.protocol = "https:";
      return Response.redirect(url.toString(), 301);
    }
    // Old/alternative page addresses (e.g. /wedding, /Proposal, /elopement.html) go to the real page.
    const alias = PAGE_ALIASES[url.pathname.toLowerCase().replace(/(\.html|\/)$/, "")];
    if (alias && alias !== url.pathname) {
      url.pathname = alias;
      return Response.redirect(url.toString(), 301);
    }
    if (url.pathname === "/api/enquiry") return handleEnquiry(request, env);
    if (url.pathname === "/g" || url.pathname.startsWith("/g/")) return handleGallery(request, env);
    if (url.pathname.startsWith("/g-admin/")) return handleAdmin(request, env);
    if (/^\/(studio|sign\/|i\/|c\/)/.test(url.pathname + (url.pathname === "/studio" ? "/" : ""))) return handleStudio(request, env);
    return env.ASSETS.fetch(request);
  },
};
