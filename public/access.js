const form = document.getElementById("access-form");
const code = document.getElementById("access-code");
const submit = document.getElementById("access-submit");
const error = document.getElementById("access-error");
const command = document.getElementById("access-command");
const copyStatus = document.getElementById("access-copy-status");

function setError(message = "", invalidCode = false) {
  if (invalidCode) code.setAttribute("aria-invalid", "true");
  else code.removeAttribute("aria-invalid");
  error.textContent = message;
  error.hidden = !message;
}

document.getElementById("access-copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(command.textContent);
    copyStatus.textContent = "コマンドをコピーしました。";
  } catch {
    const range = document.createRange();
    range.selectNodeContents(command);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    copyStatus.textContent = "コマンドを選択しました。コピーしてください。";
  }
  copyStatus.hidden = false;
});

code.addEventListener("input", () => setError());

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submit.disabled) return;
  const value = code.value.trim();
  if (!value) {
    setError("ワンタイムコードを入力してください。", true);
    code.focus();
    return;
  }

  setError();
  submit.disabled = true;
  try {
    const response = await fetch("/api/access/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: value }),
      cache: "no-store",
      redirect: "error",
    });
    if (response.ok) {
      code.value = "";
      window.location.replace("/");
    } else if ([400, 401, 403, 410].includes(response.status)) {
      setError("コードが無効か期限切れです。GPUサーバー で新しいコードを発行してください。", true);
      code.focus();
    } else if (response.status === 429) {
      setError("試行回数が多すぎます。時間をおいて再試行してください。");
    } else {
      setError("ログインできませんでした。時間をおいて再試行してください。");
    }
  } catch {
    setError("認証サービスに接続できません。時間をおいて再試行してください。");
  } finally {
    submit.disabled = false;
  }
});
