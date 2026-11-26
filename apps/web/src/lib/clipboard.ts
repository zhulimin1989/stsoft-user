/**
 * 复制文本到剪贴板，返回是否成功。
 * 优先 navigator.clipboard（安全上下文 https/localhost）；HTTP/IP 等非安全上下文下
 * navigator.clipboard 为 undefined，降级到隐藏 textarea + execCommand('copy')。
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (window.isSecureContext && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 落到下方 execCommand 兜底（HTTP/非安全源剪贴板 API 被拦时）。
  }

  const textarea = document.createElement("textarea");
  try {
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.left = "-9999px";
    textarea.style.top = "0";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    if (textarea.parentNode) document.body.removeChild(textarea);
  }
}
