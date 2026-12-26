import { errorFields, logEvent } from "./log.ts";

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export async function sendTelegramMessage(
  botToken: string,
  chatId: string | number,
  text: string
): Promise<boolean> {
  if (!botToken || !chatId) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      }),
    });
    if (!res.ok) {
      logEvent("error", "telegram_send_message_failed", { status: res.status });
      return false;
    }
    return true;
  } catch (err) {
    logEvent("error", "telegram_send_message_exception", errorFields(err));
    return false;
  }
}

export async function sendTelegramDocument(
  botToken: string,
  chatId: string | number,
  filename: string,
  content: string,
  mimeType = "text/csv;charset=utf-8",
  caption?: string
): Promise<boolean> {
  if (!botToken || !chatId) return false;
  try {
    const form = new FormData();
    form.append("chat_id", String(chatId));
    if (caption) form.append("caption", caption);
    form.append("document", new Blob([content], { type: mimeType }), filename);

    const res = await fetch(`https://api.telegram.org/bot${botToken}/sendDocument`, {
      method: "POST",
      body: form,
    });
    if (!res.ok) {
      logEvent("error", "telegram_send_document_failed", { status: res.status });
      return false;
    }
    return true;
  } catch (err) {
    logEvent("error", "telegram_send_document_exception", errorFields(err));
    return false;
  }
}
