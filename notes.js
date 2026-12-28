// The bulletin board that anyone can write on. The backend is in src/worker.js.
const board = document.querySelector("[data-board]");
const dialog = document.querySelector(".note-form");
const form = dialog.querySelector("form");
const field = form.elements;
const errorText = form.querySelector(".error");
const submit = form.querySelector("[type=submit]");
const IMAGE_MAX = 512 * 1024;
const textMax = Number(board.dataset.max);
let editing = null; // the note being edited, or null when adding a new one

async function call(path, options) {
  let response;
  try { response = await fetch(`/api/${path}`, options); } catch { throw new Error("No connection. Please try again."); }
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(answer.error ?? "Something went wrong. Please try again later.");
  return answer;
}

/* ---------- Showing the notes ---------- */

// Text is always added as text, never as HTML, because anyone can write it.
function make(tag, props = {}, ...children) {
  const element = Object.assign(document.createElement(tag), props);
  element.append(...children);
  return element;
}

function button(label, action) {
  const b = make("button", { type: "button", className: "plain", textContent: label });
  b.addEventListener("click", async () => {
    b.disabled = true;
    try { await action(b); } catch (e) { alert(e.message); b.disabled = false; }
  });
  return b;
}

function noteCard(note, admin) {
  const name = note.title ? `the note “${note.title}”` : "this image";
  const card = make("article", { className: note.title || note.text ? "note" : "note only-image" });
  if (note.title) card.append(make("h3", { textContent: note.title }));
  if (note.image) card.append(make("img", { src: `/api/images/${note.image}`, alt: note.title ? `Image of ${name}` : "Image without a title", loading: "lazy" }));
  if (note.text) card.append(make("p", { className: "text", textContent: note.text }));

  const day = new Date(note.created);
  const foot = make("div", { className: "note-foot" }, make("time", {
    dateTime: day.toISOString(),
    textContent: day.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) + (note.edited ? ", edited" : ""),
  }));
  if (note.reports) {
    foot.append(make("span", { className: "reports", textContent: note.reports === 1 ? "1 report" : `${note.reports} reports` }));
    foot.append(button("Clear reports", async () => { await call(`notes/${note.id}/reports`, { method: "DELETE" }); await load(); }));
  }
  if (note.mine) foot.append(button("Edit", (b) => { b.disabled = false; openForm(note); }));
  if (note.mine || admin) foot.append(button("Delete", async (b) => {
    if (!confirm(`Delete ${name}?`)) { b.disabled = false; return; }
    await call(`notes/${note.id}`, { method: "DELETE" });
    await load();
  }));
  if (!note.mine && !admin) {
    const report = button(note.reported ? "Reported" : "Report", async (b) => {
      if (!confirm(`Report ${name} to the organiser?`)) { b.disabled = false; return; }
      await call(`notes/${note.id}/report`, { method: "POST" });
      b.textContent = "Reported";
    });
    report.disabled = note.reported;
    foot.append(report);
  }
  card.append(foot);
  return card;
}

function showAdminBar(reported) {
  document.querySelector(".admin-bar")?.remove();
  if (!reported) return;
  const bar = make("div", { className: "admin-bar" },
    make("strong", { textContent: "Admin mode" }),
    make("a", { href: "activities.html", textContent: `Free edit: ${reported.free ?? 0} reported` }),
    make("a", { href: "shitposting-board.html", textContent: `Shitposting: ${reported.shitpost ?? 0} reported` }),
    button("Leave admin mode", async () => { await call("admin/leave", { method: "POST" }); await load(); }));
  document.querySelector(".page-title").after(bar);
}

async function load() {
  try {
    const { notes, admin, reportedNotes } = await call(`notes?board=${board.dataset.board}`);
    showAdminBar(admin && reportedNotes);
    board.replaceChildren(...(notes.length
      ? notes.map((note) => noteCard(note, admin))
      : [make("p", { className: "board-message", textContent: "No notes yet. Add the first one!" })]));
  } catch (e) {
    board.replaceChildren(make("p", { className: "board-message", textContent: e.message }));
  }
  dispatchEvent(new Event("resize")); // the page height changed, so the background has to know
}

/* ---------- Adding and editing ---------- */

function openForm(note = null) {
  editing = note;
  form.reset();
  errorText.textContent = "";
  form.querySelector("h2").textContent = note ? "Edit the note" : "Add a note";
  submit.textContent = note ? "Save" : "Post";
  if (note) { field.title.value = note.title; field.text.value = note.text; }
  if (field.removeImage) field.removeImage.closest("label").hidden = !note?.image;
  count();
  dialog.showModal();
}

function count() {
  form.querySelector(".count").textContent = `${field.text.value.length} / ${textMax}`;
}

// Redraws the picture as a JPG that fits the limit. This also drops hidden details, such as where a photo was taken.
async function prepareImage(file) {
  const small = file.size <= IMAGE_MAX;
  if (small && /^image\/(png|avif|gif)$/.test(file.type)) return file;
  // Redrawing would stop the animation
  if (file.type === "image/gif") throw new Error("The GIF is too large. The limit is 512 kB.");
  if (!/^image\/(jpeg|png|avif)$/.test(file.type)) throw new Error("The image has to be a JPG, PNG, AVIF or GIF file.");
  let picture;
  try { picture = await createImageBitmap(file); } catch { throw new Error("This browser could not open the image."); }
  for (const side of [1600, 1200, 800]) {
    const scale = Math.min(1, side / Math.max(picture.width, picture.height));
    const canvas = make("canvas", { width: Math.max(1, Math.round(picture.width * scale)), height: Math.max(1, Math.round(picture.height * scale)) });
    const pen = canvas.getContext("2d");
    pen.fillStyle = "#fff";
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.85, 0.7]) {
      const blob = await new Promise((done) => canvas.toBlob(done, "image/jpeg", quality));
      if (blob && blob.size <= IMAGE_MAX) return blob;
    }
  }
  throw new Error("The image is too large. The limit is 512 kB.");
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  errorText.textContent = "";
  submit.disabled = true;
  try {
    const data = new FormData(form);
    data.set("board", board.dataset.board);
    const file = data.get("image");
    data.delete("image");
    if (file?.size) data.set("image", await prepareImage(file), "image");
    await call(editing ? `notes/${editing.id}` : "notes", { method: editing ? "PUT" : "POST", body: data });
    dialog.close();
    await load();
  } catch (e) {
    errorText.textContent = e.message;
  } finally {
    submit.disabled = false;
  }
});

field.text.addEventListener("input", count);
form.querySelector("[data-cancel]").addEventListener("click", () => dialog.close());
document.querySelector("[data-add]").addEventListener("click", () => openForm());
load();
