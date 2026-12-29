/**
 * 產生「前綴-32 位十六進位」編號，含 128 個隨機位元；後端以編號覆寫既有資料，故編號不得重複。
 * 使用 crypto.getRandomValues，因 crypto.randomUUID 於非 HTTPS 頁面無法使用。
 */
export function newRandomId(prefix: 'course' | 'session'): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${prefix}-${hex}`;
}
