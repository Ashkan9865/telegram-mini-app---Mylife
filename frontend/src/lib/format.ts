export function formatMoney(amount: number, currency: "IRT" | "USD" | "USDT"): string {
  const formatted = new Intl.NumberFormat("en-US", {
    maximumFractionDigits: currency === "IRT" ? 0 : 2,
  }).format(amount || 0);
  if (currency === "IRT") return `${formatted} ت`;
  if (currency === "USD") return `$${formatted}`;
  return `${formatted} USDT`;
}

export function formatNum(value: number | null | undefined, maxDecimals = 2): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: maxDecimals }).format(value);
}

export function formatTimeTehran(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat("fa-IR", {
      timeZone: "Asia/Tehran",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return "—";
  }
}

export function formatDateTehran(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat("fa-IR", {
      timeZone: "Asia/Tehran",
      month: "short",
      day: "numeric",
    }).format(new Date(iso));
  } catch {
    return "—";
  }
}

export function formatDuration(mins: number | null | undefined): string {
  if (mins === null || mins === undefined || mins < 0) return "—";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m} دقیقه`;
  if (m === 0) return `${h} ساعت`;
  return `${h}س ${m}د`;
}
