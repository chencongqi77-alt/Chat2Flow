import { introductions } from "./introductions.js";

let afterClose;

function element(tag, className, text) {
  const el = document.createElement(tag);
  el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function link(text, href, className) {
  const el = element("a", className, text);
  el.href = href;
  el.target = "_blank";
  el.rel = "noopener noreferrer";
  return el;
}

function paperRow(paper, topicId) {
  const row = element("li", "detail-paper");
  row.dataset.paperId = paper.id;
  const hasSource = /^https?:\/\//i.test(paper.url);
  const title = hasSource
    ? link(paper.title, paper.url, "detail-paper-title")
    : element("span", "detail-paper-title", paper.title);
  const metadata = element("div", "detail-paper-meta");
  metadata.append(element("span", "detail-year", paper.year));
  if (hasSource) {
    const source = link("原文", paper.url, "detail-source");
    source.setAttribute("aria-label", `${paper.title}（原文）`);
    metadata.append("·", source);
  }
  if (paper.pdf !== "") {
    const read = element("a", "detail-read", "→");
    read.href = "/reader.html?" + new URLSearchParams({ paper: paper.id, topic: topicId });
    read.title = "进入精读";
    read.setAttribute("aria-label", "进入精读：" + paper.title);
    metadata.append(read);
  }
  row.append(title, metadata);
  return row;
}

export function closeDetails() {
  const panel = document.getElementById("details");
  if (!panel || panel.hidden) return;
  panel.hidden = true;
  panel.replaceChildren();
  const callback = afterClose;
  afterClose = undefined;
  callback?.();
}

export function showDetails(node, onClose) {
  const panel = document.getElementById("details");
  if (!panel) return;
  afterClose = onClose;
  panel.innerHTML = `
    <header class="detail-heading">
      <h2 id="detail-name"></h2>
      <button type="button" class="detail-close" aria-label="关闭详情" title="关闭详情（Esc）">×</button>
    </header>
    <div class="detail-scroll" tabindex="0" aria-label="主题论文">
      <p class="detail-en" lang="en"></p>
      <div class="detail-range"></div>
      <p class="detail-intro"></p>
      <ul class="detail-list" id="detail-papers"></ul>
      <p class="detail-empty" hidden></p>
    </div>`;
  panel.querySelector("#detail-name").textContent = node.name_zh;
  panel.querySelector(".detail-en").textContent = node.name;
  const intro = panel.querySelector(".detail-intro");
  intro.textContent = introductions[node.id] ?? "";
  intro.hidden = !intro.textContent;
  const range = panel.querySelector(".detail-range");
  const list = panel.querySelector(".detail-list");
  const empty = panel.querySelector(".detail-empty");
  const scopes = { all: node.allPapers, direct: node.directPapers };

  function showPapers(scope) {
    const papers = [...scopes[scope]].sort((a, b) => b.year - a.year || a.title.localeCompare(b.title, "en"));
    for (const button of range.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.dataset.scope === scope));
    }
    list.replaceChildren(...papers.map(paper => paperRow(paper, node.id)));
    empty.hidden = papers.length > 0;
    empty.textContent = scope === "direct" ? "此节点没有直接收录的综述。" : "此主题暂无收录综述。";
  }

  if (node.children?.length) {
    range.setAttribute("role", "group");
    range.setAttribute("aria-label", "论文收录范围，按论文 ID 去重");
    for (const [scope, label] of [["all", "含下级"], ["direct", "直接"]]) {
      const button = element("button", "detail-scope", `${label} ${scopes[scope].length}`);
      button.type = "button";
      button.dataset.scope = scope;
      button.title = scope === "all" ? "本主题及其下级去重后的综述" : "直接标注本主题的综述";
      button.setAttribute("aria-controls", list.id);
      button.addEventListener("click", () => showPapers(scope));
      if (range.childElementCount) range.append("·");
      range.append(button);
    }
  } else {
    range.textContent = `${node.allPapers.length} 篇综述`;
  }
  panel.querySelector(".detail-close").addEventListener("click", closeDetails);
  showPapers("all");
  panel.hidden = false;
  function escape(event) {
    if (event.key === "Escape" && !panel.hidden) {
      event.preventDefault();
      closeDetails();
    }
  }
  document.addEventListener("keydown", escape);
  return () => {
    document.removeEventListener("keydown", escape);
    afterClose = undefined;
  };
}
