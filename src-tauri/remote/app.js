"use strict";
const $ = (id) => document.getElementById(id);
let code = localStorage.getItem("code") || "";
let state = null;
let version = 0;
let run = 0;
const shown = new Map();
let answered = false;

function announce(text) {
  $("announce").textContent = "";
  setTimeout(() => ($("announce").textContent = text), 100);
}

function el(tag, text, props) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  Object.assign(node, props);
  return node;
}

const api = (path, options = {}) => fetch(path, { ...options, headers: { Authorization: `Bearer ${code}` } });

async function send(command) {
  try {
    const response = await api("/api/command", { method: "POST", body: JSON.stringify(command) });
    if (!response.ok) throw new Error(await response.text());
    return true;
  } catch (error) {
    announce(`Not sent. ${error.message}`);
    return false;
  }
}

/** Rebuild a part of the page only when its data changed, so VoiceOver keeps its place. */
function changed(key, data) {
  const text = JSON.stringify(data);
  if (shown.get(key) === text) return false;
  shown.set(key, text);
  return true;
}

function fill(select, items, value) {
  if (changed(select.id, [items, value])) {
    const all = value ? items : [{ id: "", name: `Choose a ${select.id}` }, ...items];
    select.replaceChildren(...all.map((item) => el("option", item.name, { value: item.id })));
    select.value = value;
  }
}

function block(data) {
  if (data.type === "html") return el("div", "", { innerHTML: data.html }); // sanitised on the Mac
  if (data.type === "tool") {
    const node = el("details");
    node.append(el("summary", `Tool: ${data.title}`), el("pre", data.detail));
    return node;
  }
  return el("pre", data.text);
}

/** Loose text between elements can't be matched up by `updateHtml`, so such a reply is rebuilt. */
const loose = (node) => [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.data.trim());

/** Swap only the paragraphs that changed, so VoiceOver keeps its place in a reply that is still arriving. */
function updateHtml(node, html) {
  const next = [...el("div", "", { innerHTML: html }).children];
  next.forEach((child, i) => {
    const old = node.children[i];
    if (!old) node.append(child);
    else if (old.outerHTML !== child.outerHTML) old.replaceWith(child);
  });
  while (node.children.length > next.length) node.lastElementChild.remove();
}

function renderMessages(messages, agent) {
  const list = $("messages");
  const nodes = messages.map((message) => {
    let node = [...list.children].find((child) => child.dataset.id === message.id);
    if (!node) {
      node = el("article");
      node.dataset.id = message.id;
      node.append(el("h2", message.role === "user" ? "You" : agent));
    }
    message.blocks.forEach((data, i) => {
      const old = node.children[i + 1];
      const text = JSON.stringify(data);
      if (old && old.dataset.data === text) return;
      const next = block(data);
      if (old && data.type === "html" && old.dataset.type === "html" && !loose(old) && !loose(next)) {
        updateHtml(old, data.html);
        old.dataset.data = text;
        return;
      }
      next.dataset.type = data.type;
      next.dataset.data = text;
      if (old) {
        if (next.tagName === "DETAILS") next.open = old.open;
        old.replaceWith(next);
      } else node.append(next);
    });
    while (node.children.length > message.blocks.length + 1) node.lastChild.remove();
    return node;
  });
  [...list.children].filter((child) => !nodes.includes(child)).forEach((child) => child.remove());
  nodes.forEach((node, i) => list.children[i] !== node && list.insertBefore(node, list.children[i] || null));
}

function render(next) {
  const before = state;
  state = next;
  for (const [name, value] of Object.entries(next.colors)) document.documentElement.style.setProperty(`--${name}`, value);
  $("state").textContent = `${next.busy ? `${next.agent} is working.` : `${next.agent} is ready.`} ${next.status}`;
  fill($("project"), next.projects, next.project);
  fill($("chat"), next.chats, next.chat);
  renderMessages(next.messages, next.agent);
  $("stop").hidden = !(next.busy && next.canStop);
  $("auto").checked = next.autoApprove;

  if (changed("permissions", next.permissions)) {
    $("permissions").replaceChildren(...next.permissions.map((request) => {
      const card = el("div", "", { className: "permission" });
      card.append(el("h2", `Permission needed: ${request.title}`), el("pre", request.detail || ""));
      for (const choice of request.choices) {
        card.append(el("button", choice.name, { type: "button", className: choice.kind.startsWith("reject") ? "danger" : "", onclick: async () => {
          answered = true;
          if (!(await send({ type: "permission", session: next.chat, id: request.id, choice: choice.id }))) answered = false;
        } }));
      }
      return card;
    }));
    // The pressed button is gone, so continue from the line that says what the agent is doing.
    if (answered) $("state").focus();
    answered = false;
  }
  if (changed("options", [next.options, next.chat])) {
    $("options").replaceChildren(...next.options.flatMap((option) => {
      const select = el("select", "", { id: `option-${option.id}` });
      select.append(...option.choices.map((choice) => el("option", choice.name, { value: choice.value })));
      select.value = option.value;
      select.onchange = () => send({ type: "option", session: next.chat, id: option.id, value: select.value });
      return [el("label", option.name, { htmlFor: select.id }), select];
    }));
  }
  if (changed("commands", next.commands)) {
    $("commands").replaceChildren(...next.commands.map((command) =>
      el("button", `/${command.name}: ${command.description}`, { type: "button", onclick: () => { $("draft").value = `/${command.name} `; $("draft").focus(); } }),
    ));
  }

  if (!before) return;
  if (next.permissions.some((p) => !before.permissions.some((old) => old.id === p.id))) announce(`Permission needed: ${next.permissions.at(-1).title}. It is near the top of the page.`);
  else if (before.busy && !next.busy && before.chat === next.chat) announce("Response done.");
  else if (!before.busy && next.busy) announce(`${next.agent} is working.`);
  else if (before.status !== next.status) announce(next.status);
}

function showPairing(message) {
  run++;
  $("app").hidden = true;
  $("pair").hidden = false;
  $("code").focus();
  if (message) announce(message);
}

async function poll() {
  const mine = ++run;
  $("pair").hidden = true;
  $("app").hidden = false;
  let lost = false;
  while (mine === run) {
    try {
      const response = await api(`/api/state?since=${version}`);
      if (mine !== run) return;
      if (response.status === 401) return showPairing("Wrong pairing code.");
      if (!response.ok) throw new Error(await response.text());
      const data = await response.json();
      if (lost) announce("Connected again.");
      lost = false;
      if (data.state && data.version !== version) render(data.state);
      else if (!data.state) $("state").textContent = "Waiting for the Mac app.";
      version = data.version;
    } catch {
      if (!lost) announce("Lost the connection to the Mac.");
      lost = true;
      version = 0; // ask for everything again, so this warning is replaced as soon as the Mac answers
      $("state").textContent = "Cannot reach the Mac. Check that it is awake, the app is open and Tailscale is on. What you see may be out of date.";
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
}

$("pair").onsubmit = (event) => {
  event.preventDefault();
  code = $("code").value.trim();
  localStorage.setItem("code", code);
  version = 0;
  poll();
  $("top").focus();
};
$("unpair").onclick = () => {
  localStorage.removeItem("code");
  code = "";
  state = null;
  showPairing("This phone forgot the Mac.");
};
$("project").onchange = () => send({ type: "project", id: $("project").value });
$("chat").onchange = () => send({ type: "chat", id: $("chat").value });
$("new-chat").onclick = () => send({ type: "newChat" });
$("stop").onclick = () => send({ type: "stop", session: state.chat });
$("auto").onchange = () => send({ type: "autoApprove", value: $("auto").checked });
$("composer").onsubmit = async (event) => {
  event.preventDefault();
  const text = $("draft").value.trim();
  if (!state?.chat) return announce("Choose or create a chat first.");
  if (state.busy) return announce(`${state.agent} is still working.`);
  if (!text) return announce("The message is empty.");
  if (await send({ type: "send", session: state.chat, text })) $("draft").value = "";
};

if (code) poll();
else showPairing();
