// Adapted from Deal_survey web/app.js at 87fe6e5646bf29fa301292d56972a667773ad41a.
import {action, icon, node} from "/web/dom.js";
import {checkSessionResponse, fetchWithSession} from "../src/api";
import {platformUser} from "../src/account/session";
import {pageTitle} from "../src/brand";

const $ = (id) => document.getElementById(id);
const accountUrl = "/?account=1";
const statusNames = {queued: "等待解析", running: "解析中", ready: "可阅读", failed: "解析失败"};
const stages = {queued: "等待解析", download: "获取馆藏 PDF", mineru: "MinerU 解析 PDF", structure: "整理章节与引用", summary: "生成论文总结"};
let requestVersion = 0;
let poll;
let activeJob;
let reader;
let readerJobId;
let file;

const home = document.querySelector(".reader-home-link");

function atlasSelection(url) {
  const topic = url.searchParams.get("topic");
  const paper = url.searchParams.get("paper");
  return topic && paper ? {topic, paper} : history.state?.atlasSelection;
}

for (const element of document.querySelectorAll("[data-icon]")) element.replaceChildren(icon(element.dataset.icon));
for (const close of document.querySelectorAll("[data-close]")) {
  close.addEventListener("click", () => close.closest("dialog").close());
}

async function api(path, options) {
  let response;
  try {
    const request = {cache: "no-store", ...options};
    response = request.method === "POST" ? await fetchWithSession(path, request, platformUser()) : await fetch(path, request);
  }
  catch { throw new Error("无法连接工作台，请检查本地服务后重试。"); }
  checkSessionResponse(response);
  let result;
  try { result = await response.json(); }
  catch {
    if (response.ok) throw new Error("服务响应异常，请重新连接。");
  }
  if (!response.ok) {
    const error = new Error(result?.error || (typeof result?.detail === "string" && result.detail) || "请求未完成，请重试。");
    error.status = response.status;
    throw error;
  }
  return result;
}

function notice(text, button) {
  const bar = $("notice");
  bar.replaceChildren();
  if (text) bar.append(node("span", "", text));
  if (button) bar.append(button);
  bar.hidden = !text;
}

function landing(title, message, control, mark = "document", filename = "") {
  reader?.dispose();
  reader = null;
  readerJobId = null;
  const host = $("landing");
  host.hidden = false;
  const contents = node("div", "landing-content");
  const symbol = node("div", "landing-symbol");
  symbol.append(icon(mark));
  contents.append(symbol, node("h1", "", title));
  if (filename) contents.append(node("p", "status-filename", filename));
  if (message) contents.append(node("p", "landing-message", message));
  if (control) contents.append(control);
  host.replaceChildren(contents);
}

function emptyLibrary(from) {
  activeJob = null;
  const survey = node("a", "primary-button", "阅读 Gao 等人的 RAG 综述");
  const parameters = new URLSearchParams({surveyId: "2312.10997", topicId: "rag"});
  if (from === accountUrl) parameters.set("from", from);
  survey.href = "/reader.html?" + parameters;
  landing("从一篇综述开始", "打开馆藏中的研究综述，或上传自己的 PDF。", survey, "references");
}

function selectFile(next) {
  file = null;
  $("upload-error").hidden = true;
  if (next) {
    if (!next.name.toLowerCase().endsWith(".pdf") && next.type !== "application/pdf") setUploadError("请选择 PDF 文件。");
    else if (!next.size || next.size > 200 * 1024 * 1024) setUploadError("请选择大于 0 字节且不超过 200 MiB 的 PDF。");
    else file = next;
  }
  $("file-name").textContent = file ? file.name : "选择或拖入 PDF";
  $("file-detail").textContent = file ? (file.size / 1024 / 1024).toFixed(2) + " MiB · 点击更换文件" : "最多 200 页，单个文件不超过 200 MiB";
  $("upload-submit").disabled = !file;
}

function setUploadError(message) {
  $("upload-error").textContent = message;
  $("upload-error").hidden = false;
}

function openUpload() {
  $("file-input").value = "";
  selectFile(null);
  $("upload-dialog").showModal();
}
$("upload-button").addEventListener("click", openUpload);
$("file-drop").addEventListener("click", () => $("file-input").click());
$("file-input").addEventListener("change", (event) => selectFile(event.target.files[0]));
for (const name of ["dragenter", "dragover", "dragleave", "drop"]) {
  $("file-drop").addEventListener(name, (event) => {
    event.preventDefault();
    $("file-drop").classList.toggle("dragging", name === "dragenter" || name === "dragover");
    if (name === "drop" && !$("file-drop").disabled) {
      if (event.dataTransfer.files.length > 1) {
        selectFile(null);
        setUploadError("一次请选择一篇综述。");
      } else selectFile(event.dataTransfer.files[0]);
    }
  });
}
$("upload-submit").addEventListener("click", async () => {
  if (!file || $("upload-submit").disabled) return;
  const dialog = $("upload-dialog");
  const closers = dialog.querySelectorAll("[data-close]");
  const preventClose = (event) => event.preventDefault();
  dialog.addEventListener("cancel", preventClose);
  for (const close of closers) close.disabled = true;
  $("upload-submit").disabled = true;
  $("file-drop").disabled = true;
  $("upload-submit").textContent = "正在上传…";
  $("upload-error").hidden = true;
  try {
    const result = await api("/api/jobs?filename=" + encodeURIComponent(file.name), {
      method: "POST", headers: {"Content-Type": "application/pdf"}, body: file,
    });
    dialog.close();
    openJob(result.id, true, result);
  } catch (error) { setUploadError(error.message); }
  finally {
    dialog.removeEventListener("cancel", preventClose);
    for (const close of closers) close.disabled = false;
    $("file-drop").disabled = false;
    $("upload-submit").disabled = !file;
    $("upload-submit").replaceChildren("上传并解析", icon("arrow-right"));
  }
});

async function loadLibrary() {
  const list = $("library-list");
  list.replaceChildren(node("p", "library-empty", "正在读取记录…"));
  try {
    const {jobs} = await api("/api/jobs");
    list.replaceChildren();
    if (!jobs.length) list.append(node("p", "library-empty", "暂无综述记录。"));
    for (const job of jobs) {
      const item = action("", () => {
        $("library-dialog").close();
        openJob(job.id, true);
      }, "library-item");
      item.append(icon("document"));
      const info = node("span", "library-info");
      info.append(node("strong", "", job.title || job.filename));
      info.append(node("small", "", [job.title ? job.filename : "", statusNames[job.status]].filter(Boolean).join(" · ")));
      item.append(info);
      if (job.id === activeJob?.id) {
        item.setAttribute("aria-current", "true");
        item.append(icon("check"));
      }
      list.append(item);
    }
  } catch (error) {
    list.replaceChildren(node("p", "library-empty", error.message), action("重新读取", loadLibrary));
  }
}
$("library-button").addEventListener("click", () => {
  $("library-dialog").showModal();
  loadLibrary();
});

function retryParsing(id, version) {
  return action("重试解析", async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const job = await api("/api/jobs/" + encodeURIComponent(id) + "/retry", {method: "POST"});
      if (version === requestVersion) openJob(id, false, job);
    } catch (error) {
      if (version === requestVersion) notice(error.message, button);
      button.disabled = false;
    }
  }, "primary-button");
}

function loadingState(job) {
  const items = node("ol", "progress-stages");
  const steps = job.paper_id ? ["download", "mineru", "structure"] : ["mineru", "structure"];
  const label = step => step === "mineru" && job.parser === "local" ? "读取 PDF 文本" : stages[step];
  const current = steps.indexOf(job.stage);
  for (const [index, step] of steps.entries()) {
    const item = node("li", "", label(step));
    const dot = node("span", "stage-dot");
    if (index < current) dot.append(icon("check"));
    item.prepend(dot);
    item.dataset.state = index === current ? "active" : index < current ? "done" : "pending";
    items.append(item);
  }
  items.setAttribute("aria-label", "解析阶段");
  landing(label(job.stage) || "正在解析", job.message, items, "document", job.title || job.filename);
}

async function updateJob(id, version, initial, recordOpen = false) {
  try {
    const job = initial || await api("/api/jobs/" + encodeURIComponent(id));
    if (version !== requestVersion) return;
    if (recordOpen) {
      void fetchWithSession("/api/jobs/" + encodeURIComponent(id) + "/reading-history",
        {method: "POST", keepalive: true}, platformUser())
        .then(checkSessionResponse).catch(() => { /* History does not block reading. */ });
    }
    activeJob = job;
    document.title = pageTitle(job.title || job.filename || "综述精读");
    const pending = job.status === "queued" || job.status === "running";
    if (job.has_pdf) {
      if (readerJobId !== id) {
        const {mountKnowledge} = await import("../src/reading/Exploration.tsx");
        if (version !== requestVersion) return;
        reader = mountKnowledge(job);
        readerJobId = id;
      } else {
        reader.update(job);
      }
      $("landing").hidden = true;
      if (job.status === "failed" && !job.has_reader) {
        notice(job.message || "解析失败", retryParsing(id, version));
      }
    } else if (pending) {
      loadingState(job);
    } else if (job.has_reader || job.status === "ready") {
      landing("缺少原始 PDF", "请重新选择原始文件以打开这篇综述。",
        action("选择 PDF", openUpload, "primary-button"), "document", job.title || job.filename);
    } else {
      landing("暂时无法打开 PDF", job.message || "尚未取得这篇综述的 PDF。", retryParsing(id, version), "alert", job.title || job.filename);
    }
    if (pending || ["queued", "running"].includes(job.link_check?.status)) {
      poll = setTimeout(() => updateJob(id, version), 1800);
    } else if (Number.isFinite(job.link_check?.next_check_at) && job.link_check.next_check_at > 0) {
      const delay = Math.min(2147483647, Math.max(1800, job.link_check.next_check_at * 1000 - Date.now()));
      poll = setTimeout(() => updateJob(id, version), delay);
    }
  } catch (error) {
    if (version !== requestVersion) return;
    const reconnect = action("重新连接", () => openJob(id, false), "secondary-button");
    if (readerJobId === id) notice(error.message, reconnect);
    else landing("暂时无法打开综述", error.message, reconnect, "alert");
  }
}

function openJob(id, push = false, initial, recordOpen = true) {
  const version = ++requestVersion;
  clearTimeout(poll);
  notice("");
  if (readerJobId !== id) landing("正在打开综述", "", null, "document");
  const url = new URL(location.href);
  if (url.searchParams.get("job") !== id) {
    let selection = atlasSelection(url);
    if (push) {
      // Library and upload actions start a new document with its own reading position.
      selection = null;
      const fromAccount = url.searchParams.get("from") === accountUrl;
      home.href = fromAccount ? accountUrl : "/";
      if (!fromAccount) url.searchParams.delete("from");
      for (const key of ["surveyId", "topicId", "upload", "paper", "topic", "section", "chapter", "concept", "figure", "method", "page", "tab", "view"]) {
        url.searchParams.delete(key);
      }
    } else if (!url.searchParams.has("surveyId")) {
      url.searchParams.delete("paper");
      url.searchParams.delete("topic");
    }
    url.searchParams.set("job", id);
    history[push ? "pushState" : "replaceState"]({atlasSelection: selection}, "", url);
    window.dispatchEvent(new Event("kesearch:navigation"));
  }
  updateJob(id, version, initial, recordOpen);
}

async function initialize() {
  const url = new URL(location.href);
  if (url.searchParams.get("view") === "text") {
    url.searchParams.delete("view");
    history.replaceState(history.state, "", url);
    window.dispatchEvent(new Event("kesearch:navigation"));
  }
  const selection = atlasSelection(url);
  home.href = selection ? "/?" + new URLSearchParams(selection) : "/";
  const previous = url.searchParams.get("from");
  if (previous) {
    try {
      const back = new URL(previous, location.origin);
      if (back.origin === location.origin && back.pathname === "/") home.href = back.href;
    } catch { /* Fall back to the topic link. */ }
  }
  const id = url.searchParams.get("job");
  const surveyId = url.searchParams.get("surveyId");
  if (id && !surveyId) { openJob(id); return; }
  const version = ++requestVersion;
  clearTimeout(poll);
  notice("");
  if (!surveyId && url.searchParams.get("upload") === "1") {
    document.title = pageTitle("综述精读");
    emptyLibrary(previous);
    if (!$("upload-dialog").open) openUpload();
    return;
  }
  try {
    if (id && surveyId) {
      try {
        const job = await api("/api/jobs/" + encodeURIComponent(id));
        if (version === requestVersion) openJob(id, false, job);
        return;
      } catch (error) {
        if (version !== requestVersion) return;
        if (error.status !== 404) throw error;
        // A catalogue link can rebuild its reader after the local job cache is cleared.
      }
    }
    const paper = surveyId || url.searchParams.get("paper");
    if (paper !== null) {
      landing("正在打开精读", "正在读取这篇论文的解析记录…", null);
      const job = await api("/api/papers/read", {
        method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({paper_id: paper}),
      });
      if (version === requestVersion) openJob(job.id, false, job);
      return;
    }
    const {jobs} = await api("/api/jobs");
    if (version !== requestVersion) return;
    if (jobs.length) openJob(jobs[0].id, false, jobs[0], false);
    else emptyLibrary(previous);
  } catch (error) {
    if (version === requestVersion) landing("暂时无法打开工作台", error.message, action("重新连接", initialize, "secondary-button"), "alert");
  }
}

window.addEventListener("popstate", () => {
  reader?.dispose();
  reader = null;
  readerJobId = null;
  initialize();
});
initialize();
