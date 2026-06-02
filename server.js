const express = require("express");
const multer = require("multer");
const { Pool } = require("pg");
const { randomUUID } = require("crypto");

const PORT = Number(process.env.PORT ?? 3000);
const DATABASE_URL = process.env.DATABASE_URL;
const FILE_STORAGE_URL = (process.env.FILE_STORAGE_URL ?? "").replace(/\/$/, "");
const FILE_STORAGE_API_KEY = process.env.FILE_STORAGE_API_KEY ?? "";

if (!DATABASE_URL) {
  console.error("DATABASE_URL is required");
  process.exit(1);
}
if (!FILE_STORAGE_URL || !FILE_STORAGE_API_KEY) {
  console.error("FILE_STORAGE_URL and FILE_STORAGE_API_KEY are required");
  process.exit(1);
}

const pool = new Pool({ connectionString: DATABASE_URL });
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } });

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS file_uploads (
      id TEXT PRIMARY KEY,
      storage_path TEXT NOT NULL,
      original_name TEXT NOT NULL,
      size_bytes BIGINT NOT NULL,
      content_type TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

async function putToStorage(storagePath, buffer, contentType) {
  const url = `${FILE_STORAGE_URL}/v1/files?path=${encodeURIComponent(storagePath)}`;
  const res = await fetch(url, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${FILE_STORAGE_API_KEY}`,
      "Content-Type": contentType || "application/octet-stream",
    },
    body: buffer,
  });
  if (!res.ok) {
    const err = await res.text().catch(() => res.statusText);
    throw new Error(`Storage upload failed (${res.status}): ${err}`);
  }
  return res.json().catch(() => ({}));
}

function sanitizeFilename(name) {
  return name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 200) || "file";
}

const app = express();
app.use(express.json());

app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    const storageRes = await fetch(`${FILE_STORAGE_URL}/health`);
    res.json({
      ok: true,
      database: true,
      storage: storageRes.ok,
    });
  } catch (err) {
    res.status(503).json({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

app.get("/api/files", async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, storage_path, original_name, size_bytes, content_type, created_at
       FROM file_uploads ORDER BY created_at DESC LIMIT 200`
    );
    res.json({ files: rows });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post("/api/upload", upload.single("file"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "file field required" });
    }

    const id = randomUUID();
    const safeName = sanitizeFilename(req.file.originalname);
    const storagePath = `/uploads/${id}-${safeName}`;

    await putToStorage(storagePath, req.file.buffer, req.file.mimetype);

    await pool.query(
      `INSERT INTO file_uploads (id, storage_path, original_name, size_bytes, content_type)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, storagePath, req.file.originalname, req.file.size, req.file.mimetype || null]
    );

    res.status(201).json({
      id,
      storagePath,
      originalName: req.file.originalname,
      sizeBytes: req.file.size,
      contentType: req.file.mimetype || null,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get("/api/files/:id/download", async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT storage_path, original_name FROM file_uploads WHERE id = $1`,
      [req.params.id]
    );
    if (!rows[0]) {
      return res.status(404).json({ error: "Not found" });
    }

    const { storage_path, original_name } = rows[0];
    const url = `${FILE_STORAGE_URL}/v1/files/download?path=${encodeURIComponent(storage_path)}`;
    const storageRes = await fetch(url, {
      headers: { Authorization: `Bearer ${FILE_STORAGE_API_KEY}` },
    });

    if (!storageRes.ok) {
      return res.status(502).json({ error: "Storage download failed" });
    }

    const buffer = Buffer.from(await storageRes.arrayBuffer());
    res.setHeader("Content-Type", storageRes.headers.get("content-type") || "application/octet-stream");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${sanitizeFilename(original_name)}"`
    );
    res.send(buffer);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.delete("/api/files/:id", async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT storage_path FROM file_uploads WHERE id = $1`,
      [req.params.id]
    );
    if (!rows[0]) {
      return res.status(404).json({ error: "Not found" });
    }

    const path = rows[0].storage_path;
    const url = `${FILE_STORAGE_URL}/v1/files?path=${encodeURIComponent(path)}`;
    await fetch(url, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${FILE_STORAGE_API_KEY}` },
    }).catch(() => {});

    await pool.query(`DELETE FROM file_uploads WHERE id = $1`, [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.get("/", (_req, res) => {
  res.type("html").send(HTML);
});

const HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Nocel File Manager Test</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: system-ui, sans-serif; margin: 0; padding: 2rem; background: #0a0a0a; color: #fafafa; }
    h1 { font-size: 1.5rem; margin-bottom: 0.25rem; }
    p.sub { color: #a1a1aa; margin-top: 0; margin-bottom: 1.5rem; font-size: 0.9rem; }
    .card { background: #171717; border: 1px solid #333; border-radius: 8px; padding: 1.25rem; margin-bottom: 1.5rem; }
    label { display: block; font-size: 0.85rem; color: #a1a1aa; margin-bottom: 0.5rem; }
    input[type=file] { width: 100%; }
    button { margin-top: 0.75rem; background: #fafafa; color: #0a0a0a; border: none; padding: 0.5rem 1rem; border-radius: 6px; cursor: pointer; font-weight: 500; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    table { width: 100%; border-collapse: collapse; font-size: 0.875rem; }
    th, td { text-align: left; padding: 0.6rem 0.5rem; border-bottom: 1px solid #333; }
    th { color: #a1a1aa; font-weight: 500; }
    .actions a, .actions button { font-size: 0.8rem; margin-right: 0.75rem; background: none; border: none; color: #60a5fa; cursor: pointer; padding: 0; }
    .msg { margin-top: 0.75rem; font-size: 0.85rem; }
    .err { color: #f87171; }
    .ok { color: #4ade80; }
  </style>
</head>
<body>
  <h1>File manager</h1>
  <p class="sub">Uploads go to Nocel file storage; metadata is stored in Postgres.</p>

  <div class="card">
    <form id="uploadForm">
      <label for="file">Choose file</label>
      <input type="file" id="file" name="file" required />
      <button type="submit" id="uploadBtn">Upload</button>
    </form>
    <div id="uploadMsg" class="msg"></div>
  </div>

  <div class="card">
    <h2 style="font-size:1rem;margin:0 0 1rem;">Uploaded files</h2>
    <table>
      <thead>
        <tr><th>Name</th><th>Size</th><th>Stored path</th><th>Uploaded</th><th></th></tr>
      </thead>
      <tbody id="fileRows"><tr><td colspan="5">Loading…</td></tr></tbody>
    </table>
  </div>

  <script>
    const uploadForm = document.getElementById("uploadForm");
    const uploadMsg = document.getElementById("uploadMsg");
    const fileRows = document.getElementById("fileRows");

    function fmtBytes(n) {
      if (n < 1024) return n + " B";
      if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
      return (n / 1024 / 1024).toFixed(1) + " MB";
    }

    function fmtDate(d) {
      return new Date(d).toLocaleString();
    }

    async function loadFiles() {
      const res = await fetch("/api/files");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load");
      const files = data.files || [];
      if (!files.length) {
        fileRows.innerHTML = '<tr><td colspan="5">No uploads yet.</td></tr>';
        return;
      }
      fileRows.innerHTML = files.map(f => \`
        <tr>
          <td>\${escapeHtml(f.original_name)}</td>
          <td>\${fmtBytes(Number(f.size_bytes))}</td>
          <td><code>\${escapeHtml(f.storage_path)}</code></td>
          <td>\${fmtDate(f.created_at)}</td>
          <td class="actions">
            <a href="/api/files/\${f.id}/download">Download</a>
            <button type="button" data-id="\${f.id}">Delete</button>
          </td>
        </tr>
      \`).join("");
      fileRows.querySelectorAll("button[data-id]").forEach(btn => {
        btn.addEventListener("click", () => deleteFile(btn.dataset.id));
      });
    }

    function escapeHtml(s) {
      return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
    }

    async function deleteFile(id) {
      if (!confirm("Delete this file?")) return;
      const res = await fetch("/api/files/" + id, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { alert(data.error || "Delete failed"); return; }
      await loadFiles();
    }

    uploadForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fileInput = document.getElementById("file");
      const btn = document.getElementById("uploadBtn");
      if (!fileInput.files[0]) return;
      const fd = new FormData();
      fd.append("file", fileInput.files[0]);
      btn.disabled = true;
      uploadMsg.className = "msg";
      uploadMsg.textContent = "Uploading…";
      try {
        const res = await fetch("/api/upload", { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Upload failed");
        uploadMsg.className = "msg ok";
        uploadMsg.textContent = "Uploaded: " + data.originalName;
        fileInput.value = "";
        await loadFiles();
      } catch (err) {
        uploadMsg.className = "msg err";
        uploadMsg.textContent = err.message;
      } finally {
        btn.disabled = false;
      }
    });

    loadFiles().catch(err => {
      fileRows.innerHTML = '<tr><td colspan="5" class="err">' + escapeHtml(err.message) + '</td></tr>';
    });
  </script>
</body>
</html>`;

async function main() {
  await initDb();
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`File manager listening on http://0.0.0.0:${PORT}`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
