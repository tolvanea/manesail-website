// The backend of the bulletin boards. All other pages are plain files served by Cloudflare.
//
// Nobody logs in: the first post gives the browser a random cookie, and only its hash is saved with the note.
// The admin opens /admin/<ADMIN_KEY> once, and can then delete any note.
import { isProfane } from "./profanity.js";

const BOARDS = {
  free: { perPerson: 10, text: 280, images: false, filter: true, dropOldest: false },
  shitpost: { perPerson: 30, text: 1000, images: true, filter: false, dropOldest: true },
};
const TITLE_MAX = 60;
const IMAGE_MAX = 512 * 1024;
const NOTES_PER_BOARD = 300; // after this, dropOldest decides if the oldest note goes or the new one is refused
const IMAGES_TOTAL = 500; // about 350 MB, and the free database holds 500 MB
const YEAR = 365 * 24 * 3600;

class Refusal extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith("/admin/")) return await enterAdmin(request, env, url);
      return await api(request, env, url);
    } catch (e) {
      if (e instanceof Refusal) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: "Something went wrong. Please try again later." }, 500);
    }
  },
};

async function api(request, env, url) {
  const [, , kind, id, action] = url.pathname.split("/");
  const { method } = request;
  const cookies = readCookies(request);
  const admin = await isAdmin(cookies, env);

  if (method === "GET" && kind === "notes" && !id) return listNotes(env, url.searchParams.get("board"), await personOf(cookies), admin);
  if (method === "GET" && kind === "images" && id) return sendImage(env, id);
  if (method === "GET") throw new Refusal(404, "Not found.");

  // Everything below changes something, so it has to come from our own pages.
  if (request.headers.get("Origin") !== url.origin) throw new Refusal(403, "Please use the website to do this.");
  if (kind === "admin" && id === "leave" && method === "POST") return json({}, 200, [cookie("admin", "", 0)]);
  await limit(request, env);

  if (kind !== "notes") throw new Refusal(404, "Not found.");
  if (method === "POST" && !id) return addNote(request, env, cookies);
  if (!id) throw new Refusal(404, "Not found.");
  if (method === "PUT" && !action) return editNote(request, env, id, await personOf(cookies));
  if (method === "DELETE" && !action) return deleteNote(env, id, await personOf(cookies), admin);
  if (method === "POST" && action === "report") return reportNote(env, id, cookies);
  if (method === "DELETE" && action === "reports" && admin) {
    await env.DB.prepare("DELETE FROM reports WHERE note = ?").bind(id).run();
    return json({});
  }
  throw new Refusal(404, "Not found.");
}

/* ---------- Notes ---------- */

async function listNotes(env, board, person, admin) {
  if (!Object.hasOwn(BOARDS, board)) throw new Refusal(404, "There is no such board.");
  const { results } = await env.DB.prepare(
    `SELECT id, title, text, image, created, edited, author = ?1 AS mine,
       (SELECT COUNT(*) FROM reports WHERE note = notes.id) AS reports,
       EXISTS (SELECT 1 FROM reports WHERE note = notes.id AND reporter = ?1) AS reported
     FROM notes WHERE board = ?2 ORDER BY created DESC`
  ).bind(person ?? "", board).all();
  const notes = results.map(({ reports, mine, reported, ...note }) =>
    ({ ...note, mine: !!mine, reported: !!reported, ...(admin && { reports }) }));
  const answer = { notes, admin };
  if (admin) {
    const { results: counts } = await env.DB.prepare(
      "SELECT board, COUNT(DISTINCT notes.id) AS n FROM notes JOIN reports ON note = notes.id GROUP BY board").all();
    answer.reportedNotes = Object.fromEntries(counts.map((c) => [c.board, c.n]));
  }
  return json(answer);
}

async function addNote(request, env, cookies) {
  const form = await readForm(request);
  if (form.get("website")) throw new Refusal(400, "That looked like a bot."); // a hidden field that people never fill
  const board = String(form.get("board"));
  const rules = Object.hasOwn(BOARDS, board) && BOARDS[board];
  if (!rules) throw new Refusal(404, "There is no such board.");
  const image = await readImage(form, rules);
  const { title, text } = readTexts(form, rules, !!image);

  const { token, person } = await personOrNew(cookies);
  const count = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM notes WHERE board = ?1) AS total,
            (SELECT COUNT(*) FROM notes WHERE board = ?1 AND author = ?2) AS own`).bind(board, person).first();
  if (count.own >= rules.perPerson) throw new Refusal(409, `You already have ${rules.perPerson} notes here. Delete one to add another.`);
  if (count.total >= NOTES_PER_BOARD && !rules.dropOldest) throw new Refusal(409, "The board is full!");
  if (image) await checkImageRoom(env);

  const id = crypto.randomUUID();
  await env.DB.batch([
    ...(image ? [insertImage(env, image)] : []),
    env.DB.prepare("INSERT INTO notes (id, board, title, text, image, author, created) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(id, board, title, text, image?.id ?? null, person, Date.now()),
    ...(rules.dropOldest ? dropOldestNotes(env, board) : []),
  ]);
  return json({ id }, 201, [cookie("me", token, YEAR)]);
}

// Deletes the notes that no longer fit on the board, with their images and reports.
function dropOldestNotes(env, board) {
  const extra = (column) =>
    `(SELECT ${column} FROM notes WHERE board = ?1 ORDER BY created DESC, rowid DESC LIMIT -1 OFFSET ${NOTES_PER_BOARD})`;
  return [
    `DELETE FROM reports WHERE note IN ${extra("id")}`,
    `DELETE FROM images WHERE id IN ${extra("image")}`,
    `DELETE FROM notes WHERE id IN ${extra("id")}`,
  ].map((sql) => env.DB.prepare(sql).bind(board));
}

async function editNote(request, env, id, person) {
  const note = await env.DB.prepare("SELECT board, image, author FROM notes WHERE id = ?").bind(id).first();
  if (!note) throw new Refusal(404, "This note has been deleted.");
  if (!person || note.author !== person) throw new Refusal(403, "You can only edit your own notes.");
  const rules = BOARDS[note.board];
  const form = await readForm(request);
  const image = await readImage(form, rules);
  const kept = image || form.get("removeImage") ? null : note.image;
  const { title, text } = readTexts(form, rules, !!(image || kept));
  if (image && !note.image) await checkImageRoom(env);

  await env.DB.batch([
    ...(image ? [insertImage(env, image)] : []),
    env.DB.prepare("UPDATE notes SET title = ?, text = ?, image = ?, edited = ? WHERE id = ?")
      .bind(title, text, image?.id ?? kept, Date.now(), id),
    ...(note.image && !kept ? [env.DB.prepare("DELETE FROM images WHERE id = ?").bind(note.image)] : []),
  ]);
  return json({ id });
}

async function deleteNote(env, id, person, admin) {
  const note = await env.DB.prepare("SELECT image, author FROM notes WHERE id = ?").bind(id).first();
  if (!note) return json({});
  if (!admin && (!person || note.author !== person)) throw new Refusal(403, "You can only delete your own notes.");
  await env.DB.batch([
    env.DB.prepare("DELETE FROM notes WHERE id = ?").bind(id),
    env.DB.prepare("DELETE FROM reports WHERE note = ?").bind(id),
    env.DB.prepare("DELETE FROM images WHERE id = ?").bind(note.image ?? ""),
  ]);
  return json({});
}

async function reportNote(env, id, cookies) {
  const { token, person } = await personOrNew(cookies);
  const { meta } = await env.DB.prepare(
    "INSERT OR IGNORE INTO reports (note, reporter, created) SELECT id, ?, ? FROM notes WHERE id = ?")
    .bind(person, Date.now(), id).run();
  if (!meta.changes && !(await env.DB.prepare("SELECT 1 FROM notes WHERE id = ?").bind(id).first()))
    throw new Refusal(404, "This note has been deleted.");
  return json({}, 200, [cookie("me", token, YEAR)]);
}

/* ---------- Reading what was sent ---------- */

async function readForm(request) {
  if (Number(request.headers.get("Content-Length") ?? Infinity) > IMAGE_MAX + 20_000) throw new Refusal(413, "The image can be at most 512 kB.");
  try { return await request.formData(); } catch { throw new Refusal(400, "The note could not be read."); }
}

function readTexts(form, rules, hasImage) {
  const clean = (name) => String(form.get(name) ?? "").replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  const title = clean("title").replace(/\s+/g, " ");
  const text = clean("text");
  // A picture can stand alone, but text needs a title.
  if (!title && (text || !hasImage)) throw new Refusal(400, "The note needs a title.");
  if (!text && !hasImage) throw new Refusal(400, "The note needs some text.");
  if (title.length > TITLE_MAX) throw new Refusal(400, `The title can be at most ${TITLE_MAX} characters.`);
  if (text.length > rules.text) throw new Refusal(400, `The text can be at most ${rules.text} characters.`);
  if (rules.filter && isProfane(`${title}\n${text}`)) throw new Refusal(422, "Please keep this board clean. The shitposting board is right there for the rest.");
  return { title, text };
}

async function readImage(form, rules) {
  const file = form.get("image");
  if (!file || typeof file === "string" || !file.size) return null;
  if (!rules.images) throw new Refusal(400, "This board does not take images.");
  if (file.size > IMAGE_MAX) throw new Refusal(413, "The image can be at most 512 kB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = imageType(bytes);
  if (!type) throw new Refusal(415, "The image has to be a JPG, PNG, AVIF or GIF file.");
  return { id: crypto.randomUUID(), type, base64: bytes.toBase64() };
}

// Looks at the contents, because the file name can lie.
function imageType(bytes) {
  const chars = (from, to) => String.fromCharCode(...bytes.subarray(from, to));
  if (chars(0, 3) === "\xff\xd8\xff") return "image/jpeg";
  if (chars(0, 8) === "\x89PNG\r\n\x1a\n") return "image/png";
  if (/^GIF8[79]a$/.test(chars(0, 6))) return "image/gif";
  if (chars(4, 8) === "ftyp" && /avi[fs]/.test(chars(8, 40))) return "image/avif";
  return null;
}

async function checkImageRoom(env) {
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM images").first();
  if (n >= IMAGES_TOTAL) throw new Refusal(409, "There is no room for more images.");
}

const insertImage = (env, image) =>
  env.DB.prepare("INSERT INTO images (id, type, base64) VALUES (?, ?, ?)").bind(image.id, image.type, image.base64);

async function sendImage(env, id) {
  const image = await env.DB.prepare("SELECT type, base64 FROM images WHERE id = ?").bind(id).first();
  if (!image) throw new Refusal(404, "Not found.");
  return new Response(Uint8Array.fromBase64(image.base64), { headers: {
    "Content-Type": image.type,
    "Cache-Control": "private, max-age=86400",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  } });
}

/* ---------- Who is it ---------- */

async function enterAdmin(request, env, url) {
  await limit(request, env);
  let key = "";
  try { key = decodeURIComponent(url.pathname.slice("/admin/".length)); } catch { /* not a valid address */ }
  if (!env.ADMIN_KEY || (await hash(key)) !== (await hash(env.ADMIN_KEY))) return new Response("Not found", { status: 404 });
  return new Response(null, { status: 302, headers: {
    Location: "/activities", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
    "Set-Cookie": cookie("admin", await hash(`admin:${env.ADMIN_KEY}`), 30 * 24 * 3600),
  } });
}

const isAdmin = async (cookies, env) =>
  !!env.ADMIN_KEY && !!cookies.admin && cookies.admin === (await hash(`admin:${env.ADMIN_KEY}`));

const validToken = (token) => /^[0-9a-f]{64}$/.test(token ?? "");
const personOf = async (cookies) => (validToken(cookies.me) ? hash(cookies.me) : null);

async function personOrNew(cookies) {
  const token = validToken(cookies.me) ? cookies.me : crypto.getRandomValues(new Uint8Array(32)).toHex();
  return { token, person: await hash(token) };
}

async function limit(request, env) {
  const { success } = await env.LIMITER.limit({ key: request.headers.get("CF-Connecting-IP") ?? "unknown" });
  if (!success) throw new Refusal(429, "Slow down a little, and try again in a minute.");
}

async function hash(text) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).toHex();
}

const readCookies = (request) =>
  Object.fromEntries((request.headers.get("Cookie") ?? "").split(/;\s*/).map((c) => c.split("=", 2)));
const cookie = (name, value, seconds) => `${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;

function json(data, status = 200, cookies = []) {
  const response = Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
  for (const c of cookies) response.headers.append("Set-Cookie", c);
  return response;
}
