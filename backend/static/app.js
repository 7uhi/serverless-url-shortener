"use strict";

const form = document.querySelector("#shorten-form");
const input = document.querySelector("#url");
const clearButton = document.querySelector("#clear-button");
const createButton = document.querySelector("#create-button");
const createLabel = document.querySelector("#create-label");
const idleLabel = createLabel.textContent;
const message = document.querySelector("#message");
const result = document.querySelector("#result");
const shortLink = document.querySelector("#short-link");
const copyButton = document.querySelector("#copy-button");
const refreshButton = document.querySelector("#refresh-button");
const historyMessage = document.querySelector("#history-message");
const list = document.querySelector("#links-list");
const emptyState = list.firstElementChild;
const linksCount = document.querySelector("#links-count");
const storageKey = "small-link-codes-v1";
const validCode = code => typeof code === "string" && /^[A-Za-z0-9_-]{8}$/.test(code);
const rows = new Map();
let refreshing = false;
let storageWarning = "";
let codes = [];

try {
  const saved = JSON.parse(localStorage.getItem(storageKey) || "[]");
  if (Array.isArray(saved)) codes = [...new Set(saved.filter(validCode))].slice(0, 20);
} catch { /* The current tab still works without local storage. */ }

function saveCodes() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(codes));
    storageWarning = "";
  } catch {
    storageWarning = "This browser couldn’t save your history. Copy your links before leaving.";
  }
}

function announce(target, text, error = false) {
  target.textContent = text;
  target.classList.toggle("error", error);
}

class RequestError extends Error {
  constructor(status, text) {
    super(text);
    this.status = status;
  }
}

async function request(path, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(path, {...options, signal: controller.signal});
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const fallback = response.status === 429
        ? "Too many requests. Please try again later."
        : "The service is unavailable. Please try again.";
      throw new RequestError(response.status, data?.error || fallback);
    }
    if (!validCode(data?.code) || typeof data.url !== "string" ||
        !Number.isFinite(data.expires_at) || !Number.isInteger(data.visits)) {
      throw new RequestError(502, "Unexpected response. Please try again.");
    }
    return data;
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(0, controller.signal.aborted
      ? "The request timed out. Please try again."
      : "Couldn’t connect. Check your connection and try again.");
  } finally {
    clearTimeout(timeout);
  }
}

function enableCopy(button, link, feedback) {
  const label = button.querySelector("span") || button;
  const original = label.textContent;
  let reset;
  button.addEventListener("click", async () => {
    const url = link.href;
    try {
      await navigator.clipboard.writeText(url);
      if (link.href !== url) return;
      label.textContent = "Copied!";
      clearTimeout(reset);
      reset = setTimeout(() => { label.textContent = original; }, 2000);
    } catch {
      if (link.href !== url) return;
      const selection = window.getSelection();
      selection.selectAllChildren(link);
      announce(feedback, "Clipboard unavailable. Copy the selected link manually.", true);
    }
  });
  return () => {
    clearTimeout(reset);
    label.textContent = original;
  };
}

const resetCopy = enableCopy(copyButton, shortLink, message);

function card(data) {
  const row = document.createElement("article");
  row.className = "link-card";
  row.innerHTML = `
    <div class="link-detail">
      <a target="_blank" rel="noopener noreferrer"></a>
      <p class="destination"></p>
      <span class="expiry"></span>
    </div>
    <div class="visit-count"><strong></strong> <span></span></div>
    <button type="button" class="secondary" aria-live="polite">
      <svg width="16" height="16" aria-hidden="true"><use href="#copy-icon"></use></svg>
      <span>Copy</span>
    </button>`;
  const link = row.querySelector("a");
  link.href = `/r/${data.code}`;
  link.textContent = link.href;
  const destination = row.querySelector(".destination");
  destination.textContent = destination.title = data.url;
  const expires = new Date(data.expires_at * 1000);
  row.querySelector(".expiry").textContent = `Expires ${expires.toLocaleDateString(undefined, {dateStyle: "medium"})}`;
  row.querySelector(".expiry").title = expires.toLocaleString();
  const copy = row.querySelector("button");
  copy.title = `Copy ${link.textContent}`;
  enableCopy(copy, link, historyMessage);
  return row;
}

function showLink(data) {
  if (!rows.has(data.code)) {
    const row = card(data);
    rows.set(data.code, row);
    const next = codes.slice(codes.indexOf(data.code) + 1).find(code => rows.has(code));
    list.insertBefore(row, rows.get(next) || null);
  }
  const count = rows.get(data.code).querySelector(".visit-count");
  count.querySelector("strong").textContent = data.visits.toLocaleString();
  count.querySelector("span").textContent = data.visits === 1 ? "visit" : "visits";
}

function updateList() {
  for (const [code, row] of rows) {
    if (!codes.includes(code)) {
      row.remove();
      rows.delete(code);
    }
  }
  emptyState.hidden = codes.length > 0;
  linksCount.textContent = String(codes.length);
  refreshButton.disabled = refreshing || !codes.length;
  refreshButton.setAttribute("aria-busy", String(refreshing));
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function refresh() {
  if (!codes.length || refreshing) return;
  refreshing = true;
  updateList();
  announce(historyMessage, rows.size ? "Refreshing counts…" : "Loading links…");
  const expired = new Set();
  let failed = false;
  // Pace requests below API Gateway's five requests per second. Retry only reads.
  const pending = [];
  for (const code of [...codes]) {
    if (pending.length) await wait(275);
    pending.push((async () => {
      try {
        const path = `/api/links/${code}`;
        const data = await request(path).catch(async error => {
          if (error.status !== 429) throw error;
          await wait(1500);
          return request(path);
        });
        if (data.code !== code) throw new Error();
        if (codes.includes(code)) showLink(data);
      } catch (error) {
        if (error.status === 404) expired.add(code);
        else failed = true;
      }
    })());
  }
  await Promise.all(pending);
  if (expired.size) {
    codes = codes.filter(code => !expired.has(code));
    saveCodes();
    if (expired.has(shortLink.pathname.split("/").pop())) result.hidden = true;
  }
  refreshing = false;
  updateList();
  const warning = failed ? "Some links couldn’t be refreshed. Try again later." : "";
  announce(historyMessage, [warning, storageWarning].filter(Boolean).join(" "), failed || !!storageWarning);
}

function validate(value) {
  if (!value) return "Enter a URL to shorten.";
  const invalid = "Enter a public URL starting with http:// or https://.";
  if (!/^https?:\/\/[^/]/i.test(value) || /[\s\\]/.test(value)) return invalid;
  let url;
  try { url = new URL(value); } catch { return invalid; }
  if (url.hostname.replace(/\.+$/, "") === location.hostname.replace(/\.+$/, "")) {
    return "Choose a destination outside this site.";
  }
  if (new TextEncoder().encode(value).length > 2048) return "Enter a URL of at most 2,048 bytes.";
  return "";
}

function onEdit() {
  clearButton.hidden = !input.value;
  input.removeAttribute("aria-invalid");
  result.hidden = true;
  announce(message, "");
}

input.addEventListener("input", onEdit);
clearButton.addEventListener("click", () => {
  input.value = "";
  onEdit();
  input.focus();
});

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (createButton.disabled) return;
  const url = input.value.trim();
  const error = validate(url);
  if (error) {
    input.setAttribute("aria-invalid", "true");
    announce(message, error, true);
    input.focus();
    return;
  }
  input.readOnly = clearButton.disabled = createButton.disabled = true;
  createLabel.textContent = "Shortening…";
  announce(message, "");
  try {
    const data = await request("/api/links", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({url})
    });
    input.value = "";
    onEdit();
    resetCopy();
    shortLink.href = `/r/${data.code}`;
    shortLink.textContent = shortLink.href;
    result.hidden = false;
    copyButton.focus({preventScroll: true});
    codes = [data.code, ...codes.filter(code => code !== data.code)].slice(0, 20);
    saveCodes();
    showLink(data);
    updateList();
    if (storageWarning) announce(historyMessage, storageWarning, true);
  } catch (error) {
    announce(message, error.message, true);
    if (error.status === 400 || error.status === 413) {
      input.setAttribute("aria-invalid", "true");
      input.focus();
    }
  } finally {
    input.readOnly = clearButton.disabled = createButton.disabled = false;
    createLabel.textContent = idleLabel;
  }
});

document.querySelector("#how-button").addEventListener("click", () => {
  document.querySelector("#how-dialog").showModal();
});
refreshButton.addEventListener("click", refresh);
clearButton.hidden = !input.value;
updateList();
refresh();
