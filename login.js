'use strict';

const openBtn = document.getElementById('open');
const openHint = document.getElementById('open-hint');
const codeInput = document.getElementById('code');
const completeBtn = document.getElementById('complete');
const cancelBtn = document.getElementById('cancel');
const statusEl = document.getElementById('status');

function setStatus(text, kind) {
  statusEl.textContent = text || '';
  statusEl.className = `status${kind ? ' ' + kind : ''}`;
}

openBtn.addEventListener('click', async () => {
  setStatus('Opening Claude in your browser…', 'busy');
  const res = await window.signin.begin();
  if (res && res.ok) {
    openHint.textContent = 'opened — approve, then copy the code';
    setStatus('Waiting for you to paste the code from your browser.', 'busy');
    codeInput.focus();
  } else {
    setStatus('Could not open the browser. Try again.', 'error');
  }
});

codeInput.addEventListener('input', () => {
  completeBtn.disabled = codeInput.value.trim().length === 0;
});

codeInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !completeBtn.disabled) completeBtn.click();
});

completeBtn.addEventListener('click', async () => {
  const code = codeInput.value.trim();
  if (!code) return;
  completeBtn.disabled = true;
  setStatus('Signing in…', 'busy');
  const res = await window.signin.complete(code);
  if (res && res.ok) {
    setStatus('Signed in! Loading your usage…', 'ok');
    // main process closes this window on success
  } else {
    setStatus((res && res.error) || 'Sign-in failed. Check the code and try again.', 'error');
    completeBtn.disabled = false;
  }
});

cancelBtn.addEventListener('click', () => window.close());
